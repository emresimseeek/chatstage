// Unit tests for WhatsApp round-2 schema rules, 131030 allowed recipients, templates, analytics and outbound media link fetch.
// Uses FakeClock, SequentialIdSource, in-memory SQLite and local loopback fixture (no external network, no sleep).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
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
import { WebhookDispatcher, type WebhookTransport } from '../../src/core/webhooks.ts';
import loginModule from '../../src/modules/login/index.ts';
import whatsappModule from '../../src/modules/whatsapp/index.ts';
import { fetchLinkedMediaAndDeliver } from '../../src/modules/whatsapp/media-fetch.ts';
import { applyMessageStatus, toContractMessage } from '../../src/modules/whatsapp/messages.ts';
import { ensureContact, getMessage, saveMessage } from '../../src/modules/whatsapp/state.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

interface CapturedWebhook {
  body: Record<string, unknown>;
}

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const openStores: SimStore[] = [];
afterEach(() => {
  while (openStores.length > 0) openStores.pop()?.close();
});

function createHarness() {
  const clock = new FakeClock(Date.UTC(2026, 11, 1, 12, 0, 0));
  const ids = new SequentialIdSource(400000000000n);
  const store = new SimStore(':memory:');
  openStores.push(store);
  const spec = new SpecRegistry();
  const config = loadConfig({ CHATSTAGE_DATA: ':memory:', CHATSTAGE_PUBLIC_URL: 'https://127.0.0.1:4743', CHATSTAGE_OUTBOUND_HOSTS: '127.0.0.1' });
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const usage = new UsageTracker();
  const captured: CapturedWebhook[] = [];
  const transport: WebhookTransport = async (req) => {
    if (req.method === 'GET') {
      return { status: 200, body: new URL(req.url).searchParams.get('hub.challenge') ?? '', error: null };
    }
    captured.push({ body: JSON.parse(req.body ?? '{}') as Record<string, unknown> });
    return { status: 200, body: 'ok', error: null };
  };
  const webhooks = new WebhookDispatcher({ store, clock, ids, events, faults, trustPaths: [], timeoutMs: 1000, transport });
  const sim: SimContext = { config, spec, store, clock, ids, events, webhooks, faults, usage };
  seedWorld(sim, 'minimal');
  whatsappModule.seed?.(sim);
  const app = store.listApps()[0]!;
  store.putSubscription({
    appId: app.id, object: 'whatsapp_business_account', callbackUrl: 'http://127.0.0.1:9999/webhook',
    verifyToken: 'vt', fields: ['messages'], active: true, updatedAt: clock.nowMs(),
  });
  store.putSubscribedApp({
    objectId: SEED_IDS.wabaId, appId: app.id, subscribedFields: ['messages'],
    overrideCallbackUri: 'http://127.0.0.1:9999/webhook', updatedAt: clock.nowMs(),
  });
  const router = new GraphRouter(sim, [loginModule, whatsappModule]);

  function buildReq(method: string, path: string, params: Record<string, unknown>, query?: Record<string, string>): IncomingRequest {
    const qs = new URLSearchParams(query);
    return {
      method, rawMethod: method, host: '127.0.0.1:4700', path: `/v26.0${path}`,
      version: 'v26.0', explicitVersion: true, segments: path.split('/').filter(Boolean),
      query: qs, headers: { authorization: `Bearer ${SEED_SECRETS.systemToken}` },
      params: { ...params }, files: [], rawBody: Buffer.alloc(0), remoteAddress: '127.0.0.1', isHttps: false,
    };
  }
  async function graph(method: string, path: string, params: Record<string, unknown> = {}, query?: Record<string, string>): Promise<OutgoingResponse> {
    return router.handle(buildReq(method, path, params, query));
  }
  async function control(method: 'GET' | 'POST', pattern: string, params: Record<string, unknown> = {}, pathParams: Record<string, string> = {}): Promise<OutgoingResponse> {
    const route = whatsappModule.control!.find((r) => r.method === method && r.pattern === pattern);
    assert.ok(route, `Control route ${method} ${pattern} missing`);
    const ctx: RequestContext = { ...sim, req: buildReq(method, `/_sim/whatsapp${pattern}`, params), token: null, app: null, traceId: 't', responseHeaders: {} };
    return route.handler(ctx, pathParams);
  }
  return { sim, clock, captured, graph, control };
}

describe('whatsapp round-2 real API alignment', () => {
  it('validates message schema errors, ordering and 131030 allowed recipients', async () => {
    const h = createHarness();
    const imgEmpty = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', type: 'image', image: {} });
    assert.equal((imgEmpty.body as { error: { code: number; message: string; error_data: { details: string } } }).error.code, 132018);
    assert.equal((imgEmpty.body as { error: { message: string } }).error.message, '(#132018) There’s an issue with the parameters in your template');
    assert.equal((imgEmpty.body as { error: { error_data: { details: string } } }).error.error_data.details, 'Either one of media ID or link must be present');

    const badLink = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', type: 'image', image: { link: 5 } });
    assert.equal((badLink.body as { error: { message: string } }).error.message, '(#100) Param image.link is not a valid URI.');

    const docMissing = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', type: 'document' });
    assert.equal((docMissing.body as { error: { code: number; error_data: { details: string } } }).error.code, 100);
    assert.ok((docMissing.body as { error: { error_data: { details: string } } }).error.error_data.details.includes("The parameter 'document' cannot be null"));

    const contactsEmpty = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', type: 'contacts', contacts: [] });
    assert.ok((contactsEmpty.body as { error: { error_data: { details: string } } }).error.error_data.details.includes("The parameter 'contacts' cannot be null"));

    const rxEmpty = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', type: 'reaction', reaction: {} });
    const rxMsg = (rxEmpty.body as { error: { message: string } }).error.message;
    assert.ok(rxMsg.includes("missing : 'message_id'") && rxMsg.includes("missing : 'emoji'"));

    const btnNoAction = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', type: 'interactive', interactive: { type: 'button', body: { text: 'x' } } });
    assert.equal((btnNoAction.body as { error: { message: string } }).error.message, "The parameter interactive['action'] is required.");

    const readNoId = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', status: 'read' });
    assert.equal((readNoId.body as { error: { message: string } }).error.message, 'The parameter to is required.');

    const badTyping = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', status: 'read', message_id: 'wamid.x', typing_indicator: { type: 'nope' } });
    assert.ok((badTyping.body as { error: { message: string } }).error.message.includes("expected : '[text]' but got 'nope'"));

    const tplBadComp = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', type: 'template', template: { name: 'x', language: { code: 'en' }, components: [{ type: 'nope' }] } });
    assert.ok((tplBadComp.body as { error: { message: string } }).error.message.includes('template.components.0.type'));

    // Enable allowed_recipients -> 131030 triggers before button count check.
    await h.control('POST', '/phones/:id/state', { allowed_recipients_enabled: true, allowed_recipients: ['15550100101'] }, { id: SEED_IDS.phoneId });
    const blockedBtn = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', type: 'interactive', interactive: { type: 'button', body: { text: 'x' }, action: {} } });
    assert.equal((blockedBtn.body as { error: { code: number } }).error.code, 131030);
    const blockedTr = await h.graph('POST', `/${SEED_IDS.phoneId}/messages`, { messaging_product: 'whatsapp', to: '0', text: { body: 'x' } }, { locale: 'tr_TR' });
    assert.ok((blockedTr.body as { error: { error_data: { details: string } } }).error.error_data.details.includes('izin verilenler listesinde değil'));
  });

  it('validates templates order, hello_world header, phone endpoints and analytics', async () => {
    const h = createHarness();
    const listRes = await h.graph('GET', `/${SEED_IDS.wabaId}/message_templates`);
    const hello = (listRes.body as { data: Array<{ name: string; components: Array<Record<string, unknown>> }> }).data.find((t) => t.name === 'hello_world');
    assert.deepEqual(hello?.components[0], { type: 'HEADER', format: 'TEXT', text: 'Hello World' });

    const noComps = await h.graph('POST', `/${SEED_IDS.wabaId}/message_templates`, { name: 'zz_x', language: 'en', category: 'UTILITY' });
    assert.equal((noComps.body as { error: { error_subcode: number } }).error.error_subcode, 2388230);

    const badName = await h.graph('POST', `/${SEED_IDS.wabaId}/message_templates`, { name: 'ZZ Bad!', language: 'en', category: 'UTILITY', components: [{ type: 'BODY', text: 'x' }] });
    assert.equal((badName.body as { error: { error_subcode: number } }).error.error_subcode, 2388046);

    const badLang = await h.graph('POST', `/${SEED_IDS.wabaId}/message_templates`, { name: 'zz_x', language: 'nope', category: 'UTILITY', components: [{ type: 'BODY', text: 'x' }] });
    assert.equal((badLang.body as { error: { error_subcode: number } }).error.error_subcode, 2388049);

    const badComp = await h.graph('POST', `/${SEED_IDS.wabaId}/message_templates`, { name: 'zz_x', language: 'en', category: 'UTILITY', components: [{ type: 'NOPE', text: 'x' }] });
    assert.ok((badComp.body as { error: { message: string } }).error.message.includes("Param components[0]['type'] must be one of"));

    const profileDef = await h.graph('GET', `/${SEED_IDS.phoneId}/whatsapp_business_profile`);
    assert.deepEqual(profileDef.body, { data: [{ messaging_product: 'whatsapp' }] });

    const badGran = await h.graph('GET', `/${SEED_IDS.wabaId}`, {}, { fields: 'analytics.start(1).end(2).granularity(NOPE)' });
    assert.equal((badGran.body as { error: { message: string } }).error.message, "Invalid value 'NOPE' for parameter 'granularity'. Valid values: HALF_HOUR, DAY, MONTH");

    const oldRange = await h.graph('GET', `/${SEED_IDS.wabaId}`, {}, { fields: 'analytics.start(1).end(2).granularity(DAY)' });
    assert.equal((oldRange.body as { error: { error_subcode: number } }).error.error_subcode, 2388336);
    assert.equal((oldRange.body as { error: { error_user_title: string } }).error.error_user_title, 'Lookback range exceeded');

    const oldRangeTr = await h.graph('GET', `/${SEED_IDS.wabaId}`, {}, { fields: 'analytics.start(1).end(2).granularity(DAY)', locale: 'tr_TR' });
    assert.equal((oldRangeTr.body as { error: { error_user_title: string } }).error.error_user_title, 'İnceleme aralığı aşıldı');
  });

  it('downloads outbound media link through outbound.ts and reports 131053 on failure', async () => {
    const h = createHarness();
    const server = createServer((req, res) => {
      if (req.url === '/ok.png') { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG_1X1); return; }
      if (req.url === '/bad.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('nope'); return; }
      res.writeHead(404); res.end('missing');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}`;
    try {
      const phone = h.sim.store.getObject(SEED_IDS.phoneId)!;
      const contact = ensureContact(h.sim, '15550100101');
      const onComplete = async (ctx: SimContext, p: typeof phone, c: typeof contact, m: NonNullable<ReturnType<typeof getMessage>>, failure?: { code: number; details: string }) => {
        await applyMessageStatus(ctx, p, c, m, failure ? 'failed' : 'sent', failure?.code, failure?.details);
      };

      const okMsg = saveMessage(h.sim, {
        id: 'wamid.link_ok', channel: 'whatsapp', business: phone.id, contact: contact.id, direction: 'out',
        type: 'image', at: h.clock.nowMs(), reactions: [], status: 'accepted', edited: false, unsent: false,
        media: { id: 'link:1', url: '', source_link: `${base}/ok.png`, mime_type: 'image/jpeg', size: 0 },
      });
      await fetchLinkedMediaAndDeliver(h.sim, phone, contact, okMsg, { kind: 'image', link: `${base}/ok.png` }, onComplete, toContractMessage);
      const savedOk = getMessage(h.sim, 'wamid.link_ok');
      assert.equal(savedOk?.status, 'sent');
      assert.ok(savedOk?.media?.url.startsWith('/_sim/media/'));
      assert.equal(savedOk?.media?.size, PNG_1X1.length);

      const badMsg = saveMessage(h.sim, {
        id: 'wamid.link_bad', channel: 'whatsapp', business: phone.id, contact: contact.id, direction: 'out',
        type: 'image', at: h.clock.nowMs(), reactions: [], status: 'accepted', edited: false, unsent: false,
        media: { id: 'link:2', url: '', source_link: `${base}/bad.txt`, mime_type: 'image/jpeg', size: 0 },
      });
      await fetchLinkedMediaAndDeliver(h.sim, phone, contact, badMsg, { kind: 'image', link: `${base}/bad.txt` }, onComplete, toContractMessage);
      const savedBad = getMessage(h.sim, 'wamid.link_bad');
      assert.equal(savedBad?.status, 'failed');
      assert.equal(savedBad?.error?.code, 131053);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
