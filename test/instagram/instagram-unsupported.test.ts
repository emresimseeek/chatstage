// Tests for unsupported customer message types on Instagram and Messenger.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { createSimServer } from '../../src/core/server.ts';
import type { WebhookHttpResult } from '../../src/core/webhooks.ts';
import { SEED_IDS, SEED_SECRETS } from '../../seed/index.ts';
import instagramModule from '../../src/modules/instagram/index.ts';
import loginModule from '../../src/modules/login/index.ts';
import messengerModule from '../../src/modules/messenger/index.ts';
import pagesModule from '../../src/modules/pages/index.ts';

async function setupServer() {
  const clock = new FakeClock(1_760_000_000_000);
  const ids = new SequentialIdSource();
  const captured: Array<Record<string, unknown>> = [];
  const server = await createSimServer({
    config: { httpPort: 0, httpsPort: 0, logRequests: false },
    clock,
    ids,
    modules: [loginModule, pagesModule, messengerModule, instagramModule],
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
  async function postControl(path: string, body: Record<string, unknown>) {
    const res = await fetch(`${baseUrl}/_sim${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  }
  async function postGraph(path: string, token: string, body?: Record<string, unknown>) {
    const res = await fetch(`${baseUrl}/v27.0${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  }
  const appToken = `${SEED_IDS.appId}|${SEED_SECRETS.appSecret}`;
  const sub = await postGraph(`/${SEED_IDS.appId}/subscriptions`, appToken, {
    object: 'instagram',
    callback_url: 'http://127.0.0.1:9/hook',
    verify_token: 'tok',
    fields: 'messages',
  });
  assert.equal(sub.status, 200);
  const subApps = await postGraph(`/${SEED_IDS.igUserId}/subscribed_apps`, SEED_SECRETS.pageToken, {
    subscribed_fields: 'messages',
  });
  assert.equal(subApps.status, 200);
  return { server, captured, postControl };
}

describe('customer message type restrictions', () => {
  it('refuses location and contacts on Instagram and Messenger, emits is_unsupported on Instagram', async () => {
    const { server, captured, postControl } = await setupServer();
    try {
      const igLoc = await postControl(`/instagram/chats/${SEED_IDS.igUserId}/u_ig_1/messages`, {
        type: 'location',
        location: { latitude: 41, longitude: 29 },
      });
      assert.equal(igLoc.status, 400);
      assert.equal((igLoc.body.error as { code: string }).code, 'unsupported_type');

      const igCard = await postControl(`/instagram/chats/${SEED_IDS.igUserId}/u_ig_1/messages`, {
        type: 'contacts',
        contacts: [{ name: { formatted_name: 'Test' } }],
      });
      assert.equal(igCard.status, 400);
      assert.equal((igCard.body.error as { code: string }).code, 'unsupported_type');

      const msgLoc = await postControl(`/messenger/chats/${SEED_IDS.pageId}/u_ms_1/messages`, {
        type: 'location',
        location: { latitude: 41, longitude: 29 },
      });
      assert.equal(msgLoc.status, 400);
      assert.equal((msgLoc.body.error as { code: string }).code, 'unsupported_type');

      const msgCard = await postControl(`/messenger/chats/${SEED_IDS.pageId}/u_ms_1/messages`, {
        type: 'contacts',
        contacts: [{ name: { formatted_name: 'Test' } }],
      });
      assert.equal(msgCard.status, 400);
      assert.equal((msgCard.body.error as { code: string }).code, 'unsupported_type');

      const igUnsup = await postControl(`/instagram/chats/${SEED_IDS.igUserId}/u_ig_1/messages`, {
        type: 'unsupported',
      });
      assert.equal(igUnsup.status, 201);
      assert.equal(igUnsup.body.type, 'unsupported');
      const wh = captured.find((p) => p.object === 'instagram');
      const entry = (wh?.entry as Array<{ messaging: Array<{ message: Record<string, unknown> }> }> | undefined)?.[0];
      assert.equal(entry?.messaging?.[0]?.message?.is_unsupported, true);
    } finally {
      await server.close();
    }
  });
});
