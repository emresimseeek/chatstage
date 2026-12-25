// WhatsApp Business app message echoes (smb_message_echoes): shape, media, edit/revoke, hidden phone, routing, window, and chat view.
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { EventBus } from '../../src/core/events.ts';
import { FaultManager } from '../../src/core/faults.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { SpecRegistry } from '../../src/core/spec.ts';
import { SimStore } from '../../src/core/store.ts';
import type { RequestContext, SimContext } from '../../src/core/types.ts';
import { UsageTracker } from '../../src/core/usage.ts';
import { WebhookDispatcher, type WebhookTransport } from '../../src/core/webhooks.ts';
import whatsappModule from '../../src/modules/whatsapp/index.ts';
import { handleBusinessEcho, handleBusinessEchoEditOrDelete } from '../../src/modules/whatsapp/control-echo.ts';
import { getChat, listMessagesForChat, saveContact } from '../../src/modules/whatsapp/state.ts';
import { SEED_IDS, seedWorld } from '../../seed/index.ts';

const APP_URL = 'https://app.example.test/webhook';
const ACCOUNT_URL = 'https://account.example.test/webhook';
const NUMBER_URL = 'https://number.example.test/webhook';
const WABA = 'whatsapp_business_account';
const CUSTOMER_WA = '15550190001';
const HIDDEN_WA = '15550190002';

const openStores: SimStore[] = [];
afterEach(() => {
  while (openStores.length > 0) openStores.pop()?.close();
});

interface CapturedDelivery {
  url: string;
  payload: Record<string, unknown>;
}

function createHarness(fields: string[] = ['smb_message_echoes']) {
  const clock = new FakeClock(Date.UTC(2026, 11, 1, 12, 0, 0));
  const ids = new SequentialIdSource(500000000000n);
  const store = new SimStore(':memory:');
  openStores.push(store);
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const deliveries: CapturedDelivery[] = [];
  const transport: WebhookTransport = async (req) => {
    if (req.method === 'POST' && req.body) {
      deliveries.push({ url: req.url, payload: JSON.parse(req.body) as Record<string, unknown> });
    }
    return { status: 200, body: 'ok', error: null };
  };
  const webhooks = new WebhookDispatcher({ store, clock, ids, events, faults, trustPaths: [], timeoutMs: 1000, transport });
  const config = loadConfig({ CHATSTAGE_DATA: ':memory:', CHATSTAGE_PUBLIC_URL: 'https://127.0.0.1:4743' });
  const sim: SimContext = { config, spec: new SpecRegistry(), store, clock, ids, events, webhooks, faults, usage: new UsageTracker() };
  seedWorld(sim, 'minimal');
  whatsappModule.seed?.(sim);
  const appId = store.listApps()[0]!.id;
  const at = clock.nowMs();
  store.putSubscription({ appId, object: WABA, callbackUrl: APP_URL, verifyToken: 'v', fields, active: true, updatedAt: at });
  const subscribeAccount = (overrideCallbackUri?: string) => store.putSubscribedApp({
    objectId: SEED_IDS.wabaId,
    appId,
    subscribedFields: [],
    ...(overrideCallbackUri ? { overrideCallbackUri } : {}),
    updatedAt: at,
  });
  subscribeAccount();

  const setPhoneOverride = (url: string) => {
    const phone = store.getObject(SEED_IDS.phoneId)!;
    store.putObject({
      ...phone,
      fields: { ...phone.fields, webhook_configuration: { phone_number: url } },
      updated: clock.nowMs(),
    });
  };

  const makeReq = (params: Record<string, unknown>): RequestContext => ({
    ...sim,
    req: {
      method: 'POST',
      rawMethod: 'POST',
      host: '127.0.0.1:4700',
      path: '/_sim/whatsapp/chats/echo',
      version: 'v26.0',
      explicitVersion: false,
      segments: [],
      query: new URLSearchParams(),
      headers: {},
      params,
      files: [],
      rawBody: Buffer.alloc(0),
      remoteAddress: '127.0.0.1',
      isHttps: false,
    },
    token: null,
    app: null,
    traceId: 'echo-test',
    responseHeaders: {},
  });

  const sendEcho = (contact: string, params: Record<string, unknown>, business: string = SEED_IDS.phoneId) =>
    handleBusinessEcho(makeReq(params), { business, contact });

  const editEcho = (contact: string, id: string, text: string, business: string = SEED_IDS.phoneId) =>
    handleBusinessEchoEditOrDelete(makeReq({ text }), { business, contact, id }, 'edit');

  const deleteEcho = (contact: string, id: string, business: string = SEED_IDS.phoneId) =>
    handleBusinessEchoEditOrDelete(makeReq({}), { business, contact, id }, 'delete');

  return { sim, store, clock, deliveries, subscribeAccount, setPhoneOverride, sendEcho, editEcho, deleteEcho };
}

function getChangeValue(delivery: CapturedDelivery): { field: string; value: Record<string, unknown> } {
  const entry = (delivery.payload.entry as Array<Record<string, unknown>>)[0]!;
  const change = (entry.changes as Array<Record<string, unknown>>)[0]!;
  return { field: String(change.field), value: change.value as Record<string, unknown> };
}

describe('smb_message_echoes', () => {
  it('sends text echo with documented webhook shape, chat message, and no 24h window', async () => {
    const h = createHarness();
    const res = await h.sendEcho(CUSTOMER_WA, { type: 'text', text: 'Hello from phone app' });
    assert.equal(res.status, 201);
    const msg = res.body as Record<string, unknown>;
    assert.equal(msg.direction, 'out');
    assert.equal(msg.type, 'text');
    assert.equal(msg.text, 'Hello from phone app');
    assert.equal(msg.status, 'sent');

    // Message appears in chat view as outbound and opens no 24-hour window.
    const msgs = listMessagesForChat(h.sim, SEED_IDS.phoneId, CUSTOMER_WA);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0]!.direction, 'out');
    const chat = getChat(h.sim, SEED_IDS.phoneId, CUSTOMER_WA);
    assert.equal(chat.last_inbound_at, null);
    assert.equal(chat.unread, 0);

    // Webhook shape.
    assert.equal(h.deliveries.length, 1);
    assert.equal(h.deliveries[0]!.url, APP_URL);
    const { field, value } = getChangeValue(h.deliveries[0]!);
    assert.equal(field, 'smb_message_echoes');
    assert.equal(value.messaging_product, 'whatsapp');
    const meta = value.metadata as Record<string, unknown>;
    assert.equal(meta.phone_number_id, SEED_IDS.phoneId);
    assert.ok(typeof meta.display_phone_number === 'string' && meta.display_phone_number.length > 0);
    const contacts = value.contacts as Array<Record<string, unknown>>;
    assert.equal(contacts.length, 1);
    assert.equal(contacts[0]!.wa_id, CUSTOMER_WA);
    assert.ok(typeof contacts[0]!.user_id === 'string');
    const echoes = value.message_echoes as Array<Record<string, unknown>>;
    assert.equal(echoes.length, 1);
    assert.equal(echoes[0]!.from, meta.display_phone_number);
    assert.equal(echoes[0]!.to, CUSTOMER_WA);
    assert.equal(echoes[0]!.to_user_id, contacts[0]!.user_id);
    assert.equal(echoes[0]!.id, msg.id);
    assert.equal(echoes[0]!.type, 'text');
    assert.deepEqual(echoes[0]!.text, { body: 'Hello from phone app' });
  });

  it('sends image, video, and document echoes with media metadata', async () => {
    const h = createHarness();
    const cases = [
      { type: 'image', media: { mime_type: 'image/png', caption: 'Photo', data_base64: Buffer.from('img').toString('base64') } },
      { type: 'video', media: { mime_type: 'video/mp4', caption: 'Clip', data_base64: Buffer.from('vid').toString('base64') } },
      { type: 'document', media: { mime_type: 'application/pdf', filename: 'invoice.pdf', caption: 'PDF', data_base64: Buffer.from('pdf').toString('base64') } },
    ] as const;

    for (const c of cases) {
      const res = await h.sendEcho(CUSTOMER_WA, { type: c.type, media: c.media });
      assert.equal(res.status, 201);
      const { value } = getChangeValue(h.deliveries[h.deliveries.length - 1]!);
      const echo = (value.message_echoes as Array<Record<string, unknown>>)[0]!;
      assert.equal(echo.type, c.type);
      const mediaObj = echo[c.type] as Record<string, unknown>;
      assert.equal(mediaObj.mime_type, c.media.mime_type);
      assert.equal(mediaObj.caption, c.media.caption);
      assert.ok(typeof mediaObj.id === 'string' && typeof mediaObj.sha256 === 'string' && typeof mediaObj.url === 'string');
      if (c.type === 'document') {
        assert.equal(mediaObj.filename, 'invoice.pdf');
      }
    }
  });

  it('edits and deletes (revokes) an outbound message', async () => {
    const h = createHarness();
    const created = await h.sendEcho(CUSTOMER_WA, { type: 'text', text: 'First draft' });
    const id = String((created.body as Record<string, unknown>).id);

    const edited = await h.editEcho(CUSTOMER_WA, id, 'Updated text');
    assert.equal(edited.status, 200);
    assert.equal((edited.body as Record<string, unknown>).edited, true);
    assert.equal((edited.body as Record<string, unknown>).text, 'Updated text');
    const editEcho = (getChangeValue(h.deliveries[1]!).value.message_echoes as Array<Record<string, unknown>>)[0]!;
    assert.equal(editEcho.type, 'edit');
    assert.deepEqual(editEcho.edit, { original_message_id: id, message: { type: 'text', text: { body: 'Updated text' } } });

    const deleted = await h.deleteEcho(CUSTOMER_WA, id);
    assert.equal(deleted.status, 200);
    assert.equal((deleted.body as Record<string, unknown>).unsent, true);
    const revokeEcho = (getChangeValue(h.deliveries[2]!).value.message_echoes as Array<Record<string, unknown>>)[0]!;
    assert.equal(revokeEcho.type, 'revoke');
    assert.deepEqual(revokeEcho.revoke, { original_message_id: id });
  });

  it('edits the caption of a media message in its own type and keeps to the chat of the message', async () => {
    const h = createHarness();
    const created = await h.sendEcho(CUSTOMER_WA, { type: 'image', media: { mime_type: 'image/png', caption: 'Old caption' } });
    const id = String((created.body as Record<string, unknown>).id);

    const edited = await h.editEcho(CUSTOMER_WA, id, 'New caption');
    assert.equal(edited.status, 200);
    const echo = (getChangeValue(h.deliveries[1]!).value.message_echoes as Array<Record<string, unknown>>)[0]!;
    const { message } = echo.edit as { message: { type: string; image: Record<string, unknown> } };
    assert.equal(message.type, 'image');
    assert.equal(message.image.caption, 'New caption');
    assert.equal(message.image.mime_type, 'image/png');

    assert.equal((await h.editEcho(HIDDEN_WA, id, 'Other chat')).status, 404);
    assert.equal((await h.deleteEcho(HIDDEN_WA, id)).status, 404);
    assert.equal(h.deliveries.length, 2);
  });

  it('omits wa_id and to when customer has a username and hidden phone number', async () => {
    const h = createHarness();
    saveContact(h.sim, {
      id: HIDDEN_WA,
      wa_id: HIDDEN_WA,
      phone: `+${HIDDEN_WA}`,
      name: 'Hidden User',
      handle: '@hidden_user',
      username: 'hidden_user',
      phone_hidden: true,
      picture: '',
      user_id: 'US.12345678901234567890',
      parent_user_id: 'US.ENT.12345678901234567890',
      identity_key_hash: 'hash123',
    });

    const res = await h.sendEcho(HIDDEN_WA, { type: 'text', text: 'Private number chat' });
    assert.equal(res.status, 201);
    const { value } = getChangeValue(h.deliveries[0]!);
    const contact = (value.contacts as Array<Record<string, unknown>>)[0]!;
    const echo = (value.message_echoes as Array<Record<string, unknown>>)[0]!;
    assert.equal('wa_id' in contact, false);
    assert.equal(contact.user_id, 'US.12345678901234567890');
    assert.equal('to' in echo, false);
    assert.equal(echo.to_user_id, 'US.12345678901234567890');
  });

  it('delivers only when subscribed to smb_message_echoes and follows override precedence', async () => {
    const unsub = createHarness(['messages']);
    await unsub.sendEcho(CUSTOMER_WA, { type: 'text', text: 'Should not deliver' });
    assert.equal(unsub.deliveries.length, 0);

    const h = createHarness(['smb_message_echoes']);
    await h.sendEcho(CUSTOMER_WA, { type: 'text', text: 'To app' });
    assert.equal(h.deliveries[0]!.url, APP_URL);

    h.subscribeAccount(ACCOUNT_URL);
    await h.sendEcho(CUSTOMER_WA, { type: 'text', text: 'To account' });
    assert.equal(h.deliveries[1]!.url, ACCOUNT_URL);

    h.setPhoneOverride(NUMBER_URL);
    await h.sendEcho(CUSTOMER_WA, { type: 'text', text: 'To number' });
    assert.equal(h.deliveries[2]!.url, NUMBER_URL);
  });

  it('rejects unsupported types, empty text, and missing targets', async () => {
    const h = createHarness();
    assert.equal((await h.sendEcho(CUSTOMER_WA, { type: 'location' })).status, 400);
    assert.equal((await h.sendEcho(CUSTOMER_WA, { type: 'text', text: '' })).status, 400);
    assert.equal((await h.editEcho(CUSTOMER_WA, 'missing-id', 'hi')).status, 404);
    assert.equal((await h.deleteEcho(CUSTOMER_WA, 'missing-id')).status, 404);
    assert.equal((await h.sendEcho(CUSTOMER_WA, { type: 'text', text: 'hi' }, 'no-such-phone')).status, 404);
  });
});
