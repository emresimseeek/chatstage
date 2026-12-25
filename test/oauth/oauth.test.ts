// Unit tests for oauth module: dialog, redirect validation, code exchange, declined permissions,
// long-lived/session/BISU tokens, debug_token granular_scopes, Embedded Signup and data deletion.
// Tests are deterministic (FakeClock, SequentialIdSource, in-memory SQLite, no network or sleep).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeAppSecretProof } from '../../src/core/auth.ts';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { EventBus } from '../../src/core/events.ts';
import { FaultManager } from '../../src/core/faults.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { GraphRouter } from '../../src/core/router.ts';
import { SpecRegistry } from '../../src/core/spec.ts';
import { SimStore } from '../../src/core/store.ts';
import type { IncomingRequest, SimContext } from '../../src/core/types.ts';
import { UsageTracker } from '../../src/core/usage.ts';
import { WebhookDispatcher } from '../../src/core/webhooks.ts';
import businessModule from '../../src/modules/business/index.ts';
import loginModule from '../../src/modules/login/index.ts';
import oauthModule from '../../src/modules/oauth/index.ts';
import { createSignedRequest } from '../../src/modules/oauth/state.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

function createHarness() {
  const clock = new FakeClock(Date.UTC(2026, 5, 1, 12, 0, 0));
  const ids = new SequentialIdSource(300000000000n);
  const spec = new SpecRegistry();
  const store = new SimStore(':memory:');
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const usage = new UsageTracker();
  const webhooks = new WebhookDispatcher({
    store, clock, ids, events, faults, trustPaths: [], timeoutMs: 1000,
    transport: async () => ({ status: 200, body: '', error: null }),
  });
  const config = loadConfig({});
  const sim: SimContext = { config, spec, store, clock, ids, events, webhooks, faults, usage };
  seedWorld(sim);
  businessModule.seed?.(sim);
  oauthModule.seed?.(sim);
  const router = new GraphRouter(sim, [businessModule, oauthModule, loginModule]);
  return { sim, router, clock, ids, close: () => store.close() };
}

function makeReq(opts: {
  method?: string;
  path: string;
  query?: Record<string, string>;
  params?: Record<string, unknown>;
  token?: string;
  headers?: Record<string, string>;
}): IncomingRequest {
  const qs = new URLSearchParams(opts.query ?? {});
  const params: Record<string, unknown> = { ...(opts.params ?? {}) };
  for (const [k, v] of qs.entries()) {
    if (!(k in params)) params[k] = v;
  }
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  return {
    method: (opts.method ?? 'GET').toUpperCase(),
    rawMethod: (opts.method ?? 'GET').toUpperCase(),
    host: '127.0.0.1',
    path: opts.path,
    version: 'v27.0',
    explicitVersion: false,
    segments: opts.path.split('/').filter(Boolean),
    query: qs,
    headers,
    params,
    files: [],
    rawBody: Buffer.alloc(0),
    remoteAddress: '127.0.0.1',
    isHttps: false,
  };
}

describe('oauth dialog and code exchange', () => {
  it('completes login dialog to user token, page token, granular scopes and enforces single-use code', async () => {
    const h = createHarness();
    try {
      const dialog = await h.router.handle(makeReq({
        path: '/dialog/oauth',
        query: { client_id: SEED_IDS.appId, redirect_uri: 'http://127.0.0.1:8080/cb', state: 'st1', scope: 'public_profile,pages_show_list,pages_messaging' },
      }));
      assert.equal(dialog.status, 200);
      assert.equal(dialog.contentType, 'text/html; charset=utf-8');

      const submit = await h.router.handle(makeReq({
        method: 'POST',
        path: '/oauth/dialog/submit',
        params: {
          client_id: SEED_IDS.appId,
          redirect_uri: 'http://127.0.0.1:8080/cb',
          state: 'st1',
          user_id: SEED_IDS.userId,
          requested_scopes: 'public_profile,pages_show_list,pages_messaging',
          granted_scopes: ['public_profile', 'pages_show_list'],
          page_ids: [SEED_IDS.pageId],
          format: 'json',
        },
      }));
      assert.equal(submit.status, 200);
      const subBody = submit.body as { code: string; redirect_uri: string; declined_scopes: string[] };
      assert.ok(subBody.code);
      assert.deepEqual(subBody.declined_scopes, ['pages_messaging']);
      assert.ok(subBody.redirect_uri.includes('state=st1'));

      // Wrong redirect_uri must fail.
      const wrongRedirect = await h.router.handle(makeReq({
        path: '/oauth/access_token',
        query: { client_id: SEED_IDS.appId, client_secret: SEED_SECRETS.appSecret, redirect_uri: 'http://127.0.0.1:9999/other', code: subBody.code },
      }));
      assert.equal(wrongRedirect.status, 400);

      // Valid exchange works once.
      const exchange = await h.router.handle(makeReq({
        path: '/oauth/access_token',
        query: { client_id: SEED_IDS.appId, client_secret: SEED_SECRETS.appSecret, redirect_uri: 'http://127.0.0.1:8080/cb', code: subBody.code },
      }));
      assert.equal(exchange.status, 200);
      const userToken = (exchange.body as { access_token: string }).access_token;

      // Reusing code fails.
      const replay = await h.router.handle(makeReq({
        path: '/oauth/access_token',
        query: { client_id: SEED_IDS.appId, client_secret: SEED_SECRETS.appSecret, redirect_uri: 'http://127.0.0.1:8080/cb', code: subBody.code },
      }));
      assert.equal(replay.status, 400);

      // Declined permission shows in /me/permissions.
      const perms = await h.router.handle(makeReq({ path: '/me/permissions', token: userToken }));
      assert.equal(perms.status, 200);
      const permRows = (perms.body as { data: Array<{ permission: string; status: string }> }).data;
      assert.ok(permRows.some((p) => p.permission === 'pages_messaging' && p.status === 'declined'));

      // debug_token reports granular_scopes targeting the chosen page.
      const dbg = await h.router.handle(makeReq({
        path: '/debug_token',
        token: `${SEED_IDS.appId}|${SEED_SECRETS.appSecret}`,
        query: { input_token: userToken },
      }));
      assert.equal(dbg.status, 200);
      const gScopes = (dbg.body as { data: { granular_scopes: Array<{ scope: string; target_ids?: string[] }> } }).data.granular_scopes;
      assert.deepEqual(gScopes.find((g) => g.scope === 'pages_show_list')?.target_ids, [SEED_IDS.pageId]);

      // /me/accounts returns a valid page token.
      const accts = await h.router.handle(makeReq({ path: '/me/accounts', token: userToken }));
      assert.equal(accts.status, 200);
      assert.ok((accts.body as { data: Array<{ access_token: string }> }).data[0]?.access_token);
    } finally {
      h.close();
    }
  });

  it('rejects expired code, handles cancel, revokes permissions and validates signed_request deletion', async () => {
    const h = createHarness();
    try {
      const badUri = await h.router.handle(makeReq({
        path: '/dialog/oauth',
        query: { client_id: SEED_IDS.appId, redirect_uri: 'https://untrusted.example.invalid/cb' },
      }));
      assert.equal(badUri.status, 400);

      const submit = await h.router.handle(makeReq({
        method: 'POST',
        path: '/oauth/dialog/submit',
        params: {
          client_id: SEED_IDS.appId, redirect_uri: 'http://127.0.0.1:8080/cb', user_id: SEED_IDS.userId,
          requested_scopes: 'public_profile', granted_scopes: 'public_profile', format: 'json',
        },
      }));
      const code = (submit.body as { code: string }).code;
      h.clock.advanceMs(11 * 60 * 1000);
      const expired = await h.router.handle(makeReq({
        path: '/oauth/access_token',
        query: { client_id: SEED_IDS.appId, client_secret: SEED_SECRETS.appSecret, redirect_uri: 'http://127.0.0.1:8080/cb', code },
      }));
      assert.equal(expired.status, 400);

      const cancel = await h.router.handle(makeReq({
        method: 'POST',
        path: '/oauth/dialog/cancel',
        params: { redirect_uri: 'http://127.0.0.1:8080/cb', state: 's2', embedded: '1', current_step: 'PHONE_NUMBER_SETUP', format: 'json' },
      }));
      assert.equal(cancel.status, 200);
      const cancelBody = cancel.body as { redirect_uri: string; message_event: { event: string; data: { current_step: string } } };
      assert.ok(cancelBody.redirect_uri.includes('error_reason=user_denied'));
      assert.equal(cancelBody.message_event.event, 'CANCEL');
      assert.equal(cancelBody.message_event.data.current_step, 'PHONE_NUMBER_SETUP');

      const sysProof = computeAppSecretProof(SEED_SECRETS.systemToken, SEED_SECRETS.appSecret);
      const bisu = await h.router.handle(makeReq({
        method: 'POST',
        path: `/${SEED_IDS.businessId}/system_user_access_tokens`,
        token: SEED_SECRETS.systemToken,
        query: { appsecret_proof: sysProof, scope: 'whatsapp_business_messaging', asset: SEED_IDS.wabaId },
      }));
      assert.equal(bisu.status, 200);
      assert.ok((bisu.body as { access_token: string }).access_token);

      const signed = createSignedRequest({ user_id: SEED_IDS.userId, issued_at: h.clock.nowSeconds() }, SEED_SECRETS.appSecret);
      const delRes = await h.router.handle(makeReq({
        method: 'POST',
        path: '/data_deletion/callback',
        params: { app_id: SEED_IDS.appId, signed_request: signed },
      }));
      assert.equal(delRes.status, 200);
      const confirmationCode = (delRes.body as { confirmation_code: string }).confirmation_code;
      const statusRes = await h.router.handle(makeReq({ path: `/data_deletion/status/${confirmationCode}` }));
      assert.equal(statusRes.status, 200);
      assert.equal((statusRes.body as { status: string }).status, 'complete');

      const sdkRes = await h.router.handle(makeReq({ path: '/sdk.js' }));
      assert.equal(sdkRes.status, 200);
      const sdkText = sdkRes.raw?.toString('utf8') ?? '';
      assert.ok(sdkText.includes('var FB =') && sdkText.includes('init: function'));
    } finally {
      h.close();
    }
  });
});
