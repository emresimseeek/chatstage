// Unit tests for the WhatsApp Cloud API module (messages, window, statuses, media, templates, phone, control).
// Uses FakeClock, SequentialIdSource, in-memory SQLite and an injected webhook transport (no network, no sleep).
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { EventBus } from '../../src/core/events.ts';
import { FaultManager } from '../../src/core/faults.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { GraphRouter } from '../../src/core/router.ts';
import { SpecRegistry } from '../../src/core/spec.ts';
import { SimStore } from '../../src/core/store.ts';
import type { IncomingRequest, OutgoingResponse, RequestContext, SimContext, UploadedFile } from '../../src/core/types.ts';
import { UsageTracker } from '../../src/core/usage.ts';
import { WebhookDispatcher, type WebhookTransport } from '../../src/core/webhooks.ts';
import loginModule from '../../src/modules/login/index.ts';
import whatsappModule from '../../src/modules/whatsapp/index.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

interface CapturedWebhook {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  raw: string;
}

interface Harness {
  sim: SimContext;
  router: GraphRouter;
  clock: FakeClock;
  ids: SequentialIdSource;
  webhooks: CapturedWebhook[];
  graph(opts: {
    method?: string;
    path: string;
    query?: Record<string, string>;
    params?: Record<string, unknown>;
    files?: UploadedFile[];
    token?: string;
    headers?: Record<string, string>;
  }): Promise<OutgoingResponse>;
  control(method: 'GET' | 'POST', pattern: string, params?: Record<string, unknown>, query?: Record<string, string>): Promise<OutgoingResponse>;
  close(): void;
}

const openHarnesses: Harness[] = [];

afterEach(() => {
  while (openHarnesses.length > 0) {
    openHarnesses.pop()?.close();
  }
});

const DEFAULT_WA_FIELDS = [
  'messages',
  'message_template_status_update',
  'message_template_quality_update',
  'message_template_components_update',
  'template_category_update',
  'phone_number_quality_update',
  'account_update',
];

function createHarness(): Harness {
  const clock = new FakeClock(Date.UTC(2026, 6, 1, 12, 0, 0));
  const ids = new SequentialIdSource(300000000000n);
  const spec = new SpecRegistry();
  const store = new SimStore(':memory:');
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const usage = new UsageTracker();
  const captured: CapturedWebhook[] = [];
  const transport: WebhookTransport = async (req) => {
    if (req.method === 'GET') {
      return { status: 200, body: new URL(req.url).searchParams.get('hub.challenge') ?? '', error: null };
    }
    const raw = req.body ?? '{}';
    captured.push({ url: req.url, headers: req.headers, body: JSON.parse(raw) as Record<string, unknown>, raw });
    return { status: 200, body: 'ok', error: null };
  };
  const webhooks = new WebhookDispatcher({ store, clock, ids, events, faults, trustPaths: [], timeoutMs: 1000, transport });
  const sim: SimContext = { config: loadConfig({}), spec, store, clock, ids, events, webhooks, faults, usage };
  seedWorld(sim);
  whatsappModule.seed?.(sim);
  store.putSubscription({ appId: SEED_IDS.appId, object: 'whatsapp_business_account', callbackUrl: 'http://127.0.0.1:9999/webhook', verifyToken: 'sim-verify-token', fields: DEFAULT_WA_FIELDS, active: true, updatedAt: clock.nowMs() });
  store.putSubscribedApp({ objectId: SEED_IDS.wabaId, appId: SEED_IDS.appId, subscribedFields: DEFAULT_WA_FIELDS, updatedAt: clock.nowMs() });
  const router = new GraphRouter(sim, [loginModule, whatsappModule]);

  const graph: Harness['graph'] = async (opts) => {
    const cleanPath = opts.path.startsWith('/') ? opts.path : `/${opts.path}`;
    const req: IncomingRequest = {
      method: opts.method ?? 'GET',
      rawMethod: opts.method ?? 'GET',
      host: '127.0.0.1',
      path: cleanPath,
      version: spec.latestVersion,
      explicitVersion: false,
      segments: cleanPath.split('/').filter(Boolean),
      query: new URLSearchParams(opts.query ?? {}),
      headers: { ...(opts.token === '' ? {} : { authorization: `Bearer ${opts.token ?? SEED_SECRETS.systemToken}` }), ...(opts.headers ?? {}) },
      params: opts.params ?? {},
      files: opts.files ?? [],
      rawBody: Buffer.alloc(0),
      remoteAddress: '127.0.0.1',
      isHttps: false,
    };
    return router.handle(req);
  };

  const control: Harness['control'] = async (method, pattern, params = {}, query = {}) => {
    const segments = pattern.split('/').filter(Boolean);
    for (const route of whatsappModule.control ?? []) {
      if (route.method !== method && route.method !== '*') continue;
      const patSegs = route.pattern.split('/').filter(Boolean);
      if (patSegs.length !== segments.length) continue;
      const matched: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < patSegs.length; i += 1) {
        if (patSegs[i]!.startsWith(':')) matched[patSegs[i]!.slice(1)] = segments[i]!;
        else if (patSegs[i] !== segments[i]) { ok = false; break; }
      }
      if (!ok) continue;
      const ctx: RequestContext = {
        ...sim,
        req: { method, rawMethod: method, host: '127.0.0.1', path: `/_sim/whatsapp${pattern}`, version: spec.latestVersion, explicitVersion: false, segments, query: new URLSearchParams(query), headers: {}, params, files: [], rawBody: Buffer.alloc(0), remoteAddress: '127.0.0.1', isHttps: false },
        token: null, app: null, traceId: ids.nextTraceId(), responseHeaders: {},
      };
      return route.handler(ctx, matched);
    }
    throw new Error(`No control route for ${method} ${pattern}`);
  };

  const harness: Harness = { sim, router, clock, ids, webhooks: captured, graph, control, close: () => store.close() };
  openHarnesses.push(harness);
  return harness;
}

function getWebhookValue(wh: CapturedWebhook): Record<string, unknown> {
  const entry = (wh.body.entry as Array<Record<string, unknown>>)[0]!;
  const change = (entry.changes as Array<Record<string, unknown>>)[0]!;
  return change.value as Record<string, unknown>;
}

describe('whatsapp acceptance calls', () => {
  it('subscribes WABA, lists phone numbers and reads phone health fields', async () => {
    const h = createHarness();
    const sub = await h.graph({ method: 'POST', path: `/${SEED_IDS.wabaId}/subscribed_apps` });
    assert.equal(sub.status, 200);
    assert.deepEqual(sub.body, { success: true });

    const phones = await h.graph({ path: `/${SEED_IDS.wabaId}/phone_numbers`, query: { fields: 'id', limit: '100' } });
    assert.equal(phones.status, 200);
    const data = (phones.body as { data: Array<{ id: string }> }).data;
    assert.equal(data[0]?.id, SEED_IDS.phoneId);

    const health = await h.graph({ path: `/${SEED_IDS.phoneId}`, query: { fields: 'quality_rating,status,code_verification_status,health_status' } });
    assert.equal(health.status, 200);
    const hb = health.body as Record<string, unknown>;
    assert.equal(hb.quality_rating, 'GREEN');
    assert.equal(hb.status, 'CONNECTED');
    assert.equal(hb.code_verification_status, 'VERIFIED');
    assert.equal((hb.health_status as { can_send_message: string }).can_send_message, 'AVAILABLE');
  });

  it('handles signed inbound text, mark as read with typing, outbound reply and status webhooks', async () => {
    const h = createHarness();
    const inbound = await h.control('POST', `/chats/${SEED_IDS.phoneId}/15550100091/messages`, { type: 'text', text: 'Hello!' });
    assert.equal(inbound.status, 201);
    const inboundId = (inbound.body as { id: string }).id;
    assert.equal(h.webhooks.length, 1);

    const expectedSig = `sha256=${createHmac('sha256', SEED_SECRETS.appSecret).update(h.webhooks[0]!.raw, 'utf8').digest('hex')}`;
    assert.equal(h.webhooks[0]!.headers['X-Hub-Signature-256'], expectedSig);
    const val = getWebhookValue(h.webhooks[0]!);
    const msgs = val.messages as Array<Record<string, unknown>>;
    assert.equal(msgs[0]?.type, 'text');
    assert.equal((msgs[0]?.text as { body: string }).body, 'Hello!');

    const readRes = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.phoneId}/messages`,
      params: { messaging_product: 'whatsapp', status: 'read', message_id: inboundId, typing_indicator: { type: 'text' } },
    });
    assert.equal(readRes.status, 200);
    assert.deepEqual(readRes.body, { success: true });

    const reply = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.phoneId}/messages`,
      params: {
        messaging_product: 'whatsapp',
        to: '+15550100091',
        type: 'text',
        text: { body: 'Hi back!' },
        biz_opaque_callback_data: 'ref-42',
      },
    });
    assert.equal(reply.status, 200);
    const statuses = h.webhooks.slice(1).map((w) => ((getWebhookValue(w).statuses as Array<Record<string, unknown>>)[0]!));
    assert.deepEqual(statuses.map((s) => s.status), ['sent', 'delivered']);
    assert.equal(statuses[0]?.biz_opaque_callback_data, 'ref-42');
    assert.equal(statuses[0]?.conversation, undefined); // v24 default omits conversation
    assert.equal((statuses[0]?.pricing as { pricing_model: string }).pricing_model, 'PMP');
  });

  it('uploads, queries metadata with 5-min expiring URL, downloads with token and rejects expired URL', async () => {
    const h = createHarness();
    const bytes = Buffer.from('fake-jpeg-bytes');
    const up = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.phoneId}/media`,
      params: { messaging_product: 'whatsapp' },
      files: [{ fieldName: 'file', filename: 'photo.jpg', contentType: 'image/jpeg', data: bytes }],
    });
    assert.equal(up.status, 200);
    const mediaId = (up.body as { id: string }).id;

    const info = await h.graph({ path: `/${mediaId}`, query: { fields: 'url,mime_type' } });
    assert.equal(info.status, 200);
    const urlStr = (info.body as { url: string }).url;
    assert.equal((info.body as { mime_type: string }).mime_type, 'image/jpeg');
    const parsed = new URL(urlStr);
    const queryObj: Record<string, string> = {};
    parsed.searchParams.forEach((v, k) => { queryObj[k] = v; });

    const dl = await h.graph({ path: parsed.pathname, query: queryObj });
    assert.equal(dl.status, 200);
    assert.deepEqual(dl.raw, bytes);

    h.clock.advanceMs(6 * 60 * 1000);
    const expired = await h.graph({ path: parsed.pathname, query: queryObj });
    assert.equal(expired.status, 404);
  });
});

describe('whatsapp window, statuses, templates and faults', () => {
  it('accepts free-form outside 24h window and fails via status webhook 131047', async () => {
    const h = createHarness();
    const res = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.phoneId}/messages`,
      params: { messaging_product: 'whatsapp', to: '+15550100092', type: 'text', text: { body: 'Late reply' } },
    });
    assert.equal(res.status, 200);
    const wh = getWebhookValue(h.webhooks[0]!);
    assert.equal(wh.contacts, undefined);
    const st = (wh.statuses as Array<Record<string, unknown>>)[0]!;
    assert.equal(st.status, 'failed');
    assert.equal((st.errors as Array<{ code: number }>)[0]?.code, 131047);
  });

  it('reverses status order when unlucky_order is enabled', async () => {
    const h = createHarness();
    await h.control('POST', '/settings', { unlucky_order: true, read: 'auto', status_version: 'v23' });
    await h.control('POST', `/chats/${SEED_IDS.phoneId}/15550100091/messages`, { type: 'text', text: 'Ping' });
    h.webhooks.length = 0;

    const res = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.phoneId}/messages`,
      params: { messaging_product: 'whatsapp', to: '+15550100091', type: 'text', text: { body: 'Pong' } },
    });
    assert.equal(res.status, 200);
    const statuses = h.webhooks.map((w) => ((getWebhookValue(w).statuses as Array<Record<string, unknown>>)[0]!));
    assert.deepEqual(statuses.map((s) => s.status), ['read', 'delivered', 'sent']);
    assert.ok(statuses.some((s) => s.conversation !== undefined));
  });

  it('validates template CRUD, review webhook, send rendering and auth-BSUID 131062', async () => {
    const h = createHarness();
    const bad = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.wabaId}/message_templates`,
      params: { name: 'Bad Name', language: 'en_US', category: 'UTILITY', components: [{ type: 'BODY', text: 'Hi' }] },
    });
    assert.equal(bad.status, 400);

    const created = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.wabaId}/message_templates`,
      params: { name: 'order_done', language: 'en_US', category: 'UTILITY', components: [{ type: 'BODY', text: 'Your order {{1}} is now ready for {{2}} pickup' }] },
    });
    assert.equal(created.status, 200);
    const tplId = (created.body as { id: string }).id;

    const dup = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.wabaId}/message_templates`,
      params: { name: 'order_done', language: 'en_US', category: 'UTILITY', components: [{ type: 'BODY', text: 'Dup' }] },
    });
    assert.equal((dup.body as { error: { error_subcode: number } }).error.error_subcode, 2388024);

    await h.control('POST', `/templates/${tplId}/review`, { status: 'APPROVED' });
    const sent = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.phoneId}/messages`,
      params: {
        messaging_product: 'whatsapp',
        to: '+15550100092',
        type: 'template',
        template: {
          name: 'order_done',
          language: { code: 'en_US' },
          components: [{ type: 'body', parameters: [{ type: 'text', text: '#42' }, { type: 'currency', currency: { fallback_value: '$12.00', code: 'USD', amount_1000: 12000 } }] }],
        },
      },
    });
    assert.equal(sent.status, 200);

    const authTpl = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.wabaId}/message_templates`,
      params: {
        name: 'otp_code',
        language: 'en_US',
        category: 'AUTHENTICATION',
        components: [
          { type: 'BODY', add_security_recommendation: true },
          { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE' }] },
        ],
      },
    });
    assert.equal(authTpl.status, 200);
    await h.control('POST', `/templates/${(authTpl.body as { id: string }).id}/review`, { status: 'APPROVED' });
    const bsuidErr = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.phoneId}/messages`,
      params: {
        messaging_product: 'whatsapp',
        recipient: 'US.13491208655302741918',
        type: 'template',
        template: { name: 'otp_code', language: { code: 'en_US' }, components: [{ type: 'body', parameters: [{ type: 'text', text: '123456' }] }] },
      },
    });
    assert.equal((bsuidErr.body as { error: { code: number } }).error.code, 131062);

    const del = await h.graph({ method: 'DELETE', path: `/${SEED_IDS.wabaId}/message_templates`, query: { name: 'order_done' } });
    assert.equal(del.status, 200);
  });

  it('handles reaction-only sent status, BSUID username inbound, block_users and restricted faults', async () => {
    const h = createHarness();
    const msg = await h.control('POST', `/chats/${SEED_IDS.phoneId}/15550100091/messages`, { type: 'text', text: 'Hi' });
    const msgId = (msg.body as { id: string }).id;
    h.webhooks.length = 0;

    const rx = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.phoneId}/messages`,
      params: { messaging_product: 'whatsapp', to: '+15550100091', type: 'reaction', reaction: { message_id: msgId, emoji: '👍' } },
    });
    assert.equal(rx.status, 200);
    assert.equal(h.webhooks.length, 1);
    assert.equal(((getWebhookValue(h.webhooks[0]!).statuses as Array<{ status: string }>)[0]!).status, 'sent');

    const blk = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.phoneId}/block_users`,
      params: { messaging_product: 'whatsapp', block_users: [{ user: '+15550100091' }, { user: '+15550100092' }] },
    });
    const blkBody = blk.body as { block_users: { added_users: unknown[]; failed_users: Array<{ errors: Array<{ code: number }> }> } };
    assert.equal(blkBody.block_users.added_users.length, 1);
    assert.equal(blkBody.block_users.failed_users[0]?.errors[0]?.code, 131047);

    await h.control('POST', `/phones/${SEED_IDS.phoneId}/state`, { health_state: 'locked' });
    const locked = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.phoneId}/messages`,
      params: { messaging_product: 'whatsapp', to: '+15550100091', type: 'text', text: { body: 'Nope' } },
    });
    assert.equal((locked.body as { error: { code: number } }).error.code, 131031);
  });

  it('matches real API default fields, schema errors, template filters, profile, commerce and per-account health', async () => {
    const h = createHarness();
    const phoneDef = await h.graph({ path: `/${SEED_IDS.phoneId}` });
    assert.equal(phoneDef.status, 200);
    const pb = phoneDef.body as Record<string, unknown>;
    assert.equal((pb.throughput as { level: string }).level, 'STANDARD');
    assert.equal(typeof (pb.webhook_configuration as { application: string }).application, 'string');

    const wabaDef = await h.graph({ path: `/${SEED_IDS.wabaId}` });
    assert.deepEqual(Object.keys(wabaDef.body as object).sort(), ['id', 'message_template_namespace', 'name', 'timezone_id']);

    const wabaFields = await h.graph({
      path: `/${SEED_IDS.wabaId}`,
      query: { fields: 'account_review_status,business_verification_status,ownership_type,health_status' },
    });
    const wb = wabaFields.body as Record<string, unknown>;
    assert.equal(wb.account_review_status, 'APPROVED');
    assert.equal(wb.business_verification_status, 'verified');
    assert.equal(wb.ownership_type, 'SELF_OWNED');

    const phonesDef = await h.graph({ path: `/${SEED_IDS.wabaId}/phone_numbers` });
    const pItem = ((phonesDef.body as { data: Array<Record<string, unknown>> }).data)[0]!;
    assert.equal((pItem.throughput as { level: string }).level, 'STANDARD');
    assert.equal(typeof (pItem.webhook_configuration as { application: string }).application, 'string');

    const tpls = await h.graph({ path: `/${SEED_IDS.wabaId}/message_templates` });
    const tplData = (tpls.body as { data: Array<Record<string, unknown>> }).data;
    assert.ok(tplData.some((t) => t.name === 'hello_world'));
    assert.equal(tplData[0]?.quality_score, undefined);
    assert.equal(typeof tplData[0]?.disable_ios_autofill, 'boolean');
    assert.equal(typeof tplData[0]?.is_primary_device_delivery_only, 'boolean');

    const badStatus = await h.graph({ path: `/${SEED_IDS.wabaId}/message_templates`, query: { status: 'NOPE' } });
    assert.equal(badStatus.status, 400);
    assert.match((badStatus.body as { error: { message: string } }).error.message, /Param status\[0\] must be one of/);

    const badCat = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.wabaId}/message_templates`,
      params: { name: 'zz', language: 'en', category: 'NOPE', components: [] },
    });
    assert.match((badCat.body as { error: { message: string } }).error.message, /Param category must be one of/);

    const profile = await h.graph({ path: `/${SEED_IDS.phoneId}/whatsapp_business_profile` });
    assert.deepEqual(profile.body, { data: [{ messaging_product: 'whatsapp' }] });
    const profileVertical = await h.graph({ path: `/${SEED_IDS.phoneId}/whatsapp_business_profile`, query: { fields: 'vertical' } });
    assert.deepEqual(profileVertical.body, { data: [{ messaging_product: 'whatsapp', vertical: 'RETAIL' }] });

    const commerce = await h.graph({ path: `/${SEED_IDS.phoneId}/whatsapp_commerce_settings` });
    assert.deepEqual(commerce.body, { data: [] });

    const emptyMsg = await h.graph({ method: 'POST', path: `/${SEED_IDS.phoneId}/messages`, params: {} });
    assert.match((emptyMsg.body as { error: { message: string } }).error.message, /constraint 'required'.*missing : 'messaging_product'/);
    assert.equal((emptyMsg.body as { error: { error_data?: unknown } }).error.error_data, undefined);

    const nestedUnknown = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.phoneId}/messages`,
      params: { messaging_product: 'whatsapp', type: 'text', text: { body: 'x', nope: 1 } },
    });
    assert.equal((nestedUnknown.body as { error: { message: string } }).error.message, 'Unexpected key "nope" on param "text".');

    const tplEmpty = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.phoneId}/messages`,
      params: { messaging_product: 'whatsapp', to: '0', type: 'template', template: {} },
    });
    const tplErrMsg = (tplEmpty.body as { error: { message: string } }).error.message;
    assert.ok(tplErrMsg.includes("missing : 'name'") && tplErrMsg.includes("missing : 'language'"));

    const readMissing = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.phoneId}/messages`,
      params: { messaging_product: 'whatsapp', status: 'read', message_id: 'wamid.nope' },
    });
    assert.equal((readMissing.body as { error: { code: number; error_data: { details: string } } }).error.code, 131009);
    assert.equal((readMissing.body as { error: { error_data: { details: string } } }).error.error_data.details, 'Input parameter is invalid');

    await h.control('POST', `/accounts/${SEED_IDS.wabaId}/state`, { health_state: 'unverified' });
    const wabaHealth = await h.graph({ path: `/${SEED_IDS.wabaId}`, query: { fields: 'health_status,business_verification_status' } });
    assert.equal((wabaHealth.body as { business_verification_status: string }).business_verification_status, 'not_verified');
    assert.equal((wabaHealth.body as { health_status: { can_send_message: string } }).health_status.can_send_message, 'LIMITED');
    const bizList = await h.control('GET', '/businesses');
    assert.equal(((bizList.body as { data: Array<{ account_health_state: string }> }).data)[0]?.account_health_state, 'unverified');
  });

  it('emits one read webhook and one free-tier decrement across parallel read calls', async () => {
    const h = createHarness();
    await h.control('POST', '/settings', { delivery: 'manual', read: 'manual', free_tier_remaining: 100 });
    const contactId = '15550100101';
    await h.control('POST', `/chats/${SEED_IDS.phoneId}/${contactId}/messages`, { type: 'text', text: 'Hi' });
    const sent = await h.graph({
      method: 'POST',
      path: `/${SEED_IDS.phoneId}/messages`,
      params: { messaging_product: 'whatsapp', to: contactId, type: 'text', text: { body: 'Hello back' } },
    });
    const wamid = ((sent.body as { messages: Array<{ id: string }> }).messages)[0]?.id;
    assert.ok(wamid);
    h.webhooks.length = 0;

    await Promise.all(
      Array.from({ length: 5 }, () => h.control('POST', `/chats/${SEED_IDS.phoneId}/${contactId}/read`, { message_id: wamid })),
    );

    const readHooks = h.webhooks.filter((w) => {
      const entry = (w.body.entry as Array<{ changes: Array<{ value: { statuses?: Array<{ id: string; status: string }> } }> }>)[0];
      const st = entry?.changes?.[0]?.value?.statuses?.[0];
      return st?.id === wamid && st?.status === 'read';
    });
    assert.equal(readHooks.length, 1);

    const settings = await h.control('GET', '/settings');
    assert.equal((settings.body as { free_tier_remaining: number }).free_tier_remaining, 99);
  });
});
