// Unit tests for round-6 real API rules across WhatsApp, Messenger, and core Graph routing.
// Uses FakeClock, SequentialIdSource, and in-memory SQLite (no network, no sleep).
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { EventBus } from '../../src/core/events.ts';
import { FaultManager } from '../../src/core/faults.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { GraphRouter } from '../../src/core/router.ts';
import { SpecRegistry } from '../../src/core/spec.ts';
import { SimStore } from '../../src/core/store.ts';
import type { IncomingRequest, OutgoingResponse, SimContext } from '../../src/core/types.ts';
import { UsageTracker } from '../../src/core/usage.ts';
import { WebhookDispatcher } from '../../src/core/webhooks.ts';
import loginModule from '../../src/modules/login/index.ts';
import messengerModule from '../../src/modules/messenger/index.ts';
import whatsappModule from '../../src/modules/whatsapp/index.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

const openStores: SimStore[] = [];
afterEach(() => {
  while (openStores.length > 0) openStores.pop()?.close();
});

function createHarness() {
  const clock = new FakeClock(Date.UTC(2026, 11, 25, 12, 0, 0));
  const ids = new SequentialIdSource(700000000000n);
  const store = new SimStore(':memory:');
  openStores.push(store);
  const spec = new SpecRegistry();
  const config = loadConfig({ CHATSTAGE_DATA: ':memory:', CHATSTAGE_PUBLIC_URL: 'https://127.0.0.1:4743' });
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const usage = new UsageTracker();
  const webhooks = new WebhookDispatcher({
    store, clock, ids, events, faults, trustPaths: [], timeoutMs: 1000,
    transport: async () => ({ status: 200, body: 'ok', error: null }),
  });
  const sim: SimContext = { config, spec, store, clock, ids, events, webhooks, faults, usage };
  seedWorld(sim, 'minimal');
  whatsappModule.seed?.(sim);
  messengerModule.seed?.(sim);
  const router = new GraphRouter(sim, [loginModule, whatsappModule, messengerModule]);

  function buildReq(
    method: string,
    rawPath: string,
    params: Record<string, unknown> = {},
    options?: { token?: string; queryToken?: string; query?: Record<string, string> },
  ): IncomingRequest {
    const q = new URLSearchParams(options?.query ?? {});
    if (options?.queryToken) q.set('access_token', options.queryToken);
    const parts = rawPath.split('/').filter(Boolean);
    const hasVer = parts[0] !== undefined && /^v\d+\.\d+$/.test(parts[0]);
    const version = hasVer ? parts[0]! : spec.latestVersion;
    const segments = hasVer ? parts.slice(1) : parts;
    const headers: Record<string, string> = {};
    if (options?.token) headers.authorization = `Bearer ${options.token}`;
    if (method === 'POST') headers['content-type'] = 'application/json';
    return {
      method,
      rawMethod: method,
      host: '127.0.0.1',
      path: rawPath,
      version,
      explicitVersion: hasVer,
      segments,
      query: q,
      headers,
      params,
      files: [],
      rawBody: Buffer.alloc(0),
      remoteAddress: '127.0.0.1',
      isHttps: false,
    };
  }

  const graph = (
    method: string,
    path: string,
    params: Record<string, unknown> = {},
    options?: { token?: string; queryToken?: string; query?: Record<string, string> },
  ): Promise<OutgoingResponse> => router.handle(buildReq(method, path, params, options));

  function enableAllowedRecipients(): void {
    const phone = store.getObject(SEED_IDS.phoneId)!;
    store.putObject({
      ...phone,
      fields: { ...phone.fields, allowed_recipients_enabled: true, allowed_recipients: [] },
      updated: clock.nowMs(),
    });
  }

  return { graph, enableAllowedRecipients, store };
}

function errOf(res: OutgoingResponse): { code?: number; error_subcode?: number; message?: string; type?: string } {
  return ((res.body as { error?: Record<string, unknown> })?.error ?? {}) as {
    code?: number; error_subcode?: number; message?: string; type?: string;
  };
}

describe('round-6 real API rules', () => {
  it('enforces WhatsApp send schema order, array-as-object, and scalar coercion', async () => {
    const h = createHarness();
    h.enableAllowedRecipients();
    const p = `/v26.0/${SEED_IDS.phoneId}/messages`;
    const auth = { token: SEED_SECRETS.systemToken };

    const typeNum = await h.graph('POST', p, { messaging_product: 'whatsapp', to: '15550001111', type: 5 }, auth);
    assert.equal(typeNum.status, 400);
    assert.match(errOf(typeNum).message ?? '', /constraint 'enum'.*'type'/);

    const textArr = await h.graph('POST', p, { messaging_product: 'whatsapp', to: '15550001111', type: 'text', text: [] }, auth);
    assert.equal(textArr.status, 400);
    assert.match(errOf(textArr).message ?? '', /constraint 'required'.*'text'.*missing : 'body'/);

    const locStr = await h.graph('POST', p, { messaging_product: 'whatsapp', to: '15550001111', type: 'location', location: 'x' }, auth);
    assert.match(errOf(locStr).message ?? '', /'location'.*\[object, null\]/);

    const toArr = await h.graph('POST', p, { messaging_product: 'whatsapp', to: ['15550001111'], type: 'text', text: { body: 'x' } }, auth);
    assert.equal(errOf(toArr).code, 131030);

    const ctxNum = await h.graph('POST', p, { messaging_product: 'whatsapp', to: '15550001111', type: 'text', text: { body: 'x' }, context: { message_id: 5 } }, auth);
    assert.equal(errOf(ctxNum).code, 131030);

    const docFile = await h.graph('POST', p, { messaging_product: 'whatsapp', to: '15550001111', type: 'document', document: { link: 'https://example.com/a.pdf', filename: 5 } }, auth);
    assert.equal(errOf(docFile).code, 131030);

    const bodyNum = await h.graph('POST', p, { messaging_product: 'whatsapp', to: '15550001111', type: 'interactive', interactive: { type: 'button', body: { text: 5 }, action: { buttons: [{ type: 'reply', reply: { id: '1', title: 'a' } }] } } }, auth);
    assert.equal(errOf(bodyNum).code, 131030);

    const opaque = await h.graph('POST', p, { messaging_product: 'whatsapp', to: '15550001111', type: 'text', text: { body: 'x' }, biz_opaque_callback_data: 'x'.repeat(513) }, auth);
    assert.equal(errOf(opaque).message, 'Param biz_opaque_callback_data must be at most 512 characters long.');

    const group = await h.graph('POST', p, { messaging_product: 'whatsapp', to: 'nope', recipient_type: 'group', type: 'text', text: { body: 'x' } }, auth);
    assert.equal(errOf(group).code, 100);
    assert.equal(errOf(group).message, '(#100) Invalid parameter');
  });

  it('handles duplicate fields, nested edges on /me, summary counts, and analytics rules', async () => {
    const h = createHarness();
    const sys = { token: SEED_SECRETS.systemToken };

    const dup = await h.graph('GET', `/v26.0/${SEED_IDS.phoneId}`, {}, { ...sys, query: { fields: 'id,id' } });
    assert.equal(errOf(dup).code, 2500);
    assert.equal(errOf(dup).message, 'Syntax error "Field id specified more than once. This is only possible before version 2.1" at character 5: id,id');

    const dupNested = await h.graph('GET', '/v26.0/me', {}, { token: SEED_SECRETS.userToken, query: { fields: 'accounts{id,id}' } });
    assert.equal(errOf(dupNested).code, 2500);
    assert.match(errOf(dupNested).message ?? '', /Field id specified more than once.*at character 14: accounts\{id,id\}/);

    const meNested = await h.graph('GET', '/v26.0/me', {}, { token: SEED_SECRETS.userToken, query: { fields: 'accounts.limit(1){id,name}' } });
    assert.equal(meNested.status, 200);
    const body = meNested.body as { id?: string; accounts?: { data?: Array<{ id?: string; name?: string }> } };
    assert.equal(body.id, SEED_IDS.userId);
    assert.equal(body.accounts?.data?.[0]?.id, SEED_IDS.pageId);

    const phoneQ = await h.graph('GET', `/v26.0/${SEED_IDS.phoneId}`, {}, { ...sys, query: { fields: 'quality_score,quality_rating' } });
    assert.equal(phoneQ.status, 200);
    assert.equal(((phoneQ.body as { quality_score?: { score?: string } }).quality_score?.score), 'GREEN');

    const wabaStatus = await h.graph('GET', `/v26.0/${SEED_IDS.wabaId}`, {}, { ...sys, query: { fields: 'name,status' } });
    assert.equal((wabaStatus.body as { status?: string }).status, 'ACTIVE');

    const tplSum = await h.graph('GET', `/v26.0/${SEED_IDS.wabaId}/message_templates`, {}, { ...sys, query: { summary: 'total_count,message_template_count', fields: 'id', limit: '1' } });
    const sum = (tplSum.body as { summary?: Record<string, number> }).summary;
    assert.equal(typeof sum?.total_count, 'number');
    assert.equal(sum?.message_template_count, sum?.total_count);

    const conv = await h.graph('GET', `/v26.0/${SEED_IDS.wabaId}`, {}, { ...sys, query: { fields: 'conversation_analytics.start(1700000000).end(1700086400).granularity(DAILY)' } });
    assert.equal(conv.status, 200);
    assert.deepEqual(conv.body, { id: SEED_IDS.wabaId });

    const tplAn = await h.graph('GET', `/v26.0/${SEED_IDS.wabaId}/template_analytics`, {}, {
      ...sys,
      query: { start: '1700000000', end: '1700086400', granularity: 'daily', metric_types: 'sent', template_ids: '[1]' },
    });
    assert.equal(errOf(tplAn).error_subcode, 4182005);
  });

  it('handles path/token rules and Messenger missing MESSAGE_TAG', async () => {
    const h = createHarness();

    const vx = await h.graph('GET', `/vx/${SEED_IDS.phoneId}`, {}, { token: SEED_SECRETS.systemToken });
    assert.equal(errOf(vx).code, 2500);
    assert.equal(errOf(vx).message, `Unknown path components: /${SEED_IDS.phoneId}`);

    const zero = await h.graph('GET', '/v26.0/0', {}, { token: SEED_SECRETS.systemToken });
    assert.equal(errOf(zero).error_subcode, 33);
    assert.equal(errOf(zero).message, 'Unsupported get request. Please read the Graph API documentation at https://developers.facebook.com/docs/graph-api');

    const badQuery = await h.graph('GET', `/v26.0/${SEED_IDS.phoneId}`, {}, { queryToken: 'nope' });
    assert.equal(badQuery.status, 400);
    assert.equal(errOf(badQuery).code, 190);

    const badHeader = await h.graph('GET', `/v26.0/${SEED_IDS.phoneId}`, {}, { token: 'nope' });
    assert.equal(badHeader.status, 401);
    assert.equal(errOf(badHeader).code, 190);

    const appTok = `${SEED_IDS.appId}|${SEED_SECRETS.appSecret}`;
    const phoneApp = await h.graph('GET', `/v26.0/${SEED_IDS.phoneId}`, {}, { token: appTok, query: { fields: 'id' } });
    assert.equal(phoneApp.status, 400);
    assert.equal(errOf(phoneApp).code, 102);

    const pageTagMissing = await h.graph(
      'POST',
      `/v26.0/${SEED_IDS.pageId}/messages`,
      { recipient: { id: '7000000000000001' }, messaging_type: 'MESSAGE_TAG', message: { text: 'x' } },
      { token: SEED_SECRETS.pageToken },
    );
    assert.equal(errOf(pageTagMissing).code, 100);
    assert.equal(errOf(pageTagMissing).error_subcode, 2018199);

    const shortPsid = await h.graph(
      'POST',
      `/v26.0/${SEED_IDS.pageId}/messages`,
      { recipient: { id: '1' }, messaging_type: 'MESSAGE_TAG', message: { text: 'x' } },
      { token: SEED_SECRETS.pageToken },
    );
    assert.equal(errOf(shortPsid).code, 100);
    assert.equal(errOf(shortPsid).message, '(#100) Parameter error: You cannot send messages to this id');
  });
});
