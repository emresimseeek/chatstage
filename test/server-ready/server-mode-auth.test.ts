// End-to-end tests for server-mode login, session lifecycle, CSRF origin checks,
// login rate limiting, trusted proxy X-Forwarded-For handling, and OAuth dialog gating.
// Uses local loopback HTTP only (no network, no sleep).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig } from '../../src/core/config.ts';
import { createSimServer, type SimServerInstance } from '../../src/core/server.ts';
import { SEED_IDS } from '../../seed/index.ts';

interface HttpRes {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function sendHttp(
  port: number,
  method: string,
  path: string,
  options: { headers?: Record<string, string>; body?: string } = {},
): Promise<HttpRes> {
  return new Promise((resolve, reject) => {
    const bodyBuf = options.body !== undefined ? Buffer.from(options.body, 'utf8') : undefined;
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (bodyBuf && !headers['Content-Length'] && !headers['content-length']) {
      headers['Content-Length'] = String(bodyBuf.byteLength);
    }
    const req = httpRequest({ hostname: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function extractCookiePair(headers: Record<string, string | string[] | undefined>): string {
  const raw = headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  assert.ok(first, 'expected Set-Cookie header');
  return first.split(';', 1)[0] ?? '';
}

async function startServer(extraEnv: Record<string, string>, password = 'server-auth-password-12345'): Promise<{
  srv: SimServerInstance;
  dir: string;
  password: string;
  cleanup(): Promise<void>;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'chatstage-auth-'));
  const pwPath = join(dir, 'pw.txt');
  writeFileSync(pwPath, password, 'utf8');
  const cfg = loadConfig({
    CHATSTAGE_MODE: 'server',
    CHATSTAGE_HTTP_PORT: '0',
    CHATSTAGE_DATA: dir,
    CHATSTAGE_PASSWORD_FILE: pwPath,
    CHATSTAGE_PUBLIC_URL: 'https://public.example.invalid',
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

describe('server mode HTTP login, session, CSRF and dialog gate', () => {
  it('enforces login, hardened session cookie, logout, same-origin CSRF and dialog gate', async () => {
    const ctx = await startServer({ CHATSTAGE_TRUSTED_PROXIES: '127.0.0.1' });
    try {
      const port = ctx.srv.httpPort;

      // Cross-origin login is refused.
      const xOriginLogin = await sendHttp(port, 'POST', '/_sim/auth/login', {
        headers: { Host: 'public.example.invalid', Origin: 'https://evil.example.invalid', 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: ctx.password }),
      });
      assert.equal(xOriginLogin.status, 403);

      // Wrong password returns 401 and sets no cookie.
      const badLogin = await sendHttp(port, 'POST', '/_sim/auth/login', {
        headers: {
          Host: 'public.example.invalid',
          Origin: 'https://public.example.invalid',
          'X-Forwarded-For': '203.0.113.10',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password: 'wrong-password-12345' }),
      });
      assert.equal(badLogin.status, 401);
      assert.equal(badLogin.headers['set-cookie'], undefined);

      // Bogus session cookie cannot read /_sim/secrets.
      const bogus = await sendHttp(port, 'GET', '/_sim/secrets', {
        headers: { Host: 'public.example.invalid', Cookie: 'chatstage_session=not-a-valid-session' },
      });
      assert.equal(bogus.status, 401);

      // Correct password from a fresh client IP issues hardened session cookie.
      const okLogin = await sendHttp(port, 'POST', '/_sim/auth/login', {
        headers: {
          Host: 'public.example.invalid',
          Origin: 'https://public.example.invalid',
          'X-Forwarded-For': '203.0.113.11',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password: ctx.password }),
      });
      assert.equal(okLogin.status, 200);
      const setCookie = Array.isArray(okLogin.headers['set-cookie']) ? okLogin.headers['set-cookie'][0] : okLogin.headers['set-cookie'];
      assert.match(setCookie ?? '', /HttpOnly/);
      assert.match(setCookie ?? '', /Secure/);
      assert.match(setCookie ?? '', /SameSite=Strict/);
      const cookie = extractCookiePair(okLogin.headers);

      // Session cookie grants access to /_sim/secrets.
      const secretsRes = await sendHttp(port, 'GET', '/_sim/secrets', {
        headers: { Host: 'public.example.invalid', Cookie: cookie },
      });
      assert.equal(secretsRes.status, 200);

      // Cross-origin state-changing control request with session cookie is blocked.
      const xOriginReset = await sendHttp(port, 'POST', '/_sim/reset', {
        headers: {
          Host: 'public.example.invalid',
          Origin: 'https://evil.example.invalid',
          Cookie: cookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ mode: 'minimal' }),
      });
      assert.equal(xOriginReset.status, 403);

      // Dialog gate: unauth GET/cancel return 401; auth GET returns 200; cross-origin submit returns 403.
      const dialogQuery = `?client_id=${SEED_IDS.appId}&redirect_uri=https://www.facebook.com/connect/login_success.html&state=s1`;
      const dialogUnauth = await sendHttp(port, 'GET', `/dialog/oauth${dialogQuery}`, {
        headers: { Host: 'public.example.invalid' },
      });
      assert.equal(dialogUnauth.status, 401);
      assert.match(dialogUnauth.body, /oauth-gate\.js/);

      const cancelUnauth = await sendHttp(port, 'POST', '/oauth/dialog/cancel', {
        headers: { Host: 'public.example.invalid' },
      });
      assert.equal(cancelUnauth.status, 401);

      const dialogAuth = await sendHttp(port, 'GET', `/dialog/oauth${dialogQuery}`, {
        headers: { Host: 'public.example.invalid', Cookie: cookie },
      });
      assert.equal(dialogAuth.status, 200);
      assert.doesNotMatch(dialogAuth.body, /oauth-gate\.js/);

      const xOriginSubmit = await sendHttp(port, 'POST', '/oauth/dialog/submit', {
        headers: {
          Host: 'public.example.invalid',
          Origin: 'https://evil.example.invalid',
          Cookie: cookie,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      assert.equal(xOriginSubmit.status, 403);

      // Logout revokes the session.
      const logoutRes = await sendHttp(port, 'POST', '/_sim/auth/logout', {
        headers: { Host: 'public.example.invalid', Origin: 'https://public.example.invalid', Cookie: cookie },
      });
      assert.equal(logoutRes.status, 200);
      const afterLogout = await sendHttp(port, 'GET', '/_sim/secrets', {
        headers: { Host: 'public.example.invalid', Cookie: cookie },
      });
      assert.equal(afterLogout.status, 401);
    } finally {
      await ctx.cleanup();
    }
  });
});

describe('server mode rate limit and proxy trust', () => {
  it('ignores X-Forwarded-For from untrusted peers and isolates IPs when proxy is trusted', async () => {
    const untrusted = await startServer({});
    try {
      const first = await sendHttp(untrusted.srv.httpPort, 'POST', '/_sim/auth/login', {
        headers: {
          Host: 'public.example.invalid',
          Origin: 'https://public.example.invalid',
          'X-Forwarded-For': '203.0.113.1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password: 'wrong-password-12345' }),
      });
      assert.equal(first.status, 401);

      // Untrusted peer cannot evade progressive slow-down by rotating X-Forwarded-For.
      const throttled = await sendHttp(untrusted.srv.httpPort, 'POST', '/_sim/auth/login', {
        headers: {
          Host: 'public.example.invalid',
          Origin: 'https://public.example.invalid',
          'X-Forwarded-For': '203.0.113.99',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password: untrusted.password }),
      });
      assert.equal(throttled.status, 429);
    } finally {
      await untrusted.cleanup();
    }

    const trusted = await startServer({ CHATSTAGE_TRUSTED_PROXIES: '127.0.0.1' });
    try {
      const first = await sendHttp(trusted.srv.httpPort, 'POST', '/_sim/auth/login', {
        headers: {
          Host: 'public.example.invalid',
          Origin: 'https://public.example.invalid',
          'X-Forwarded-For': '203.0.113.50',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password: 'wrong-password-12345' }),
      });
      assert.equal(first.status, 401);

      const throttledIp = await sendHttp(trusted.srv.httpPort, 'POST', '/_sim/auth/login', {
        headers: {
          Host: 'public.example.invalid',
          Origin: 'https://public.example.invalid',
          'X-Forwarded-For': '203.0.113.50',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password: trusted.password }),
      });
      assert.equal(throttledIp.status, 429);

      const otherIp = await sendHttp(trusted.srv.httpPort, 'POST', '/_sim/auth/login', {
        headers: {
          Host: 'public.example.invalid',
          Origin: 'https://public.example.invalid',
          'X-Forwarded-For': '203.0.113.51',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password: trusted.password }),
      });
      assert.equal(otherIp.status, 200);
    } finally {
      await trusted.cleanup();
    }
  });
});
