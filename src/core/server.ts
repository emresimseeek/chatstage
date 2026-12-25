// Server bootstrap: wires config, spec, SQLite store, access control, secrets, modules, control API and listeners.
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import { join } from 'node:path';
import { installActivityWebhookObserver, recordGraphCall } from '../control/activity.ts';
import { createControlHandler, type SecretsView } from '../control/index.ts';
import { tryServeUiFile } from '../control/static.ts';
import { renderDialogGatePage } from '../modules/oauth/gate.ts';
import { createSipService, registerSipService, type SipService } from '../modules/calling/sip/index.ts';
import { resolveSeedMode, SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';
import {
  AccessController,
  generateServerSecrets,
  isLoopbackHost,
  isSameOriginRequest,
  loadOrCreateServerSecrets,
  normalizeIp,
  resolveClientAddress,
  saveServerSecrets,
  type ServerSecrets,
} from './access.ts';
import { SystemClock, type Clock } from './clock.ts';
import { loadConfig } from './config.ts';
import { EventBus } from './events.ts';
import { FaultManager } from './faults.ts';
import {
  buildIncomingRequest,
  isAllowedControlAddress,
  logRequest,
  sendOutgoingResponse,
} from './http.ts';
import { SequentialIdSource, type IdSource } from './ids.ts';
import { MODULES } from './modules.ts';
import { GraphRouter } from './router.ts';
import { SpecRegistry } from './spec.ts';
import { SimStore } from './store.ts';
import { createLocalTls } from './tls.ts';
import type { SimConfig, SimContext, SimModule } from './types.ts';
import { captureRequestOrigin } from './url.ts';
import { UsageTracker } from './usage.ts';
import { WebhookDispatcher, type WebhookTransport } from './webhooks.ts';
import { attachUpgradeHandlers, type WsUpgradeHandler } from './websocket.ts';

export interface SimServerOptions {
  config?: Partial<SimConfig>;
  clock?: Clock;
  ids?: IdSource;
  modules?: readonly SimModule[];
  dbPath?: string;
  specDir?: string;
  skipTls?: boolean;
  webhookTransport?: WebhookTransport;
  /** Optional WebSocket upgrade handlers (e.g. SIP SDES media bridge at /_sim/calling/sip/media/:callId). */
  upgradeHandlers?: WsUpgradeHandler[];
}

export interface SimServerInstance {
  config: SimConfig;
  context: SimContext;
  router: GraphRouter;
  access: AccessController;
  httpPort: number;
  httpsPort: number;
  caPem: string | null;
  httpServer: HttpServer;
  httpsServer: HttpsServer | null;
  close(): Promise<void>;
}

const META_INITIALIZED_KEY = 'server_initialized';
const PRUNE_INTERVAL_MS = 60_000;
const PUBLIC_SCRIPT_ALLOWLIST = new Set(['/oauth-gate.js', '/sdk.js', '/en_US/sdk.js']);

function listenOn(server: HttpServer | HttpsServer, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      resolve(addr && typeof addr === 'object' ? addr.port : port);
    });
  });
}

function closeServer(server: HttpServer | HttpsServer, timeoutMs = 8000): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      server.closeAllConnections?.();
      finish();
    }, timeoutMs);
    timer.unref?.();
    server.closeIdleConnections?.();
    server.close(() => finish());
  });
}

function extractRequestHost(req: IncomingMessage): string {
  const raw = typeof req.headers.host === 'string' ? req.headers.host : '';
  return (raw.split(':')[0] ?? '').trim().toLowerCase();
}

function stripVersionPrefix(pathname: string): string {
  return pathname.replace(/^\/v\d+\.\d+(?=\/|$)/, '') || '/';
}

function isLoopbackPortForward(req: IncomingMessage): boolean {
  const peer = normalizeIp(req.socket.remoteAddress ?? '');
  if (peer !== '127.0.0.1' && peer !== '::1') return false;
  if (req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'] || req.headers['x-forwarded-proto']) {
    return false;
  }
  const host = typeof req.headers.host === 'string' ? req.headers.host : undefined;
  return isLoopbackHost(host);
}

function isScreenAllowedOnHost(req: IncomingMessage, reqHost: string, config: SimConfig): boolean {
  if (!config.publicGraphOnly && config.screenHosts.length === 0) return true;
  if (config.screenHosts.length > 0 && config.screenHosts.includes(reqHost)) return true;
  return isLoopbackPortForward(req);
}

function isPublicControlAllowed(method: string, pathname: string): boolean {
  if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/_sim/media/') && !pathname.endsWith('/sign')) {
    return true;
  }
  return method === 'POST' && pathname === '/_sim/auth/login';
}

function isGraphRootRequest(req: IncomingMessage, method: string, query: URLSearchParams): boolean {
  if (method !== 'GET' && method !== 'HEAD') return true;
  if (query.has('ids') || query.has('batch') || query.has('access_token')) return true;
  return typeof req.headers.authorization === 'string' && req.headers.authorization.length > 0;
}

function replaceSeedSecretToken(
  store: SimStore,
  oldTokens: readonly string[],
  newToken: string,
  fallbackMeta: { type: 'user' | 'page' | 'system_user'; userId: string; pageId?: string; scopes: string[]; expiresAt: number | null },
  nowSec: number,
): void {
  const template = oldTokens.map((t) => store.getToken(t)).find((t) => t !== null) ?? null;
  for (const old of oldTokens) {
    if (old && old !== newToken) store.deleteToken(old);
  }
  if (store.getToken(newToken) && !template) return;
  store.putToken({
    token: newToken,
    appId: template?.appId ?? SEED_IDS.appId,
    type: template?.type ?? fallbackMeta.type,
    userId: template?.userId ?? fallbackMeta.userId,
    ...(template?.pageId || fallbackMeta.pageId ? { pageId: template?.pageId ?? fallbackMeta.pageId } : {}),
    scopes: template?.scopes ?? fallbackMeta.scopes,
    ...(template?.granularScopes ? { granularScopes: template.granularScopes } : {}),
    expiresAt: template ? template.expiresAt : fallbackMeta.expiresAt,
    isValid: true,
    issuedAt: nowSec,
  });
}

function applyServerSecrets(store: SimStore, clock: Clock, next: ServerSecrets, previous?: ServerSecrets): void {
  const nowSec = clock.nowSeconds();
  const app = store.getApp(SEED_IDS.appId);
  if (app) store.putApp({ ...app, secret: next.appSecret });
  const defaultScopes = [
    'public_profile', 'pages_show_list', 'pages_messaging', 'pages_manage_metadata',
    'instagram_basic', 'instagram_manage_messages', 'whatsapp_business_management',
    'whatsapp_business_messaging', 'business_management', 'ads_management', 'ads_read',
  ];
  replaceSeedSecretToken(store, [SEED_SECRETS.userToken, previous?.userToken ?? ''], next.userToken, { type: 'user', userId: SEED_IDS.userId, scopes: defaultScopes, expiresAt: nowSec + 30 * 24 * 60 * 60 }, nowSec);
  replaceSeedSecretToken(store, [SEED_SECRETS.pageToken, previous?.pageToken ?? ''], next.pageToken, { type: 'page', userId: SEED_IDS.userId, pageId: SEED_IDS.pageId, scopes: ['pages_show_list', 'pages_messaging', 'pages_manage_metadata', 'instagram_basic', 'instagram_manage_messages'], expiresAt: null }, nowSec);
  replaceSeedSecretToken(store, [SEED_SECRETS.systemToken, previous?.systemToken ?? ''], next.systemToken, { type: 'system_user', userId: SEED_IDS.userId, scopes: defaultScopes, expiresAt: null }, nowSec);

  const page = store.getObject(SEED_IDS.pageId);
  if (page) {
    store.putObject({ ...page, fields: { ...page.fields, access_token: next.pageToken }, updated: clock.nowMs() });
  }
}

function secretsView(config: SimConfig, store: SimStore): SecretsView {
  if (config.mode === 'server') {
    const s = loadOrCreateServerSecrets(store, Date.now());
    return {
      mode: 'server',
      appId: SEED_IDS.appId,
      appSecret: s.appSecret,
      tokens: { user: s.userToken, page: s.pageToken, system: s.systemToken },
      rotatedAt: s.rotatedAt,
    };
  }
  const app = store.getApp(SEED_IDS.appId);
  return {
    mode: 'local',
    appId: SEED_IDS.appId,
    appSecret: app?.secret ?? SEED_SECRETS.appSecret,
    tokens: { user: SEED_SECRETS.userToken, page: SEED_SECRETS.pageToken, system: SEED_SECRETS.systemToken },
    rotatedAt: null,
  };
}

function guardOAuthDialog(
  config: SimConfig,
  access: AccessController,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
): number | null {
  if (config.mode !== 'server') return null;
  const stripped = stripVersionPrefix(pathname);
  if (stripped === '/dialog/oauth' && (method === 'GET' || method === 'HEAD')) {
    const auth = access.authenticate(req);
    if (!auth.authenticated) {
      const gate = renderDialogGatePage(req.url ?? '/dialog/oauth', 401);
      sendOutgoingResponse(res, gate);
      return gate.status;
    }
    return null;
  }
  if ((stripped === '/oauth/dialog/submit' || stripped === '/oauth/dialog/cancel') && method === 'POST') {
    const auth = access.authenticate(req);
    if (!auth.authenticated) {
      sendOutgoingResponse(res, { status: 401, body: { error: { code: 'unauthorized', message: 'Authentication required' } } });
      return 401;
    }
    if (auth.authType === 'session' && !isSameOriginRequest(req, config.publicUrl)) {
      sendOutgoingResponse(res, { status: 403, body: { error: { code: 'forbidden_origin', message: 'Cross-origin request blocked' } } });
      return 403;
    }
  }
  return null;
}

function sendCaPem(res: ServerResponse, method: string, caPem: string | null): number {
  if (!caPem) {
    sendOutgoingResponse(res, { status: 404, body: { error: { code: 'not_found', message: 'No local CA certificate is active' } } });
    return 404;
  }
  const buf = Buffer.from(caPem, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'application/x-pem-file; charset=utf-8',
    'Content-Length': String(buf.length),
    'Cache-Control': 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(method === 'HEAD' ? undefined : buf);
  return 200;
}

function makeRequestHandler(
  config: SimConfig,
  simContext: SimContext,
  store: SimStore,
  spec: SpecRegistry,
  router: GraphRouter,
  access: AccessController,
  controlHandler: ReturnType<typeof createControlHandler>,
  isShuttingDown: () => boolean,
  getCaPem: () => string | null,
): (req: IncomingMessage, res: ServerResponse, isHttps: boolean) => Promise<void> {
  return async (req: IncomingMessage, res: ServerResponse, isHttps: boolean): Promise<void> => {
    const start = performance.now();
    const rawUrl = req.url ?? '/';
    const parsedUrl = new URL(rawUrl, 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;
    const method = (req.method ?? 'GET').toUpperCase();
    const reqHost = extractRequestHost(req);
    let status = 500;
    try {
      if (pathname === '/healthz' && (method === 'GET' || method === 'HEAD')) {
        status = 200;
        sendOutgoingResponse(res, { status: 200, body: { ok: true } });
        return;
      }
      if (pathname === '/readyz' && (method === 'GET' || method === 'HEAD')) {
        const ready = !isShuttingDown() && store.ping();
        status = ready ? 200 : 503;
        sendOutgoingResponse(res, { status, body: ready ? { ok: true } : { ok: false, error: 'not_ready' } });
        return;
      }
      if (pathname === '/ca.pem' && (method === 'GET' || method === 'HEAD')) {
        status = sendCaPem(res, method, getCaPem());
        return;
      }
      const screenAllowed = config.mode !== 'server' || isScreenAllowedOnHost(req, reqHost, config);
      const allowLocalControl = config.mode === 'server' || isAllowedControlAddress(req.socket.remoteAddress ?? '', config.controlFrom);
      // Media addresses in webhooks are HTTPS, so the local HTTPS port answers for them, and for nothing else of the control API.
      const publicControl = isPublicControlAllowed(method, pathname);
      if ((!isHttps || config.mode === 'server' || (publicControl && method !== 'POST')) && pathname.startsWith('/_sim/')) {
        if (!allowLocalControl) {
          status = 403;
          sendOutgoingResponse(res, { status: 403, body: { error: { code: 'forbidden', message: 'Control API is restricted to loopback addresses' } } });
          return;
        }
        if (!screenAllowed && !publicControl) {
          status = 404;
          sendOutgoingResponse(res, { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } });
          return;
        }
        if (await controlHandler(req, res, pathname, isHttps)) {
          status = res.statusCode || 200;
          return;
        }
      }
      const uiCandidate = pathname === '/' || pathname === '/index.html' || pathname === '/ui' || pathname.startsWith('/ui/') || pathname.includes('.');
      if ((!isHttps || config.mode === 'server') && !/^\/v\d+\.\d+(\/|$)/.test(pathname) && uiCandidate && !PUBLIC_SCRIPT_ALLOWLIST.has(pathname)) {
        if (!screenAllowed) {
          if (!(pathname === '/' && isGraphRootRequest(req, method, parsedUrl.searchParams))) {
            status = 404;
            sendOutgoingResponse(res, { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } });
            return;
          }
        } else if (allowLocalControl && tryServeUiFile(method, pathname, res)) {
          status = res.statusCode || 200;
          return;
        }
      }
      const dialogGuardStatus = guardOAuthDialog(config, access, req, res, method, pathname);
      if (dialogGuardStatus !== null) {
        status = dialogGuardStatus;
        return;
      }
      const incoming = await buildIncomingRequest(req, isHttps, config.maxBodyBytes, spec.latestVersion);
      const xff = typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'] : undefined;
      incoming.remoteAddress = resolveClientAddress(req.socket.remoteAddress ?? '', xff, config.trustedProxies);
      captureRequestOrigin(simContext, incoming);
      const out = await router.handle(incoming);
      status = out.status;
      sendOutgoingResponse(res, out);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      console.error(`Unhandled error on ${method} ${pathname}: ${detail}`);
      status = 500;
      sendOutgoingResponse(res, { status: 500, body: { error: { message: 'An unknown error has occurred.', type: 'OAuthException', code: 1 } } });
    } finally {
      const durationMs = performance.now() - start;
      if (config.logRequests) logRequest(method, pathname, status, durationMs);
      if (config.mode === 'server' && pathname !== '/healthz' && pathname !== '/readyz') {
        try { store.appendRequestLog(method, pathname, status, durationMs, Date.now()); } catch { /* ignore during shutdown */ }
      }
    }
  };
}

function applyListeningPorts(config: SimConfig, httpPort: number, httpsPort: number): void {
  const publicHost = config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host;
  config.httpPort = httpPort;
  if (!config.explicitHttpPublicUrl && !(config.mode === 'server' && config.explicitPublicUrl)) {
    config.httpPublicUrl = `http://${publicHost}:${httpPort}`;
  }
  if (httpsPort > 0) {
    config.httpsPort = httpsPort;
    if (!config.explicitPublicUrl) {
      config.publicUrl = `https://${publicHost}:${httpsPort}`;
    }
  }
}

async function createHttpListeners(
  config: SimConfig,
  opts: SimServerOptions,
  handleRequest: (req: IncomingMessage, res: ServerResponse, isHttps: boolean) => Promise<void>,
  onCaPem: (pem: string | null) => void,
): Promise<{ httpServer: HttpServer; httpsServer: HttpsServer | null; httpPort: number; httpsPort: number; caPem: string | null }> {
  // WebSocket upgrade hook: delegates HTTP/HTTPS Upgrade requests to src/core/websocket.ts
  // (used by the SIP SDES media bridge at /_sim/calling/sip/media/:callId).
  const upgradeHandlers: WsUpgradeHandler[] = opts.upgradeHandlers ?? [];
  const httpServer = createHttpServer((req, res) => { void handleRequest(req, res, false); });
  attachUpgradeHandlers(httpServer, upgradeHandlers);
  const httpPort = await listenOn(httpServer, config.httpPort, config.host);

  let httpsServer: HttpsServer | null = null;
  let httpsPort = 0;
  let caPem: string | null = null;
  if (!opts.skipTls && config.enableHttps) {
    const tls = createLocalTls(config.tlsNames, config.caOutPath, Date.now(), config.dataDir);
    caPem = tls.caPem;
    onCaPem(caPem);
    httpsServer = createHttpsServer({ cert: tls.certPem, key: tls.keyPem }, (req, res) => {
      void handleRequest(req, res, true);
    });
    attachUpgradeHandlers(httpsServer, upgradeHandlers);
    httpsPort = await listenOn(httpsServer, config.httpsPort, config.host);
  }
  return { httpServer, httpsServer, httpPort, httpsPort, caPem };
}

export async function createSimServer(opts: SimServerOptions = {}): Promise<SimServerInstance> {
  const baseConfig = loadConfig();
  const config: SimConfig = { ...baseConfig, ...(opts.config ?? {}) };
  const spec = new SpecRegistry(opts.specDir);
  const clock = opts.clock ?? new SystemClock();
  const ids = opts.ids ?? new SequentialIdSource(1000000000000n, { randomOpaque: config.mode === 'server' });
  const dbPath = opts.dbPath ?? join(config.dataDir, 'chatstage.sqlite');
  const store = new SimStore(dbPath);
  const access = new AccessController(config, store, clock);
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const usage = new UsageTracker({ clock });
  const webhooks = new WebhookDispatcher({
    store, clock, ids, events, faults, trustPaths: config.trustPaths,
    timeoutMs: config.webhookTimeoutMs, mode: config.mode, outboundHosts: config.outboundHosts,
    outboundMaxBytes: config.outboundMaxBytes, transport: opts.webhookTransport,
  });
  clock.onRewind?.((nowMs) => {
    usage.limits.pruneFuture();
    webhooks.clampFutureRetries(nowMs);
    store.clampFutureTokens(Math.floor(nowMs / 1000));
  });
  const modules = opts.modules ?? MODULES;
  const simContext: SimContext = { config, spec, store, clock, ids, events, webhooks, faults, usage, signMediaQuery: (id, ttl) => access.signMediaQuery(id, ttl), onGraphCall: (call) => recordGraphCall(simContext, call) };
  installActivityWebhookObserver(simContext);
  const runSeed = (mode?: 'full' | 'minimal'): 'full' | 'minimal' => {
    const resolved = resolveSeedMode(mode);
    seedWorld(simContext, resolved);
    for (const mod of modules) mod.seed?.(simContext);
    if (config.mode === 'server') {
      applyServerSecrets(store, clock, loadOrCreateServerSecrets(store, Date.now()));
      store.setMeta(META_INITIALIZED_KEY, '1');
    }
    return resolved;
  };
  simContext.resetWorld = (mode?: 'full' | 'minimal'): 'full' | 'minimal' => {
    store.reset(); faults.clear(); events.clear(); usage.reset(); webhooks.clearSkipped(); ids.reset();
    return runSeed(mode);
  };
  for (const mod of modules) mod.init?.(simContext);
  if (config.mode === 'server' && store.getMeta(META_INITIALIZED_KEY) === '1') {
    applyServerSecrets(store, clock, loadOrCreateServerSecrets(store, Date.now()));
  } else {
    runSeed();
  }

  const router = new GraphRouter(simContext, modules);
  let shuttingDown = false;
  const controlHandler = createControlHandler(simContext, router, modules, {
    access,
    getSecrets: () => secretsView(config, store),
    renewSecrets: () => {
      if (config.mode !== 'server') return secretsView(config, store);
      const prev = loadOrCreateServerSecrets(store, Date.now());
      const next = generateServerSecrets(Date.now(), prev.mediaSigningKey);
      saveServerSecrets(store, next);
      applyServerSecrets(store, clock, next, prev);
      return secretsView(config, store);
    },
  });
  let caPem: string | null = null;
  const handleRequest = makeRequestHandler(config, simContext, store, spec, router, access, controlHandler, () => shuttingDown, () => caPem);
  const { httpServer, httpsServer, httpPort, httpsPort } = await createHttpListeners(config, opts, handleRequest, (pem) => { caPem = pem; });
  let sipService: SipService | null = null;
  let sipPort = 0;
  if (config.sipPort !== undefined) {
    const sipNames = [...new Set([...config.tlsNames, 'wa.meta.vc'])];
    const sipTls = createLocalTls(sipNames, config.caOutPath, Date.now(), config.dataDir);
    if (!caPem) caPem = sipTls.caPem;
    sipService = createSipService(simContext, { tls: { certPem: sipTls.certPem, keyPem: sipTls.keyPem } });
    registerSipService(simContext, sipService);
    sipPort = await sipService.start();
  }
  applyListeningPorts(config, httpPort, httpsPort);

  const pruneTimer = config.mode === 'server'
    ? setInterval(() => {
        try { store.prune(config.retention, Date.now()); } catch { /* ignore */ }
      }, PRUNE_INTERVAL_MS)
    : null;
  pruneTimer?.unref?.();

  return {
    config: { ...config, httpPort, httpsPort, ...(config.sipPort !== undefined ? { sipPort } : {}) }, context: simContext, router, access,
    httpPort, httpsPort, caPem, httpServer, httpsServer,
    async close(): Promise<void> {
      if (shuttingDown) return;
      shuttingDown = true;
      if (pruneTimer) clearInterval(pruneTimer);
      events.close();
      await Promise.all([
        closeServer(httpServer),
        httpsServer ? closeServer(httpsServer) : Promise.resolve(),
        sipService ? sipService.close() : Promise.resolve(),
      ]);
      store.close();
    },
  };
}
