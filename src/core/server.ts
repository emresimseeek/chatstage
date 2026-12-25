// Server bootstrap: wires config, spec, SQLite store, access control, secrets, modules, control API and listeners.
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import { join } from 'node:path';
import { createControlHandler, type SecretsView } from '../control/index.ts';
import { tryServeUiFile } from '../control/static.ts';
import { resolveSeedMode, SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';
import {
  AccessController,
  generateServerSecrets,
  loadOrCreateServerSecrets,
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
import { UsageTracker } from './usage.ts';
import { WebhookDispatcher, type WebhookTransport } from './webhooks.ts';

export interface SimServerOptions {
  config?: Partial<SimConfig>;
  clock?: Clock;
  ids?: IdSource;
  modules?: readonly SimModule[];
  dbPath?: string;
  specDir?: string;
  skipTls?: boolean;
  webhookTransport?: WebhookTransport;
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

function replaceSeedSecretToken(
  store: SimStore,
  oldTokens: readonly string[],
  newToken: string,
  fallbackMeta: { type: 'user' | 'page' | 'system_user'; userId: string; pageId?: string; scopes: string[]; expiresAt: number | null },
  nowSec: number,
): void {
  let template = oldTokens.map((t) => store.getToken(t)).find((t) => t !== null) ?? null;
  for (const old of oldTokens) {
    if (old && old !== newToken) store.deleteToken(old);
  }
  const existingNew = store.getToken(newToken);
  if (existingNew && !template) return;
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
  if (app) {
    store.putApp({ ...app, secret: next.appSecret });
  }
  const defaultScopes = ['public_profile', 'pages_show_list', 'pages_messaging', 'pages_manage_metadata', 'instagram_basic', 'instagram_manage_messages', 'whatsapp_business_management', 'whatsapp_business_messaging', 'business_management', 'ads_management', 'ads_read'];
  replaceSeedSecretToken(store, [SEED_SECRETS.userToken, previous?.userToken ?? ''], next.userToken, { type: 'user', userId: SEED_IDS.userId, scopes: defaultScopes, expiresAt: nowSec + 30 * 24 * 60 * 60 }, nowSec);
  replaceSeedSecretToken(store, [SEED_SECRETS.pageToken, previous?.pageToken ?? ''], next.pageToken, { type: 'page', userId: SEED_IDS.userId, pageId: SEED_IDS.pageId, scopes: ['pages_show_list', 'pages_messaging', 'pages_manage_metadata', 'instagram_basic', 'instagram_manage_messages'], expiresAt: null }, nowSec);
  replaceSeedSecretToken(store, [SEED_SECRETS.systemToken, previous?.systemToken ?? ''], next.systemToken, { type: 'system_user', userId: SEED_IDS.userId, scopes: defaultScopes, expiresAt: null }, nowSec);

  store.deleteToken(SEED_SECRETS.limitedPageToken);

  const page = store.getObject(SEED_IDS.pageId);
  if (page) {
    store.putObject({ ...page, fields: { ...page.fields, access_token: next.pageToken }, updated: clock.nowMs() });
  }
}

function secretsView(config: SimConfig, store: SimStore, clock: Clock): SecretsView {
  if (config.mode === 'server') {
    const s = loadOrCreateServerSecrets(store, clock.nowMs());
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

function makeRequestHandler(
  config: SimConfig,
  store: SimStore,
  clock: Clock,
  spec: SpecRegistry,
  router: GraphRouter,
  controlHandler: ReturnType<typeof createControlHandler>,
  isShuttingDown: () => boolean,
): (req: IncomingMessage, res: ServerResponse, isHttps: boolean) => Promise<void> {
  return async (req: IncomingMessage, res: ServerResponse, isHttps: boolean): Promise<void> => {
    const start = performance.now();
    const pathname = (req.url ?? '/').split('?')[0] ?? '/';
    const method = (req.method ?? 'GET').toUpperCase();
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
      const allowLocalControl = config.mode === 'server' || isAllowedControlAddress(req.socket.remoteAddress ?? '', config.controlFrom);
      if ((!isHttps || config.mode === 'server') && pathname.startsWith('/_sim/')) {
        if (!allowLocalControl) {
          status = 403;
          sendOutgoingResponse(res, { status: 403, body: { error: { code: 'forbidden', message: 'Control API is restricted to loopback addresses' } } });
          return;
        }
        if (await controlHandler(req, res, pathname)) {
          status = res.statusCode || 200;
          return;
        }
      }
      if ((!isHttps || config.mode === 'server') && !/^\/v\d+\.\d+(\/|$)/.test(pathname) && (pathname === '/' || pathname === '/index.html' || pathname === '/ui' || pathname.startsWith('/ui/') || pathname.includes('.'))) {
        if (allowLocalControl && tryServeUiFile(method, pathname, res)) {
          status = res.statusCode || 200;
          return;
        }
      }
      const incoming = await buildIncomingRequest(req, isHttps, config.maxBodyBytes, spec.latestVersion);
      const xff = typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'] : undefined;
      incoming.remoteAddress = resolveClientAddress(req.socket.remoteAddress ?? '', xff, config.trustedProxies);
      const out = await router.handle(incoming);
      status = out.status;
      sendOutgoingResponse(res, out);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Internal server error';
      status = 500;
      sendOutgoingResponse(res, { status: 500, body: { error: { message: msg, type: 'OAuthException', code: 1 } } });
    } finally {
      const durationMs = performance.now() - start;
      if (config.logRequests) {
        logRequest(method, pathname, status, durationMs);
      }
      if (config.mode === 'server' && pathname !== '/healthz' && pathname !== '/readyz') {
        try {
          store.appendRequestLog(method, pathname, status, durationMs, clock.nowMs());
        } catch { /* ignore log write errors during shutdown */ }
      }
    }
  };
}

export async function createSimServer(opts: SimServerOptions = {}): Promise<SimServerInstance> {
  const baseConfig = loadConfig();
  const config: SimConfig = { ...baseConfig, ...(opts.config ?? {}) };
  const spec = new SpecRegistry(opts.specDir);
  const clock = opts.clock ?? new SystemClock();
  const ids = opts.ids ?? new SequentialIdSource();
  const dbPath = opts.dbPath ?? join(config.dataDir, 'meta-sim.sqlite');
  const store = new SimStore(dbPath);
  const access = new AccessController(config, store, clock);
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const usage = new UsageTracker();
  const webhooks = new WebhookDispatcher({
    store, clock, ids, events, faults, trustPaths: config.trustPaths,
    timeoutMs: config.webhookTimeoutMs, mode: config.mode, outboundHosts: config.outboundHosts,
    outboundMaxBytes: config.outboundMaxBytes, transport: opts.webhookTransport,
  });
  const modules = opts.modules ?? MODULES;
  const simContext: SimContext = { config, spec, store, clock, ids, events, webhooks, faults, usage };

  const runSeed = (mode?: 'full' | 'minimal'): 'full' | 'minimal' => {
    const resolved = resolveSeedMode(mode);
    seedWorld(simContext, resolved);
    for (const mod of modules) mod.seed?.(simContext);
    if (config.mode === 'server') {
      const secrets = loadOrCreateServerSecrets(store, clock.nowMs());
      applyServerSecrets(store, clock, secrets);
      store.setMeta(META_INITIALIZED_KEY, '1');
    }
    return resolved;
  };
  simContext.resetWorld = (mode?: 'full' | 'minimal'): 'full' | 'minimal' => {
    store.reset(); faults.clear(); events.clear(); usage.reset(); ids.reset();
    return runSeed(mode);
  };
  for (const mod of modules) mod.init?.(simContext);
  if (config.mode === 'server' && store.getMeta(META_INITIALIZED_KEY) === '1') {
    const secrets = loadOrCreateServerSecrets(store, clock.nowMs());
    applyServerSecrets(store, clock, secrets);
  } else {
    runSeed();
  }

  const router = new GraphRouter(simContext, modules);
  let shuttingDown = false;
  const controlHandler = createControlHandler(simContext, router, modules, {
    access,
    getSecrets: () => secretsView(config, store, clock),
    renewSecrets: () => {
      if (config.mode !== 'server') {
        return secretsView(config, store, clock);
      }
      const prev = loadOrCreateServerSecrets(store, clock.nowMs());
      const next = generateServerSecrets(clock.nowMs(), prev.mediaSigningKey);
      saveServerSecrets(store, next);
      applyServerSecrets(store, clock, next, prev);
      return secretsView(config, store, clock);
    },
  });
  const handleRequest = makeRequestHandler(config, store, clock, spec, router, controlHandler, () => shuttingDown);
  const httpServer = createHttpServer((req, res) => { void handleRequest(req, res, false); });
  const httpPort = await listenOn(httpServer, config.httpPort, config.host);

  let httpsServer: HttpsServer | null = null;
  let httpsPort = 0;
  let caPem: string | null = null;
  if (!opts.skipTls && config.enableHttps) {
    const tls = createLocalTls(config.tlsNames, config.caOutPath, Date.now(), config.dataDir);
    caPem = tls.caPem;
    httpsServer = createHttpsServer({ cert: tls.certPem, key: tls.keyPem }, (req, res) => {
      void handleRequest(req, res, true);
    });
    httpsPort = await listenOn(httpsServer, config.httpsPort, config.host);
  }

  const pruneTimer = config.mode === 'server'
    ? setInterval(() => {
        try { store.prune(config.retention, clock.nowMs()); } catch { /* ignore */ }
      }, PRUNE_INTERVAL_MS)
    : null;
  pruneTimer?.unref?.();

  return {
    config: { ...config, httpPort, httpsPort }, context: simContext, router, access,
    httpPort, httpsPort, caPem, httpServer, httpsServer,
    async close(): Promise<void> {
      if (shuttingDown) return;
      shuttingDown = true;
      if (pruneTimer) clearInterval(pruneTimer);
      events.close();
      await closeServer(httpServer);
      if (httpsServer) await closeServer(httpsServer);
      store.close();
    },
  };
}
