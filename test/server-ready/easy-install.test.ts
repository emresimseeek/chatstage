// Tests for easy-install features: auto-generated server-mode secrets, public /ca.pem endpoint,
// and plain-language startup error helpers.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig } from '../../src/core/config.ts';
import { createSimServer } from '../../src/core/server.ts';
import { checkNodeVersion, formatStartupError } from '../../src/core/startup-error.ts';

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

describe('auto-generated server secrets', () => {
  it('generates password and control-key once, keeps them across restarts, sets mode 0600, and never exposes them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chatstage-autogen-'));
    try {
      const cfg = loadConfig({
        CHATSTAGE_MODE: 'server',
        CHATSTAGE_HTTP_PORT: '0',
        CHATSTAGE_HTTPS_PORT: '0',
        CHATSTAGE_HTTPS_ENABLED: '1',
        CHATSTAGE_DATA: dir,
        CHATSTAGE_LOG_REQUESTS: '0',
      });
      const srv1 = await createSimServer({ config: cfg, dbPath: join(dir, 's.sqlite') });
      const pwPath = join(dir, 'password');
      const keyPath = join(dir, 'control-key');
      let pw1 = '';
      let key1 = '';
      try {
        assert.ok(existsSync(pwPath), 'password file should be created');
        assert.ok(existsSync(keyPath), 'control-key file should be created');
        pw1 = readFileSync(pwPath, 'utf8').trim();
        key1 = readFileSync(keyPath, 'utf8').trim();
        assert.ok(pw1.length >= 24, 'generated password must be strong');
        assert.ok(key1.length >= 24, 'generated control key must be strong');
        assert.notEqual(pw1, key1);

        if (process.platform !== 'win32') {
          assert.equal(statSync(pwPath).mode & 0o777, 0o600);
          assert.equal(statSync(keyPath).mode & 0o777, 0o600);
        }

        const loginRes = await sendHttp(
          srv1.httpPort, 'POST', '/_sim/auth/login',
          { Host: `127.0.0.1:${srv1.httpPort}`, Origin: `http://127.0.0.1:${srv1.httpPort}`, 'Content-Type': 'application/json' },
          JSON.stringify({ password: pw1 }),
        );
        assert.equal(loginRes.status, 200);
        assert.ok(!loginRes.body.includes(pw1));
        assert.ok(!loginRes.body.includes(key1));

        const secretsRes = await sendHttp(
          srv1.httpPort, 'GET', '/_sim/secrets',
          { Authorization: `Bearer ${key1}` },
        );
        assert.equal(secretsRes.status, 200);
        assert.ok(!secretsRes.body.includes(pw1));
        assert.ok(!secretsRes.body.includes(key1));
      } finally {
        await srv1.close();
      }

      const srv2 = await createSimServer({ config: cfg, dbPath: join(dir, 's.sqlite') });
      try {
        assert.equal(readFileSync(pwPath, 'utf8').trim(), pw1);
        assert.equal(readFileSync(keyPath, 'utf8').trim(), key1);
        const res = await sendHttp(srv2.httpPort, 'GET', '/_sim/health', { Authorization: `Bearer ${key1}` });
        assert.equal(res.status, 200);
      } finally {
        await srv2.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prefers explicit CHATSTAGE_PASSWORD_FILE and CHATSTAGE_CONTROL_KEY_FILE over generated files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chatstage-explicit-'));
    try {
      const explicitPw = 'explicit-password-value-1234';
      const explicitKey = 'explicit-control-key-value-5678';
      const pwFile = join(dir, 'custom-pw');
      const keyFile = join(dir, 'custom-key');
      writeFileSync(pwFile, explicitPw, 'utf8');
      writeFileSync(keyFile, explicitKey, 'utf8');

      const cfg = loadConfig({
        CHATSTAGE_MODE: 'server',
        CHATSTAGE_HTTP_PORT: '0',
        CHATSTAGE_DATA: dir,
        CHATSTAGE_PASSWORD_FILE: pwFile,
        CHATSTAGE_CONTROL_KEY_FILE: keyFile,
        CHATSTAGE_LOG_REQUESTS: '0',
      });
      const srv = await createSimServer({ config: cfg, dbPath: join(dir, 's.sqlite') });
      try {
        assert.equal(existsSync(join(dir, 'password')), false);
        assert.equal(existsSync(join(dir, 'control-key')), false);
        const res = await sendHttp(srv.httpPort, 'GET', '/_sim/health', { Authorization: `Bearer ${explicitKey}` });
        assert.equal(res.status, 200);
        const loginRes = await sendHttp(
          srv.httpPort, 'POST', '/_sim/auth/login',
          { Host: `127.0.0.1:${srv.httpPort}`, Origin: `http://127.0.0.1:${srv.httpPort}`, 'Content-Type': 'application/json' },
          JSON.stringify({ password: explicitPw }),
        );
        assert.equal(loginRes.status, 200);
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('public /ca.pem endpoint', () => {
  it('serves only the public CA certificate in both local and server modes including publicGraphOnly', async () => {
    const localDir = mkdtempSync(join(tmpdir(), 'chatstage-ca-local-'));
    try {
      const cfg = loadConfig({
        CHATSTAGE_MODE: 'local',
        CHATSTAGE_HTTP_PORT: '0',
        CHATSTAGE_HTTPS_PORT: '0',
        CHATSTAGE_DATA: localDir,
        CHATSTAGE_LOG_REQUESTS: '0',
      });
      const srv = await createSimServer({ config: cfg, dbPath: join(localDir, 's.sqlite') });
      try {
        const res = await sendHttp(srv.httpPort, 'GET', '/ca.pem');
        assert.equal(res.status, 200);
        assert.match(String(res.headers['content-type'] ?? ''), /application\/x-pem-file/);
        assert.match(res.body, /BEGIN CERTIFICATE/);
        assert.doesNotMatch(res.body, /PRIVATE KEY/);
        assert.equal(res.body, srv.caPem);

        const head = await sendHttp(srv.httpPort, 'HEAD', '/ca.pem');
        assert.equal(head.status, 200);
        assert.equal(head.body, '');
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(localDir, { recursive: true, force: true });
    }

    const serverDir = mkdtempSync(join(tmpdir(), 'chatstage-ca-server-'));
    try {
      const cfg = loadConfig({
        CHATSTAGE_MODE: 'server',
        CHATSTAGE_HTTP_PORT: '0',
        CHATSTAGE_HTTPS_PORT: '0',
        CHATSTAGE_HTTPS_ENABLED: '1',
        CHATSTAGE_PUBLIC_GRAPH_ONLY: '1',
        CHATSTAGE_DATA: serverDir,
        CHATSTAGE_LOG_REQUESTS: '0',
      });
      const srv = await createSimServer({ config: cfg, dbPath: join(serverDir, 's.sqlite') });
      try {
        const res = await sendHttp(srv.httpPort, 'GET', '/ca.pem', { Host: 'public.example.invalid' });
        assert.equal(res.status, 200);
        assert.match(res.body, /BEGIN CERTIFICATE/);
        assert.doesNotMatch(res.body, /PRIVATE KEY/);
        assert.equal(res.body, srv.caPem);
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(serverDir, { recursive: true, force: true });
    }

    const noHttpsDir = mkdtempSync(join(tmpdir(), 'chatstage-ca-off-'));
    try {
      const cfg = loadConfig({
        CHATSTAGE_MODE: 'server',
        CHATSTAGE_HTTP_PORT: '0',
        CHATSTAGE_HTTPS_ENABLED: '0',
        CHATSTAGE_DATA: noHttpsDir,
        CHATSTAGE_LOG_REQUESTS: '0',
      });
      const srv = await createSimServer({ config: cfg, dbPath: join(noHttpsDir, 's.sqlite') });
      try {
        const res = await sendHttp(srv.httpPort, 'GET', '/ca.pem');
        assert.equal(res.status, 404);
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(noHttpsDir, { recursive: true, force: true });
    }
  });
});

describe('startup error formatting', () => {
  it('explains wrong Node version, taken port, and unwritable data folder', () => {
    assert.throws(() => checkNodeVersion('24.19.0'), /Node\.js 26.*Docker/);
    assert.doesNotThrow(() => checkNodeVersion('26.14.0'));

    const portErr = Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE', port: 4700 });
    assert.match(formatStartupError(portErr), /Port 4700 is already in use.*CHATSTAGE_HTTP_PORT/);

    const dirErr = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    assert.match(formatStartupError(dirErr, { dataDir: '/data' }), /Data folder "\/data" is not writable.*CHATSTAGE_DATA/);
  });
});
