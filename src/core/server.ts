// Server bootstrap: wires config, spec, SQLite store, modules, control API and HTTP/HTTPS listeners.
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import { join } from 'node:path';
import { createControlHandler } from '../control/index.ts';
import { tryServeUiFile } from '../control/static.ts';
import { seedWorld } from '../../seed/index.ts';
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
  httpPort: number;
  httpsPort: number;
  caPem: string | null;
  httpServer: HttpServer;
  httpsServer: HttpsServer | null;
  close(): Promise<void>;
}

function listenOn(server: HttpServer | HttpsServer, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        resolve(addr.port);
      } else {
        resolve(port);
      }
    });
  });
}

function closeServer(server: HttpServer | HttpsServer): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function makeRequestHandler(
  config: SimConfig,
  spec: SpecRegistry,
  router: GraphRouter,
  controlHandler: ReturnType<typeof createControlHandler>,
): (req: IncomingMessage, res: ServerResponse, isHttps: boolean) => Promise<void> {
  return async (req: IncomingMessage, res: ServerResponse, isHttps: boolean): Promise<void> => {
    const start = performance.now();
    const pathname = (req.url ?? '/').split('?')[0] ?? '/';
    const method = (req.method ?? 'GET').toUpperCase();
    let status = 500;
    try {
      if (!isHttps && pathname.startsWith('/_sim/')) {
        if (!isAllowedControlAddress(req.socket.remoteAddress ?? '', config.controlFrom)) {
          status = 403;
          sendOutgoingResponse(res, { status: 403, body: { error: { code: 'forbidden', message: 'Control API is restricted to loopback addresses' } } });
          return;
        }
        if (await controlHandler(req, res, pathname)) {
          status = res.statusCode || 200;
          return;
        }
      }
      if (!isHttps && !/^\/v\d+\.\d+(\/|$)/.test(pathname) && (pathname === '/' || pathname === '/index.html' || pathname === '/ui' || pathname.startsWith('/ui/') || pathname.includes('.'))) {
        if (isAllowedControlAddress(req.socket.remoteAddress ?? '', config.controlFrom) && tryServeUiFile(method, pathname, res)) {
          status = res.statusCode || 200;
          return;
        }
      }
      const incoming = await buildIncomingRequest(req, isHttps, config.maxBodyBytes, spec.latestVersion);
      const out = await router.handle(incoming);
      status = out.status;
      sendOutgoingResponse(res, out);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Internal server error';
      status = 500;
      sendOutgoingResponse(res, { status: 500, body: { error: { message: msg, type: 'OAuthException', code: 1 } } });
    } finally {
      if (config.logRequests) {
        logRequest(method, pathname, status, performance.now() - start);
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
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const usage = new UsageTracker();
  const webhooks = new WebhookDispatcher({
    store, clock, ids, events, faults, trustPaths: config.trustPaths,
    timeoutMs: config.webhookTimeoutMs, transport: opts.webhookTransport,
  });
  const modules = opts.modules ?? MODULES;
  const simContext: SimContext = { config, spec, store, clock, ids, events, webhooks, faults, usage };
  const runSeed = (): void => {
    seedWorld(simContext);
    for (const mod of modules) mod.seed?.(simContext);
  };
  simContext.resetWorld = (): void => {
    store.reset(); faults.clear(); events.clear(); usage.reset(); ids.reset(); runSeed();
  };
  for (const mod of modules) mod.init?.(simContext);
  runSeed();

  const router = new GraphRouter(simContext, modules);
  const handleRequest = makeRequestHandler(config, spec, router, createControlHandler(simContext, router, modules));
  const httpServer = createHttpServer((req, res) => { void handleRequest(req, res, false); });
  const httpPort = await listenOn(httpServer, config.httpPort, config.host);

  let httpsServer: HttpsServer | null = null;
  let httpsPort = 0;
  let caPem: string | null = null;
  if (!opts.skipTls) {
    const tls = createLocalTls(config.tlsNames, config.caOutPath, Date.now(), config.dataDir);
    caPem = tls.caPem;
    httpsServer = createHttpsServer({ cert: tls.certPem, key: tls.keyPem }, (req, res) => {
      void handleRequest(req, res, true);
    });
    httpsPort = await listenOn(httpsServer, config.httpsPort, config.host);
  }

  return {
    config: { ...config, httpPort, httpsPort }, context: simContext, router,
    httpPort, httpsPort, caPem, httpServer, httpsServer,
    async close(): Promise<void> {
      events.close();
      await closeServer(httpServer);
      if (httpsServer) await closeServer(httpsServer);
      store.close();
    },
  };
}
