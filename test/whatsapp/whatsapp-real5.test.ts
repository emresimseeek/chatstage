// Unit tests for WhatsApp and Calling round-5 real API rules (data-driven validation, templates, automation, phone create, calls).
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
  const ids = new SequentialIdSource(700000000000n);
  const store = new SimStore(':memory:');
  openStores.push(store);
  const spec = new SpecRegistry();
  const config = loadConfig({ META_SIM_DATA: ':memory:', META_SIM_PUBLIC_URL: 'https://127.0.0.1:4743' });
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
    query?: Record<string, string>,
  ): IncomingRequest {
    return {
      method, rawMethod: method, host: '127.0.0.1:4700', path, version: 'v26.0', explicitVersion: true,
      segments: path.split('/').filter(Boolean), query: new URLSearchParams(query),
      headers: { authorization: `Bearer ${SEED_SECRETS.systemToken}`, 'content-type': 'application/json' },
      params: { ...params, ...(query ?? {}) }, files: [], rawBody: Buffer.alloc(0),
      remoteAddress: '127.0.0.1', isHttps: false,
    };
  }

  const graph = (method: string, path: string, params: Record<string, unknown> = {}, query?: Record<string, string>): Promise<OutgoingResponse> =>
    router.handle(buildReq(method, path, params, query));

  function enableAllowedRecipients(): void {
    const phone = store.getObject(SEED_IDS.waPhoneId)!;
    store.putObject({
      ...phone,
      fields: { ...phone.fields, allowed_recipients_enabled: true, allowed_recipients: [] },
      updated: clock.nowMs(),
    });
  }

  void ({} as RequestContext);
  return { graph, enableAllowedRecipients };
}

function errOf(res: OutgoingResponse): { code?: number; error_subcode?: number; message?: string; error_data?: { details?: string } } {
  return ((res.body as { error?: Record<string, unknown> })?.error ?? {}) as {
    code?: number; error_subcode?: number; message?: string; error_data?: { details?: string };
  };
}

describe('whatsapp and calling round-5 real API rules', () => {
  it('enforces message schema ordering, scalar coercion, interactive keys, and template send rules', async () => {
    const h = createHarness();
    h.enableAllowedRecipients();
    const p = `/${SEED_IDS.waPhoneId}/messages`;

    const voice = await h.graph('POST', p, { messaging_product: 'whatsapp', to: '15550001111', type: 'audio', audio: { id: '1', voice: 'x' } });
    assert.equal(errOf(voice).code, 100);
    assert.match(errOf(voice).message ?? '', /audio\.voice.*\[boolean, null\]/);

    const noScheme = await h.graph('POST', p, { messaging_product: 'whatsapp', to: '15550001111', type: 'document', document: { link: 'example.com/a.pdf' } });
    assert.equal(errOf(noScheme).code, 131030);

    const emailNum = await h.graph('POST', p, {
      messaging_product: 'whatsapp', to: '15550001111', type: 'contacts',
      contacts: [{ name: { formatted_name: 'A' }, emails: [{ email: 5 }] }],
    });
    assert.equal(errOf(emailNum).code, 131030);

    const badKey = await h.graph('POST', p, {
      messaging_product: 'whatsapp', to: '15550001111', type: 'interactive',
      interactive: { type: 'button', body: { text: 'x' }, action: { buttons: [{ type: 'reply', reply: { id: '1', title: 'a', nope: 1 } }] } },
    });
    assert.equal(errOf(badKey).message, 'Unexpected key "nope" on param "interactive.action.buttons.0.reply".');

    const bodyEmpty = await h.graph('POST', p, {
      messaging_product: 'whatsapp', to: '15550001111', type: 'interactive',
      interactive: { type: 'button', body: {}, action: { buttons: [{ type: 'reply', reply: { id: '1', title: 'a' } }] } },
    });
    assert.match(errOf(bodyEmpty).message ?? '', /interactive\.body.*missing : 'text'/);

    const tplNum = await h.graph('POST', p, { messaging_product: 'whatsapp', to: '15550001111', type: 'template', template: { name: 5, language: { code: 'en_US' } } });
    assert.equal(errOf(tplNum).code, 131030);

    const tplPolicy = await h.graph('POST', p, { messaging_product: 'whatsapp', to: '15550001111', type: 'template', template: { name: 'hello_world', language: { code: 'en_US', policy: 'nope' } } });
    assert.match(errOf(tplPolicy).message ?? '', /template\.language\.policy/);

    const tplSub = await h.graph('POST', p, {
      messaging_product: 'whatsapp', to: '15550001111', type: 'template',
      template: { name: 'hello_world', language: { code: 'en_US' }, components: [{ type: 'button', sub_type: 'nope', index: 0, parameters: [] }] },
    });
    assert.match(errOf(tplSub).message ?? '', /template\.components\.0\.sub_type/);

    const tplBtnMissing = await h.graph('POST', p, {
      messaging_product: 'whatsapp', to: '15550001111', type: 'template',
      template: { name: 'hello_world', language: { code: 'en_US' }, components: [{ type: 'button', sub_type: 'quick_reply', index: 0, parameters: [{ type: 'payload' }] }] },
    });
    assert.equal(errOf(tplBtnMissing).error_data?.details, "button: Parameter 'payload' is mandatory for component parameter type 'payload'");
  });

  it('validates template creation, node defaults, edit order, library paging, automation, phone create, flows, and calls', async () => {
    const h = createHarness();
    const w = `/${SEED_IDS.wabaId}`;

    const hdrVars = await h.graph('POST', `${w}/message_templates`, {
      name: 'cmp_v_hdr', language: 'en', category: 'UTILITY',
      components: [{ type: 'HEADER', format: 'TEXT', text: 'Hi {{1}} and {{2}}' }, { type: 'BODY', text: 'Your order is here' }],
    });
    assert.equal(errOf(hdrVars).error_subcode, 2388029);

    const ftrVar = await h.graph('POST', `${w}/message_templates`, {
      name: 'cmp_v_ftr', language: 'en', category: 'UTILITY',
      components: [{ type: 'BODY', text: 'Your order is here' }, { type: 'FOOTER', text: 'Hi {{1}}' }],
    });
    assert.equal(errOf(ftrVar).error_subcode, 2388029);

    const nlOk = await h.graph('POST', `${w}/message_templates`, {
      name: 'cmp_v_nl', language: 'en', category: 'UTILITY',
      components: [{ type: 'BODY', text: 'Your order\n\n\n\n\nis here' }],
    });
    assert.equal(nlOk.status, 200);

    const authText = await h.graph('POST', `${w}/message_templates`, {
      name: 'cmp_v_at', language: 'en', category: 'AUTHENTICATION',
      components: [{ type: 'BODY', text: 'Code {{1}}' }],
    });
    assert.equal(errOf(authText).error_subcode, 2388042);

    const authNoOtp = await h.graph('POST', `${w}/message_templates`, {
      name: 'cmp_v_ao', language: 'en', category: 'AUTHENTICATION',
      components: [{ type: 'BODY', add_security_recommendation: true }],
    });
    assert.equal(errOf(authNoOtp).error_subcode, 2388148);

    const tplNode = await h.graph('GET', '/wa_tpl_hello_world');
    assert.equal(tplNode.status, 200);
    assert.equal((tplNode.body as { disable_ios_autofill?: boolean }).disable_ios_autofill, false);
    assert.equal(((tplNode.body as { components: Array<{ text?: string }> }).components[0])?.text, 'Hello World');

    const editEmpty = await h.graph('POST', '/wa_tpl_hello_world', {});
    assert.equal(errOf(editEmpty).error_subcode, 3835015);

    const badQuality = await h.graph('GET', `${w}/message_templates`, {}, { quality_score: 'NOPE' });
    assert.match(errOf(badQuality).message ?? '', /quality_score\[0\]/);

    const badBefore = await h.graph('GET', `${w}/message_templates`, {}, { fields: 'name', limit: '2', before: 'zzz' });
    assert.equal(badBefore.status, 500);
    assert.equal(errOf(badBefore).code, 1);

    const lib = await h.graph('GET', '/message_template_library', {}, { limit: '1' });
    assert.equal(lib.status, 200);
    assert.ok((lib.body as { paging?: { next?: string } }).paging?.next);

    const autoBad = await h.graph('POST', `/${SEED_IDS.waPhoneId}/conversational_automation`, { enable_welcome_message: 'x' });
    assert.equal(errOf(autoBad).message, '(#100) Param enable_welcome_message must be a boolean');

    const phoneCreate = await h.graph('POST', `${w}/phone_numbers`, { cc: '1' });
    assert.equal(errOf(phoneCreate).message, '(#100) The parameter phone_number is required.');

    const flowEmpty = await h.graph('POST', `${w}/flows`, { name: 'x', categories: [] });
    assert.equal(flowEmpty.status, 500);

    const uploadEmpty = await h.graph('POST', '/app/uploads', {});
    assert.equal(uploadEmpty.status, 200);

    const callAct = await h.graph('POST', `/${SEED_IDS.waPhoneId}/calls`, { messaging_product: 'whatsapp', action: 5 });
    assert.match(errOf(callAct).message ?? '', /constraint 'enum'.*action.*'5'/);

    const callSess = await h.graph('POST', `/${SEED_IDS.waPhoneId}/calls`, { messaging_product: 'whatsapp', to: '15550001111', action: 'connect', session: 'x' });
    assert.match(errOf(callSess).message ?? '', /\[object, null\]/);
  });
});
