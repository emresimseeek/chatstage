// Unit tests for round-4 real API rules: nested edge selections, Messenger checks/PSID rules,
// greeting profile validation, IG unlinked page conversations, permissions, picture, OAuth and debug_token.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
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
import instagramModule from '../../src/modules/instagram/index.ts';
import loginModule from '../../src/modules/login/index.ts';
import messengerModule from '../../src/modules/messenger/index.ts';
import oauthModule from '../../src/modules/oauth/index.ts';
import pagesModule from '../../src/modules/pages/index.ts';
import whatsappModule from '../../src/modules/whatsapp/index.ts';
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
  const modules = [instagramModule, oauthModule, loginModule, messengerModule, pagesModule, whatsappModule];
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

describe('round-4 general real API rules', () => {
  it('expands nested edges inside fields= via the edge route handler', async () => {
    const { router } = createHarness();

    const phoneRes = await router.handle(makeReq({
      path: `/v26.0/${SEED_IDS.phoneId}`,
      query: new URLSearchParams({ fields: 'display_phone_number,whatsapp_business_profile{about,vertical}' }),
    }));
    assert.equal(phoneRes.status, 200);
    const phoneBody = phoneRes.body as { whatsapp_business_profile: { data: Array<Record<string, unknown>> } };
    assert.equal(phoneBody.whatsapp_business_profile.data.length, 1);
    assert.equal(phoneBody.whatsapp_business_profile.data[0]?.messaging_product, 'whatsapp');

    const wabaTpl = await router.handle(makeReq({
      path: `/v26.0/${SEED_IDS.wabaId}`,
      query: new URLSearchParams({ fields: 'name,message_templates.limit(1){name,status}' }),
    }));
    assert.equal(wabaTpl.status, 200);
    const tplBody = wabaTpl.body as { message_templates: { data: unknown[]; paging?: { next?: string } } };
    assert.equal(tplBody.message_templates.data.length, 1);
    assert.ok(typeof tplBody.message_templates.paging?.next === 'string');

    const wabaSub = await router.handle(makeReq({
      path: `/v26.0/${SEED_IDS.wabaId}`,
      query: new URLSearchParams({ fields: 'subscribed_apps' }),
    }));
    assert.equal(wabaSub.status, 200);
    const subBody = wabaSub.body as { subscribed_apps: { data: Array<{ whatsapp_business_api_data?: { id: string } }> } };
    assert.ok(subBody.subscribed_apps.data.length >= 1);
    assert.ok(subBody.subscribed_apps.data[0]?.whatsapp_business_api_data?.id);
  });

  it('orders Messenger content checks before recipient and distinguishes foreign PSID from non-PSID', async () => {
    const { router } = createHarness();
    const auth = { authorization: `Bearer ${SEED_SECRETS.pageToken}` };
    const foreignPsid = '7000000000000001';

    const both = await router.handle(makeReq({
      method: 'POST',
      path: `/v26.0/${SEED_IDS.pageId}/messages`,
      headers: auth,
      params: { recipient: { id: foreignPsid }, message: { text: 'x', attachment: { type: 'image', payload: { url: 'https://example.invalid/a.jpg' } } } },
    }));
    assert.equal(both.status, 400);
    assert.equal((both.body as { error: { error_subcode: number } }).error.error_subcode, 2018191);

    const noTitle = await router.handle(makeReq({
      method: 'POST',
      path: `/v26.0/${SEED_IDS.pageId}/messages`,
      headers: auth,
      params: { recipient: { id: foreignPsid }, message: { text: 'x', quick_replies: [{ content_type: 'text', payload: 'a' }] } },
    }));
    assert.equal(noTitle.status, 400);
    assert.equal((noTitle.body as { error: { error_subcode: number } }).error.error_subcode, 2018098);

    const tooMany = await router.handle(makeReq({
      method: 'POST',
      path: `/v26.0/${SEED_IDS.pageId}/messages`,
      headers: auth,
      params: {
        recipient: { id: foreignPsid },
        message: { text: 'x', quick_replies: Array.from({ length: 14 }, (_, i) => ({ content_type: 'text', title: `A${i}`, payload: 'a' })) },
      },
    }));
    assert.equal(tooMany.status, 400);
    assert.equal((tooMany.body as { error: { code: number } }).error.code, 105);

    const foreign = await router.handle(makeReq({
      method: 'POST',
      path: `/v26.0/${SEED_IDS.pageId}/messages`,
      headers: auth,
      params: { recipient: { id: foreignPsid }, messaging_type: 'RESPONSE', message: { text: 'hi' } },
    }));
    assert.equal(foreign.status, 400);
    assert.equal((foreign.body as { error: { code: number; error_subcode: number } }).error.code, -1);
    assert.equal((foreign.body as { error: { error_subcode: number } }).error.error_subcode, 2018012);

    const nonPsid = await router.handle(makeReq({
      method: 'POST',
      path: `/v26.0/${SEED_IDS.pageId}/messages`,
      headers: auth,
      params: { recipient: { id: '1' }, message: { text: 'hi' } },
    }));
    assert.equal(nonPsid.status, 400);
    assert.equal((nonPsid.body as { error: { message: string } }).error.message, '(#100) Parameter error: You cannot send messages to this id');

    const owner = await router.handle(makeReq({
      path: `/v26.0/${SEED_IDS.pageId}/thread_owner`,
      headers: auth,
      query: new URLSearchParams({ recipient: foreignPsid }),
    }));
    assert.equal(owner.status, 400);
    assert.equal((owner.body as { error: { message: string } }).error.message, '(#100) Param recipient is not a valid PSID/live_chat_id/IGSID ID');

    const convUnknownUser = await router.handle(makeReq({
      path: `/v26.0/${SEED_IDS.pageId}/conversations`,
      headers: auth,
      query: new URLSearchParams({ user_id: foreignPsid }),
    }));
    assert.equal(convUnknownUser.status, 400);
    assert.equal((convUnknownUser.body as { error: { code: number; is_transient: boolean } }).error.code, 2);
    assert.equal((convUnknownUser.body as { error: { is_transient: boolean } }).error.is_transient, true);
  });

  it('stores valid messenger_profile greetings and rejects greeting without valid entries', async () => {
    const { router } = createHarness();
    const auth = { authorization: `Bearer ${SEED_SECRETS.pageToken}` };

    const bad = await router.handle(makeReq({
      method: 'POST',
      path: `/v26.0/${SEED_IDS.pageId}/messenger_profile`,
      headers: auth,
      params: { greeting: [{ locale: 'nope' }] },
    }));
    assert.equal(bad.status, 400);
    assert.equal((bad.body as { error: { code: number } }).error.code, 100);

    const ok = await router.handle(makeReq({
      method: 'POST',
      path: `/v26.0/${SEED_IDS.pageId}/messenger_profile`,
      headers: auth,
      params: { greeting: [{ locale: 'default', text: 'Welcome!' }] },
    }));
    assert.equal(ok.status, 200);

    const read = await router.handle(makeReq({
      path: `/v26.0/${SEED_IDS.pageId}/messenger_profile`,
      headers: auth,
      query: new URLSearchParams({ fields: 'greeting' }),
    }));
    assert.equal(read.status, 200);
    assert.deepEqual(read.body, { data: [{ greeting: [{ locale: 'default', text: 'Welcome!' }] }] });
  });

  it('handles unlinked page instagram conversations, permissions, picture, oauth and debug_token', async () => {
    const { sim, router } = createHarness();
    const unlinkedPageId = '100000000999';
    sim.store.putObject({
      id: unlinkedPageId,
      type: 'Page',
      fields: { id: unlinkedPageId, name: 'Unlinked Page', access_token: 'sim-unlinked-page-token' },
      created: sim.clock.nowMs(),
      updated: sim.clock.nowMs(),
      deleted: false,
    });
    sim.store.putToken({
      token: 'sim-unlinked-page-token',
      appId: SEED_IDS.appId,
      type: 'page',
      pageId: unlinkedPageId,
      scopes: ['pages_messaging', 'pages_read_engagement'],
      expiresAt: null,
      isValid: true,
      issuedAt: sim.clock.nowSeconds(),
    });

    const igConv = await router.handle(makeReq({
      path: `/v26.0/${unlinkedPageId}/conversations`,
      headers: { authorization: 'Bearer sim-unlinked-page-token' },
      query: new URLSearchParams({ platform: 'instagram' }),
    }));
    assert.equal(igConv.status, 400);
    assert.equal((igConv.body as { error: { code: number; error_subcode: number } }).error.code, 100);
    assert.equal((igConv.body as { error: { error_subcode: number } }).error.error_subcode, 2534013);

    const perm = await router.handle(makeReq({
      path: '/v26.0/me/permissions/pages_messaging',
      headers: { authorization: `Bearer ${SEED_SECRETS.userToken}` },
    }));
    assert.equal(perm.status, 200);
    assert.deepEqual(perm.body, { data: [{ permission: 'pages_messaging', status: 'granted' }] });

    const picJson = await router.handle(makeReq({
      path: '/v26.0/me/picture',
      headers: { authorization: `Bearer ${SEED_SECRETS.userToken}` },
      query: new URLSearchParams({ redirect: '0' }),
    }));
    assert.equal(picJson.status, 200);
    const picData = (picJson.body as { data: { width: number; height: number; is_silhouette: boolean; url: string } }).data;
    assert.equal(typeof picData.width, 'number');
    assert.equal(typeof picData.height, 'number');
    assert.equal(typeof picData.is_silhouette, 'boolean');
    assert.ok(picData.url.length > 0);

    const picRedir = await router.handle(makeReq({
      path: '/v26.0/me/picture',
      headers: { authorization: `Bearer ${SEED_SECRETS.userToken}` },
    }));
    assert.equal(picRedir.status, 302);
    assert.ok(picRedir.headers?.Location);

    const debugBad = await router.handle(makeReq({
      path: '/v26.0/debug_token',
      headers: {},
      query: new URLSearchParams({ input_token: 'EAAbad', access_token: 'x' }),
    }));
    assert.equal(debugBad.status, 400);
    assert.equal((debugBad.body as { error: { code: number } }).error.code, 190);

    const noSecret = await router.handle(makeReq({
      path: '/v26.0/oauth/access_token',
      headers: {},
      params: { grant_type: 'fb_exchange_token', client_id: SEED_IDS.appId, fb_exchange_token: 'EAAbad' },
    }));
    assert.equal(noSecret.status, 400);
    assert.equal((noSecret.body as { error: { code: number; message: string } }).error.code, 1);
    assert.equal((noSecret.body as { error: { message: string } }).error.message, 'Error validating client secret.');

    const badCode = await router.handle(makeReq({
      path: '/v26.0/oauth/access_token',
      headers: {},
      params: { client_id: SEED_IDS.appId, redirect_uri: '', client_secret: '0', code: 'abc' },
    }));
    assert.equal(badCode.status, 400);
    assert.equal((badCode.body as { error: { message: string } }).error.message, 'Invalid verification code format.');
  });
});
