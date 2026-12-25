// Alternate callback addresses of single phone numbers: verification, order of precedence, reading back and removal.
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
import type { SimContext } from '../../src/core/types.ts';
import { UsageTracker } from '../../src/core/usage.ts';
import { WebhookDispatcher, type WebhookTransport } from '../../src/core/webhooks.ts';
import loginModule from '../../src/modules/login/index.ts';
import whatsappModule from '../../src/modules/whatsapp/index.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

const APP_URL = 'https://app.example.test/webhook';
const ACCOUNT_URL = 'https://account.example.test/webhook';
const NUMBER_URL = 'https://number.example.test/webhook';
const WABA = 'whatsapp_business_account';

const openStores: SimStore[] = [];
afterEach(() => {
  while (openStores.length > 0) openStores.pop()?.close();
});

function createHarness() {
  const clock = new FakeClock(Date.UTC(2026, 11, 1, 12, 0, 0));
  const ids = new SequentialIdSource(400000000000n);
  const store = new SimStore(':memory:');
  openStores.push(store);
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const checked: string[] = [];
  // Answers the challenge only for the token "right".
  const transport: WebhookTransport = async (req) => {
    if (req.method === 'POST') return { status: 200, body: 'ok', error: null };
    const query = new URL(req.url).searchParams;
    checked.push(new URL(req.url).origin);
    if (query.get('hub.verify_token') !== 'right') return { status: 403, body: '', error: null };
    return { status: 200, body: query.get('hub.challenge') ?? '', error: null };
  };
  const webhooks = new WebhookDispatcher({ store, clock, ids, events, faults, trustPaths: [], timeoutMs: 1000, transport });
  const config = loadConfig({ CHATSTAGE_DATA: ':memory:', CHATSTAGE_PUBLIC_URL: 'https://127.0.0.1:4743' });
  const sim: SimContext = { config, spec: new SpecRegistry(), store, clock, ids, events, webhooks, faults, usage: new UsageTracker() };
  seedWorld(sim, 'minimal');
  whatsappModule.seed?.(sim);
  const appId = store.listApps()[0]!.id;
  const at = clock.nowMs();
  store.putSubscription({ appId, object: WABA, callbackUrl: APP_URL, verifyToken: 'right', fields: [], active: true, updatedAt: at });
  const subscribeAccount = (overrideCallbackUri?: string) => store.putSubscribedApp({
    objectId: SEED_IDS.wabaId, appId, subscribedFields: [], ...(overrideCallbackUri ? { overrideCallbackUri } : {}), updatedAt: at,
  });
  subscribeAccount();
  const router = new GraphRouter(sim, [loginModule, whatsappModule]);
  const graph = async (method: string, params: Record<string, unknown> = {}, query: Record<string, string> = {}) => {
    const path = `/${SEED_IDS.phoneId}`;
    const res = await router.handle({
      method, rawMethod: method, host: '127.0.0.1:4700', path: `/v26.0${path}`, version: 'v26.0', explicitVersion: true,
      segments: [SEED_IDS.phoneId], query: new URLSearchParams(query), headers: { authorization: `Bearer ${SEED_SECRETS.systemToken}` },
      params, files: [], rawBody: Buffer.alloc(0), remoteAddress: '127.0.0.1', isHttps: false,
    });
    return { status: res.status, body: res.body as Record<string, unknown> };
  };
  const setAddress = (url: string, token = 'right') =>
    graph('POST', { webhook_configuration: { override_callback_uri: url, verify_token: token } });
  const readAddress = async () => (await graph('GET', {}, { fields: 'webhook_configuration' })).body.webhook_configuration;
  const deliveredTo = async (field: string, phoneId: string = SEED_IDS.phoneId) => {
    const value = { messaging_product: 'whatsapp', metadata: { phone_number_id: phoneId } };
    const payload = { object: WABA, entry: [{ id: SEED_IDS.wabaId, changes: [{ field, value }] }] };
    const sent = await webhooks.dispatch({ object: WABA, objectId: SEED_IDS.wabaId, field, payload });
    return sent.map((d) => d.callbackUrl);
  };
  return { checked, deliveredTo, readAddress, setAddress, subscribeAccount };
}

describe('alternate callback address of a phone number', () => {
  it('is verified, stored and read back beside the other addresses', async () => {
    const h = createHarness();
    assert.deepEqual(await h.setAddress(NUMBER_URL), { status: 200, body: { success: true } });
    assert.deepEqual(h.checked, [new URL(NUMBER_URL).origin]);
    assert.deepEqual(await h.readAddress(), { phone_number: NUMBER_URL, application: APP_URL });
    h.subscribeAccount(ACCOUNT_URL);
    assert.deepEqual(await h.readAddress(), { phone_number: NUMBER_URL, whatsapp_business_account: ACCOUNT_URL, application: APP_URL });
  });

  it('receives the events of its own number before the account and the app', async () => {
    const h = createHarness();
    assert.deepEqual(await h.deliveredTo('messages'), [APP_URL]);
    h.subscribeAccount(ACCOUNT_URL);
    assert.deepEqual(await h.deliveredTo('messages'), [ACCOUNT_URL]);
    await h.setAddress(NUMBER_URL);
    assert.deepEqual(await h.deliveredTo('messages'), [NUMBER_URL]);
    assert.deepEqual(await h.deliveredTo('messages', '999'), [ACCOUNT_URL], 'another number of the account');
  });

  it('does not receive template and account events, which always go to the app', async () => {
    const h = createHarness();
    h.subscribeAccount(ACCOUNT_URL);
    await h.setAddress(NUMBER_URL);
    assert.deepEqual(await h.deliveredTo('message_template_status_update'), [APP_URL]);
    assert.deepEqual(await h.deliveredTo('account_update'), [APP_URL]);
  });

  it('is refused and leaves the old address when the callback does not answer the challenge', async () => {
    const h = createHarness();
    await h.setAddress(NUMBER_URL);
    const refused = await h.setAddress('https://other.example.test/webhook', 'wrong');
    assert.equal(refused.status, 400);
    assert.match((refused.body.error as { message: string }).message, /Callback verification failed/);
    const tooLong = await h.setAddress(`https://other.example.test/${'a'.repeat(200)}`);
    assert.equal(tooLong.status, 400);
    assert.deepEqual(await h.deliveredTo('messages'), [NUMBER_URL]);
  });

  it('is taken away by an empty address', async () => {
    const h = createHarness();
    await h.setAddress(NUMBER_URL);
    assert.equal((await h.setAddress('')).status, 200);
    assert.deepEqual(await h.readAddress(), { application: APP_URL });
    assert.deepEqual(await h.deliveredTo('messages'), [APP_URL]);
  });
});
