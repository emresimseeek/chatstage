// Unit tests for server-mode access control, secrets, outbound SSRF guard, store migrations, retention, backup, and probes.
// Uses FakeClock, temp directories, and injected DNS/fetch stubs (no network, no sleep).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import {
  AccessController,
  buildSessionCookie,
  generateServerSecrets,
  hashSessionToken,
  isSameOriginRequest,
  LoginRateLimiter,
  readSecretFile,
  resolveClientAddress,
  safeEqualString,
  signMediaQuery,
  uiSecurityHeaders,
  verifyMediaSignature,
} from '../../src/core/access.ts';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { generateAccessToken, generateAppSecret, SequentialIdSource } from '../../src/core/ids.ts';
import { isBlockedOutboundIp, isHostAllowed, outboundRequest, validateOutboundTarget } from '../../src/core/outbound.ts';
import { createSimServer } from '../../src/core/server.ts';
import { CURRENT_SCHEMA_VERSION, SimStore } from '../../src/core/store.ts';
import { isRedirectUriAllowed } from '../../src/modules/oauth/state.ts';
import { SEED_IDS, SEED_SECRETS } from '../../seed/index.ts';

function makeTempDir(prefix = 'chatstage-sr-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('config and secret files', () => {
  it('parses server mode config, uses CHATSTAGE_PUBLIC_URL for both public URLs, and parses ICE servers', () => {
    const cfg = loadConfig({
      CHATSTAGE_MODE: 'server',
      CHATSTAGE_PUBLIC_URL: 'https://sim.example.invalid/',
      CHATSTAGE_ICE_SERVERS: '[{"urls":"stun:stun.example.invalid:3478"}]',
      CHATSTAGE_OUTBOUND_HOSTS: 'Hooks.Example.Invalid,*.Internal.Local',
    });
    assert.equal(cfg.mode, 'server');
    assert.equal(cfg.enableHttps, false);
    assert.equal(cfg.publicUrl, 'https://sim.example.invalid');
    assert.equal(cfg.httpPublicUrl, 'https://sim.example.invalid');
    assert.deepEqual(cfg.outboundHosts, ['hooks.example.invalid', '*.internal.local']);
    assert.equal(cfg.iceServers.length, 1);
  });

  it('refuses missing or short password files in server mode', () => {
    const dir = makeTempDir();
    try {
      const shortPath = join(dir, 'short.txt');
      writeFileSync(shortPath, 'too-short\n', 'utf8');
      assert.throws(() => readSecretFile(undefined, 'CHATSTAGE_PASSWORD_FILE', true), /required in server mode/);
      assert.throws(() => readSecretFile(shortPath, 'CHATSTAGE_PASSWORD_FILE', true), /at least 16/);
      const okPath = join(dir, 'ok.txt');
      writeFileSync(okPath, '0123456789abcdef!\n', 'utf8');
      assert.equal(readSecretFile(okPath, 'CHATSTAGE_PASSWORD_FILE', true), '0123456789abcdef!');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('access control, rate limiting, origins and proxy resolution', () => {
  it('compares strings constant-time, hashes sessions, and builds hardened cookie', () => {
    assert.equal(safeEqualString('abc', 'abc'), true);
    assert.equal(safeEqualString('abc', 'abcd'), false);
    assert.notEqual(hashSessionToken('raw-session'), 'raw-session');
    const cookie = buildSessionCookie('tok', 43200, true);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Max-Age=43200/);
  });

  it('slows down and locks per IP and globally using FakeClock', () => {
    const clock = new FakeClock(1_700_000_000_000);
    const limiter = new LoginRateLimiter();
    limiter.recordFailure('203.0.113.10', clock.nowMs());
    assert.equal(limiter.check('203.0.113.10', clock.nowMs()).allowed, false);
    clock.advanceMs(600);
    assert.equal(limiter.check('203.0.113.10', clock.nowMs()).allowed, true);
    for (let i = 0; i < 4; i += 1) {
      limiter.recordFailure('203.0.113.10', clock.nowMs());
    }
    const locked = limiter.check('203.0.113.10', clock.nowMs());
    assert.equal(locked.allowed, false);
    assert.equal(locked.reason, 'ip_lock');
    assert.equal(limiter.check('203.0.113.11', clock.nowMs()).allowed, true);
    for (let i = 0; i < 15; i += 1) {
      limiter.recordFailure(`198.51.100.${i}`, clock.nowMs());
    }
    const globalLocked = limiter.check('192.0.2.5', clock.nowMs());
    assert.equal(globalLocked.allowed, false);
    assert.equal(globalLocked.reason, 'global_lock');
  });

  it('trusts X-Forwarded-For only from configured proxy CIDRs', () => {
    assert.equal(resolveClientAddress('198.51.100.7', '203.0.113.9', ['10.0.0.0/8']), '198.51.100.7');
    assert.equal(resolveClientAddress('::ffff:10.0.0.2', '203.0.113.9, 10.0.0.5', ['10.0.0.0/8']), '203.0.113.9');
  });

  it('checks same-origin and emits strict CSP and Permissions-Policy headers', () => {
    const okReq = { headers: { host: 'sim.example.invalid', origin: 'https://sim.example.invalid' } } as never;
    const badReq = { headers: { host: 'sim.example.invalid', origin: 'https://evil.example.invalid' } } as never;
    assert.equal(isSameOriginRequest(okReq, 'https://sim.example.invalid'), true);
    assert.equal(isSameOriginRequest(badReq, 'https://sim.example.invalid'), false);
    const headers = uiSecurityHeaders();
    assert.match(headers['Content-Security-Policy'] ?? '', /script-src 'self'/);
    assert.match(headers['Content-Security-Policy'] ?? '', /frame-ancestors 'none'/);
    assert.match(headers['Permissions-Policy'] ?? '', /microphone=\(self\)/);
  });

  it('verifies expiring media signatures and rejects tampered or expired ones', () => {
    const clock = new FakeClock(1_700_000_000_000);
    const key = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const { exp, sig } = signMediaQuery('m1', 60, clock.nowMs(), key);
    assert.equal(verifyMediaSignature('m1', new URLSearchParams({ exp: String(exp), sig }), clock.nowMs(), key), true);
    assert.equal(verifyMediaSignature('m2', new URLSearchParams({ exp: String(exp), sig }), clock.nowMs(), key), false);
    clock.advanceMs(61_000);
    assert.equal(verifyMediaSignature('m1', new URLSearchParams({ exp: String(exp), sig }), clock.nowMs(), key), false);
  });
});

describe('outbound SSRF guard', () => {
  it('blocks private, loopback, link-local and metadata addresses and allows wildcard hosts', async () => {
    assert.equal(isBlockedOutboundIp('127.0.0.1'), true);
    assert.equal(isBlockedOutboundIp('10.1.2.3'), true);
    assert.equal(isBlockedOutboundIp('169.254.169.254'), true);
    assert.equal(isBlockedOutboundIp('172.16.0.1'), true);
    assert.equal(isBlockedOutboundIp('192.168.1.10'), true);
    assert.equal(isBlockedOutboundIp('::1'), true);
    assert.equal(isBlockedOutboundIp('::ffff:169.254.169.254'), true);
    assert.equal(isBlockedOutboundIp('93.184.216.34'), false);

    assert.equal(isHostAllowed('hook.internal.local', ['*.internal.local']), true);
    assert.equal(isHostAllowed('evil-internal.local', ['*.internal.local']), false);

    await assert.rejects(
      () => validateOutboundTarget('http://example.invalid/hook', 'server', [], async () => [{ address: '93.184.216.34', family: 4 }]),
      /HTTP is blocked/,
    );
    await assert.rejects(
      () => validateOutboundTarget('https://meta.example/hook', 'server', [], async () => [{ address: '169.254.169.254', family: 4 }]),
      /blocked address/,
    );
    const pinned = await validateOutboundTarget('https://pub.example/hook', 'server', [], async () => [{ address: '93.184.216.34', family: 4 }]);
    assert.equal(pinned.pinnedAddress, '93.184.216.34');
  });

  it('re-validates redirects and enforces response size limit', async () => {
    const srv = createServer((req, res) => {
      if (req.url === '/redir') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('x'.repeat(2048));
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const port = (srv.address() as { port: number }).port;
    try {
      const redir = await outboundRequest({
        mode: 'server',
        allowHosts: ['127.0.0.1'],
        url: `http://127.0.0.1:${port}/redir`,
        timeoutMs: 2000,
      });
      assert.equal(redir.status, null);
      assert.match(redir.error ?? '', /HTTP is blocked/);

      const big = await outboundRequest({
        mode: 'local',
        allowHosts: [],
        url: `http://127.0.0.1:${port}/big`,
        timeoutMs: 2000,
        maxBytes: 128,
      });
      assert.equal(big.status, null);
      assert.match(big.error ?? '', /exceeds 128 bytes/);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});

describe('store migrations, retention and backup', () => {
  it('migrates schema, refuses newer databases, prunes in bounded steps and creates consistent backups', () => {
    const dir = makeTempDir();
    try {
      const dbPath = join(dir, 'main.sqlite');
      const store = new SimStore(dbPath);
      assert.equal(store.schemaVersion(), CURRENT_SCHEMA_VERSION);
      assert.equal(store.ping(), true);
      for (let i = 0; i < 5; i += 1) {
        store.appendRequestLog('GET', `/p/${i}`, 200, 1.5, 1000 + i);
      }
      store.putMedia({ id: 'm1', ownerId: 'o', mimeType: 'text/plain', sha256: 'a', fileSize: 10, data: Buffer.from('0123456789'), createdAt: 1000 });
      store.putMedia({ id: 'm2', ownerId: 'o', mimeType: 'text/plain', sha256: 'b', fileSize: 10, data: Buffer.from('0123456789'), createdAt: 2000 });
      const pruned = store.prune({
        requestLogMaxRows: 2, requestLogMaxAgeMs: 1_000_000,
        webhookMaxRows: 10, webhookMaxAgeMs: 1_000_000,
        messageMaxRows: 10, messageMaxAgeMs: 1_000_000,
        mediaMaxBytes: 12, mediaMaxAgeMs: 1_000_000,
      }, 3000, 10);
      assert.equal(pruned.requestLogs, 3);
      assert.equal(pruned.media, 1);
      assert.equal(store.getMedia('m1'), null);
      assert.ok(store.getMedia('m2'));

      const backupPath = join(dir, 'backup.sqlite');
      store.backupTo(backupPath);
      store.close();

      const backup = new SimStore(backupPath);
      assert.ok(backup.getMedia('m2'));
      assert.equal(backup.listRequestLog(10).length, 2);
      backup.close();

      const raw = new DatabaseSync(dbPath);
      raw.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION + 1};`);
      raw.close();
      assert.throws(() => new SimStore(dbPath), /newer than supported/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('server mode secrets, persistence and probes', () => {
  it('generates random secrets, keeps them across restart and reset, and renews on demand', async () => {
    const dir = makeTempDir();
    const pwPath = join(dir, 'pw.txt');
    const keyPath = join(dir, 'key.txt');
    writeFileSync(pwPath, 'server-password-123456', 'utf8');
    writeFileSync(keyPath, 'control-bearer-key-123456', 'utf8');
    const dbPath = join(dir, 'sim.sqlite');
    const config = loadConfig({
      CHATSTAGE_MODE: 'server',
      CHATSTAGE_HTTP_PORT: '0',
      CHATSTAGE_DATA: dir,
      CHATSTAGE_PASSWORD_FILE: pwPath,
      CHATSTAGE_CONTROL_KEY_FILE: keyPath,
      CHATSTAGE_PUBLIC_URL: 'https://sim.example.invalid',
      CHATSTAGE_LOG_REQUESTS: '0',
    });

    const first = await createSimServer({ config, dbPath });
    let initialSecret = '';
    let initialSysToken = '';
    try {
      assert.equal(first.httpsServer, null);
      const app = first.context.store.getApp(SEED_IDS.appId);
      assert.ok(app && app.secret !== SEED_SECRETS.appSecret);
      assert.equal(first.context.store.getToken(SEED_SECRETS.systemToken), null);
      initialSecret = app.secret;
      const sysTok = first.context.store.listTokens().find((t) => t.type === 'system_user');
      assert.ok(sysTok);
      initialSysToken = sysTok.token;

      const healthz = await fetch(`http://127.0.0.1:${first.httpPort}/healthz`);
      assert.equal(healthz.status, 200);
      const unauth = await fetch(`http://127.0.0.1:${first.httpPort}/_sim/secrets`);
      assert.equal(unauth.status, 401);
      const withKey = await fetch(`http://127.0.0.1:${first.httpPort}/_sim/secrets`, {
        headers: { Authorization: `Bearer ${readFileSync(keyPath, 'utf8').trim()}` },
      });
      assert.equal(withKey.status, 200);
      const secretsJson = await withKey.json() as { appSecret: string; tokens: { system: string } };
      assert.equal(secretsJson.appSecret, initialSecret);
      assert.equal(secretsJson.tokens.system, initialSysToken);

      const resetRes = await fetch(`http://127.0.0.1:${first.httpPort}/_sim/reset`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${readFileSync(keyPath, 'utf8').trim()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'minimal' }),
      });
      assert.equal(resetRes.status, 200);
      assert.equal((await resetRes.json() as { mode: string }).mode, 'minimal');
      assert.equal(first.context.store.getApp(SEED_IDS.appId)?.secret, initialSecret);

      const renewRes = await fetch(`http://127.0.0.1:${first.httpPort}/_sim/secrets/renew`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${readFileSync(keyPath, 'utf8').trim()}` },
      });
      const renewed = await renewRes.json() as { appSecret: string; tokens: { system: string } };
      assert.notEqual(renewed.appSecret, initialSecret);
      assert.notEqual(renewed.tokens.system, initialSysToken);
      assert.equal(first.context.store.getToken(initialSysToken), null);
      initialSecret = renewed.appSecret;
    } finally {
      await first.close();
    }

    const second = await createSimServer({ config, dbPath });
    try {
      assert.equal(second.context.store.getApp(SEED_IDS.appId)?.secret, initialSecret);
    } finally {
      await second.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Keep AccessController import verified at compile time.
void AccessController;

describe('follow-up security hardening', () => {
  it('generates Meta-shaped random app secrets and EAA access tokens, and random opaque ids in server mode', () => {
    const secret = generateAppSecret();
    assert.match(secret, /^[0-9a-f]{32}$/);
    const tok = generateAccessToken();
    assert.match(tok, /^EAA[A-Za-z0-9]{197}$/);
    const bundle = generateServerSecrets(1000);
    assert.match(bundle.appSecret, /^[0-9a-f]{32}$/);
    assert.match(bundle.userToken, /^EAA[A-Za-z0-9]{197}$/);
    assert.match(bundle.pageToken, /^EAA[A-Za-z0-9]{197}$/);
    assert.match(bundle.systemToken, /^EAA[A-Za-z0-9]{197}$/);

    const ids = new SequentialIdSource(10n, { randomOpaque: true });
    const a = ids.nextOpaque('mt');
    const b = ids.nextOpaque('mt');
    assert.notEqual(a, b);
    assert.match(a, /^mt-[0-9a-f]{32}$/);
  });

  it('uses real wall-clock time for sessions and retention even when simulated clock moves far ahead', () => {
    const dir = makeTempDir();
    try {
      let realTime = 1_700_000_000_000;
      const pwPath = join(dir, 'pw.txt');
      writeFileSync(pwPath, 'real-clock-password-123456', 'utf8');
      const store = new SimStore(':memory:', () => realTime);
      const fakeClock = new FakeClock(realTime);
      const cfg = loadConfig({ CHATSTAGE_MODE: 'server', CHATSTAGE_PASSWORD_FILE: pwPath });
      const access = new AccessController(cfg, store, fakeClock, () => realTime);

      const login = access.attemptLogin('real-clock-password-123456', '203.0.113.5');
      assert.equal(login.ok, true);
      store.putObject({
        id: 'm_keep', type: 'WhatsAppMessage',
        fields: { id: 'm_keep', text: 'hi' },
        created: realTime - 365 * 86400_000, updated: realTime, deleted: false,
      });
      store.putMedia({
        id: 'med_keep', ownerId: 'o', mimeType: 'text/plain', sha256: 'x',
        fileSize: 4, data: Buffer.from('test'), createdAt: realTime - 365 * 86400_000,
      });

      // Advance simulated clock 10 years: session & stored messages/media MUST stay alive.
      fakeClock.advanceMs(10 * 365 * 86400_000);
      const req = { headers: { cookie: `chatstage_session=${login.token}` } } as never;
      assert.equal(access.authenticate(req).authenticated, true);
      const pruned = store.prune(cfg.retention, realTime);
      assert.equal(pruned.sessions, 0);
      assert.equal(pruned.messages, 0);
      assert.equal(pruned.media, 0);
      assert.ok(store.getObject('m_keep'));
      assert.ok(store.getMedia('med_keep'));

      // Rewind simulated clock 10 years and advance real time past TTL: session & data expire.
      fakeClock.setNowMs(1000);
      realTime += 31 * 86400_000;
      assert.equal(access.authenticate(req).authenticated, false);
      const expired = store.prune(cfg.retention, realTime);
      assert.equal(expired.messages, 1);
      assert.equal(expired.media, 1);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces total outbound deadline, blocks webhook redirects, and strips auth/cookie across hosts', async () => {
    let seenAuth = 'unset';
    let seenCookie = 'unset';
    const srv = createServer((req, res) => {
      if (req.url === '/slow') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.write('a');
        const iv = setInterval(() => {
          if (!res.writableEnded) res.write('b');
        }, 40);
        req.on('close', () => clearInterval(iv));
        return;
      }
      if (req.url === '/redir-cross') {
        res.writeHead(302, { Location: `http://localhost:${(srv.address() as { port: number }).port}/target` });
        res.end();
        return;
      }
      if (req.url === '/target') {
        seenAuth = String(req.headers.authorization ?? 'none');
        seenCookie = String(req.headers.cookie ?? 'none');
        res.writeHead(200);
        res.end('ok');
      }
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const port = (srv.address() as { port: number }).port;
    try {
      const slow = await outboundRequest({
        mode: 'local', allowHosts: [], url: `http://127.0.0.1:${port}/slow`, timeoutMs: 120,
      });
      assert.equal(slow.status, null);
      assert.match(slow.error ?? '', /timed out/);

      const noRedir = await outboundRequest({
        mode: 'local', allowHosts: [], url: `http://127.0.0.1:${port}/redir-cross`, timeoutMs: 2000, maxRedirects: 0,
      });
      assert.equal(noRedir.status, 302);
      assert.match(noRedir.error ?? '', /Redirects are not allowed/);

      const cross = await outboundRequest({
        mode: 'local', allowHosts: [], url: `http://127.0.0.1:${port}/redir-cross`,
        headers: { Authorization: 'Bearer secret', Cookie: 'sid=123' },
        timeoutMs: 2000,
      });
      assert.equal(cross.status, 200);
      assert.equal(seenAuth, 'none');
      assert.equal(seenCookie, 'none');
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('rejects unregistered redirect_uri in server mode and gates dialog/screen by host and login', async () => {
    const requestWithHost = (port: number, path: string, host: string, method = 'GET'): Promise<{ status: number; body: string }> =>
      new Promise((resolve, reject) => {
        const req = httpRequest({ hostname: '127.0.0.1', port, path, method, headers: { Host: host } }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        });
        req.on('error', reject);
        req.end();
      });

    const dir = makeTempDir();
    const pwPath = join(dir, 'pw.txt');
    writeFileSync(pwPath, 'dialog-gate-password-12345', 'utf8');
    const cfg = loadConfig({
      CHATSTAGE_MODE: 'server',
      CHATSTAGE_HTTP_PORT: '0',
      CHATSTAGE_DATA: dir,
      CHATSTAGE_PASSWORD_FILE: pwPath,
      CHATSTAGE_PUBLIC_URL: 'https://public.example.invalid',
      CHATSTAGE_PUBLIC_GRAPH_ONLY: '1',
      CHATSTAGE_SCREEN_HOST: 'admin.example.invalid',
      CHATSTAGE_LOG_REQUESTS: '0',
    });
    const srv = await createSimServer({ config: cfg, dbPath: join(dir, 's.sqlite') });
    try {
      assert.equal(isRedirectUriAllowed(srv.context.store, SEED_IDS.appId, 'http://127.0.0.1:9999/unregistered', null, true), false);
      assert.equal(isRedirectUriAllowed(srv.context.store, SEED_IDS.appId, 'https://www.facebook.com/connect/login_success.html', null, true), true);

      const pubRoot = await requestWithHost(srv.httpPort, '/', 'public.example.invalid');
      assert.equal(pubRoot.status, 404);
      const pubUi = await requestWithHost(srv.httpPort, '/ui/', 'public.example.invalid');
      assert.equal(pubUi.status, 404);
      const pubSim = await requestWithHost(srv.httpPort, '/_sim/secrets', 'public.example.invalid');
      assert.equal(pubSim.status, 404);
      const adminRoot = await requestWithHost(srv.httpPort, '/', 'admin.example.invalid');
      assert.equal(adminRoot.status, 200);

      const dialogUnauth = await requestWithHost(
        srv.httpPort,
        `/dialog/oauth?client_id=${SEED_IDS.appId}&redirect_uri=https://www.facebook.com/connect/login_success.html&state=s1`,
        'public.example.invalid',
      );
      assert.equal(dialogUnauth.status, 401);
      assert.match(dialogUnauth.body, /oauth-gate\.js/);
      assert.match(dialogUnauth.body, /state=s1/);

      const submitUnauth = await requestWithHost(srv.httpPort, '/oauth/dialog/submit', 'public.example.invalid', 'POST');
      assert.equal(submitUnauth.status, 401);
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
