import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { describe, it } from 'node:test';
import { createSimServer } from '../../src/core/server.ts';

async function withReceiver(
  handler: (url: URL, method: string) => { status: number; body: string },
  fn: (receiverUrl: string) => Promise<void>,
): Promise<void> {
  const srv: Server = createServer((req, res) => {
    const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
    const out = handler(parsed, req.method ?? 'GET');
    res.writeHead(out.status, { 'Content-Type': 'text/plain' });
    res.end(out.body);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const addr = srv.address();
  const port = addr && typeof addr === 'object' ? addr.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}/webhook`);
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
}

async function withServer(fn: (baseUrl: string, srv: Awaited<ReturnType<typeof createSimServer>>) => Promise<void>): Promise<void> {
  const srv = await createSimServer({
    dbPath: ':memory:',
    skipTls: true,
    config: { mode: 'local', httpPort: 0, enableHttps: false, logRequests: false },
  });
  try {
    await fn(`http://127.0.0.1:${srv.httpPort}`, srv);
  } finally {
    await srv.close();
  }
}

describe('/_sim/connect', () => {
  it('returns channel values in order, reuses minted tokens, and replaces revoked tokens', async () => {
    await withServer(async (base, srv) => {
      const r1 = await fetch(`${base}/_sim/connect`);
      assert.equal(r1.status, 200);
      const c1 = await r1.json() as {
        graph_url: string;
        graph_http_url: string | null;
        ca_url: string | null;
        channels: Array<{ channel: string; connected: boolean; values: Array<{ key: string; value: string; secret: boolean }> }>;
      };
      assert.ok(c1.graph_url.startsWith('http'));
      assert.equal(c1.graph_http_url, null);
      assert.equal(c1.channels.length, 3);

      const wa = c1.channels.find((c) => c.channel === 'whatsapp')!;
      const ms = c1.channels.find((c) => c.channel === 'messenger')!;
      const ig = c1.channels.find((c) => c.channel === 'instagram')!;

      assert.deepEqual(wa.values.map((v) => v.key), ['phone_number_id', 'waba_id', 'access_token', 'app_secret', 'app_id']);
      assert.deepEqual(ms.values.map((v) => v.key), ['page_id', 'page_access_token', 'app_secret', 'app_id']);
      assert.deepEqual(ig.values.map((v) => v.key), ['ig_account_id', 'access_token', 'app_secret', 'app_id']);

      const waToken1 = wa.values.find((v) => v.key === 'access_token')!.value;

      // Second call reuses the exact same token
      const r2 = await fetch(`${base}/_sim/connect`);
      const c2 = await r2.json() as typeof c1;
      const waToken2 = c2.channels.find((c) => c.channel === 'whatsapp')!.values.find((v) => v.key === 'access_token')!.value;
      assert.equal(waToken2, waToken1);

      // Revoke token -> next call replaces it
      const tok = srv.context.store.getToken(waToken1)!;
      srv.context.store.putToken({ ...tok, isValid: false });

      const r3 = await fetch(`${base}/_sim/connect`);
      const c3 = await r3.json() as typeof c1;
      const waToken3 = c3.channels.find((c) => c.channel === 'whatsapp')!.values.find((v) => v.key === 'access_token')!.value;
      assert.notEqual(waToken3, waToken1);
    });
  });

  it('checks reachability, connects via hub.challenge, rejects wrong token, and disconnects cleanly', async () => {
    await withServer(async (base) => {
      await withReceiver((url) => {
        if (url.searchParams.get('hub.verify_token') === 'good-secret') {
          return { status: 200, body: url.searchParams.get('hub.challenge') ?? '' };
        }
        return { status: 403, body: 'forbidden' };
      }, async (receiverUrl) => {
        // Check reachability
        const checkRes = await fetch(`${base}/_sim/connect/whatsapp/check`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callback_url: receiverUrl }),
        });
        assert.equal(checkRes.status, 200);
        const check = await checkRes.json() as { reachable: boolean; http_status: number; duration_ms: number };
        assert.equal(check.reachable, true);
        assert.equal(typeof check.http_status, 'number');

        // Wrong verify token -> 400 wrong_verify_token
        const badRes = await fetch(`${base}/_sim/connect/whatsapp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callback_url: receiverUrl, verify_token: 'bad-secret' }),
        });
        assert.equal(badRes.status, 400);
        const bad = await badRes.json() as { error: { code: string; http_status?: number } };
        assert.equal(bad.error.code, 'wrong_verify_token');
        assert.equal(bad.error.http_status, 403);

        // Invalid URL -> 400 invalid_url
        const invalidRes = await fetch(`${base}/_sim/connect/whatsapp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callback_url: 'not-a-url', verify_token: 'good-secret' }),
        });
        assert.equal(invalidRes.status, 400);
        const inv = await invalidRes.json() as { error: { code: string } };
        assert.equal(inv.error.code, 'invalid_url');

        // Connect with right verify token -> 200 connected: true
        const okRes = await fetch(`${base}/_sim/connect/whatsapp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callback_url: receiverUrl, verify_token: 'good-secret' }),
        });
        assert.equal(okRes.status, 200);
        const ok = await okRes.json() as { connected: boolean; duration_ms: number };
        assert.equal(ok.connected, true);

        const stateRes = await fetch(`${base}/_sim/connect`);
        const state = await stateRes.json() as { channels: Array<{ channel: string; connected: boolean; callback_url: string | null }> };
        const wa = state.channels.find((c) => c.channel === 'whatsapp')!;
        assert.equal(wa.connected, true);
        assert.equal(wa.callback_url, receiverUrl);

        // Disconnect
        const delRes = await fetch(`${base}/_sim/connect/whatsapp`, { method: 'DELETE' });
        assert.equal(delRes.status, 200);
        const state2 = await (await fetch(`${base}/_sim/connect`)).json() as typeof state;
        assert.equal(state2.channels.find((c) => c.channel === 'whatsapp')!.connected, false);
      });
    });
  });
});
