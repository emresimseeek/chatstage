// Tests for WhatsApp reaction display, chat list hiding, empty removal, failed visibility, and status rules.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { createSimServer } from '../../src/core/server.ts';
import type { WebhookHttpResult } from '../../src/core/webhooks.ts';
import { SEED_IDS, SEED_SECRETS } from '../../seed/index.ts';
import loginModule from '../../src/modules/login/index.ts';
import whatsappModule from '../../src/modules/whatsapp/index.ts';

async function setupWaSim() {
  const clock = new FakeClock(1_760_000_000_000);
  const ids = new SequentialIdSource();
  const captured: Array<Record<string, unknown>> = [];
  const server = await createSimServer({
    config: { httpPort: 0, httpsPort: 0, logRequests: false },
    clock,
    ids,
    modules: [loginModule, whatsappModule],
    dbPath: ':memory:',
    skipTls: true,
    webhookTransport: async (opts): Promise<WebhookHttpResult> => {
      if (opts.method === 'GET') {
        const u = new URL(opts.url);
        return { status: 200, body: u.searchParams.get('hub.challenge') ?? '', error: null };
      }
      if (opts.body) captured.push(JSON.parse(opts.body) as Record<string, unknown>);
      return { status: 200, body: 'ok', error: null };
    },
  });
  const baseUrl = `http://127.0.0.1:${server.httpPort}`;
  async function graph(method: string, path: string, body?: Record<string, unknown>) {
    const res = await fetch(`${baseUrl}/v27.0${path}`, {
      method,
      headers: { Authorization: `Bearer ${SEED_SECRETS.systemToken}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  }
  async function control(method: string, path: string, body?: Record<string, unknown>) {
    const res = await fetch(`${baseUrl}/_sim/whatsapp${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  }
  await graph('POST', `/${SEED_IDS.appId}/subscriptions`, {
    object: 'whatsapp_business_account',
    callback_url: 'http://127.0.0.1:9/hook',
    verify_token: 'tok',
    fields: 'messages',
  });
  await graph('POST', `/${SEED_IDS.wabaId}/subscribed_apps`);
  return { server, clock, captured, graph, control };
}

describe('whatsapp reactions', () => {
  it('keeps reactions out of chat list/messages, removes pill on empty emoji, and keeps failed reactions visible', async () => {
    const { server, captured, graph, control } = await setupWaSim();
    try {
      const contact = (await control('POST', '/contacts', { name: 'Ada', handle: '+15550101234' })).body;
      const contactId = String(contact.id);
      const inbound = (await control('POST', `/chats/${SEED_IDS.phoneId}/${contactId}/messages`, {
        type: 'text', text: 'Hello!',
      })).body;
      const targetId = String(inbound.id);

      const chatEvents: Array<Record<string, unknown>> = [];
      server.context.events.subscribe((ev) => {
        if (ev.type === 'chat.message') chatEvents.push(ev.data as Record<string, unknown>);
      });

      const reactRes = await graph('POST', `/${SEED_IDS.phoneId}/messages`, {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: '+15550101234',
        type: 'reaction',
        reaction: { message_id: targetId, emoji: '👍' },
      });
      assert.equal(reactRes.status, 200);
      const reactId = ((reactRes.body.messages as Array<{ id: string }>)[0]!).id;

      // Reaction itself must not emit a chat.message event; only target update does.
      assert.ok(chatEvents.every((e) => e.id !== reactId));

      const chats = (await control('GET', `/chats/${SEED_IDS.phoneId}`)).body.data as Array<{ contact: string; last_message: { id: string; type: string } }>;
      const adaChat = chats.find((c) => c.contact === contactId);
      assert.equal(adaChat?.last_message?.id, targetId);
      assert.equal(adaChat?.last_message?.type, 'text');

      const msgs = (await control('GET', `/chats/${SEED_IDS.phoneId}/${contactId}/messages`)).body.data as Array<{ id: string; reactions: Array<{ by: string; emoji: string }> }>;
      assert.equal(msgs.length, 1);
      assert.deepEqual(msgs[0]?.reactions, [{ by: 'business', emoji: '👍' }]);

      // Empty emoji removes the reaction pill.
      await graph('POST', `/${SEED_IDS.phoneId}/messages`, {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: '+15550101234',
        type: 'reaction',
        reaction: { message_id: targetId, emoji: '' },
      });
      const msgsAfter = (await control('GET', `/chats/${SEED_IDS.phoneId}/${contactId}/messages`)).body.data as Array<{ id: string; reactions: Array<{ by: string; emoji: string }> }>;
      assert.deepEqual(msgsAfter[0]?.reactions, []);

      // Failed reaction stays visible in message list and emits chat.message.
      const failRes = await graph('POST', `/${SEED_IDS.phoneId}/messages`, {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: '+15550101234',
        type: 'reaction',
        reaction: { message_id: 'wamid.doesnotexist', emoji: '❤️' },
      });
      const failId = ((failRes.body.messages as Array<{ id: string }>)[0]!).id;
      assert.ok(chatEvents.some((e) => e.id === failId && e.status === 'failed'));
      const msgsWithFail = (await control('GET', `/chats/${SEED_IDS.phoneId}/${contactId}/messages`)).body.data as Array<{ id: string; status?: string }>;
      assert.ok(msgsWithFail.some((m) => m.id === failId && m.status === 'failed'));

      // Status rules: read-all skips reactions; manual delivered/read is rejected.
      const statusesBefore = captured.length;
      const readRes = await control('POST', `/chats/${SEED_IDS.phoneId}/${contactId}/read`, {});
      assert.equal(readRes.status, 200);
      assert.equal(captured.length, statusesBefore);

      const badDelivered = await control('POST', `/messages/${reactId}/status`, { status: 'delivered' });
      assert.equal(badDelivered.status, 400);
      const badRead = await control('POST', `/messages/${reactId}/status`, { status: 'read' });
      assert.equal(badRead.status, 400);
    } finally {
      await server.close();
    }
  });
});
