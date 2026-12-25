// Tests for release and in-cluster mode: persistent leaf TLS cert, port-forward login cookie and Host/Origin checks,
// explicit public URL on media/paging links, and in-cluster http/https outbound webhook allowlisting.
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { isLoopbackHost, shouldUseSecureCookie } from '../../src/core/access.ts';
import { loadConfig } from '../../src/core/config.ts';
import { validateOutboundTarget } from '../../src/core/outbound.ts';
import { createSimServer, type SimServerInstance } from '../../src/core/server.ts';
import { createLocalTls } from '../../src/core/tls.ts';
import { SEED_IDS } from '../../seed/index.ts';

interface SimpleRes {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function sendHttp(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<SimpleRes> {
  return new Promise((resolve, reject) => {
    const reqHeaders: Record<string, string> = { ...headers };
    const buf = body !== undefined ? Buffer.from(body, 'utf8') : undefined;
    if (buf) reqHeaders['Content-Length'] = String(buf.byteLength);
    const req = httpRequest({ hostname: '127.0.0.1', port, method, path, headers: reqHeaders }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (buf) req.write(buf);
    req.end();
  });
}

function sendHttps(port: number, caPem: string, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<SimpleRes> {
  return new Promise((resolve, reject) => {
    const reqHeaders: Record<string, string> = { ...headers };
    const buf = body !== undefined ? Buffer.from(body, 'utf8') : undefined;
    if (buf) reqHeaders['Content-Length'] = String(buf.byteLength);
    const req = httpsRequest({ hostname: '127.0.0.1', port, ca: caPem, method, path, headers: reqHeaders }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (buf) req.write(buf);
    req.end();
  });
}

async function startInClusterServer(extraEnv: Record<string, string>, password = 'incluster-password-12345'): Promise<{
  srv: SimServerInstance;
  dir: string;
  password: string;
  cleanup(): Promise<void>;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'chatstage-rel-'));
  const pwPath = join(dir, 'pw.txt');
  writeFileSync(pwPath, password, 'utf8');
  const cfg = loadConfig({
    CHATSTAGE_MODE: 'server',
    CHATSTAGE_HTTP_PORT: '0',
    CHATSTAGE_HTTPS_PORT: '0',
    CHATSTAGE_HTTPS_ENABLED: '1',
    CHATSTAGE_DATA: dir,
    CHATSTAGE_PASSWORD_FILE: pwPath,
    CHATSTAGE_PUBLIC_URL: 'https://chatstage.demo.svc:4743',
    CHATSTAGE_TLS_NAMES: 'localhost,127.0.0.1,chatstage,chatstage.demo,chatstage.demo.svc,chatstage.demo.svc.cluster.local',
    CHATSTAGE_TRUSTED_PROXIES: '10.0.0.0/8',
    CHATSTAGE_LOG_REQUESTS: '0',
    ...extraEnv,
  });
  const srv = await createSimServer({ config: cfg, dbPath: join(dir, 's.sqlite') });
  return {
    srv,
    dir,
    password,
    async cleanup() {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('persistent leaf certificate and SAN matching', () => {
  it('keeps both CA and server certificate identical across restarts and renews on SAN change or expiry', () => {
    const dir = mkdtempSync(join(tmpdir(), 'chatstage-tls-persist-'));
    try {
      const names = ['localhost', '127.0.0.1', 'chatstage', 'chatstage.demo', 'chatstage.demo.svc', 'chatstage.demo.svc.cluster.local'];
      const now = Date.UTC(2026, 11, 1, 0, 0, 0);
      const first = createLocalTls(names, join(dir, 'ca.pem'), now, dir);
      const second = createLocalTls([...names].reverse(), join(dir, 'ca.pem'), now + 60_000, dir);
      assert.equal(second.caPem, first.caPem);
      assert.equal(second.certPem, first.certPem);
      assert.equal(second.keyPem, first.keyPem);

      const leaf = new X509Certificate(first.certPem);
      for (const dns of ['chatstage', 'chatstage.demo', 'chatstage.demo.svc', 'chatstage.demo.svc.cluster.local']) {
        assert.ok(leaf.subjectAltName?.includes(`DNS:${dns}`), `missing SAN ${dns}`);
      }

      const rotatedSan = createLocalTls(['localhost', '127.0.0.1', 'other.demo.svc'], join(dir, 'ca.pem'), now + 120_000, dir);
      assert.equal(rotatedSan.caPem, first.caPem);
      assert.notEqual(rotatedSan.certPem, first.certPem);

      const nearExpiry = createLocalTls(['localhost', '127.0.0.1', 'other.demo.svc'], join(dir, 'ca.pem'), now + 25 * 24 * 60 * 60 * 1000, dir);
      assert.equal(nearExpiry.caPem, first.caPem);
      assert.notEqual(nearExpiry.certPem, rotatedSan.certPem);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('in-cluster server mode, port-forward login cookie, and URL consistency', () => {
  it('classifies loopback hosts and sets Secure cookie flag only on HTTPS or non-loopback HTTPS origins', () => {
    assert.equal(isLoopbackHost('127.0.0.1:4700'), true);
    assert.equal(isLoopbackHost('localhost:4700'), true);
    assert.equal(isLoopbackHost('[::1]:4700'), true);
    assert.equal(isLoopbackHost('public.example.invalid'), false);

    const cfg = { publicUrl: 'https://chatstage.demo.svc:4743', trustedProxies: ['10.0.0.0/8'] };
    const portForwardReq = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:4700', origin: 'http://127.0.0.1:4700' } } as never;
    assert.equal(shouldUseSecureCookie(portForwardReq, false, cfg), false);
    assert.equal(shouldUseSecureCookie(portForwardReq, true, cfg), true);

    const proxyHttpsReq = { socket: { remoteAddress: '10.1.2.3' }, headers: { host: '127.0.0.1:4700', 'x-forwarded-proto': 'https' } } as never;
    assert.equal(shouldUseSecureCookie(proxyHttpsReq, false, cfg), true);

    const plainHttpCfg = { publicUrl: 'http://chatstage.demo.svc:4700', trustedProxies: [] };
    const clusterHttpReq = { socket: { remoteAddress: '10.2.3.4' }, headers: { host: 'chatstage.demo.svc:4700' } } as never;
    assert.equal(shouldUseSecureCookie(clusterHttpReq, false, plainHttpCfg), false);
  });

  it('supports port-forward login without Secure, keeps Secure on HTTPS, allows loopback screen, and preserves cluster publicUrl', async () => {
    const ctx = await startInClusterServer({ CHATSTAGE_PUBLIC_GRAPH_ONLY: '1' });
    try {
      assert.ok(ctx.srv.httpsServer && ctx.srv.caPem);

      // Public host still refuses screen when CHATSTAGE_PUBLIC_GRAPH_ONLY=1.
      const pubRoot = await sendHttp(ctx.srv.httpPort, 'GET', '/', { Host: 'public.example.invalid' });
      assert.equal(pubRoot.status, 404);
      const fwdLoopback = await sendHttp(ctx.srv.httpPort, 'GET', '/', {
        Host: `127.0.0.1:${ctx.srv.httpPort}`,
        'X-Forwarded-For': '198.51.100.1',
      });
      assert.equal(fwdLoopback.status, 404);

      // Port-forward loopback access opens screen and issues cookie without Secure.
      const screen = await sendHttp(ctx.srv.httpPort, 'GET', '/', { Host: `127.0.0.1:${ctx.srv.httpPort}` });
      assert.equal(screen.status, 200);

      const xOrigin = await sendHttp(
        ctx.srv.httpPort, 'POST', '/_sim/auth/login',
        { Host: `127.0.0.1:${ctx.srv.httpPort}`, Origin: 'https://evil.example.invalid', 'Content-Type': 'application/json' },
        JSON.stringify({ password: ctx.password }),
      );
      assert.equal(xOrigin.status, 403);

      const httpLogin = await sendHttp(
        ctx.srv.httpPort, 'POST', '/_sim/auth/login',
        { Host: `127.0.0.1:${ctx.srv.httpPort}`, Origin: `http://127.0.0.1:${ctx.srv.httpPort}`, 'Content-Type': 'application/json' },
        JSON.stringify({ password: ctx.password }),
      );
      assert.equal(httpLogin.status, 200);
      const httpCookie = String((httpLogin.headers['set-cookie'] as string[])?.[0] ?? '');
      assert.match(httpCookie, /HttpOnly/);
      assert.match(httpCookie, /SameSite=Strict/);
      assert.doesNotMatch(httpCookie, /;\s*Secure\b/);
      const cookiePair = httpCookie.split(';', 1)[0] ?? '';

      // Signed media URL still uses the configured in-cluster HTTPS publicUrl.
      ctx.srv.context.store.putMedia({
        id: 'med-cluster-1', ownerId: SEED_IDS.wabaId, mimeType: 'text/plain',
        sha256: 'abc', fileSize: 2, data: Buffer.from('ok'), createdAt: Date.now(),
      });
      const signRes = await sendHttp(
        ctx.srv.httpPort, 'POST', '/_sim/media/med-cluster-1/sign',
        { Host: `127.0.0.1:${ctx.srv.httpPort}`, Origin: `http://127.0.0.1:${ctx.srv.httpPort}`, Cookie: cookiePair, 'Content-Type': 'application/json' },
        '{}',
      );
      assert.equal(signRes.status, 200);
      const signed = JSON.parse(signRes.body) as { url: string };
      assert.ok(signed.url.startsWith('https://chatstage.demo.svc:4743/_sim/media/med-cluster-1?'), `unexpected signed URL: ${signed.url}`);

      // Logout clears cookie without Secure over port-forward HTTP.
      const logoutRes = await sendHttp(
        ctx.srv.httpPort, 'POST', '/_sim/auth/logout',
        { Host: `127.0.0.1:${ctx.srv.httpPort}`, Origin: `http://127.0.0.1:${ctx.srv.httpPort}`, Cookie: cookiePair },
      );
      assert.equal(logoutRes.status, 200);
      assert.doesNotMatch(String((logoutRes.headers['set-cookie'] as string[])?.[0] ?? ''), /;\s*Secure\b/);

      // HTTPS listener sets Secure on login cookie and serves Graph/healthz with trusted CA.
      const httpsHealth = await sendHttps(ctx.srv.httpsPort, ctx.srv.caPem, 'GET', '/healthz');
      assert.equal(httpsHealth.status, 200);
      const httpsLogin = await sendHttps(
        ctx.srv.httpsPort, ctx.srv.caPem, 'POST', '/_sim/auth/login',
        { Host: `127.0.0.1:${ctx.srv.httpsPort}`, Origin: `https://127.0.0.1:${ctx.srv.httpsPort}`, 'Content-Type': 'application/json' },
        JSON.stringify({ password: ctx.password }),
      );
      assert.equal(httpsLogin.status, 200);
      assert.match(String((httpsLogin.headers['set-cookie'] as string[])?.[0] ?? ''), /;\s*Secure\b/);
    } finally {
      await ctx.cleanup();
    }
  });

  it('allows both http and https webhooks to in-cluster services only when listed in outboundHosts', async () => {
    const resolveCluster = async () => [{ address: '10.96.10.20', family: 4 as const }];
    await assert.rejects(
      () => validateOutboundTarget('http://app.app-test.svc:8080/webhook', 'server', [], resolveCluster),
      /HTTP is blocked/,
    );
    await assert.rejects(
      () => validateOutboundTarget('https://app.app-test.svc:8443/webhook', 'server', [], resolveCluster),
      /blocked address/,
    );
    const httpOk = await validateOutboundTarget('http://app.app-test.svc:8080/webhook', 'server', ['app.app-test.svc'], resolveCluster);
    assert.equal(httpOk.pinnedAddress, '10.96.10.20');
    const httpsOk = await validateOutboundTarget('https://app.app-test.svc:8443/webhook', 'server', ['*.app-test.svc'], resolveCluster);
    assert.equal(httpsOk.pinnedAddress, '10.96.10.20');
  });
});
