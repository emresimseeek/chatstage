// Unit tests for Messenger Platform module (no network, controlled clock and ids).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createHmac } from 'node:crypto';
import { FakeClock } from '../../src/core/clock.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { createSimServer } from '../../src/core/server.ts';
import { SEED_IDS, SEED_SECRETS } from '../../seed/index.ts';
import loginModule from '../../src/modules/login/index.ts';
import messengerModule from '../../src/modules/messenger/index.ts';
import pagesModule from '../../src/modules/pages/index.ts';
import type { IncomingRequest } from '../../src/core/types.ts';
import type { WebhookHttpResult } from '../../src/core/webhooks.ts';

function makeReq(overrides: Partial<IncomingRequest> & { method: string; path: string }): IncomingRequest {
  const pathParts = overrides.path.replace(/^\/+/, '').split('/').filter(Boolean);
  const versionMatch = pathParts[0] && /^v\d+\.\d+$/.test(pathParts[0]);
  const segments = versionMatch ? pathParts.slice(1) : pathParts;
  const query = overrides.query ?? new URLSearchParams();
  return {
    rawMethod: overrides.method,
    host: '127.0.0.1',
    version: versionMatch ? pathParts[0]! : 'v27.0',
    explicitVersion: Boolean(versionMatch),
    segments,
    query,
    headers: overrides.headers ?? { authorization: `Bearer ${SEED_SECRETS.pageToken}` },
    params: overrides.params ?? {},
    files: overrides.files ?? [],
    rawBody: overrides.rawBody ?? Buffer.alloc(0),
    remoteAddress: '127.0.0.1',
    isHttps: false,
    ...overrides,
  };
}

async function createTestSim() {
  const clock = new FakeClock(1_760_000_000_000);
  const ids = new SequentialIdSource();
  const captured: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
  const server = await createSimServer({
    dbPath: ':memory:',
    skipTls: true,
    clock,
    ids,
    modules: [loginModule, messengerModule, pagesModule],
    config: { httpPort: 0, logRequests: false },
    webhookTransport: async (opts): Promise<WebhookHttpResult> => {
      if (opts.method === 'GET') {
        const u = new URL(opts.url);
        return { status: 200, body: u.searchParams.get('hub.challenge') ?? '', error: null };
      }
      captured.push({ url: opts.url, method: opts.method, headers: opts.headers, body: opts.body });
      return { status: 200, body: 'EVENT_RECEIVED', error: null };
    },
  });
  return { server, clock, captured };
}

async function subscribePage(
  sim: Awaited<ReturnType<typeof createTestSim>>,
  fields: string[],
): Promise<void> {
  const subAppRes = await sim.server.router.handle(
    makeReq({
      method: 'POST',
      path: `/v27.0/${SEED_IDS.appId}/subscriptions`,
      headers: { authorization: `Bearer ${SEED_IDS.appId}|${SEED_SECRETS.appSecret}` },
      params: {
        object: 'page',
        callback_url: 'http://127.0.0.1:9999/webhook',
        verify_token: 'sim-verify-0001',
        fields: fields.join(','),
      },
    }),
  );
  assert.equal(subAppRes.status, 200);

  const subPageRes = await sim.server.router.handle(
    makeReq({
      method: 'POST',
      path: `/v27.0/${SEED_IDS.pageId}/subscribed_apps`,
      params: { subscribed_fields: fields.join(',') },
    }),
  );
  assert.equal(subPageRes.status, 200);
}

describe('messenger module', () => {
  it('connects page, signs inbound webhook, replies, delivers and reads', async () => {
    const sim = await createTestSim();
    try {
      await subscribePage(sim, ['messages', 'message_echoes', 'message_deliveries', 'message_reads']);
      const psid = SEED_IDS.customerOneId;

      // Simulate customer inbound text via control route directly.
      const inboundRoute = messengerModule.control?.find(
        (r) => r.method === 'POST' && r.pattern === '/chats/:business/:contact/messages',
      );
      assert.ok(inboundRoute);
      const inboundRes = await inboundRoute.handler(
        {
          ...sim.server.context,
          req: makeReq({
            method: 'POST',
            path: `/chats/${SEED_IDS.pageId}/${psid}/messages`,
            params: { type: 'text', text: 'Hello from customer' },
          }),
          token: null,
          app: null,
          traceId: 'trace-1',
          responseHeaders: {},
        },
        { business: SEED_IDS.pageId, contact: psid },
      );
      assert.equal(inboundRes.status, 201);
      assert.equal(sim.captured.length, 1);
      const raw = sim.captured[0]!.body ?? '';
      const expectedSig = `sha256=${createHmac('sha256', SEED_SECRETS.appSecret).update(raw, 'utf8').digest('hex')}`;
      assert.equal(sim.captured[0]!.headers['X-Hub-Signature-256'], expectedSig);
      const parsedInbound = JSON.parse(raw) as { object: string; entry: Array<{ id: string; messaging: Array<{ message: { text: string; mid: string } }> }> };
      assert.equal(parsedInbound.object, 'page');
      assert.equal(parsedInbound.entry[0]!.id, SEED_IDS.pageId);
      assert.equal(parsedInbound.entry[0]!.messaging[0]!.message.text, 'Hello from customer');

      // Reply via Send API.
      const sendRes = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: `/v27.0/${SEED_IDS.pageId}/messages`,
          params: {
            recipient: { id: psid },
            messaging_type: 'RESPONSE',
            message: { text: 'Hello back!', metadata: 'meta-1' },
            reply_to: { mid: parsedInbound.entry[0]!.messaging[0]!.message.mid },
          },
        }),
      );
      assert.equal(sendRes.status, 200);
      const sendBody = sendRes.body as { recipient_id: string; message_id: string };
      assert.equal(sendBody.recipient_id, psid);
      assert.ok(sendBody.message_id.startsWith('m_'));

      // Echo + auto delivery webhooks arrived.
      assert.equal(sim.captured.length, 3);
      const echoPayload = JSON.parse(sim.captured[1]!.body ?? '{}') as { entry: Array<{ messaging: Array<{ message: { is_echo: boolean; metadata: string } }> }> };
      assert.equal(echoPayload.entry[0]!.messaging[0]!.message.is_echo, true);
      assert.equal(echoPayload.entry[0]!.messaging[0]!.message.metadata, 'meta-1');

      const deliveryPayload = JSON.parse(sim.captured[2]!.body ?? '{}') as { entry: Array<{ messaging: Array<{ delivery: { mids: string[]; watermark: number } }> }> };
      assert.deepEqual(deliveryPayload.entry[0]!.messaging[0]!.delivery.mids, [sendBody.message_id]);

      // Customer read triggers message_reads webhook.
      const readRoute = messengerModule.control?.find(
        (r) => r.method === 'POST' && r.pattern === '/chats/:business/:contact/read',
      );
      assert.ok(readRoute);
      await readRoute.handler(
        {
          ...sim.server.context,
          req: makeReq({ method: 'POST', path: '/read', params: { message_id: sendBody.message_id } }),
          token: null,
          app: null,
          traceId: 'trace-2',
          responseHeaders: {},
        },
        { business: SEED_IDS.pageId, contact: psid },
      );
      assert.equal(sim.captured.length, 4);
      const readPayload = JSON.parse(sim.captured[3]!.body ?? '{}') as { entry: Array<{ messaging: Array<{ read: { watermark: number } }> }> };
      assert.equal(readPayload.entry[0]!.messaging[0]!.read.watermark, sim.clock.nowMs());
    } finally {
      await sim.server.close();
    }
  });

  it('sends only subscribed webhook fields', async () => {
    const sim = await createTestSim();
    try {
      // Subscribe only to messages (NOT message_echoes or message_deliveries).
      await subscribePage(sim, ['messages']);
      const psid = SEED_IDS.customerOneId;
      const inboundRoute = messengerModule.control?.find(
        (r) => r.method === 'POST' && r.pattern === '/chats/:business/:contact/messages',
      )!;
      await inboundRoute.handler(
        {
          ...sim.server.context,
          req: makeReq({ method: 'POST', path: '/in', params: { type: 'text', text: 'hi' } }),
          token: null,
          app: null,
          traceId: 'trace-sub',
          responseHeaders: {},
        },
        { business: SEED_IDS.pageId, contact: psid },
      );
      assert.equal(sim.captured.length, 1);

      await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: `/v27.0/me/messages`,
          params: { recipient: { id: psid }, message: { text: 'reply' } },
        }),
      );
      // Neither echo nor delivery should have been dispatched.
      assert.equal(sim.captured.length, 1);
    } finally {
      await sim.server.close();
    }
  });

  it('enforces 24h window, HUMAN_AGENT 7d tag and deprecated tags', async () => {
    const sim = await createTestSim();
    try {
      await subscribePage(sim, ['messages']);
      const psid = SEED_IDS.customerOneId;

      // No inbound yet -> window closed.
      const closed = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: '/v27.0/me/messages',
          params: { recipient: { id: psid }, message: { text: 'cold' } },
        }),
      );
      assert.equal(closed.status, 400);
      assert.equal((closed.body as { error: { code: number; error_subcode: number } }).error.error_subcode, 2018278);

      // Deprecated tag -> error 100.
      const dep = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: '/v27.0/me/messages',
          params: {
            recipient: { id: psid },
            messaging_type: 'MESSAGE_TAG',
            tag: 'ACCOUNT_UPDATE',
            message: { text: 'update' },
          },
        }),
      );
      assert.equal(dep.status, 400);
      assert.equal((dep.body as { error: { code: number } }).error.code, 100);

      // Open window via inbound message, advance 2 days, HUMAN_AGENT allowed, plain RESPONSE rejected.
      const inboundRoute = messengerModule.control?.find(
        (r) => r.method === 'POST' && r.pattern === '/chats/:business/:contact/messages',
      )!;
      await inboundRoute.handler(
        {
          ...sim.server.context,
          req: makeReq({ method: 'POST', path: '/in', params: { type: 'text', text: 'help' } }),
          token: null,
          app: null,
          traceId: 'trace-w',
          responseHeaders: {},
        },
        { business: SEED_IDS.pageId, contact: psid },
      );
      sim.clock.advanceMs(2 * 24 * 60 * 60 * 1000);

      const expired = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: '/v27.0/me/messages',
          params: { recipient: { id: psid }, message: { text: 'late' } },
        }),
      );
      assert.equal(expired.status, 400);

      const human = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: '/v27.0/me/messages',
          params: {
            recipient: { id: psid },
            messaging_type: 'MESSAGE_TAG',
            tag: 'HUMAN_AGENT',
            message: { text: 'agent reply' },
          },
        }),
      );
      assert.equal(human.status, 200);
    } finally {
      await sim.server.close();
    }
  });

  it('supports reusable attachments, templates, profile, labels, personas and handover standby', async () => {
    const sim = await createTestSim();
    try {
      // Register a second app for handover standby test.
      sim.server.context.store.putApp({
        id: '100000000099',
        name: 'Secondary App',
        secret: 'sim-app-secret-0002',
        created: sim.clock.nowMs(),
      });
      await subscribePage(sim, ['messages', 'messaging_postbacks', 'messaging_handovers']);
      sim.server.context.store.putSubscription({
        appId: '100000000099',
        object: 'page',
        callbackUrl: 'http://127.0.0.1:9998/webhook',
        verifyToken: 'v2',
        fields: ['standby'],
        active: true,
        updatedAt: sim.clock.nowMs(),
      });
      sim.server.context.store.putSubscribedApp({
        objectId: SEED_IDS.pageId,
        appId: '100000000099',
        subscribedFields: ['standby'],
        updatedAt: sim.clock.nowMs(),
      });

      // Upload reusable image attachment.
      const uploadRes = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: '/v27.0/me/message_attachments',
          params: {
            message: { attachment: { type: 'image', payload: { url: 'https://example.invalid/pic.png', is_reusable: true } } },
          },
        }),
      );
      assert.equal(uploadRes.status, 200);
      const attachmentId = (uploadRes.body as { attachment_id: string }).attachment_id;
      assert.ok(attachmentId);

      // Media template rejects non-Facebook URL with subcode 2018185.
      const badMediaTpl = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: '/v27.0/me/messages',
          params: {
            recipient: { id: SEED_IDS.customerOneId },
            message: {
              attachment: {
                type: 'template',
                payload: { template_type: 'media', elements: [{ media_type: 'image', url: 'https://example.invalid/x.png' }] },
              },
            },
          },
        }),
      );
      assert.equal(badMediaTpl.status, 400);
      assert.equal((badMediaTpl.body as { error: { error_subcode: number } }).error.error_subcode, 2018185);

      // Profile set/get/delete.
      const setProf = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: '/v27.0/me/messenger_profile',
          params: {
            get_started: { payload: 'GET_STARTED' },
            greeting: [{ locale: 'default', text: 'Welcome!' }],
          },
        }),
      );
      assert.equal(setProf.status, 200);
      const getProf = await sim.server.router.handle(
        makeReq({
          method: 'GET',
          path: '/v27.0/me/messenger_profile',
          query: new URLSearchParams({ fields: 'get_started,greeting' }),
        }),
      );
      assert.equal(getProf.status, 200);

      // Create persona & label & attach label.
      const personaRes = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: '/v27.0/me/personas',
          params: { name: 'Support Agent', profile_picture_url: 'https://example.invalid/a.png' },
        }),
      );
      assert.equal(personaRes.status, 200);

      const labelRes = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: '/v27.0/me/custom_labels',
          params: { page_label_name: 'VIP' },
        }),
      );
      assert.equal(labelRes.status, 200);
      const labelId = (labelRes.body as { id: string }).id;
      const assocRes = await sim.server.router.handle(
        makeReq({ method: 'POST', path: `/v27.0/${labelId}/label`, params: { user: SEED_IDS.customerOneId } }),
      );
      assert.equal(assocRes.status, 200);

      // Pass thread control to app 100000000020 and verify standby postback strips payload for 100000000099.
      const passRes = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: `/v27.0/${SEED_IDS.pageId}/pass_thread_control`,
          params: { recipient: { id: SEED_IDS.customerOneId }, target_app_id: SEED_IDS.appId, metadata: 'handoff' },
        }),
      );
      assert.equal(passRes.status, 200);

      const postbackRoute = messengerModule.control?.find(
        (r) => r.method === 'POST' && r.pattern === '/chats/:business/:contact/postback',
      )!;
      await postbackRoute.handler(
        {
          ...sim.server.context,
          req: makeReq({
            method: 'POST',
            path: '/pb',
            params: { title: 'Help', payload: 'SECRET_PAYLOAD' },
          }),
          token: null,
          app: null,
          traceId: 'trace-pb',
          responseHeaders: {},
        },
        { business: SEED_IDS.pageId, contact: SEED_IDS.customerOneId },
      );
      const standbyCall = sim.captured.find((c) => c.url.includes(':9998'));
      assert.ok(standbyCall);
      const standbyJson = JSON.parse(standbyCall.body ?? '{}') as { entry: Array<{ standby: Array<{ postback: Record<string, unknown> }> }> };
      assert.equal(standbyJson.entry[0]!.standby[0]!.postback.title, 'Help');
      assert.equal(Object.hasOwn(standbyJson.entry[0]!.standby[0]!.postback, 'payload'), false);
    } finally {
      await sim.server.close();
    }
  });

  it('matches real API Send API check order, profile empty, thread_owner and token errors', async () => {
    const sim = await createTestSim();
    try {
      const badType = await sim.server.router.handle(makeReq({
        method: 'POST', path: `/v27.0/${SEED_IDS.pageId}/messages`,
        params: { recipient: { id: '1' }, messaging_type: 'NOPE', message: { text: 'x' } },
      }));
      assert.equal(badType.status, 400);
      assert.equal((badType.body as { error: { message: string } }).error.message, '(#100) Param messaging_type must be one of {RESPONSE, UPDATE, MESSAGE_TAG, UTILITY} - got "NOPE".');

      const emptySend = await sim.server.router.handle(makeReq({ method: 'POST', path: `/v27.0/${SEED_IDS.pageId}/messages`, params: {} }));
      assert.equal(emptySend.status, 400);
      assert.equal((emptySend.body as { error: { message: string } }).error.message, '(#100) The parameter recipient is required');
      assert.equal((emptySend.body as { error: { error_data?: unknown } }).error.error_data, undefined);

      const badPsid = await sim.server.router.handle(makeReq({
        method: 'POST', path: `/v27.0/${SEED_IDS.pageId}/messages`, params: { recipient: { id: '1' }, message: { text: 'x' } },
      }));
      assert.equal(badPsid.status, 400);
      assert.equal((badPsid.body as { error: { message: string } }).error.message, '(#100) Parameter error: You cannot send messages to this id');

      const emptyProfile = await sim.server.router.handle(makeReq({ method: 'POST', path: `/v27.0/${SEED_IDS.pageId}/messenger_profile`, params: {} }));
      assert.equal(emptyProfile.status, 400);
      assert.equal((emptyProfile.body as { error: { code: number } }).error.code, 100);

      const badOwner = await sim.server.router.handle(makeReq({
        method: 'GET', path: `/v27.0/${SEED_IDS.pageId}/thread_owner`, query: new URLSearchParams({ recipient: '1' }),
      }));
      assert.equal(badOwner.status, 400);
      assert.equal((badOwner.body as { error: { message: string } }).error.message, '(#100) Param recipient is not a valid PSID/live_chat_id/IGSID ID');

      const badTok = await sim.server.router.handle(makeReq({
        method: 'GET', path: `/v27.0/${SEED_IDS.pageId}/conversations`,
        headers: { authorization: `Bearer ${SEED_SECRETS.systemToken}` },
      }));
      assert.equal(badTok.status, 400);
      assert.equal((badTok.body as { error: { code: number } }).error.code, 190);
      assert.equal((badTok.body as { error: { error_subcode?: number } }).error.error_subcode, undefined);
    } finally {
      await sim.server.close();
    }
  });
});
