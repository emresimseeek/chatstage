// Unit tests for general Graph API, OAuth, Business, Messenger and Pages rules (round 3).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { EventBus } from '../../src/core/events.ts';
import { FaultManager } from '../../src/core/faults.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { parseFilteringParam, parseSortParam } from '../../src/core/query.ts';
import { GraphRouter } from '../../src/core/router.ts';
import { SpecRegistry } from '../../src/core/spec.ts';
import { SimStore } from '../../src/core/store.ts';
import type { IncomingRequest, SimContext } from '../../src/core/types.ts';
import { UsageTracker } from '../../src/core/usage.ts';
import { WebhookDispatcher } from '../../src/core/webhooks.ts';
import businessModule from '../../src/modules/business/index.ts';
import loginModule from '../../src/modules/login/index.ts';
import messengerModule from '../../src/modules/messenger/index.ts';
import oauthModule from '../../src/modules/oauth/index.ts';
import pagesModule from '../../src/modules/pages/index.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

function createHarness() {
  const clock = new FakeClock(Date.UTC(2026, 11, 25, 12, 0, 0));
  const ids = new SequentialIdSource(700000000000n);
  const spec = new SpecRegistry();
  const store = new SimStore(':memory:');
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const usage = new UsageTracker();
  const webhooks = new WebhookDispatcher({
    store, clock, ids, events, faults, trustPaths: [], timeoutMs: 1000,
    transport: async () => ({ status: 200, body: '', error: null }),
  });
  const sim: SimContext = { config: loadConfig({}), spec, store, clock, ids, events, webhooks, faults, usage };
  seedWorld(sim);
  const modules = [loginModule, oauthModule, businessModule, messengerModule, pagesModule];
  for (const mod of modules) mod.seed?.(sim);
  return { sim, router: new GraphRouter(sim, modules) };
}

function makeReq(overrides: Partial<IncomingRequest> & { path: string }): IncomingRequest {
  const rawPath = overrides.path;
  const parts = rawPath.split('/').filter(Boolean);
  const first = parts[0];
  const explicitVersion = Boolean(first && /^v\d+\.\d+$/.test(first));
  const version = explicitVersion && first ? first : 'v26.0';
  const segments = explicitVersion ? parts.slice(1) : parts;
  return {
    method: 'GET',
    rawMethod: overrides.method ?? 'GET',
    host: '127.0.0.1',
    version,
    explicitVersion,
    segments,
    query: new URLSearchParams(),
    headers: { authorization: `Bearer ${SEED_SECRETS.systemToken}` },
    params: {},
    files: [],
    rawBody: Buffer.alloc(0),
    remoteAddress: '127.0.0.1',
    isHttps: false,
    ...overrides,
    path: rawPath,
  };
}

describe('round 3 real API general rules', () => {
  it('validates sort and filtering query helpers', () => {
    const allowed = new Set(['id', 'display_phone_number']);
    assert.deepEqual(parseSortParam('id', allowed), { field: 'id', direction: 'ascending', normalized: 'id_ascending' });
    assert.throws(() => parseSortParam('nope', allowed), /Cannot sort by nope_ascending/);
    assert.throws(() => parseFilteringParam('nope', allowed), /param filtering must be an array\./);
    assert.throws(
      () => parseFilteringParam('[{"field":"nope","operator":"EQUAL","value":"x"}]', allowed),
      /Filtering field 'nope' with operation 'equal' is not supported/,
    );
  });

  it('rejects unknown fields on non-WABA nodes, non-edge subfields, and omits unreadable edge modifiers', async () => {
    const { router } = createHarness();
    const res1 = await router.handle(makeReq({
      path: `/v26.0/${SEED_IDS.phoneId}`,
      query: new URLSearchParams({ fields: 'id,nope' }),
    }));
    assert.equal(res1.status, 400);
    assert.match(JSON.stringify(res1.body), /Tried accessing nonexisting field \(nope\)/);

    const res2 = await router.handle(makeReq({
      path: `/v26.0/${SEED_IDS.phoneId}`,
      query: new URLSearchParams({ fields: 'throughput{nope}' }),
    }));
    assert.equal(res2.status, 400);
    assert.match(JSON.stringify(res2.body), /Tried accessing nonexisting field \(nope\)/);

    const res3 = await router.handle(makeReq({
      path: `/v26.0/${SEED_IDS.wabaId}`,
      query: new URLSearchParams({ fields: 'phone_numbers.limit(x)' }),
    }));
    assert.equal(res3.status, 200);
    assert.deepEqual(res3.body, { id: SEED_IDS.wabaId });
  });

  it('handles suppress_http_code, invalid version prefixes, and batch defaults', async () => {
    const { router } = createHarness();
    const sup = await router.handle(makeReq({
      path: '/v26.0/123456789012345',
      query: new URLSearchParams({ suppress_http_code: '1' }),
    }));
    assert.equal(sup.status, 200);
    assert.equal((sup.body as { error: { code: number } }).error.code, 100);

    const badVer = await router.handle(makeReq({ path: `/vX/${SEED_IDS.phoneId}` }));
    assert.equal(badVer.status, 400);
    assert.equal((badVer.body as { error: { code: number } }).error.code, 2500);

    const batchDepends = await router.handle(makeReq({
      method: 'POST',
      path: '/v26.0/',
      headers: { authorization: `Bearer ${SEED_SECRETS.systemToken}`, 'content-type': 'application/json' },
      params: {
        batch: [
          { method: 'GET', name: 'a', relative_url: `${SEED_IDS.phoneId}?fields=id` },
          { method: 'GET', relative_url: '{result=a:$.id}?fields=id' },
        ],
      },
    }));
    assert.equal(batchDepends.status, 200);
    assert.equal((batchDepends.body as unknown[])[0], null);

    const batchHeaders = await router.handle(makeReq({
      method: 'POST',
      path: '/v26.0/',
      headers: { authorization: `Bearer ${SEED_SECRETS.systemToken}`, 'content-type': 'application/json' },
      params: { include_headers: false, batch: [{ method: 'GET', relative_url: `${SEED_IDS.phoneId}?fields=id` }] },
    }));
    const first = (batchHeaders.body as Array<{ headers: unknown[] }>)[0];
    assert.ok(first && first.headers.length > 0);
  });

  it('matches login, oauth, business, pages and messenger round-3 rules', async () => {
    const { router, sim } = createHarness();
    const userOnApp = await router.handle(makeReq({
      path: `/v26.0/${SEED_IDS.appId}/subscriptions`,
      headers: { authorization: `Bearer ${SEED_SECRETS.userToken}` },
    }));
    assert.equal(userOnApp.status, 400);
    assert.equal((userOnApp.body as { error: { code: number } }).error.code, 104);
    assert.equal(userOnApp.headers?.['www-authenticate'], undefined);

    const testUsers = await router.handle(makeReq({
      path: `/v26.0/${SEED_IDS.appId}/accounts/test-users`,
      headers: { authorization: `Bearer ${SEED_IDS.appId}|${SEED_SECRETS.appSecret}` },
    }));
    assert.equal(testUsers.status, 200);

    const badGrant = await router.handle(makeReq({
      path: '/v26.0/oauth/access_token',
      headers: {},
      params: { grant_type: 'nope', client_id: SEED_IDS.appId, client_secret: 'wrong' },
    }));
    assert.equal(badGrant.status, 400);
    assert.equal((badGrant.body as { error: { message: string } }).error.message, "Invalid grant_type: 'nope'. Supported types: authorization_code, client_credentials");

    const badSecret = await router.handle(makeReq({
      path: '/v26.0/oauth/access_token',
      headers: {},
      params: { grant_type: 'client_credentials', client_id: SEED_IDS.appId, client_secret: 'wrong' },
    }));
    assert.equal((badSecret.body as { error: { code: number } }).error.code, 1);

    const badBiz = await router.handle(makeReq({
      path: `/v26.0/${SEED_IDS.wabaId}/assigned_users`,
      query: new URLSearchParams({ business: '1' }),
    }));
    assert.match(JSON.stringify(badBiz.body), /Param business is not a valid business id ID/);

    const tabs = await router.handle(makeReq({ path: `/v26.0/${SEED_IDS.pageId}/tabs`, headers: { authorization: `Bearer ${SEED_SECRETS.pageToken}` } }));
    assert.equal((tabs.body as { error: { error_subcode: number } }).error.error_subcode, 2069033);

    const ratings = await router.handle(makeReq({ path: `/v26.0/${SEED_IDS.pageId}/ratings`, headers: { authorization: `Bearer ${SEED_SECRETS.pageToken}` } }));
    assert.equal((ratings.body as { error: { code: number } }).error.code, 283);

    const badMetric = await router.handle(makeReq({
      path: `/v26.0/${SEED_IDS.pageId}/insights`,
      query: new URLSearchParams({ metric: 'nope' }),
      headers: { authorization: `Bearer ${SEED_SECRETS.limitedPageToken}` },
    }));
    assert.match(JSON.stringify(badMetric.body), /valid insights metric/);

    const conv = await router.handle(makeReq({ path: '/v26.0/t_1', query: new URLSearchParams({ locale: 'tr_TR' }) }));
    assert.equal((conv.body as { error: { code: number; error_subcode: number } }).error.code, 33);
    assert.equal((conv.body as { error: { error_subcode: number } }).error.error_subcode, 1893013);

    const longText = await router.handle(makeReq({
      method: 'POST',
      path: `/v26.0/${SEED_IDS.pageId}/messages`,
      headers: { authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      params: { recipient: { id: '1' }, message: { text: 'x'.repeat(2001) } },
    }));
    assert.match(JSON.stringify(longText.body), /Length of param message\[text\] must be less than or equal to 2000/);

    const badQr = await router.handle(makeReq({
      method: 'POST',
      path: `/v26.0/${SEED_IDS.pageId}/messages`,
      headers: { authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      params: { recipient: { id: '1' }, message: { text: 'x', quick_replies: [{ content_type: 'nope' }] } },
    }));
    assert.match(JSON.stringify(badQr.body), /message\[quick_replies\]\[0\]\[content_type\]/);

    const userMsg = await router.handle(makeReq({
      method: 'POST',
      path: '/v26.0/me/messages',
      headers: { authorization: `Bearer ${SEED_SECRETS.userToken}` },
      params: {},
    }));
    assert.equal((userMsg.body as { error: { error_subcode: number } }).error.error_subcode, 33);

    // Toggle Privacy ToS flag to verify 2018344 error on custom_labels.
    const page = sim.store.getObject(SEED_IDS.pageId)!;
    sim.store.putObject({ ...page, fields: { ...page.fields, inbox_label_tos_accepted: false } });
    const labels = await router.handle(makeReq({
      path: `/v26.0/${SEED_IDS.pageId}/custom_labels`,
      headers: { authorization: `Bearer ${SEED_SECRETS.pageToken}` },
    }));
    assert.equal((labels.body as { error: { code: number; error_subcode: number } }).error.code, 2);
    assert.equal((labels.body as { error: { error_subcode: number } }).error.error_subcode, 2018344);
  });
});
