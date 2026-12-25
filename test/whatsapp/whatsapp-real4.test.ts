// Unit tests for WhatsApp and Calling round-4 real API rules: ordering, auth 401/190, template subcodes, content filter.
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
import type { IncomingRequest, OutgoingResponse, RequestContext, SimContext } from '../../src/core/types.ts';
import { UsageTracker } from '../../src/core/usage.ts';
import { WebhookDispatcher } from '../../src/core/webhooks.ts';
import callingModule from '../../src/modules/calling/index.ts';
import loginModule from '../../src/modules/login/index.ts';
import whatsappModule from '../../src/modules/whatsapp/index.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

const openStores: SimStore[] = [];
afterEach(() => {
  while (openStores.length > 0) openStores.pop()?.close();
});

function createHarness() {
  const clock = new FakeClock(Date.UTC(2026, 11, 1, 12, 0, 0));
  const ids = new SequentialIdSource(600000000000n);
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
  callingModule.init?.(sim);
  const router = new GraphRouter(sim, [loginModule, whatsappModule, callingModule]);

  function buildReq(
    method: string,
    path: string,
    params: Record<string, unknown>,
    token: string | null,
    query?: Record<string, string>,
  ): IncomingRequest {
    const qs = new URLSearchParams(query);
    return {
      method, rawMethod: method, host: '127.0.0.1:4700', path, version: 'v26.0', explicitVersion: true,
      segments: path.split('/').filter(Boolean), query: qs,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      params: { ...params, ...(query ?? {}) }, files: [], rawBody: Buffer.alloc(0),
      remoteAddress: '127.0.0.1', isHttps: false,
    };
  }

  async function graph(
    method: string,
    path: string,
    params: Record<string, unknown> = {},
    token: string | null = SEED_SECRETS.systemToken,
    query?: Record<string, string>,
  ): Promise<OutgoingResponse> {
    return router.handle(buildReq(method, path, params, token, query));
  }

  function enableAllowlist() {
    const ctx = { ...sim, req: buildReq('POST', '/', {}, SEED_SECRETS.systemToken), token: null, app: null, traceId: 't', responseHeaders: {}, dispatchGraph: (r: IncomingRequest) => router.handle(r) } as RequestContext;
    const phone = store.getObject(SEED_IDS.phoneId)!;
    store.putObject({
      ...phone,
      fields: { ...phone.fields, allowed_recipients_enabled: true, allowed_recipients: [] },
      updated: ctx.clock.nowMs(),
    });
  }

  return { graph, enableAllowlist };
}

function errOf(res: OutgoingResponse): { code: number; error_subcode?: number; message: string; error_data?: { details?: string }; error_user_title?: string; error_user_msg?: string } {
  return (res.body as { error: { code: number; error_subcode?: number; message: string; error_data?: { details?: string }; error_user_title?: string; error_user_msg?: string } }).error;
}

describe('whatsapp & calling round-4 real API parity', () => {
  it('orders message validation before 131030 and relaxes template/contact enums', async () => {
    const h = createHarness();
    h.enableAllowlist();

    const unknownMedia = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, {
      messaging_product: 'whatsapp', to: '15550001111', type: 'image', image: { id: '123456789012345' },
    });
    assert.equal(errOf(unknownMedia).message, 'Param image.id is not a valid whatsapp business account media attachment ID');

    const longCap = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, {
      messaging_product: 'whatsapp', to: '15550001111', type: 'image', image: { link: 'https://example.com/a.jpg', caption: 'x'.repeat(1025) },
    });
    assert.equal(errOf(longCap).code, 131030);

    const textStr = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, {
      messaging_product: 'whatsapp', to: '15550001111', type: 'text', text: 'Hello',
    });
    assert.ok(errOf(textStr).message.includes("expected : '[object, null]'"));

    const missDefault = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, {
      messaging_product: 'whatsapp', to: '15550001111', image: { link: 'https://example.com/a.jpg' },
    });
    assert.equal(errOf(missDefault).message, '(#100) Invalid parameter');
    assert.ok((errOf(missDefault).error_data?.details ?? '').includes("The parameter 'text' cannot be null"));

    const tplNoText = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, {
      messaging_product: 'whatsapp', to: '15550001111', type: 'template',
      template: { name: 'hello_world', language: { code: 'en_US' }, components: [{ type: 'body', parameters: [{ type: 'text' }] }] },
    });
    assert.equal(errOf(tplNoText).error_data?.details, "Parameter 'text' is mandatory for component parameter type 'text'");

    const tplBtnNoIdx = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, {
      messaging_product: 'whatsapp', to: '15550001111', type: 'template',
      template: { name: 'hello_world', language: { code: 'en_US' }, components: [{ type: 'button', sub_type: 'url', parameters: [{ type: 'text', text: 'x' }] }] },
    });
    assert.equal(errOf(tplBtnNoIdx).error_data?.details, 'button: Missing parameter index for button component');

    const tplUpper = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, {
      messaging_product: 'whatsapp', to: '15550001111', type: 'template',
      template: { name: 'hello_world', language: { code: 'en_US' }, components: [{ type: 'BODY', parameters: [] }] },
    });
    assert.equal(errOf(tplUpper).code, 131030);

    const tplCur = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, {
      messaging_product: 'whatsapp', to: '15550001111', type: 'template',
      template: { name: 'hello_world', language: { code: 'en_US' }, components: [{ type: 'body', parameters: [{ type: 'currency', currency: { code: 'USD' } }] }] },
    });
    assert.ok(errOf(tplCur).message.includes("missing : 'fallback_value'"));
    assert.ok(errOf(tplCur).message.includes("missing : 'amount_1000'"));

    const contactCell = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, {
      messaging_product: 'whatsapp', to: '15550001111', type: 'contacts',
      contacts: [{ name: { formatted_name: 'A B' }, phones: [{ phone: '+15550001111', type: 'CELL' }] }],
    });
    assert.equal(errOf(contactCell).code, 131030);

    const contactStr = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, {
      messaging_product: 'whatsapp', to: '15550001111', type: 'contacts',
      contacts: [{ name: { formatted_name: 'A B' }, phones: '+1555' }],
    });
    assert.equal(errOf(contactStr).message, 'Failed to parse the request body parameters. Please validate your request body.');
  });

  it('returns 401/190 Authentication Error on phone POSTs without token while GET stays 400/104', async () => {
    const h = createHarness();
    const msgNoTok = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '15550001111', type: 'text', text: { body: 'x' } }, null);
    assert.equal(msgNoTok.status, 401);
    assert.equal(errOf(msgNoTok).code, 190);
    assert.equal(errOf(msgNoTok).message, 'Authentication Error');

    const callNoTok = await h.graph('POST', `/${SEED_IDS.phoneId}/calls`, { messaging_product: 'whatsapp', action: 'connect' }, null);
    assert.equal(callNoTok.status, 401);
    assert.equal(errOf(callNoTok).code, 190);

    const getNoTok = await h.graph('GET', `/${SEED_IDS.phoneId}`, {}, null);
    assert.equal(getNoTok.status, 400);
    assert.equal(errOf(getNoTok).code, 104);
  });

  it('validates template creation subcodes before 2388024, accepts 26-char button text, and filters by content', async () => {
    const h = createHarness();
    const base = { name: 'order_note_u', language: 'en', category: 'UTILITY' };

    const ok26 = await h.graph('POST', `/${SEED_IDS.wabaId}/message_templates`, {
      ...base, components: [{ type: 'BODY', text: 'Your order is here' }, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'x'.repeat(26) }] }],
    });
    assert.equal(ok26.status, 200);

    const cases: Array<[string, Record<string, unknown>, number]> = [
      ['var end', { ...base, components: [{ type: 'BODY', text: 'Your order number is {{1}}' }] }, 2388299],
      ['var gap', { ...base, components: [{ type: 'BODY', text: 'Your order {{1}} arrives on {{3}} in the morning' }] }, 2388043],
      ['body long', { ...base, components: [{ type: 'BODY', text: 'a'.repeat(1025) }] }, 2388040],
      ['footer long', { ...base, components: [{ type: 'BODY', text: 'Your order is here' }, { type: 'FOOTER', text: 'f'.repeat(61) }] }, 2388040],
      ['media header', { ...base, components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Your order is here' }] }, 2388273],
      ['two bodies', { ...base, components: [{ type: 'BODY', text: 'First text' }, { type: 'BODY', text: 'Second text' }] }, 2388044],
      ['no body', { ...base, components: [{ type: 'FOOTER', text: 'x' }] }, 2388045],
      ['url btn no url', { ...base, components: [{ type: 'BODY', text: 'Your order is here' }, { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Open' }] }] }, 2388050],
      ['lang object', { ...base, language: { code: 'en' }, components: [{ type: 'BODY', text: 'x' }] }, 2388049],
      ['dup seq no ex', { ...base, components: [{ type: 'BODY', text: 'Hello {{1}}, your order {{2}} left our store today.' }] }, 2388024],
    ];
    for (const [label, body, sub] of cases) {
      const res = await h.graph('POST', `/${SEED_IDS.wabaId}/message_templates`, body);
      assert.equal(res.status, 400, label);
      assert.equal(errOf(res).error_subcode, sub, label);
    }

    const dupTr = await h.graph('POST', `/${SEED_IDS.wabaId}/message_templates`, { ...base, components: [{ type: 'BODY', text: 'Hello' }] }, SEED_SECRETS.systemToken, { locale: 'tr_TR' });
    assert.equal(errOf(dupTr).message, 'Invalid parameter');
    assert.equal(errOf(dupTr).error_user_title, 'Bu Dilde İçerik Zaten Var');

    const miss = await h.graph('GET', `/${SEED_IDS.wabaId}/message_templates`, {}, SEED_SECRETS.systemToken, { content: 'zzzz' });
    assert.deepEqual((miss.body as { data: unknown[] }).data, []);
    const hit = await h.graph('GET', `/${SEED_IDS.wabaId}/message_templates`, {}, SEED_SECRETS.systemToken, { content: 'order is here' });
    assert.equal((hit.body as { data: unknown[] }).data.length, 1);
  });
});
