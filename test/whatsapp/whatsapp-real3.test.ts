// Unit tests for WhatsApp round-3 real API rules: nested schemas, ordering, templates, phone endpoints, and WABA BSP guard.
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
import loginModule from '../../src/modules/login/index.ts';
import whatsappModule from '../../src/modules/whatsapp/index.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

const openStores: SimStore[] = [];
afterEach(() => {
  while (openStores.length > 0) openStores.pop()?.close();
});

function createHarness() {
  const clock = new FakeClock(Date.UTC(2026, 11, 1, 12, 0, 0));
  const ids = new SequentialIdSource(500000000000n);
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
  const router = new GraphRouter(sim, [loginModule, whatsappModule]);

  function buildReq(method: string, path: string, params: Record<string, unknown>, query?: Record<string, string>, headers?: Record<string, string>): IncomingRequest {
    return {
      method, rawMethod: method, host: '127.0.0.1:4700', path: `/v26.0${path}`,
      version: 'v26.0', explicitVersion: true, segments: path.split('/').filter(Boolean),
      query: new URLSearchParams(query),
      headers: { authorization: `Bearer ${SEED_SECRETS.systemToken}`, ...(headers ?? {}) },
      params: { ...params }, files: [], rawBody: Buffer.alloc(0), remoteAddress: '127.0.0.1', isHttps: false,
    };
  }
  const graph = (method: string, path: string, params: Record<string, unknown> = {}, query?: Record<string, string>, headers?: Record<string, string>): Promise<OutgoingResponse> =>
    router.handle(buildReq(method, path, params, query, headers));
  const control = async (method: 'GET' | 'POST', pattern: string, params: Record<string, unknown>, pathParams: Record<string, string>): Promise<OutgoingResponse> => {
    const route = whatsappModule.control!.find((r) => r.method === method && r.pattern === pattern);
    assert.ok(route);
    const ctx: RequestContext = { ...sim, req: buildReq(method, `/_sim/whatsapp${pattern}`, params), token: null, app: null, traceId: 't', responseHeaders: {} };
    return route.handler(ctx, pathParams);
  };
  return { graph, control };
}

function errOf(res: OutgoingResponse): { code: number; error_subcode?: number; message: string; error_user_title?: string } {
  return (res.body as { error: { code: number; error_subcode?: number; message: string; error_user_title?: string } }).error;
}

describe('whatsapp round-3 real API alignment', () => {
  it('enforces nested message schemas, type wording without got, and 131030 ordering', async () => {
    const h = createHarness();
    await h.control('POST', '/phones/:id/state', { allowed_recipients_enabled: true, allowed_recipients: ['15550100101'] }, { id: SEED_IDS.phoneId });

    const badDocId = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', type: 'document', document: { id: 5 } });
    assert.equal(errOf(badDocId).message, 'Param document.id is not a valid whatsapp business account media attachment ID');

    const textEmpty = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', type: 'text', text: { body: '' } });
    assert.equal(errOf(textEmpty).message, 'The parameter text.body is required.');

    const textLong = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', type: 'text', text: { body: 'x'.repeat(4097) } });
    assert.equal(errOf(textLong).message, 'Param text.body must be at most 4096 characters long.');

    const previewType = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', type: 'text', text: { body: 'x', preview_url: 'nope' } });
    assert.ok(errOf(previewType).message.endsWith("expected : '[boolean, null]'"));

    const locEmpty = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', type: 'location', location: {} });
    assert.ok(errOf(locEmpty).message.indexOf("missing : 'longitude'") < errOf(locEmpty).message.indexOf("missing : 'latitude'"));

    const contactsObj = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', type: 'contacts', contacts: {} });
    assert.ok(errOf(contactsObj).message.endsWith("expected : '[array, null]'"));

    const contactsNoFmt = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', type: 'contacts', contacts: [{ name: {} }] });
    assert.ok(errOf(contactsNoFmt).message.includes("JSON field 'contacts.0.name'") && errOf(contactsNoFmt).message.includes("missing : 'formatted_name'"));

    const btnTypeBad = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, {
      messaging_product: 'whatsapp', to: '0', type: 'interactive',
      interactive: { type: 'button', body: { text: 'x' }, action: { buttons: [{ type: 'nope', reply: { id: '1', title: 'a' } }] } },
    });
    assert.ok(errOf(btnTypeBad).message.includes('interactive.action.buttons.0.type'));

    const listRowMissing = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, {
      messaging_product: 'whatsapp', to: '0', type: 'interactive',
      interactive: { type: 'list', body: { text: 'x' }, action: { button: 'b', sections: [{ rows: [{}] }] } },
    });
    assert.ok(errOf(listRowMissing).message.includes("missing : 'id'") && errOf(listRowMissing).message.includes("missing : 'title'"));

    const tplParamBad = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, {
      messaging_product: 'whatsapp', to: '0', type: 'template',
      template: { name: 'x', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'nope' }] }] },
    });
    assert.ok(errOf(tplParamBad).message.includes('template.components.0.parameters.0.type'));

    const tplCompsObj = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, {
      messaging_product: 'whatsapp', to: '0', type: 'template',
      template: { name: 'x', language: { code: 'en' }, components: {} },
    });
    assert.equal(errOf(tplCompsObj).code, 131030);

    const toNum = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: 5, type: 'text', text: { body: 'x' } });
    assert.equal(errOf(toNum).code, 131030);
  });

  it('enforces template validation subcodes, phone endpoints, sort/filtering, and WABA BSP guard', async () => {
    const h = createHarness();
    const catMiss = await h.graph('POST', `/${SEED_IDS.wabaId}/message_templates`, { name: 'zz_x', language: 'en', components: [{ type: 'BODY', text: 'x' }] });
    assert.equal(errOf(catMiss).error_subcode, 2388412);

    const langMiss = await h.graph('POST', `/${SEED_IDS.wabaId}/message_templates`, { name: 'zz_x', category: 'UTILITY', components: [{ type: 'BODY', text: 'x' }] });
    assert.equal(errOf(langMiss).error_subcode, 2388413);

    const compStr = await h.graph('POST', `/${SEED_IDS.wabaId}/message_templates`, { name: 'zz_x', language: 'en', category: 'UTILITY', components: 'x' });
    assert.equal(errOf(compStr).message, '(#100) Param components[0] must be a JSON object.');

    const bodyNoText = await h.graph('POST', `/${SEED_IDS.wabaId}/message_templates`, { name: 'zz_x', language: 'en', category: 'UTILITY', components: [{ type: 'BODY' }] });
    assert.equal(errOf(bodyNoText).error_subcode, 2388043);

    const badFmt = await h.graph('POST', `/${SEED_IDS.wabaId}/message_templates`, { name: 'zz_x', language: 'en', category: 'UTILITY', components: [{ type: 'HEADER', format: 'NOPE' }, { type: 'BODY', text: 'x' }] });
    assert.ok(errOf(badFmt).message.includes("components[0]['format']"));

    const badBtn = await h.graph('POST', `/${SEED_IDS.wabaId}/message_templates`, { name: 'zz_x', language: 'en', category: 'UTILITY', components: [{ type: 'BODY', text: 'x' }, { type: 'BUTTONS', buttons: [{ type: 'NOPE' }] }] });
    assert.ok(errOf(badBtn).message.includes("components[1]['buttons'][0]['type']"));

    const ratio = await h.graph('POST', `/${SEED_IDS.wabaId}/message_templates`, { name: 'zz_x', language: 'en', category: 'UTILITY', components: [{ type: 'BODY', text: 'Hi {{1}} there' }] });
    assert.equal(errOf(ratio).error_subcode, 2388293);

    const badSort = await h.graph('GET', `/${SEED_IDS.wabaId}/phone_numbers`, {}, { sort: 'nope' });
    assert.equal(errOf(badSort).message, '(#100) Cannot sort by nope_ascending');

    const badFilt = await h.graph('GET', `/${SEED_IDS.wabaId}/phone_numbers`, {}, { filtering: 'nope' });
    assert.equal(errOf(badFilt).message, '(#100) param filtering must be an array.');

    const badFiltField = await h.graph('GET', `/${SEED_IDS.wabaId}/phone_numbers`, {}, { filtering: JSON.stringify([{ field: 'nope', operator: 'EQUAL', value: 'x' }]) });
    assert.equal(errOf(badFiltField).message, "(#100) Filtering field 'nope' with operation 'equal' is not supported");

    const badQrdl = await h.graph('GET', `/${SEED_IDS.phoneId}/message_qrdls/NOPECODE`);
    assert.equal(errOf(badQrdl).message, '(#100) Param code must be 14 characters long.');

    const badCommerce = await h.graph('POST', `/${SEED_IDS.phoneId}/whatsapp_commerce_settings`, { is_cart_enabled: 'nope' }, undefined, { 'content-type': 'application/json' });
    assert.equal(errOf(badCommerce).message, '(#100) Param is_cart_enabled must be a boolean');

    const shortPin = await h.graph('POST', `/${SEED_IDS.phoneId}/register`, { messaging_product: 'whatsapp', pin: '1' });
    assert.equal(errOf(shortPin).message, '(#100) Param pin must be 6 characters long.');

    const twoStep = await h.graph('POST', `/${SEED_IDS.phoneId}`, { pin: '1' });
    assert.equal(twoStep.status, 200);

    const bspErr = await h.graph('GET', `/${SEED_IDS.wabaId}`, {}, { fields: 'country,on_behalf_of_business_info,primary_funding_id' });
    assert.equal(errOf(bspErr).code, 10);

    const phoneMore = await h.graph('GET', `/${SEED_IDS.phoneId}`, {}, { fields: 'certificate,new_name_status,is_pin_enabled,search_visibility,conversational_automation' });
    assert.equal(phoneMore.status, 200);
    assert.equal((phoneMore.body as Record<string, unknown>).is_pin_enabled, false);
    assert.equal((phoneMore.body as Record<string, unknown>).new_name_status, 'NONE');
    assert.equal((phoneMore.body as Record<string, unknown>).search_visibility, 'VISIBLE');
  });
});
