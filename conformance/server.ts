// Spawns chatstage on free loopback ports with an empty data dir and controlled clock,
// plus a local webhook receiver that answers hub.challenge and verifies HMAC-SHA256 signatures.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ConformanceEnv, GraphRequestOpts, HttpReply, SeedInfo, WebhookRecord } from './types.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const DEFAULT_VERSION = 'v27.0';
const BASE_TIME_MS = Date.UTC(2026, 5, 1, 12, 0, 0);

const FALLBACK_SEED: SeedInfo = {
  businessId: '100000000010',
  appId: '100000000020',
  appSecret: 'sim-app-secret-0001',
  userId: '100000000030',
  pageId: '100000000040',
  igUserId: '100000000050',
  wabaId: '100000000060',
  phoneId: '100000000070',
  adAccountId: 'act_100000000080',
  customerOneId: '100000000091',
  customerTwoId: '100000000092',
  userToken: 'sim-user-token-0001',
  pageToken: 'sim-page-token-0001',
  systemToken: 'sim-system-token-0001',
};

export interface StartedSim {
  readonly env: ConformanceEnv;
  readonly stop: () => Promise<void>;
}

async function getFreePort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => rej(new Error('Failed to get free port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? rej(err) : res(port)));
    });
  });
}

function verifySignature(rawBody: string, header: string | string[] | undefined, secret: string): boolean | null {
  const sig = Array.isArray(header) ? header[0] : header;
  if (!sig) return null;
  if (!sig.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  const got = sig.slice('sha256='.length);
  if (expected.length !== got.length) return false;
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(got, 'hex'));
}

function startWebhookReceiver(appSecret: string): Promise<{
  url: string;
  records: WebhookRecord[];
  clear: () => void;
  waitFor: (pred: (w: WebhookRecord) => boolean, timeoutMs?: number) => Promise<WebhookRecord | null>;
  close: () => Promise<void>;
}> {
  const records: WebhookRecord[] = [];
  const waiters: Array<{ pred: (w: WebhookRecord) => boolean; resolve: (w: WebhookRecord) => void }> = [];

  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && u.searchParams.get('hub.mode') === 'subscribe') {
      const challenge = u.searchParams.get('hub.challenge') ?? '';
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(challenge);
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let json: unknown = null;
      try {
        json = JSON.parse(rawBody);
      } catch {
        json = null;
      }
      const record: WebhookRecord = {
        receivedAt: Date.now(),
        path: u.pathname,
        headers: req.headers,
        rawBody,
        json,
        signatureValid: verifySignature(rawBody, req.headers['x-hub-signature-256'], appSecret),
      };
      records.push(record);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const w = waiters[i];
        if (w && w.pred(record)) {
          waiters.splice(i, 1);
          w.resolve(record);
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });

  return new Promise((res, rej) => {
    server.on('error', rej);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        rej(new Error('Webhook receiver failed to bind'));
        return;
      }
      res({
        url: `http://127.0.0.1:${addr.port}`,
        records,
        clear: () => {
          records.length = 0;
        },
        waitFor: (pred, timeoutMs = 4000) => {
          const hit = records.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise<WebhookRecord | null>((resolveWait) => {
            const waiter = { pred, resolve: (w: WebhookRecord) => { clearTimeout(timer); resolveWait(w); } };
            const timer = setTimeout(() => {
              const idx = waiters.indexOf(waiter);
              if (idx >= 0) waiters.splice(idx, 1);
              resolveWait(null);
            }, timeoutMs);
            waiters.push(waiter);
          });
        },
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

async function waitForHealth(httpUrl: string, child: ChildProcess, stderrBuf: string[]): Promise<void> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`chatstage exited early (code ${child.exitCode}): ${stderrBuf.join('')}`);
    }
    try {
      const r = await fetch(`${httpUrl}/_sim/health`);
      if (r.ok) return;
    } catch {
      // Wait for startup.
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for chatstage health at ${httpUrl}: ${stderrBuf.join('')}`);
}

async function loadSeedInfo(httpUrl: string): Promise<SeedInfo> {
  try {
    const r = await fetch(`${httpUrl}/_sim/world`);
    if (!r.ok) return FALLBACK_SEED;
    const data = (await r.json()) as Record<string, unknown>;
    const ids = (data['ids'] ?? {}) as Record<string, unknown>;
    const tokens = (data['tokens'] ?? {}) as Record<string, unknown>;
    const secrets = (data['secrets'] ?? {}) as Record<string, unknown>;
    const str = (v: unknown, fb: string): string => (typeof v === 'string' ? v : fb);
    return {
      businessId: str(ids['businessId'], FALLBACK_SEED.businessId),
      appId: str(ids['appId'], FALLBACK_SEED.appId),
      appSecret: str(secrets['appSecret'] ?? tokens['appSecret'], FALLBACK_SEED.appSecret),
      userId: str(ids['userId'], FALLBACK_SEED.userId),
      pageId: str(ids['pageId'], FALLBACK_SEED.pageId),
      igUserId: str(ids['igUserId'], FALLBACK_SEED.igUserId),
      wabaId: str(ids['wabaId'], FALLBACK_SEED.wabaId),
      phoneId: str(ids['phoneId'], FALLBACK_SEED.phoneId),
      adAccountId: str(ids['adAccountId'], FALLBACK_SEED.adAccountId),
      customerOneId: str(ids['customerOneId'], FALLBACK_SEED.customerOneId),
      customerTwoId: str(ids['customerTwoId'], FALLBACK_SEED.customerTwoId),
      userToken: str(tokens['userToken'] ?? secrets['userToken'], FALLBACK_SEED.userToken),
      pageToken: str(tokens['pageToken'] ?? secrets['pageToken'], FALLBACK_SEED.pageToken),
      systemToken: str(tokens['systemToken'] ?? secrets['systemToken'], FALLBACK_SEED.systemToken),
    };
  } catch {
    return FALLBACK_SEED;
  }
}

async function doFetch(url: string, init: RequestInit): Promise<HttpReply> {
  const res = await fetch(url, init);
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

export async function startSim(): Promise<StartedSim> {
  const httpPort = await getFreePort();
  const httpsPort = await getFreePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'chatstage-conf-'));
  const httpUrl = `http://127.0.0.1:${httpPort}`;
  const httpsUrl = `https://127.0.0.1:${httpsPort}`;
  const stderrBuf: string[] = [];

  const child = spawn(process.execPath, [join(REPO_ROOT, 'src', 'main.ts')], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      CHATSTAGE_HOST: '127.0.0.1',
      CHATSTAGE_HTTP_PORT: String(httpPort),
      CHATSTAGE_HTTPS_PORT: String(httpsPort),
      CHATSTAGE_PUBLIC_URL: httpUrl,
      CHATSTAGE_DATA: dataDir,
      CHATSTAGE_CONTROL_FROM: '127.0.0.1',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr?.on('data', (chunk: Buffer) => stderrBuf.push(chunk.toString('utf8')));

  const webhook = await startWebhookReceiver(FALLBACK_SEED.appSecret);
  await waitForHealth(httpUrl, child, stderrBuf);
  const seed = await loadSeedInfo(httpUrl);

  const env: ConformanceEnv = {
    httpUrl,
    httpsUrl,
    webhookBaseUrl: webhook.url,
    version: DEFAULT_VERSION,
    seed,
    baseTimeMs: BASE_TIME_MS,
    async graph(method: string, path: string, opts: GraphRequestOpts = {}): Promise<HttpReply> {
      const cleanPath = path.startsWith('/') ? path : `/${path}`;
      const prefix = opts.versioned === false ? '' : `/${DEFAULT_VERSION}`;
      const u = new URL(`${httpUrl}${prefix}${cleanPath}`);
      if (opts.query) {
        for (const [k, v] of Object.entries(opts.query)) u.searchParams.set(k, String(v));
      }
      const headers: Record<string, string> = { ...(opts.headers ?? {}) };
      if (opts.token !== null) {
        const tok = opts.token ?? seed.systemToken;
        if (!headers['Authorization'] && !u.searchParams.has('access_token')) {
          headers['Authorization'] = `Bearer ${tok}`;
        }
      }
      let body: RequestInit['body'];
      if (opts.form) {
        body = opts.form;
      } else if (opts.rawBody !== undefined) {
        headers['Content-Type'] = opts.contentType ?? 'application/x-www-form-urlencoded';
        body = opts.rawBody;
      } else if (opts.body !== undefined) {
        headers['Content-Type'] = opts.contentType ?? 'application/json';
        body = JSON.stringify(opts.body);
      }
      return doFetch(u.toString(), { method, headers, body });
    },
    async control(method: string, path: string, body?: unknown): Promise<HttpReply> {
      const cleanPath = path.startsWith('/') ? path : `/${path}`;
      const headers: Record<string, string> = {};
      let reqBody: string | undefined;
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        reqBody = JSON.stringify(body);
      }
      return doFetch(`${httpUrl}${cleanPath}`, { method, headers, body: reqBody });
    },
    async setClock(isoOrMs: string | number): Promise<void> {
      const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
      await doFetch(`${httpUrl}/_sim/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ setNowMs: ms }),
      });
    },
    clearWebhooks: webhook.clear,
    getWebhooks: () => webhook.records,
    waitForWebhook: webhook.waitFor,
  };

  await env.setClock(BASE_TIME_MS);

  const stop = async (): Promise<void> => {
    await webhook.close().catch(() => undefined);
    if (child.exitCode === null) {
      await new Promise<void>((res) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          res();
        }, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          res();
        });
        child.kill('SIGTERM');
      });
    }
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race on Windows.
    }
  };

  return { env, stop };
}
