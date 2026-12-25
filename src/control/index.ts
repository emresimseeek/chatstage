// Control API mounted under /_sim/* (loopback in local mode; login or bearer key in server mode).
import { statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, resolve, sep } from 'node:path';
import { handleActivityControl } from './activity.ts';
import { handleChatsControl } from './chats.ts';
import { handleConnectControl } from './connect.ts';
import {
  isSameOriginRequest,
  resolveClientAddress,
  shouldUseSecureCookie,
  type AccessController,
  type AuthResult,
} from '../core/access.ts';
import type { FaultState } from '../core/faults.ts';
import { parseBodyParams, readBodyWithLimit, sendOutgoingResponse } from '../core/http.ts';
import { isEdgeSimulated, matchPattern, type GraphRouter } from '../core/router.ts';
import type { GraphObject, OutgoingResponse, Params, SimContext, SimModule } from '../core/types.ts';

export interface SecretsView {
  mode: 'local' | 'server';
  appId: string;
  appSecret: string;
  tokens: { user: string; page: string; system: string };
  rotatedAt: number | null;
}

export interface ControlOptions {
  access?: AccessController;
  getSecrets?: () => SecretsView;
  renewSecrets?: () => SecretsView;
}

const BACKUP_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}\.sqlite$/;
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function sendJson(res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>): void {
  res.statusCode = status;
  sendOutgoingResponse(res, { status, body, headers });
}

function sendControlError(res: ServerResponse, status: number, code: string, message: string, headers?: Record<string, string>): void {
  sendJson(res, status, { error: { code, message } }, headers);
}

async function readJsonParams(req: IncomingMessage, maxBytes: number): Promise<Params> {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return {};
  const raw = await readBodyWithLimit(req, maxBytes);
  if (raw.length === 0) return {};
  const { params } = parseBodyParams(raw, req.headers['content-type'] ?? 'application/json');
  return params;
}

export function buildCoverageSummary(sim: SimContext, router: GraphRouter): {
  total: number;
  simulated: number;
  stored: number;
  edges: Array<{ objectType: string; method: string; endpoint: string; status: 'simulated' | 'stored' }>;
} {
  const all = sim.spec.listAllEdges();
  let simulated = 0;
  let stored = 0;
  const edges = all.map((edge) => {
    const isSimulated = isEdgeSimulated(router.simulatedEdges, edge.objectType, edge.method, edge.endpoint);
    if (isSimulated) simulated += 1;
    else stored += 1;
    return {
      objectType: edge.objectType,
      method: edge.method,
      endpoint: edge.endpoint,
      status: (isSimulated ? 'simulated' : 'stored') as 'simulated' | 'stored',
    };
  });
  return { total: edges.length, simulated, stored, edges };
}

function parseResetMode(params: Params, url: URL): 'full' | 'minimal' | undefined {
  const raw = typeof params.mode === 'string' ? params.mode : url.searchParams.get('mode');
  if (!raw) return undefined;
  const v = raw.trim().toLowerCase();
  if (v === 'minimal' || v === 'full') return v;
  return undefined;
}

function createBackup(sim: SimContext, requestedName: unknown): { ok: true; filename: string; path: string; sizeBytes: number } {
  const stamp = new Date(sim.clock.nowMs()).toISOString().replace(/[:.]/g, '-');
  const filename = typeof requestedName === 'string' && requestedName.trim().length > 0 ? requestedName.trim() : `backup-${stamp}.sqlite`;
  if (!BACKUP_NAME_PATTERN.test(filename)) {
    throw new Error('Invalid backup filename (use letters, digits, dots, dashes, underscores ending in .sqlite)');
  }
  const backupDir = resolve(join(sim.config.dataDir, 'backups'));
  const dest = resolve(join(backupDir, filename));
  if (!dest.startsWith(backupDir + sep)) {
    throw new Error('Invalid backup path');
  }
  sim.store.backupTo(dest);
  const sizeBytes = statSync(dest).size;
  return { ok: true, filename, path: dest, sizeBytes };
}

async function handleAuthControl(
  sim: SimContext,
  opts: ControlOptions,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  subPath: string,
  isHttps: boolean,
): Promise<boolean> {
  const access = opts.access;
  if (subPath === '/auth/status' && method === 'GET') {
    const auth: AuthResult = access ? access.authenticate(req) : { authenticated: true, authType: 'none' };
    sendJson(res, 200, {
      mode: sim.config.mode,
      authenticated: auth.authenticated,
      authType: auth.authType,
      ...(auth.expiresAt ? { expiresAt: auth.expiresAt } : {}),
      iceServers: sim.config.iceServers,
    });
    return true;
  }
  if (subPath === '/auth/login' && method === 'POST') {
    if (sim.config.mode === 'server' && !isSameOriginRequest(req, sim.config.publicUrl)) {
      sendControlError(res, 403, 'forbidden_origin', 'Cross-origin login request blocked');
      return true;
    }
    if (!access || sim.config.mode === 'local') {
      sendJson(res, 200, { ok: true, mode: sim.config.mode });
      return true;
    }
    const params = await readJsonParams(req, Math.min(sim.config.maxBodyBytes, 16 * 1024));
    const password = typeof params.password === 'string' ? params.password : '';
    const xff = typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'] : undefined;
    const clientIp = resolveClientAddress(req.socket.remoteAddress ?? '', xff, sim.config.trustedProxies);
    const result = access.attemptLogin(password, clientIp, shouldUseSecureCookie(req, isHttps, sim.config));
    if (!result.ok) {
      const headers = result.retryAfterSec ? { 'Retry-After': String(result.retryAfterSec) } : undefined;
      sendControlError(res, result.status, result.status === 429 ? 'rate_limited' : 'invalid_credentials', result.error ?? 'Login failed', headers);
      return true;
    }
    sendJson(res, 200, { ok: true, expiresAt: result.expiresAt }, result.cookie ? { 'Set-Cookie': result.cookie } : undefined);
    return true;
  }
  if (subPath === '/auth/logout' && method === 'POST') {
    if (sim.config.mode === 'server' && !isSameOriginRequest(req, sim.config.publicUrl)) {
      sendControlError(res, 403, 'forbidden_origin', 'Cross-origin logout request blocked');
      return true;
    }
    const clearCookie = access ? access.logout(req, shouldUseSecureCookie(req, isHttps, sim.config)) : undefined;
    sendJson(res, 200, { ok: true }, clearCookie ? { 'Set-Cookie': clearCookie } : undefined);
    return true;
  }
  return false;
}

function handleMediaControl(
  sim: SimContext,
  opts: ControlOptions,
  auth: AuthResult,
  res: ServerResponse,
  method: string,
  subPath: string,
  url: URL,
): boolean {
  if (!subPath.startsWith('/media/') || method !== 'GET') return false;
  const mediaId = decodeURIComponent(subPath.slice('/media/'.length));
  if (!mediaId || mediaId.includes('/')) {
    sendControlError(res, 400, 'invalid_media_id', 'Invalid media ID');
    return true;
  }
  if (sim.config.mode === 'server' && !auth.authenticated) {
    const validSig = opts.access?.verifySignedMedia(mediaId, url.searchParams) ?? false;
    if (!validSig) {
      sendControlError(res, 401, 'unauthorized', 'Authentication or valid media signature required');
      return true;
    }
  }
  const media = sim.store.getMedia(mediaId);
  if (!media) {
    sendControlError(res, 404, 'not_found', `Media '${mediaId}' not found`);
    return true;
  }
  res.statusCode = 200;
  sendOutgoingResponse(res, {
    status: 200,
    body: null,
    raw: media.data,
    contentType: media.mimeType,
    headers: { 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' },
  });
  return true;
}

async function handleCoreControl(
  sim: SimContext,
  router: GraphRouter,
  opts: ControlOptions,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  subPath: string,
  url: URL,
): Promise<boolean> {
  if (subPath === '/health' && method === 'GET') {
    sendJson(res, 200, { ok: true, mode: sim.config.mode, specVersion: sim.spec.latestVersion, objects: sim.spec.meta.objectCount, nowMs: sim.clock.nowMs() });
    return true;
  }
  if (subPath === '/config' && method === 'GET') {
    sendJson(res, 200, { mode: sim.config.mode, publicUrl: sim.config.publicUrl, iceServers: sim.config.iceServers, retention: sim.config.retention });
    return true;
  }
  if (subPath === '/secrets' && method === 'GET') {
    if (!opts.getSecrets) { sendControlError(res, 404, 'not_found', 'Secrets endpoint unavailable'); return true; }
    sendJson(res, 200, opts.getSecrets());
    return true;
  }
  if (subPath === '/secrets/renew' && method === 'POST') {
    if (!opts.renewSecrets) { sendControlError(res, 404, 'not_found', 'Secrets renew unavailable'); return true; }
    sendJson(res, 200, opts.renewSecrets());
    return true;
  }
  if (subPath === '/backup' && method === 'POST') {
    const params = await readJsonParams(req, Math.min(sim.config.maxBodyBytes, 16 * 1024));
    try {
      sendJson(res, 200, createBackup(sim, params.name));
    } catch (err) {
      sendControlError(res, 400, 'backup_failed', err instanceof Error ? err.message : String(err));
    }
    return true;
  }
  if (subPath === '/prune' && method === 'POST') {
    sendJson(res, 200, { ok: true, deleted: sim.store.prune(sim.config.retention, Date.now()) });
    return true;
  }
  if (subPath === '/logs/requests' && method === 'GET') {
    const limit = Number.parseInt(url.searchParams.get('limit') ?? '200', 10);
    sendJson(res, 200, { data: sim.store.listRequestLog(Number.isFinite(limit) ? limit : 200) });
    return true;
  }
  if (subPath.startsWith('/media/') && subPath.endsWith('/sign') && method === 'POST') {
    const mediaId = decodeURIComponent(subPath.slice('/media/'.length, -'/sign'.length));
    if (!mediaId || mediaId.includes('/')) { sendControlError(res, 400, 'invalid_media_id', 'Invalid media ID'); return true; }
    if (!sim.store.getMedia(mediaId)) { sendControlError(res, 404, 'not_found', `Media '${mediaId}' not found`); return true; }
    const params = await readJsonParams(req, Math.min(sim.config.maxBodyBytes, 16 * 1024));
    const ttl = typeof params.ttlSeconds === 'number' && Number.isFinite(params.ttlSeconds) ? params.ttlSeconds : 300;
    const signed = opts.access?.signMedia(mediaId, ttl, sim.lastAppOrigin);
    if (!signed) { sendControlError(res, 500, 'sign_unavailable', 'Media signing unavailable'); return true; }
    sendJson(res, 200, signed);
    return true;
  }
  if (subPath === '/reset' && method === 'POST') {
    const params = await readJsonParams(req, sim.config.maxBodyBytes);
    const mode = parseResetMode(params, url);
    const resolved = sim.resetWorld ? sim.resetWorld(mode) : (mode ?? 'full');
    sendJson(res, 200, { ok: true, mode: resolved, nowMs: sim.clock.nowMs() });
    return true;
  }
  if (subPath === '/world' && method === 'GET') {
    sendJson(res, 200, { apps: sim.store.listApps(), tokens: sim.store.listTokens(), objects: sim.store.listObjects(undefined, 500) });
    return true;
  }
  if (subPath === '/events' && method === 'GET') {
    const wantsStream = url.searchParams.get('stream') === '1' || (req.headers.accept ?? '').includes('text/event-stream');
    if (wantsStream) { sim.events.attachSse(res); return true; }
    const limit = Number.parseInt(url.searchParams.get('limit') ?? '100', 10);
    sendJson(res, 200, { data: sim.events.list(Number.isFinite(limit) ? limit : 100) });
    return true;
  }
  if (subPath === '/coverage' && method === 'GET') {
    sendJson(res, 200, buildCoverageSummary(sim, router));
    return true;
  }
  return handleDataControl(sim, req, res, method, subPath, url);
}

async function handleLimitsControl(
  sim: SimContext,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  subPath: string,
): Promise<boolean> {
  if (subPath === '/limits' && method === 'GET') {
    sendJson(res, 200, sim.usage.limits.snapshot());
    return true;
  }
  if (subPath === '/limits' && method === 'POST') {
    const params = await readJsonParams(req, sim.config.maxBodyBytes);
    const enabled = typeof params.enabled === 'boolean' ? params.enabled : undefined;
    const rules = params.rules && typeof params.rules === 'object' && !Array.isArray(params.rules)
      ? (params.rules as Record<string, { enabled?: boolean; limit?: number; windowMs?: number }>)
      : undefined;
    sendJson(res, 200, sim.usage.limits.update({ enabled, rules }));
    return true;
  }
  if (subPath === '/limits/exhaust' && method === 'POST') {
    const params = await readJsonParams(req, sim.config.maxBodyBytes);
    const ruleKey = typeof params.ruleKey === 'string' ? params.ruleKey.trim() : '';
    const bucketKey = typeof params.bucketKey === 'string' && params.bucketKey.trim() ? params.bucketKey.trim() : undefined;
    const counter = sim.usage.limits.exhaust(ruleKey, bucketKey);
    if (!counter) { sendControlError(res, 404, 'not_found', `Unknown limit rule '${ruleKey}'`); return true; }
    sendJson(res, 200, { ok: true, counter, snapshot: sim.usage.limits.snapshot() });
    return true;
  }
  if (subPath === '/limits/reset' && method === 'POST') {
    const params = await readJsonParams(req, sim.config.maxBodyBytes);
    const bucketKey = typeof params.bucketKey === 'string' && params.bucketKey.trim() ? params.bucketKey.trim() : undefined;
    const ruleKey = typeof params.ruleKey === 'string' && params.ruleKey.trim() ? params.ruleKey.trim() : undefined;
    if (params.all === true) sim.usage.limits.resetAll();
    else sim.usage.limits.reset(bucketKey, ruleKey);
    sendJson(res, 200, { ok: true, snapshot: sim.usage.limits.snapshot() });
    return true;
  }
  return false;
}

async function handleDataControl(
  sim: SimContext,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  subPath: string,
  url: URL,
): Promise<boolean> {
  if (subPath === '/webhooks' && method === 'GET') {
    const limit = Number.parseInt(url.searchParams.get('limit') ?? '200', 10);
    sendJson(res, 200, { data: sim.store.listWebhookDeliveries(Number.isFinite(limit) ? limit : 200) });
    return true;
  }
  if (subPath === '/webhooks/skipped' && method === 'GET') {
    const limit = Number.parseInt(url.searchParams.get('limit') ?? '50', 10);
    sendJson(res, 200, { data: sim.webhooks.listSkipped(Number.isFinite(limit) ? limit : 50) });
    return true;
  }
  if (subPath === '/webhooks/diagnose' && method === 'GET') {
    const object = url.searchParams.get('object') ?? '';
    const objectId = url.searchParams.get('objectId') ?? '';
    const field = url.searchParams.get('field') ?? 'messages';
    const appId = url.searchParams.get('appId') ?? undefined;
    sendJson(res, 200, { issue: sim.webhooks.diagnose({ object, objectId, field, appId }) });
    return true;
  }
  if (subPath === '/webhooks/replay' && method === 'POST') {
    const params = await readJsonParams(req, sim.config.maxBodyBytes);
    const id = typeof params.id === 'string' ? params.id : '';
    const result = await sim.webhooks.replay(id);
    if (!result) { sendJson(res, 404, { error: { message: `Webhook delivery '${id}' not found` } }); return true; }
    sendJson(res, 200, { delivery: result });
    return true;
  }
  if (subPath === '/webhooks/dispatch' && method === 'POST') {
    const params = await readJsonParams(req, sim.config.maxBodyBytes);
    const object = typeof params.object === 'string' ? params.object : '';
    const objectId = typeof params.objectId === 'string' ? params.objectId : '';
    const field = typeof params.field === 'string' ? params.field : '';
    const payload = params.payload && typeof params.payload === 'object' && !Array.isArray(params.payload)
      ? (params.payload as Record<string, unknown>) : {};
    const appId = typeof params.appId === 'string' ? params.appId : undefined;
    sendJson(res, 200, { deliveries: await sim.webhooks.dispatch({ object, objectId, field, payload, appId }) });
    return true;
  }
  if (subPath === '/faults' && method === 'GET') { sendJson(res, 200, sim.faults.getState()); return true; }
  if (subPath === '/faults' && method === 'POST') {
    sendJson(res, 200, sim.faults.setState((await readJsonParams(req, sim.config.maxBodyBytes)) as Partial<FaultState>));
    return true;
  }
  if (await handleLimitsControl(sim, req, res, method, subPath)) return true;
  if (subPath === '/clock' && method === 'GET') { sendJson(res, 200, { nowMs: sim.clock.nowMs(), iso: sim.clock.nowIso() }); return true; }
  if (subPath === '/clock' && method === 'POST') {
    const prevNowMs = sim.clock.nowMs();
    const params = await readJsonParams(req, sim.config.maxBodyBytes);
    if (typeof params.setNowMs === 'number') sim.clock.setNowMs(params.setNowMs);
    if (typeof params.advanceMs === 'number') sim.clock.advanceMs(params.advanceMs);
    const nextNowMs = sim.clock.nowMs();
    if (nextNowMs < prevNowMs) {
      sim.usage.limits.pruneFuture();
      sim.webhooks.clampFutureRetries(nextNowMs);
      sim.store.clampFutureTokens(Math.floor(nextNowMs / 1000));
    }
    const retried = await sim.webhooks.processDueRetries();
    sendJson(res, 200, { nowMs: nextNowMs, iso: sim.clock.nowIso(), webhooksRetried: retried });
    return true;
  }
  if (subPath === '/objects' && method === 'GET') {
    const type = url.searchParams.get('type') ?? undefined;
    const limit = Number.parseInt(url.searchParams.get('limit') ?? '200', 10);
    sendJson(res, 200, { data: sim.store.listObjects(type, Number.isFinite(limit) ? limit : 200) });
    return true;
  }
  if (subPath === '/objects' && method === 'POST') {
    const params = await readJsonParams(req, sim.config.maxBodyBytes);
    const type = typeof params.type === 'string' ? params.type : '';
    if (!type) { sendJson(res, 400, { error: { message: 'Missing required field: type' } }); return true; }
    const id = typeof params.id === 'string' && params.id.length > 0 ? params.id : sim.ids.nextId();
    const fields = params.fields && typeof params.fields === 'object' && !Array.isArray(params.fields)
      ? (params.fields as Record<string, unknown>) : {};
    const now = sim.clock.nowMs();
    const obj: GraphObject = { id, type, fields: { ...fields, id }, created: now, updated: now, deleted: false };
    sim.store.putObject(obj);
    if (typeof params.fromId === 'string' && typeof params.edge === 'string') sim.store.connect(params.fromId, params.edge, id);
    sim.events.emit('object.created', { id, type, source: 'control' });
    sendJson(res, 201, obj);
    return true;
  }
  return false;
}

async function handleModuleControl(
  sim: SimContext,
  modules: readonly SimModule[],
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  subPath: string,
  url: URL,
): Promise<boolean> {
  const segments = subPath.split('/').filter(Boolean);
  const modName = segments[0];
  const rest = segments.slice(1);
  const lowerHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === 'string') lowerHeaders[k.toLowerCase()] = v;
    else if (Array.isArray(v)) lowerHeaders[k.toLowerCase()] = v.join(', ');
  }
  const xff = typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'] : undefined;
  const remoteAddress = resolveClientAddress(req.socket.remoteAddress ?? '', xff, sim.config.trustedProxies);
  for (const mod of modules) {
    if (mod.name !== modName || !mod.control) continue;
    for (const route of mod.control) {
      if (route.method !== '*' && route.method !== method) continue;
      const matched = matchPattern(route.pattern, rest);
      if (!matched) continue;
      const bodyParams = await readJsonParams(req, sim.config.maxBodyBytes);
      const out: OutgoingResponse = await route.handler(
        {
          ...sim,
          req: {
            method, rawMethod: method, host: lowerHeaders.host ?? '127.0.0.1', path: pathname, version: sim.spec.latestVersion,
            explicitVersion: false, segments: rest, query: url.searchParams, headers: lowerHeaders, params: bodyParams,
            files: [], rawBody: Buffer.alloc(0), remoteAddress, isHttps: false,
          },
          token: null, app: null, traceId: sim.ids.nextTraceId(), responseHeaders: {},
        },
        matched,
      );
      res.statusCode = out.status;
      sendOutgoingResponse(res, out);
      return true;
    }
  }
  return false;
}

export function createControlHandler(
  sim: SimContext,
  router: GraphRouter,
  modules: readonly SimModule[],
  opts: ControlOptions = {},
): (req: IncomingMessage, res: ServerResponse, pathname: string, isHttps?: boolean) => Promise<boolean> {
  return async (req: IncomingMessage, res: ServerResponse, pathname: string, isHttps = false): Promise<boolean> => {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? pathname, 'http://127.0.0.1');
    const subPath = pathname.slice('/_sim'.length) || '/';
    if (await handleAuthControl(sim, opts, req, res, method, subPath, isHttps)) {
      return true;
    }
    const auth: AuthResult = opts.access ? opts.access.authenticate(req) : { authenticated: true, authType: 'none' };
    if (handleMediaControl(sim, opts, auth, res, method, subPath, url)) {
      return true;
    }
    if (sim.config.mode === 'server') {
      if (!auth.authenticated) {
        sendControlError(res, 401, 'unauthorized', 'Authentication required');
        return true;
      }
      const isEventStream = subPath === '/events' && (url.searchParams.get('stream') === '1' || (req.headers.accept ?? '').includes('text/event-stream'));
      if (auth.authType === 'session' && (WRITE_METHODS.has(method) || isEventStream)) {
        if (!isSameOriginRequest(req, sim.config.publicUrl)) {
          sendControlError(res, 403, 'forbidden_origin', 'Cross-origin request blocked');
          return true;
        }
      }
    }
    if (await handleChatsControl(sim, modules, req, res, method, subPath, url)) return true;
    if (handleActivityControl(sim, req, res, method, subPath, url)) return true;
    if (await handleConnectControl(sim, req, res, method, subPath, url)) return true;
    if (await handleCoreControl(sim, router, opts, req, res, method, subPath, url)) { return true; }
    if (await handleModuleControl(sim, modules, req, res, method, pathname, subPath, url)) {
      return true;
    }
    sendJson(res, 404, { error: { message: `Unknown control endpoint: ${pathname}` } });
    return true;
  };
}
