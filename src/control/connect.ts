// One-click connect API: GET /_sim/connect, POST /_sim/connect/:channel, POST /_sim/connect/:channel/check, DELETE /_sim/connect/:channel.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseBodyParams, readBodyWithLimit, sendOutgoingResponse } from '../core/http.ts';
import { outboundRequest, validateOutboundTarget } from '../core/outbound.ts';
import type { AppRecord, GraphObject, Params, SimContext, TokenRecord } from '../core/types.ts';
import { VALID_SUBSCRIPTION_FIELDS } from '../modules/login/subscriptions.ts';

type ChannelName = 'whatsapp' | 'messenger' | 'instagram';
const CHANNELS: readonly ChannelName[] = ['whatsapp', 'messenger', 'instagram'];

const CHANNEL_META: Record<ChannelName, {
  object: string;
  nodeType: string;
  tokenType: TokenRecord['type'];
  scopes: string[];
}> = {
  whatsapp: {
    object: 'whatsapp_business_account',
    nodeType: 'WhatsAppBusinessPhoneNumber',
    tokenType: 'system_user',
    scopes: ['whatsapp_business_management', 'whatsapp_business_messaging', 'whatsapp_business_manage_events', 'business_management'],
  },
  messenger: {
    object: 'page',
    nodeType: 'Page',
    tokenType: 'page',
    scopes: ['pages_show_list', 'pages_messaging', 'pages_manage_metadata', 'pages_read_engagement', 'pages_manage_ads', 'page_events', 'leads_retrieval'],
  },
  instagram: {
    object: 'instagram',
    nodeType: 'IGUser',
    tokenType: 'instagram_user',
    scopes: ['instagram_basic', 'instagram_manage_messages', 'instagram_manage_comments', 'instagram_content_publish', 'pages_show_list', 'pages_manage_metadata'],
  },
};

interface ConnectErrorBody {
  code: 'invalid_url' | 'host_not_allowed' | 'unreachable' | 'timeout' | 'tls' | 'wrong_verify_token' | 'http_error' | 'invalid_channel' | 'missing_account' | 'invalid_params';
  message: string;
  http_status?: number;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  sendOutgoingResponse(res, { status, body });
}

function sendErr(res: ServerResponse, status: number, error: ConnectErrorBody): void {
  sendJson(res, status, { error });
}

async function readParams(req: IncomingMessage, maxBytes: number): Promise<Params> {
  const raw = await readBodyWithLimit(req, Math.min(maxBytes, 64 * 1024));
  if (raw.length === 0) return {};
  return parseBodyParams(raw, req.headers['content-type'] ?? 'application/json').params;
}

function findWabaForPhone(sim: SimContext, phoneId: string): GraphObject | null {
  for (const waba of sim.store.listObjects('WhatsAppBusinessAccount', 100)) {
    if (sim.store.listConnected(waba.id, 'phone_numbers').some((p) => p.id === phoneId)) return waba;
  }
  return sim.store.listObjects('WhatsAppBusinessAccount', 1)[0] ?? null;
}

function accountDisplayName(ch: ChannelName, obj: GraphObject): string {
  if (ch === 'whatsapp') return String(obj.fields.verified_name ?? obj.fields.display_phone_number ?? obj.id);
  return String(obj.fields.name ?? obj.fields.username ?? obj.id);
}

function subscriptionTargetId(sim: SimContext, ch: ChannelName, account: GraphObject): string {
  if (ch === 'whatsapp') return findWabaForPhone(sim, account.id)?.id ?? account.id;
  return account.id;
}

function pickAccount(sim: SimContext, app: AppRecord, ch: ChannelName, requestedId?: string): GraphObject | null {
  const meta = CHANNEL_META[ch];
  const accounts = sim.store.listObjects(meta.nodeType, 100);
  if (accounts.length === 0) return null;
  if (requestedId) {
    const exact = accounts.find((a) => a.id === requestedId);
    if (exact) return exact;
  }
  const appSub = sim.store.getSubscriptions(app.id, meta.object)[0];
  if (appSub?.active) {
    const connected = accounts.find((a) => {
      const targetId = subscriptionTargetId(sim, ch, a);
      return sim.store.getSubscribedApps(targetId).some((s) => s.appId === app.id);
    });
    if (connected) return connected;
  }
  return accounts[0] ?? null;
}

function getOrMintConnectToken(sim: SimContext, app: AppRecord, ch: ChannelName, account: GraphObject, subTargetId: string): string {
  const nowSec = sim.clock.nowSeconds();
  const existing = sim.store.listTokens().find((t) =>
    t.appId === app.id
    && t.isValid
    && (t.expiresAt === null || t.expiresAt > nowSec)
    && t.metadata?.connect_channel === ch
    && t.metadata?.connect_account === account.id,
  );
  if (existing) return existing.token;

  const meta = CHANNEL_META[ch];
  const userId = sim.store.listObjects('User', 1)[0]?.id;
  const tokenStr = `sim-connect-${ch}-${randomBytes(16).toString('hex')}`;
  const scopeTarget = ch === 'whatsapp' ? subTargetId : account.id;
  const record: TokenRecord = {
    token: tokenStr,
    appId: app.id,
    type: meta.tokenType,
    ...(ch === 'instagram' ? { userId: account.id } : userId ? { userId } : {}),
    ...(ch === 'messenger' ? { pageId: account.id } : {}),
    scopes: [...meta.scopes],
    granularScopes: meta.scopes.map((scope) => ({ scope, target_ids: [scopeTarget] })),
    metadata: { connect_channel: ch, connect_account: account.id },
    expiresAt: null,
    isValid: true,
    issuedAt: nowSec,
  };
  sim.store.putToken(record);
  return tokenStr;
}

function lastDeliveryFor(sim: SimContext, object: string, objectId: string): { at: number; http_status: number | null } | null {
  for (const d of sim.store.listWebhookDeliveries(500)) {
    if (d.object === object && d.objectId === objectId) {
      return { at: d.updatedAt || d.createdAt, http_status: d.httpStatus };
    }
  }
  return null;
}

function buildChannelView(sim: SimContext, app: AppRecord, ch: ChannelName, requestedId?: string) {
  const meta = CHANNEL_META[ch];
  const account = pickAccount(sim, app, ch, requestedId);
  if (!account) {
    return {
      channel: ch,
      account: null,
      connected: false,
      last_delivery: null,
      values: [],
      callback_url: null,
      verify_token: null,
    };
  }
  const subTargetId = subscriptionTargetId(sim, ch, account);
  const appSub = sim.store.getSubscriptions(app.id, meta.object)[0];
  const objSub = sim.store.getSubscribedApps(subTargetId).find((s) => s.appId === app.id);
  const connected = Boolean(appSub?.active && appSub.callbackUrl && objSub);
  const token = getOrMintConnectToken(sim, app, ch, account, subTargetId);

  const values = ch === 'whatsapp'
    ? [
        { key: 'phone_number_id', value: account.id, secret: false },
        { key: 'waba_id', value: subTargetId, secret: false },
        { key: 'access_token', value: token, secret: true },
        { key: 'app_secret', value: app.secret, secret: true },
        { key: 'app_id', value: app.id, secret: false },
      ]
    : ch === 'messenger'
      ? [
          { key: 'page_id', value: account.id, secret: false },
          { key: 'page_access_token', value: token, secret: true },
          { key: 'app_secret', value: app.secret, secret: true },
          { key: 'app_id', value: app.id, secret: false },
        ]
      : [
          { key: 'ig_account_id', value: account.id, secret: false },
          { key: 'access_token', value: token, secret: true },
          { key: 'app_secret', value: app.secret, secret: true },
          { key: 'app_id', value: app.id, secret: false },
        ];

  return {
    channel: ch,
    account: { id: account.id, name: accountDisplayName(ch, account) },
    connected,
    last_delivery: lastDeliveryFor(sim, meta.object, subTargetId),
    values,
    callback_url: objSub?.overrideCallbackUri ?? appSub?.callbackUrl ?? null,
    verify_token: objSub?.verifyToken ?? appSub?.verifyToken ?? null,
  };
}

function classifyOutboundError(msg: string): ConnectErrorBody['code'] {
  const lower = msg.toLowerCase();
  if (lower.includes('invalid outbound url') || lower.includes('unsupported outbound protocol') || lower.includes('embedded credentials') || lower.includes('missing hostname')) {
    return 'invalid_url';
  }
  if (lower.includes('outbound http is blocked') || lower.includes('blocked address')) {
    return 'host_not_allowed';
  }
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return 'timeout';
  }
  if (lower.includes('cert') || lower.includes('tls') || lower.includes('ssl') || lower.includes('self signed') || lower.includes('self-signed') || lower.includes('unable to verify') || lower.includes('depth_zero') || lower.includes('unable_to_get_issuer')) {
    return 'tls';
  }
  return 'unreachable';
}

function loadCaCerts(sim: SimContext): Buffer[] {
  const out: Buffer[] = [];
  for (const p of sim.config.trustPaths) {
    try { out.push(readFileSync(p)); } catch { /* ignore missing */ }
  }
  return out;
}

function parseChannel(raw: string): ChannelName | null {
  const v = raw.trim().toLowerCase();
  return CHANNELS.includes(v as ChannelName) ? (v as ChannelName) : null;
}

async function handleConnectPost(sim: SimContext, app: AppRecord, ch: ChannelName, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const params = await readParams(req, sim.config.maxBodyBytes);
  const callbackUrl = typeof params.callback_url === 'string' ? params.callback_url.trim() : '';
  const verifyToken = typeof params.verify_token === 'string' ? params.verify_token : '';
  const requestedAccount = typeof params.account === 'string' && params.account.trim() ? params.account.trim() : undefined;
  if (!callbackUrl) {
    sendErr(res, 400, { code: 'invalid_url', message: 'callback_url is required' });
    return;
  }
  const account = pickAccount(sim, app, ch, requestedAccount);
  if (!account) {
    sendErr(res, 400, { code: 'missing_account', message: `No account available for channel '${ch}'` });
    return;
  }
  let target: URL;
  try {
    target = (await validateOutboundTarget(callbackUrl, sim.config.mode, sim.config.outboundHosts)).parsed;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    sendErr(res, 400, { code: classifyOutboundError(msg), message: msg });
    return;
  }

  const challenge = sim.config.mode === 'server' ? randomBytes(16).toString('hex') : sim.ids.nextId();
  target.searchParams.set('hub.mode', 'subscribe');
  target.searchParams.set('hub.challenge', challenge);
  target.searchParams.set('hub.verify_token', verifyToken);

  const started = performance.now();
  const result = await outboundRequest({
    mode: sim.config.mode,
    allowHosts: sim.config.outboundHosts,
    method: 'GET',
    url: target.toString(),
    headers: { Accept: 'text/plain' },
    timeoutMs: sim.config.webhookTimeoutMs,
    maxBytes: sim.config.outboundMaxBytes,
    maxRedirects: 0,
    ca: loadCaCerts(sim),
  });
  const durationMs = Math.max(0, Math.round(performance.now() - started));

  if (result.error !== null || result.status === null) {
    const msg = result.error ?? 'Connection failed';
    sendErr(res, 400, { code: classifyOutboundError(msg), message: msg });
    return;
  }
  if (result.status === 403) {
    sendErr(res, 400, { code: 'wrong_verify_token', message: 'Callback rejected verify token (HTTP 403)', http_status: 403 });
    return;
  }
  if (result.status !== 200) {
    sendErr(res, 400, { code: 'http_error', message: `Callback returned HTTP ${result.status}`, http_status: result.status });
    return;
  }
  if (result.body.toString('utf8').trim() !== challenge) {
    sendErr(res, 400, { code: 'wrong_verify_token', message: 'Callback did not echo hub.challenge', http_status: 200 });
    return;
  }

  const meta = CHANNEL_META[ch];
  const allFields = [...(VALID_SUBSCRIPTION_FIELDS[meta.object] ?? ['messages'])];
  const subTargetId = subscriptionTargetId(sim, ch, account);
  const now = sim.clock.nowMs();
  sim.store.putSubscription({
    appId: app.id,
    object: meta.object,
    callbackUrl,
    verifyToken,
    fields: allFields,
    active: true,
    updatedAt: now,
  });
  sim.store.putSubscribedApp({
    objectId: subTargetId,
    appId: app.id,
    subscribedFields: allFields,
    updatedAt: now,
  });
  sim.events.emit('connect.changed', { channel: ch, account: account.id, connected: true });
  sendJson(res, 200, { connected: true, duration_ms: durationMs });
}

async function handleConnectCheck(sim: SimContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const params = await readParams(req, sim.config.maxBodyBytes);
  const callbackUrl = typeof params.callback_url === 'string' ? params.callback_url.trim() : '';
  if (!callbackUrl) {
    sendErr(res, 400, { code: 'invalid_url', message: 'callback_url is required' });
    return;
  }
  try {
    await validateOutboundTarget(callbackUrl, sim.config.mode, sim.config.outboundHosts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code = classifyOutboundError(msg);
    if (code === 'invalid_url' || code === 'host_not_allowed') {
      sendErr(res, 400, { code, message: msg });
      return;
    }
    sendJson(res, 200, { reachable: false, http_status: null, duration_ms: 0 });
    return;
  }
  const started = performance.now();
  const result = await outboundRequest({
    mode: sim.config.mode,
    allowHosts: sim.config.outboundHosts,
    method: 'GET',
    url: callbackUrl,
    timeoutMs: sim.config.webhookTimeoutMs,
    maxBytes: sim.config.outboundMaxBytes,
    maxRedirects: 0,
    ca: loadCaCerts(sim),
  });
  const durationMs = Math.max(0, Math.round(performance.now() - started));
  if (result.error !== null || result.status === null) {
    sendJson(res, 200, { reachable: false, http_status: null, duration_ms: durationMs });
    return;
  }
  sendJson(res, 200, { reachable: true, http_status: result.status, duration_ms: durationMs });
}

export async function handleConnectControl(
  sim: SimContext,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  subPath: string,
  url: URL,
): Promise<boolean> {
  if (subPath !== '/connect' && !subPath.startsWith('/connect/')) return false;
  const app = sim.store.listApps()[0];
  if (!app) {
    sendErr(res, 400, { code: 'missing_account', message: 'No application configured' });
    return true;
  }
  if (subPath === '/connect' && method === 'GET') {
    const requestedAccount = url.searchParams.get('account')?.trim() || undefined;
    const useHttps = sim.config.mode === 'server' || (sim.config.enableHttps && sim.config.httpsPort > 0);
    const graphUrl = useHttps ? sim.config.publicUrl : sim.config.httpPublicUrl;
    const graphHttpUrl = sim.config.httpPort > 0 && sim.config.httpPublicUrl !== graphUrl
      ? sim.config.httpPublicUrl
      : null;
    const caBase = sim.config.httpPort > 0 ? sim.config.httpPublicUrl : graphUrl;
    const caUrl = sim.config.enableHttps && sim.config.httpsPort > 0 ? `${caBase}/ca.pem` : null;
    sendJson(res, 200, {
      graph_url: graphUrl,
      graph_http_url: graphHttpUrl,
      ca_url: caUrl,
      channels: CHANNELS.map((ch) => buildChannelView(sim, app, ch, requestedAccount)),
    });
    return true;
  }
  const parts = subPath.slice('/connect/'.length).split('/').filter(Boolean);
  const ch = parseChannel(parts[0] ?? '');
  if (!ch) {
    sendErr(res, 400, { code: 'invalid_channel', message: `Unsupported channel '${parts[0] ?? ''}'` });
    return true;
  }
  if (parts.length === 2 && parts[1] === 'check' && method === 'POST') {
    await handleConnectCheck(sim, req, res);
    return true;
  }
  if (parts.length === 1 && method === 'POST') {
    await handleConnectPost(sim, app, ch, req, res);
    return true;
  }
  if (parts.length === 1 && method === 'DELETE') {
    const meta = CHANNEL_META[ch];
    const requestedAccount = url.searchParams.get('account')?.trim() || undefined;
    const account = pickAccount(sim, app, ch, requestedAccount);
    if (account) sim.store.deleteSubscribedApp(subscriptionTargetId(sim, ch, account), app.id);
    sim.store.deleteSubscription(app.id, meta.object);
    sim.events.emit('connect.changed', { channel: ch, account: account?.id ?? null, connected: false });
    sendJson(res, 200, { connected: false });
    return true;
  }
  return false;
}
