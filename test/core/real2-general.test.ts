// Unit tests for general Graph API rules aligned with recorded real API responses (round 2).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { EventBus } from '../../src/core/events.ts';
import { FaultManager } from '../../src/core/faults.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { parseLimit } from '../../src/core/paging.ts';
import { GraphRouter } from '../../src/core/router.ts';
import { SpecRegistry } from '../../src/core/spec.ts';
import { SimStore } from '../../src/core/store.ts';
import type { IncomingRequest, SimContext } from '../../src/core/types.ts';
import { UsageTracker } from '../../src/core/usage.ts';
import { validateEndpointParams } from '../../src/core/validate.ts';
import { WebhookDispatcher } from '../../src/core/webhooks.ts';
import adsModule from '../../src/modules/ads/index.ts';
import audiencesModule from '../../src/modules/audiences/index.ts';
import businessModule from '../../src/modules/business/index.ts';
import instagramModule from '../../src/modules/instagram/index.ts';
import loginModule from '../../src/modules/login/index.ts';
import messengerModule from '../../src/modules/messenger/index.ts';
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
    store,
    clock,
    ids,
    events,
    faults,
    trustPaths: [],
    timeoutMs: 1000,
    transport: async () => ({ status: 200, body: '', error: null }),
  });
  const sim: SimContext = { config: loadConfig({}), spec, store, clock, ids, events, webhooks, faults, usage };
  seedWorld(sim);
  businessModule.seed?.(sim);
  pagesModule.seed?.(sim);
  messengerModule.seed?.(sim);
  adsModule.seed?.(sim);
  const router = new GraphRouter(sim, [
    businessModule,
    loginModule,
    pagesModule,
    messengerModule,
    instagramModule,
    adsModule,
    audiencesModule,
  ]);
  return { sim, router, close: () => store.close() };
}

function makeReq(
  method: string,
  pathWithQuery: string,
  token?: string,
  body?: Record<string, unknown>,
): IncomingRequest {
  const url = new URL(`http://127.0.0.1:4700${pathWithQuery}`);
  const parts = url.pathname.split('/').filter(Boolean);
  const hasVer = Boolean(parts[0] && /^v\d+\.\d+$/.test(parts[0]));
  const version = hasVer && parts[0] ? parts[0] : 'v26.0';
  const segments = hasVer ? parts.slice(1) : parts;
  const params: Record<string, unknown> = {};
  for (const [k, v] of url.searchParams.entries()) params[k] = v;
  if (body) Object.assign(params, body);
  return {
    method,
    rawMethod: method,
    host: '127.0.0.1',
    path: url.pathname,
    version,
    explicitVersion: hasVer,
    segments,
    query: url.searchParams,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    params,
    files: [],
    rawBody: Buffer.from(body ? JSON.stringify(body) : '', 'utf8'),
    remoteAddress: '127.0.0.1',
    isHttps: false,
  };
}

describe('real2-general rules', () => {
  it('validates spec params with case-insensitive enums and scalar-to-list coercion', () => {
    const spec = new SpecRegistry();
    const ok = validateEndpointParams(spec, 'Page', 'conversations', 'GET', { platform: 'messenger' });
    assert.equal(ok?.platform, 'messenger');
    assert.throws(
      () => validateEndpointParams(spec, 'Page', 'subscribed_apps', 'POST', { subscribed_fields: 'nope' }),
      /Param subscribed_fields\[0\] must be one of \{/,
    );
    assert.throws(
      () => validateEndpointParams(spec, 'AdAccount', 'campaigns', 'POST', { name: 'x' }),
      /\(#100\) The parameter special_ad_categories is required\./,
    );
  });

  it('handles limit, unknown fields, and non-readable edges', async () => {
    assert.equal(parseLimit('-1'), 25);
    assert.equal(parseLimit('0'), 0);
    assert.equal(parseLimit('abc'), 0);

    const h = createHarness();
    try {
      const twoUnknown = await h.router.handle(makeReq('GET', `/v26.0/${SEED_IDS.wabaId}?fields=nope,nada`, SEED_SECRETS.systemToken));
      assert.equal(twoUnknown.status, 200);
      assert.deepEqual(twoUnknown.body, { id: SEED_IDS.wabaId });

      const nestedUnknown = await h.router.handle(makeReq('GET', `/v26.0/${SEED_IDS.wabaId}?fields=phone_numbers{nope}`, SEED_SECRETS.systemToken));
      assert.equal(nestedUnknown.status, 200);
      const nestedBody = nestedUnknown.body as { phone_numbers?: { data: Array<{ id: string }> } };
      assert.equal(nestedBody.phone_numbers?.data[0]?.id, SEED_IDS.phoneId);

      const singleUnknown = await h.router.handle(makeReq('GET', `/v26.0/${SEED_IDS.wabaId}?fields=nope`, SEED_SECRETS.systemToken));
      assert.equal(singleUnknown.status, 400);
      assert.match(JSON.stringify(singleUnknown.body), /Tried accessing nonexisting field \(nope\)/);

      const getMsgEdge = await h.router.handle(makeReq('GET', `/v26.0/${SEED_IDS.phoneId}/messages`, SEED_SECRETS.systemToken));
      assert.equal(getMsgEdge.status, 400);
      assert.match(JSON.stringify(getMsgEdge.body), /Tried accessing nonexisting field \(messages\)/);
      assert.ok(getMsgEdge.headers?.['www-authenticate']);

      const getUnknownEdge = await h.router.handle(makeReq('GET', `/v26.0/${SEED_IDS.phoneId}/nope`, SEED_SECRETS.systemToken));
      assert.equal(getUnknownEdge.status, 400);
      assert.match(JSON.stringify(getUnknownEdge.body), /Unknown path components: \/nope/);
    } finally {
      h.close();
    }
  });

  it('enforces app token, ad account, search, batch, and role rules', async () => {
    const h = createHarness();
    try {
      const appToken = `${SEED_IDS.appId}|${SEED_SECRETS.appSecret}`;
      const appMe = await h.router.handle(makeReq('GET', '/v26.0/me', appToken));
      assert.equal(appMe.status, 400);
      assert.equal((appMe.body as { error: { code: number } }).error.code, 2500);

      const appWaba = await h.router.handle(makeReq('GET', `/v26.0/${SEED_IDS.wabaId}`, appToken));
      assert.equal(appWaba.status, 401);
      assert.equal((appWaba.body as { error: { code: number } }).error.code, 190);
      assert.equal(appWaba.headers?.['www-authenticate'], undefined);

      const appRoles = await h.router.handle(makeReq('GET', `/v26.0/${SEED_IDS.appId}/roles`, appToken));
      assert.equal(appRoles.status, 200);
      const roleRow = (appRoles.body as { data: Array<{ app_id?: string }> }).data[0];
      assert.equal(roleRow?.app_id, SEED_IDS.appId);

      const appSubBad = await h.router.handle(makeReq('POST', `/v26.0/${SEED_IDS.appId}/subscriptions`, appToken, { object: 'nope', callback_url: 'https://example.com/' }));
      assert.equal(appSubBad.status, 500);
      const subErr = (appSubBad.body as { error: { code: number; is_transient?: boolean; message: string } }).error;
      assert.equal(subErr.code, 1);
      assert.equal(subErr.message, 'An unknown error has occurred.');
      assert.equal(subErr.is_transient, undefined);

      const actUnknown = await h.router.handle(makeReq('GET', '/v26.0/act_1', SEED_SECRETS.userToken));
      assert.equal(actUnknown.status, 403);
      assert.equal((actUnknown.body as { error: { code: number } }).error.code, 200);

      const actCreateUnknown = await h.router.handle(makeReq('POST', '/v26.0/act_1/campaigns', SEED_SECRETS.userToken, { name: 'x' }));
      assert.equal(actCreateUnknown.status, 400);
      assert.match(JSON.stringify(actCreateUnknown.body), /special_ad_categories is required\./);

      const searchBad = await h.router.handle(makeReq('GET', '/v26.0/search?type=nope&q=x', SEED_SECRETS.userToken));
      assert.equal(searchBad.status, 400);
      assert.equal((searchBad.body as { error: { error_subcode: number } }).error.error_subcode, 33);

      const batchBad = await h.router.handle(makeReq('POST', '/v26.0/', SEED_SECRETS.systemToken, { batch: 'x' }));
      assert.equal(batchBad.status, 400);
      const batchErr = (batchBad.body as { error: { type: string; code?: number } }).error;
      assert.equal(batchErr.type, 'GraphBatchException');
      assert.equal(batchErr.code, undefined);
      assert.equal(batchBad.headers?.['facebook-api-version'], undefined);

      const batchBadItem = await h.router.handle(makeReq('POST', '/v26.0/', SEED_SECRETS.systemToken, { batch: [{}] }));
      assert.equal(batchBadItem.status, 200);
      assert.equal(Array.isArray(batchBadItem.body), true);
      assert.equal((batchBadItem.body as Array<{ code: number }>)[0]?.code, 400);
    } finally {
      h.close();
    }
  });

  it('serves User, Page, and Business edges by id and me without route shadowing', async () => {
    const h = createHarness();
    try {
      for (const path of [
        `/v26.0/${SEED_IDS.userId}/adaccounts`,
        '/v26.0/me/adaccounts',
        `/v26.0/${SEED_IDS.businessId}/owned_whatsapp_business_accounts`,
        `/v26.0/${SEED_IDS.businessId}/client_whatsapp_business_accounts`,
        `/v26.0/${SEED_IDS.businessId}/owned_pages`,
        `/v26.0/${SEED_IDS.businessId}/client_pages`,
      ]) {
        const res = await h.router.handle(makeReq('GET', path, SEED_SECRETS.userToken));
        assert.equal(res.status, 200, path);
      }
      for (const path of [
        `/v26.0/${SEED_IDS.pageId}/instagram_accounts`,
        '/v26.0/me/instagram_accounts',
        '/v26.0/me/subscribed_apps',
      ]) {
        const res = await h.router.handle(makeReq('GET', path, SEED_SECRETS.pageToken));
        assert.equal(res.status, 200, path);
      }
      const insightsTr = await h.router.handle(makeReq('GET', `/v26.0/${SEED_IDS.pageId}/insights?locale=tr_TR`, SEED_SECRETS.limitedPageToken));
      assert.equal(insightsTr.status, 400);
      assert.equal((insightsTr.body as { error: { code: number; error_subcode: number; error_user_title: string } }).error.error_subcode, 1504028);
      assert.equal((insightsTr.body as { error: { error_user_title: string } }).error.error_user_title, 'Ölçüm Belirtilmedi');
    } finally {
      h.close();
    }
  });

  it('checks messenger pre-recipient errors, profile defaults, and personas wording', async () => {
    const h = createHarness();
    try {
      const badRec = await h.router.handle(makeReq('POST', `/v26.0/${SEED_IDS.pageId}/messages`, SEED_SECRETS.limitedPageToken, { recipient: '1', message: { text: 'x' } }));
      assert.match(JSON.stringify(badRec.body), /param recipient must be non-empty\./);

      const badTag = await h.router.handle(makeReq('POST', `/v26.0/${SEED_IDS.pageId}/messages`, SEED_SECRETS.limitedPageToken, { recipient: { id: '1' }, messaging_type: 'MESSAGE_TAG', tag: 'NOPE', message: { text: 'x' } }));
      assert.match(JSON.stringify(badTag.body), /\(#100\) Invalid tag\./);

      const badAtt = await h.router.handle(makeReq('POST', `/v26.0/${SEED_IDS.pageId}/messages`, SEED_SECRETS.limitedPageToken, { recipient: { id: '1' }, message: { attachment: { type: 'nope' } } }));
      assert.match(JSON.stringify(badAtt.body), /Param message\[attachment\]\[type\] is not supported\./);

      const emptyAtt = await h.router.handle(makeReq('POST', `/v26.0/${SEED_IDS.pageId}/message_attachments`, SEED_SECRETS.limitedPageToken, {}));
      assert.equal((emptyAtt.body as { error: { message: string } }).error.message, '(#100) The parameter message is required');

      const emptyProfile = await h.router.handle(makeReq('GET', `/v26.0/${SEED_IDS.pageId}/messenger_profile?fields=nope`, SEED_SECRETS.limitedPageToken));
      assert.deepEqual(emptyProfile.body, { data: [] });

      const emptyPersona = await h.router.handle(makeReq('POST', `/v26.0/${SEED_IDS.pageId}/personas`, SEED_SECRETS.limitedPageToken, {}));
      assert.equal((emptyPersona.body as { error: { message: string } }).error.message, 'name is required');
      assert.equal(emptyPersona.headers?.['www-authenticate'], undefined);
    } finally {
      h.close();
    }
  });
});
