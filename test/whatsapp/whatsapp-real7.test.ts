// Unit tests for round-7 features: COPY_CODE & documented template components, send-time rendering,
// click counting, monotonic live IDs, webhook setup fault diagnostics, delivery response recording, and flow control.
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
import { handleFlowExchangeControl, handleGetFlowControl, handleRecordClickControl } from '../../src/modules/whatsapp/control-flows.ts';
import { saveFlow, saveTemplate, getMessage } from '../../src/modules/whatsapp/state.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

const openStores: SimStore[] = [];
afterEach(() => {
  while (openStores.length > 0) openStores.pop()?.close();
});

function createHarness(transport?: ConstructorParameters<typeof WebhookDispatcher>[0]['transport']) {
  const clock = new FakeClock(Date.UTC(2026, 11, 25, 12, 0, 0));
  const ids = new SequentialIdSource(900000000000n);
  const store = new SimStore(':memory:');
  openStores.push(store);
  const spec = new SpecRegistry();
  const config = loadConfig({ CHATSTAGE_DATA: ':memory:', CHATSTAGE_PUBLIC_URL: 'https://127.0.0.1:4743' });
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const usage = new UsageTracker();
  const webhooks = new WebhookDispatcher({
    store, clock, ids, events, faults, trustPaths: [], timeoutMs: 1000,
    transport: transport ?? (async () => ({ status: 202, body: '{"accepted":true}', error: null })),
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
    query?: Record<string, string>,
  ): IncomingRequest {
    const parts = rawPath.split('/').filter(Boolean);
    const hasVer = parts[0] !== undefined && /^v\d+\.\d+$/.test(parts[0]);
    const version = hasVer ? parts[0]! : spec.latestVersion;
    const segments = hasVer ? parts.slice(1) : parts;
    return {
      method,
      rawMethod: method,
      host: '127.0.0.1:4700',
      path: rawPath,
      version,
      explicitVersion: hasVer,
      segments,
      query: new URLSearchParams(query ?? {}),
      headers: { authorization: `Bearer ${SEED_SECRETS.systemToken}`, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      params,
      files: [],
      rawBody: Buffer.from(method === 'POST' ? JSON.stringify(params) : ''),
      remoteAddress: '127.0.0.1',
      isHttps: false,
    };
  }

  async function call(method: string, rawPath: string, params: Record<string, unknown> = {}, query?: Record<string, string>): Promise<OutgoingResponse> {
    return router.handle(buildReq(method, rawPath, params, query));
  }

  return { sim, store, clock, ids, events, webhooks, call, buildReq };
}

describe('round-7 templates', () => {
  it('accepts COPY_CODE in MARKETING and rejects it in UTILITY with exact #100 enum', async () => {
    const h = createHarness();
    const ok = await h.call('POST', `/v27.0/${SEED_IDS.wabaId}/message_templates`, {
      name: 'winter_coupon',
      language: 'en_US',
      category: 'MARKETING',
      components: [
        { type: 'BODY', text: 'Use code {{1}} for your discount on all items today.', example: { body_text: [['WINTER25']] } },
        { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Unsubscribe' }, { type: 'COPY_CODE', example: 'WINTER25' }] },
      ],
    });
    assert.equal(ok.status, 200);
    const bad = await h.call('POST', `/v27.0/${SEED_IDS.wabaId}/message_templates`, {
      name: 'utility_coupon',
      language: 'en_US',
      category: 'UTILITY',
      components: [
        { type: 'BODY', text: 'Your code is ready for pickup today.' },
        { type: 'BUTTONS', buttons: [{ type: 'COPY_CODE', example: 'ABC123' }] },
      ],
    });
    assert.equal(bad.status, 400);
    const err = (bad.body as { error: { code: number; message: string } }).error;
    assert.equal(err.code, 100);
    assert.match(err.message, /must be one of \{QUICK_REPLY, URL, PHONE_NUMBER/);
  });

  it('validates LIMITED_TIME_OFFER, CAROUSEL, CALL_PERMISSION_REQUEST, and LOCATION header', async () => {
    const h = createHarness();
    const ltoOk = await h.call('POST', `/v27.0/${SEED_IDS.wabaId}/message_templates`, {
      name: 'flash_sale',
      language: 'en_US',
      category: 'MARKETING',
      components: [
        { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['4::abc'] } },
        { type: 'LIMITED_TIME_OFFER', limited_time_offer: { text: 'Expiring!', has_expiration: true } },
        { type: 'BODY', text: 'Shop today for special seasonal savings.' },
        { type: 'BUTTONS', buttons: [{ type: 'COPY_CODE', example: 'FLASH25' }] },
      ],
    });
    assert.equal(ltoOk.status, 200);

    const ltoFooter = await h.call('POST', `/v27.0/${SEED_IDS.wabaId}/message_templates`, {
      name: 'flash_sale_footer',
      language: 'en_US',
      category: 'MARKETING',
      components: [
        { type: 'LIMITED_TIME_OFFER', limited_time_offer: { text: 'Expiring!' } },
        { type: 'BODY', text: 'Shop today for special seasonal savings.' },
        { type: 'FOOTER', text: 'No footer allowed' },
      ],
    });
    assert.equal(ltoFooter.status, 400);

    const carouselOk = await h.call('POST', `/v27.0/${SEED_IDS.wabaId}/message_templates`, {
      name: 'promo_carousel',
      language: 'en_US',
      category: 'MARKETING',
      components: [
        { type: 'BODY', text: 'Check out our newest featured items today.' },
        {
          type: 'CAROUSEL',
          cards: [0, 1].map((n) => ({
            components: [
              { type: 'HEADER', format: 'IMAGE', example: { header_handle: [`4::img${n}`] } },
              { type: 'BODY', text: `Card ${n} description` },
              { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Buy', url: 'https://example.com/item/{{1}}', example: ['https://example.com/item/1'] }] },
            ],
          })),
        },
      ],
    });
    assert.equal(carouselOk.status, 200);

    const callPermOk = await h.call('POST', `/v27.0/${SEED_IDS.wabaId}/message_templates`, {
      name: 'support_call_req',
      language: 'en_US',
      category: 'UTILITY',
      components: [
        { type: 'BODY', text: 'Can our team call you about your recent order?' },
        { type: 'CALL_PERMISSION_REQUEST' },
      ],
    });
    assert.equal(callPermOk.status, 200);

    const callPermConflict = await h.call('POST', `/v27.0/${SEED_IDS.wabaId}/message_templates`, {
      name: 'support_call_bad',
      language: 'en_US',
      category: 'UTILITY',
      components: [
        { type: 'BODY', text: 'Can our team call you about your recent order?' },
        { type: 'CALL_PERMISSION_REQUEST' },
        { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Yes' }] },
      ],
    });
    assert.equal(callPermConflict.status, 400);

    const locAuthBad = await h.call('POST', `/v27.0/${SEED_IDS.wabaId}/message_templates`, {
      name: 'auth_loc_bad',
      language: 'en_US',
      category: 'AUTHENTICATION',
      components: [
        { type: 'HEADER', format: 'LOCATION' },
        { type: 'BODY', add_security_recommendation: true },
        { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE' }] },
      ],
    });
    assert.equal(locAuthBad.status, 400);
  });

  it('renders copy_code, url, quick_reply, location header, and LTO parameters on send', async () => {
    const h = createHarness();
    const tplId = h.ids.nextId();
    saveTemplate(h.sim, {
      id: tplId,
      waba_id: SEED_IDS.wabaId,
      name: 'combo_offer',
      language: 'en_US',
      category: 'MARKETING',
      parameter_format: 'POSITIONAL',
      status: 'APPROVED',
      quality_score: { score: 'GREEN', date: h.clock.nowSeconds() },
      rejected_reason: 'NONE',
      components: [
        { type: 'HEADER', format: 'LOCATION' },
        { type: 'LIMITED_TIME_OFFER', limited_time_offer: { text: 'Ends soon', has_expiration: true } },
        { type: 'BODY', text: 'Visit our store and save today.' },
        {
          type: 'BUTTONS',
          buttons: [
            { type: 'QUICK_REPLY', text: 'Thanks' },
            { type: 'COPY_CODE', example: 'OLD' },
            { type: 'URL', text: 'Shop', url: 'https://example.com/p/{{1}}', example: ['https://example.com/p/demo'] },
          ],
        },
      ],
      edit_timestamps: [],
      last_updated_time: h.clock.nowMs(),
    });
    const sent = await h.call('POST', `/v27.0/${SEED_IDS.phoneId}/messages`, {
      messaging_product: 'whatsapp',
      to: '15550101001',
      type: 'template',
      template: {
        name: 'combo_offer',
        language: { code: 'en_US' },
        components: [
          { type: 'header', parameters: [{ type: 'location', location: { latitude: 41.0, longitude: 29.0, name: 'Main Shop', address: '1 Market St' } }] },
          { type: 'limited_time_offer', parameters: [{ type: 'limited_time_offer', limited_time_offer: { expiration_time_ms: 1798170000000 } }] },
          { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'qr_ok' }] },
          { type: 'button', sub_type: 'copy_code', index: '1', parameters: [{ type: 'coupon_code', coupon_code: 'SAVE30' }] },
          { type: 'button', sub_type: 'url', index: '2', parameters: [{ type: 'text', text: 'shoes' }] },
        ],
      },
    });
    assert.equal(sent.status, 200);
    const msgId = (sent.body as { messages: Array<{ id: string }> }).messages[0]!.id;
    const stored = getMessage(h.sim, msgId);
    assert.ok(stored?.template);
    assert.equal((stored.template.header?.location as { name: string }).name, 'Main Shop');
    assert.equal(stored.template.limited_time_offer?.expiration_time_ms, 1798170000000);
    assert.equal(stored.template.buttons[0]?.payload, 'qr_ok');
    assert.equal(stored.template.buttons[1]?.coupon_code, 'SAVE30');
    assert.equal(stored.template.buttons[2]?.url, 'https://example.com/p/shoes');

    const beforeDeliveries = h.store.listWebhookDeliveries().length;
    const clickRes = handleRecordClickControl(
      { ...h.sim, req: h.buildReq('POST', '/click', { url: 'https://example.com/p/shoes' }), token: null, app: null, traceId: 't1', responseHeaders: {} },
      { business: SEED_IDS.phoneId, contact: '15550101001', id: msgId },
    );
    assert.equal(clickRes.status, 200);
    assert.equal((clickRes.body as { click_count: number }).click_count, 1);
    assert.equal(h.store.listWebhookDeliveries().length, beforeDeliveries);
  });
});

describe('round-7 ids, webhooks, diagnostics, and flows', () => {
  it('advances monotonic IDs when nextResetStart is set while keeping fixed default reset', () => {
    const fixed = new SequentialIdSource();
    const a = fixed.nextId();
    fixed.reset();
    assert.equal(fixed.nextId(), a);

    let seq = 5_000_000n;
    const live = new SequentialIdSource(seq, {
      nextResetStart: (cur) => {
        seq = cur + 1_000_000n;
        return seq;
      },
    });
    const first = BigInt(live.nextId());
    live.reset();
    const afterReset = BigInt(live.nextId());
    assert.ok(afterReset > first);
  });

  it('records skipped setup faults with fix route and captures receiver response body/time', async () => {
    const h = createHarness(async () => ({ status: 201, body: 'accepted-body-sample', error: null }));
    const skippedEvents: Array<Record<string, unknown>> = [];
    h.events.subscribe((ev) => {
      if (ev.type === 'webhook.skipped') skippedEvents.push(ev.data);
    });

    const deliveredNone = await h.webhooks.dispatch({
      object: 'page',
      objectId: SEED_IDS.pageId,
      field: 'messages',
      payload: { object: 'page', entry: [] },
    });
    assert.equal(deliveredNone.length, 0);
    assert.equal(h.store.listWebhookDeliveries().length, 0);
    assert.equal(skippedEvents.length, 1);
    assert.match(String(skippedEvents[0]?.message), /subscribed_apps/);
    assert.match(String(skippedEvents[0]?.fixRoute), /^#\/business\/pages\//);

    // Subscribe page and verify no_callback diagnostic.
    h.store.putSubscribedApp({
      objectId: SEED_IDS.pageId,
      appId: SEED_IDS.appId,
      subscribedFields: ['messages'],
      updatedAt: h.clock.nowMs(),
    });
    const noCb = h.webhooks.diagnose({ object: 'page', objectId: SEED_IDS.pageId, field: 'messages' });
    assert.equal(noCb?.reasonCode, 'no_callback');

    // Add callback missing 'calls' field and verify field_not_subscribed diagnostic.
    h.store.putSubscription({
      appId: SEED_IDS.appId,
      object: 'page',
      callbackUrl: 'https://receiver.example/hook',
      verifyToken: 'vt',
      fields: ['standby'],
      active: true,
      updatedAt: h.clock.nowMs(),
    });
    const missingField = h.webhooks.diagnose({ object: 'page', objectId: SEED_IDS.pageId, field: 'messages' });
    assert.equal(missingField?.reasonCode, 'field_not_subscribed');

    // Fix subscription and confirm receiver response is recorded.
    h.store.putSubscription({
      appId: SEED_IDS.appId,
      object: 'page',
      callbackUrl: 'https://receiver.example/hook',
      verifyToken: 'vt',
      fields: ['messages'],
      active: true,
      updatedAt: h.clock.nowMs(),
    });
    const delivered = await h.webhooks.dispatch({
      object: 'page',
      objectId: SEED_IDS.pageId,
      field: 'messages',
      payload: { object: 'page', entry: [{ id: SEED_IDS.pageId }] },
    });
    assert.equal(delivered.length, 1);
    const saved = h.store.getWebhookDelivery(delivered[0]!.id);
    assert.equal(saved?.httpStatus, 201);
    assert.equal(saved?.responseBody, 'accepted-body-sample');
    assert.equal(typeof saved?.responseTimeMs, 'number');
  });

  it('looks up flows by name or id via control endpoint', async () => {
    const h = createHarness();
    saveFlow(h.sim, {
      id: 'flow_9001',
      waba_id: SEED_IDS.wabaId,
      name: 'booking_flow',
      categories: ['APPOINTMENT_BOOKING'],
      status: 'PUBLISHED',
      validation_errors: [],
      flow_json: JSON.stringify({ version: '6.0', screens: [{ id: 'START', title: 'Start', layout: { type: 'SingleColumnLayout', children: [] } }] }),
    });
    const res = handleGetFlowControl(
      { ...h.sim, req: h.buildReq('GET', '/_sim/whatsapp/flows/booking_flow'), token: null, app: null, traceId: 't2', responseHeaders: {} },
      { id: 'booking_flow' },
    );
    assert.equal(res.status, 200);
    assert.equal((res.body as { id: string }).id, 'flow_9001');

    const noEp = await handleFlowExchangeControl(
      { ...h.sim, req: h.buildReq('POST', '/_sim/whatsapp/flows/flow_9001/exchange', { action: 'INIT' }), token: null, app: null, traceId: 't3', responseHeaders: {} },
      { id: 'flow_9001' },
    );
    assert.equal(noEp.status, 400);
  });
});
