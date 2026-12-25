// Control API mounted under /_sim/* (restricted to loopback unless META_SIM_CONTROL_FROM permits more).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseBodyParams, readBodyWithLimit, sendOutgoingResponse } from '../core/http.ts';
import type { FaultState } from '../core/faults.ts';
import type { GraphRouter } from '../core/router.ts';
import { isEdgeSimulated, matchPattern } from '../core/router.ts';
import type { GraphObject, OutgoingResponse, Params, SimContext, SimModule } from '../core/types.ts';

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  sendOutgoingResponse(res, { status, body });
}

function sendControlError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message } });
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

function handleBuiltInControl(
  sim: SimContext,
  router: GraphRouter,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  subPath: string,
  url: URL,
): Promise<boolean> {
  return handleCoreControl(sim, router, req, res, method, subPath, url);
}

async function handleCoreControl(
  sim: SimContext,
  router: GraphRouter,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  subPath: string,
  url: URL,
): Promise<boolean> {
  if (subPath === '/health' && method === 'GET') {
    sendJson(res, 200, { ok: true, specVersion: sim.spec.latestVersion, objects: sim.spec.meta.objectCount, nowMs: sim.clock.nowMs() });
    return true;
  }
  if (subPath === '/reset' && method === 'POST') {
    sim.resetWorld?.();
    sendJson(res, 200, { ok: true, nowMs: sim.clock.nowMs() });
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
  if (subPath.startsWith('/media/') && method === 'GET') {
    const mediaId = decodeURIComponent(subPath.slice('/media/'.length));
    if (!mediaId || mediaId.includes('/')) {
      sendControlError(res, 400, 'invalid_media_id', 'Invalid media ID');
      return true;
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
      headers: { 'Cache-Control': 'private, max-age=3600' },
    });
    return true;
  }
  return handleDataControl(sim, req, res, method, subPath, url);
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
  if (subPath === '/clock' && method === 'GET') { sendJson(res, 200, { nowMs: sim.clock.nowMs(), iso: sim.clock.nowIso() }); return true; }
  if (subPath === '/clock' && method === 'POST') {
    const params = await readJsonParams(req, sim.config.maxBodyBytes);
    if (typeof params.setNowMs === 'number') sim.clock.setNowMs(params.setNowMs);
    if (typeof params.advanceMs === 'number') sim.clock.advanceMs(params.advanceMs);
    sendJson(res, 200, { nowMs: sim.clock.nowMs(), iso: sim.clock.nowIso() });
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
            method, rawMethod: method, host: '127.0.0.1', path: pathname, version: sim.spec.latestVersion,
            explicitVersion: false, segments: rest, query: url.searchParams, headers: lowerHeaders, params: bodyParams,
            files: [], rawBody: Buffer.alloc(0), remoteAddress: req.socket.remoteAddress ?? '', isHttps: false,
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
): (req: IncomingMessage, res: ServerResponse, pathname: string) => Promise<boolean> {
  return async (req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> => {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? pathname, 'http://127.0.0.1');
    const subPath = pathname.slice('/_sim'.length) || '/';
    if (await handleBuiltInControl(sim, router, req, res, method, subPath, url)) {
      return true;
    }
    if (await handleModuleControl(sim, modules, req, res, method, pathname, subPath, url)) {
      return true;
    }
    sendJson(res, 404, { error: { message: `Unknown control endpoint: ${pathname}` } });
    return true;
  };
}
