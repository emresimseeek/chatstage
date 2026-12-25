// Regression tests for F1 (template header text/example), F2 (absolute URL resolution),
// F6 (IG/Messenger messaging window subcodes), F22 (quick replies & buttons contract/webhooks),
// and Messenger/Instagram rich message views.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { createSimServer } from '../../src/core/server.ts';
import { resolvePublicBaseUrl, toAbsoluteUrl, toRelativeSimMediaUrl } from '../../src/core/url.ts';
import type { SimConfig } from '../../src/core/types.ts';
import type { WebhookTransport } from '../../src/core/webhooks.ts';
import { SEED_IDS, SEED_SECRETS } from '../../seed/index.ts';

const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=';

interface CapturedWebhook {
  url: string;
  body: Record<string, unknown>;
}

function makeFakeTransport(captured: CapturedWebhook[]): WebhookTransport {
  return async (input) => {
    captured.push({ url: input.url, body: JSON.parse(input.body ?? '{}') as Record<string, unknown> });
    return { status: 200, body: 'ok', error: null };
  };
}

async function createTestServer(overrides: Partial<SimConfig> = {}, clock = new FakeClock(Date.parse('2026-12-25T10:00:00.000Z'))) {
  const captured: CapturedWebhook[] = [];
  const baseCfg = loadConfig({
    CHATSTAGE_MODE: 'local',
    CHATSTAGE_HOST: '127.0.0.1',
    CHATSTAGE_HTTP_PORT: '0',
    CHATSTAGE_DATA: ':memory:',
    CHATSTAGE_LOG_REQUESTS: '0',
  });
  const server = await createSimServer({
    dbPath: ':memory:',
    skipTls: true,
    clock,
    webhookTransport: makeFakeTransport(captured),
    config: { ...baseCfg, enableHttps: false, logRequests: false, ...overrides },
  });
  const base = `http://127.0.0.1:${server.httpPort}`;
  return { server, clock, captured, base };
}

async function jsonReq(base: string, method: string, path: string, body?: unknown, token?: string, hostHeader?: string) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (hostHeader) headers.Host = hostHeader;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe('walk fixes', () => {
  it('F1: WhatsApp template list and node both preserve HEADER text placeholders and examples', async () => {
    const { server, base } = await createTestServer();
    try {
      const listRes = await jsonReq(base, 'GET', `/v26.0/${SEED_IDS.wabaId}/message_templates?name=order_confirmed`, undefined, SEED_SECRETS.systemToken);
      assert.equal(listRes.status, 200);
      const data = listRes.json.data as Array<Record<string, unknown>>;
      assert.equal(data.length, 1);
      const listTpl = data[0]!;
      const listComponents = listTpl.components as Array<Record<string, unknown>>;
      const listHeader = listComponents.find((c) => c.type === 'HEADER');
      assert.equal(listHeader?.text, 'Order #{{1}} Confirmed');
      assert.deepEqual(listHeader?.example, { header_text: ['1234'] });
      const listBody = listComponents.find((c) => c.type === 'BODY');
      assert.deepEqual(listBody?.example, { body_text: [['Downtown Branch']] });

      const nodeRes = await jsonReq(base, 'GET', `/v26.0/${String(listTpl.id)}`, undefined, SEED_SECRETS.systemToken);
      assert.equal(nodeRes.status, 200);
      assert.deepEqual(nodeRes.json.components, listTpl.components);
    } finally {
      await server.close();
    }
  });

  it('F2: resolves outward URLs as explicit public URL > app origin > listening address', () => {
    const baseCfg = loadConfig({
      CHATSTAGE_MODE: 'local',
      CHATSTAGE_HOST: '0.0.0.0',
      CHATSTAGE_HTTP_PORT: '4799',
      CHATSTAGE_DATA: ':memory:',
    });
    const ctx = { config: { ...baseCfg, enableHttps: false } } as Parameters<typeof resolvePublicBaseUrl>[0];
    assert.equal(resolvePublicBaseUrl(ctx), 'http://127.0.0.1:4799');
    assert.equal(toAbsoluteUrl(ctx, '/_sim/media/42'), 'http://127.0.0.1:4799/_sim/media/42');

    ctx.lastAppOrigin = 'http://localhost:4799';
    assert.equal(resolvePublicBaseUrl(ctx), 'http://localhost:4799');
    assert.equal(toAbsoluteUrl(ctx, '/_sim/media/42'), 'http://localhost:4799/_sim/media/42');

    ctx.config.explicitPublicUrl = 'https://sim.example.invalid';
    assert.equal(resolvePublicBaseUrl(ctx), 'https://sim.example.invalid');
    assert.equal(toAbsoluteUrl(ctx, '/_sim/media/42'), 'https://sim.example.invalid/_sim/media/42');
    assert.equal(toAbsoluteUrl(ctx, 'https://cdn.example.invalid/a.png'), 'https://cdn.example.invalid/a.png');
  });

  it('F2: Messenger and Instagram media webhooks emit absolute URLs matching the app call origin', async () => {
    const { server, captured, base } = await createTestServer();
    try {
      const localhostBase = `http://localhost:${server.httpPort}`;
      // Simulate the application calling Graph API via localhost (not 127.0.0.1).
      const ping = await jsonReq(localhostBase, 'GET', `/v26.0/${SEED_IDS.pageId}`, undefined, SEED_SECRETS.pageToken);
      assert.equal(ping.status, 200);
      assert.equal(server.context.lastAppOrigin, localhostBase);

      // Ensure subscriptions exist for Messenger and Instagram webhooks.
      await jsonReq(localhostBase, 'POST', `/v26.0/${SEED_IDS.pageId}/subscribed_apps`, {
        subscribed_fields: ['messages', 'message_echoes', 'messaging_postbacks'],
      }, SEED_SECRETS.pageToken);
      await jsonReq(localhostBase, 'POST', `/v26.0/${SEED_IDS.igUserId}/subscribed_apps`, {
        subscribed_fields: ['messages', 'message_echoes', 'messaging_postbacks'],
      }, SEED_SECRETS.pageToken);
      server.context.store.putSubscription({
        appId: SEED_IDS.appId, object: 'page', callbackUrl: 'http://127.0.0.1:19999/msgr',
        verifyToken: 'v', fields: ['messages', 'message_echoes', 'messaging_postbacks'], active: true, updatedAt: Date.now(),
      });
      server.context.store.putSubscription({
        appId: SEED_IDS.appId, object: 'instagram', callbackUrl: 'http://127.0.0.1:19999/ig',
        verifyToken: 'v', fields: ['messages', 'message_echoes', 'messaging_postbacks'], active: true, updatedAt: Date.now(),
      });

      // Control API calls made via 127.0.0.1 must still emit localhostBase (the app's origin).
      const msgrIn = await jsonReq(base, 'POST', `/_sim/messenger/chats/${SEED_IDS.pageId}/900000000001/messages`, {
        type: 'image', media: { data_base64: TINY_PNG_B64, mime_type: 'image/png', filename: 'a.png' },
      });
      assert.equal(msgrIn.status, 201);
      assert.ok(String((msgrIn.json.media as Record<string, unknown>).url).startsWith(`${localhostBase}/_sim/media/`));

      const igIn = await jsonReq(base, 'POST', `/_sim/instagram/chats/${SEED_IDS.igUserId}/900000000002/messages`, {
        type: 'image', media: { data_base64: TINY_PNG_B64, mime_type: 'image/png', filename: 'b.png' },
      });
      assert.equal(igIn.status, 201);
      assert.ok(String((igIn.json.media as Record<string, unknown>).url).startsWith(`${localhostBase}/_sim/media/`));

      const msgrWh = captured.find((w) => w.body.object === 'page');
      const igWh = captured.find((w) => w.body.object === 'instagram');
      assert.ok(msgrWh && igWh);
      const msgrUrl = (((msgrWh.body.entry as Array<Record<string, unknown>>)[0]!.messaging as Array<Record<string, unknown>>)[0]!.message as Record<string, unknown>).attachments as Array<Record<string, unknown>>;
      const igUrl = (((igWh.body.entry as Array<Record<string, unknown>>)[0]!.messaging as Array<Record<string, unknown>>)[0]!.message as Record<string, unknown>).attachments as Array<Record<string, unknown>>;
      assert.ok(String((msgrUrl[0]!.payload as Record<string, unknown>).url).startsWith(`${localhostBase}/_sim/media/`));
      assert.ok(String((igUrl[0]!.payload as Record<string, unknown>).url).startsWith(`${localhostBase}/_sim/media/`));
    } finally {
      await server.close();
    }
  });

  it('F6: Instagram and Messenger return documented code 10 subcodes outside messaging window', async () => {
    const { server, clock, base } = await createTestServer();
    try {
      const psid = '900000000010';
      const igsid = '900000000011';
      await jsonReq(base, 'POST', `/_sim/messenger/chats/${SEED_IDS.pageId}/${psid}/messages`, { type: 'text', text: 'hi' });
      await jsonReq(base, 'POST', `/_sim/instagram/chats/${SEED_IDS.igUserId}/${igsid}/messages`, { type: 'text', text: 'hi' });

      clock.advanceMs(25 * 60 * 60 * 1000);

      const msgrRes = await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.pageId}/messages`, {
        recipient: { id: psid }, messaging_type: 'RESPONSE', message: { text: 'late' },
      }, SEED_SECRETS.pageToken);
      assert.equal(msgrRes.status, 400);
      assert.equal((msgrRes.json.error as Record<string, unknown>).code, 10);
      assert.equal((msgrRes.json.error as Record<string, unknown>).error_subcode, 2018278);

      const igRes = await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.igUserId}/messages`, {
        recipient: { id: igsid }, message: { text: 'late' },
      }, SEED_SECRETS.pageToken);
      assert.equal(igRes.status, 400);
      assert.equal((igRes.json.error as Record<string, unknown>).code, 10);
      assert.equal((igRes.json.error as Record<string, unknown>).error_subcode, 2534022);
    } finally {
      await server.close();
    }
  });

  it('F22: Messenger and Instagram expose quick_replies, templates, stickers, and return webhook payloads', async () => {
    const { server, captured, base } = await createTestServer();
    try {
      const psid = '900000000020';
      const igsid = '900000000021';
      server.context.store.putSubscription({
        appId: SEED_IDS.appId, object: 'page', callbackUrl: 'http://127.0.0.1:19999/msgr',
        verifyToken: 'v', fields: ['messages', 'message_echoes', 'messaging_postbacks'], active: true, updatedAt: Date.now(),
      });
      server.context.store.putSubscription({
        appId: SEED_IDS.appId, object: 'instagram', callbackUrl: 'http://127.0.0.1:19999/ig',
        verifyToken: 'v', fields: ['messages', 'message_echoes', 'messaging_postbacks'], active: true, updatedAt: Date.now(),
      });
      await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.pageId}/subscribed_apps`, {
        subscribed_fields: ['messages', 'message_echoes', 'messaging_postbacks'],
      }, SEED_SECRETS.pageToken);
      await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.igUserId}/subscribed_apps`, {
        subscribed_fields: ['messages', 'message_echoes', 'messaging_postbacks'],
      }, SEED_SECRETS.pageToken);

      await jsonReq(base, 'POST', `/_sim/messenger/chats/${SEED_IDS.pageId}/${psid}/messages`, { type: 'text', text: 'menu' });
      await jsonReq(base, 'POST', `/_sim/instagram/chats/${SEED_IDS.igUserId}/${igsid}/messages`, { type: 'text', text: 'menu' });

      // Messenger outbound text with quick_replies + sticker from customer.
      await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.pageId}/messages`, {
        recipient: { id: psid },
        messaging_type: 'RESPONSE',
        message: {
          text: 'Pick one:',
          quick_replies: [{ content_type: 'text', title: 'Track', payload: 'TRACK_1' }],
        },
      }, SEED_SECRETS.pageToken);
      await jsonReq(base, 'POST', `/_sim/messenger/chats/${SEED_IDS.pageId}/${psid}/messages`, { type: 'sticker' });

      const msgrList = await jsonReq(base, 'GET', `/_sim/messenger/chats/${SEED_IDS.pageId}/${psid}/messages`);
      const msgrMsgs = msgrList.json.data as Array<Record<string, unknown>>;
      const msgrQrMsg = msgrMsgs.find((m) => m.direction === 'out');
      assert.deepEqual(msgrQrMsg?.quick_replies, [{ content_type: 'text', title: 'Track', payload: 'TRACK_1' }]);
      const msgrSticker = msgrMsgs.find((m) => m.type === 'sticker');
      assert.ok(String((msgrSticker?.media as Record<string, unknown>)?.url ?? '').startsWith('http://'));

      // Instagram outbound text with quick_replies and button template.
      await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.igUserId}/messages`, {
        recipient: { id: igsid },
        message: {
          text: 'Choose:',
          quick_replies: [{ content_type: 'text', title: 'Help', payload: 'HELP_1' }],
        },
      }, SEED_SECRETS.pageToken);
      await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.igUserId}/messages`, {
        recipient: { id: igsid },
        message: {
          attachment: {
            type: 'template',
            payload: { template_type: 'button', text: 'Actions', buttons: [{ type: 'postback', title: 'Go', payload: 'GO_NOW' }] },
          },
        },
      }, SEED_SECRETS.pageToken);

      const igList = await jsonReq(base, 'GET', `/_sim/instagram/chats/${SEED_IDS.igUserId}/${igsid}/messages`);
      const igMsgs = igList.json.data as Array<Record<string, unknown>>;
      const igQrMsg = igMsgs.find((m) => m.text === 'Choose:');
      assert.deepEqual(igQrMsg?.quick_replies, [{ content_type: 'text', title: 'Help', payload: 'HELP_1' }]);
      const igTplMsg = igMsgs.find((m) => m.type === 'template');
      assert.equal((igTplMsg?.template as Record<string, unknown>)?.template_type, 'button');

      // Pressing quick reply & postback returns documented webhook payloads.
      captured.length = 0;
      await jsonReq(base, 'POST', `/_sim/messenger/chats/${SEED_IDS.pageId}/${psid}/messages`, {
        type: 'text', text: 'Track', quick_reply_payload: 'TRACK_1',
      });
      await jsonReq(base, 'POST', `/_sim/instagram/chats/${SEED_IDS.igUserId}/${igsid}/messages`, {
        type: 'text', text: 'Help', quick_reply_payload: 'HELP_1',
      });
      await jsonReq(base, 'POST', `/_sim/messenger/chats/${SEED_IDS.pageId}/${psid}/postback`, {
        title: 'Go', payload: 'GO_NOW',
      });
      await jsonReq(base, 'POST', `/_sim/instagram/chats/${SEED_IDS.igUserId}/${igsid}/messages`, {
        type: 'postback', text: 'Go', postback_title: 'Go', postback_payload: 'GO_NOW',
      });

      const msgrQrWh = captured.find((w) => JSON.stringify(w.body).includes('"TRACK_1"'));
      const igQrWh = captured.find((w) => JSON.stringify(w.body).includes('"HELP_1"'));
      const msgrPbWh = captured.find((w) => w.body.object === 'page' && JSON.stringify(w.body).includes('"postback"'));
      const igPbWh = captured.find((w) => w.body.object === 'instagram' && JSON.stringify(w.body).includes('"postback"'));
      assert.ok(msgrQrWh && igQrWh && msgrPbWh && igPbWh);
    } finally {
      await server.close();
    }
  });

  it('stores local media relative and emits CHATSTAGE_PUBLIC_URL across Graph answers and webhooks', async () => {
    const publicBase = 'https://public-sim.example.invalid';
    const { server, captured, base } = await createTestServer({
      explicitPublicUrl: publicBase,
      publicUrl: publicBase,
    });
    try {
      const psid = '900000000031';
      const igsid = '900000000032';
      server.context.store.putSubscription({
        appId: SEED_IDS.appId, object: 'page', callbackUrl: 'http://127.0.0.1:19999/msgr',
        verifyToken: 'v', fields: ['messages', 'message_echoes', 'message_deliveries', 'message_reads', 'message_reactions'], active: true, updatedAt: Date.now(),
      });
      server.context.store.putSubscription({
        appId: SEED_IDS.appId, object: 'instagram', callbackUrl: 'http://127.0.0.1:19999/ig',
        verifyToken: 'v', fields: ['messages', 'messaging_seen', 'message_reactions'], active: true, updatedAt: Date.now(),
      });
      await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.pageId}/subscribed_apps`, {
        subscribed_fields: ['messages', 'message_echoes', 'message_deliveries', 'message_reads', 'message_reactions'],
      }, SEED_SECRETS.pageToken);
      await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.igUserId}/subscribed_apps`, {
        subscribed_fields: ['messages', 'messaging_seen', 'message_reactions'],
      }, SEED_SECRETS.pageToken);

      assert.equal(toRelativeSimMediaUrl('http://localhost:4700/_sim/media/abc?x=1'), '/_sim/media/abc?x=1');
      assert.equal(toAbsoluteUrl(server.context, 'http://localhost:4700/_sim/media/abc'), `${publicBase}/_sim/media/abc`);

      // Control upload passing plain http://localhost URL must rewrite to CHATSTAGE_PUBLIC_URL on output.
      const msgrIn = await jsonReq(base, 'POST', `/_sim/messenger/chats/${SEED_IDS.pageId}/${psid}/messages`, {
        type: 'image', media: { url: `http://localhost:${server.httpPort}/_sim/media/test-img-1`, mime_type: 'image/png' },
      });
      assert.equal(msgrIn.status, 201);
      assert.equal((msgrIn.json.media as Record<string, unknown>).url, `${publicBase}/_sim/media/test-img-1`);

      // IG story mention & reply must not default to cdn.example.invalid and must emit publicBase.
      const mention = await jsonReq(base, 'POST', '/_sim/instagram/story-mention', {
        business: SEED_IDS.igUserId, contact: igsid,
      });
      assert.equal(mention.status, 201);
      assert.ok(String((mention.json.story as Record<string, unknown>).url).startsWith(`${publicBase}/_sim/media/`));
      const reply = await jsonReq(base, 'POST', '/_sim/instagram/story-reply', {
        business: SEED_IDS.igUserId, contact: igsid, text: 'hello',
      });
      assert.equal(reply.status, 201);
      assert.ok(String((reply.json.story as Record<string, unknown>).url).startsWith(`${publicBase}/_sim/media/`));

      // Profile pictures returned by Graph API use CHATSTAGE_PUBLIC_URL.
      const igProfile = await jsonReq(base, 'GET', `/v26.0/${igsid}?fields=name,profile_pic`, undefined, SEED_SECRETS.pageToken);
      assert.equal(igProfile.status, 200);
      if (igProfile.json.profile_pic) {
        assert.ok(String(igProfile.json.profile_pic).startsWith(`${publicBase}/_sim/media/`));
      }
      const igBiz = await jsonReq(base, 'GET', `/v26.0/${SEED_IDS.igUserId}?fields=profile_picture_url`, undefined, SEED_SECRETS.pageToken);
      assert.equal(igBiz.status, 200);
      assert.ok(String(igBiz.json.profile_picture_url).startsWith(`${publicBase}/_sim/media/`));
      const msgrProfile = await jsonReq(base, 'GET', `/v26.0/${psid}?fields=profile_pic`, undefined, SEED_SECRETS.pageToken);
      assert.equal(msgrProfile.status, 200);
      if (msgrProfile.json.profile_pic) {
        assert.ok(String(msgrProfile.json.profile_pic).startsWith(`${publicBase}/_sim/media/`));
      }

      // Sticker stored relative, emitted with publicBase.
      const sticker = await jsonReq(base, 'POST', `/_sim/messenger/chats/${SEED_IDS.pageId}/${psid}/messages`, {
        type: 'sticker', sticker_id: 369239263222822,
      });
      assert.equal(sticker.status, 201);
      assert.equal((sticker.json.media as Record<string, unknown>).url, `${publicBase}/_sim/media/sticker_369239263222822`);

      // Webhooks contain only publicBase URLs, never http://localhost or cdn.example.invalid.
      const dumped = JSON.stringify(captured);
      assert.ok(!dumped.includes('http://localhost:'));
      assert.ok(!dumped.includes('cdn.example.invalid'));
    } finally {
      await server.close();
    }
  });

  it('covers IG read cascade & messaging_seen, refuses undocumented IG/Messenger statuses, and emits no business reaction echo', async () => {
    const { server, captured, base } = await createTestServer();
    try {
      const psid = '900000000041';
      const igsid = '900000000042';
      server.context.store.putSubscription({
        appId: SEED_IDS.appId, object: 'page', callbackUrl: 'http://127.0.0.1:19999/msgr',
        verifyToken: 'v', fields: ['messages', 'message_echoes', 'message_deliveries', 'message_reads', 'message_reactions'], active: true, updatedAt: Date.now(),
      });
      server.context.store.putSubscription({
        appId: SEED_IDS.appId, object: 'instagram', callbackUrl: 'http://127.0.0.1:19999/ig',
        verifyToken: 'v', fields: ['messages', 'messaging_seen', 'message_reactions'], active: true, updatedAt: Date.now(),
      });
      await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.pageId}/subscribed_apps`, {
        subscribed_fields: ['messages', 'message_echoes', 'message_deliveries', 'message_reads', 'message_reactions'],
      }, SEED_SECRETS.pageToken);
      await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.igUserId}/subscribed_apps`, {
        subscribed_fields: ['messages', 'messaging_seen', 'message_reactions'],
      }, SEED_SECRETS.pageToken);

      const msgrIn = await jsonReq(base, 'POST', `/_sim/messenger/chats/${SEED_IDS.pageId}/${psid}/messages`, { type: 'text', text: 'hi' });
      const igIn = await jsonReq(base, 'POST', `/_sim/instagram/chats/${SEED_IDS.igUserId}/${igsid}/messages`, { type: 'text', text: 'hi' });
      const igOut1 = await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.igUserId}/messages`, {
        recipient: { id: igsid }, message: { text: 'first' },
      }, SEED_SECRETS.pageToken);
      const igOut2 = await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.igUserId}/messages`, {
        recipient: { id: igsid }, message: { text: 'second' },
      }, SEED_SECRETS.pageToken);
      const msgrOut = await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.pageId}/messages`, {
        recipient: { id: psid }, messaging_type: 'RESPONSE', message: { text: 'hello' },
      }, SEED_SECRETS.pageToken);

      // Undocumented statuses are rejected.
      const igDeliv = await jsonReq(base, 'POST', `/_sim/instagram/messages/${String(igOut1.json.message_id)}/status`, { status: 'delivered' });
      const igFail = await jsonReq(base, 'POST', `/_sim/instagram/messages/${String(igOut1.json.message_id)}/status`, { status: 'failed' });
      const msgrFail = await jsonReq(base, 'POST', `/_sim/messenger/messages/${String(msgrOut.json.message_id)}/status`, { status: 'failed' });
      assert.equal(igDeliv.status, 400);
      assert.equal(igFail.status, 400);
      assert.equal(msgrFail.status, 400);

      // Reading the second IG message also marks the first as read and sends messaging_seen.
      captured.length = 0;
      const igRead = await jsonReq(base, 'POST', `/_sim/instagram/messages/${String(igOut2.json.message_id)}/status`, { status: 'read' });
      assert.equal(igRead.status, 200);
      const igMsgs = ((await jsonReq(base, 'GET', `/_sim/instagram/chats/${SEED_IDS.igUserId}/${igsid}/messages`)).json.data as Array<Record<string, unknown>>);
      assert.equal(igMsgs.find((m) => m.id === igOut1.json.message_id)?.status, 'read');
      assert.equal(igMsgs.find((m) => m.id === igOut2.json.message_id)?.status, 'read');
      assert.ok(captured.some((w) => JSON.stringify(w.body).includes('"read"') && JSON.stringify(w.body).includes(String(igOut2.json.message_id))));

      // Business reactions on Messenger and Instagram emit NO reaction echo webhook.
      captured.length = 0;
      const msgrReact = await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.pageId}/messages`, {
        recipient: { id: psid }, sender_action: 'react', payload: { message_id: String(msgrIn.json.id), reaction: '\u2764\uFE0F' },
      }, SEED_SECRETS.pageToken);
      const igReact = await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.igUserId}/messages`, {
        recipient: { id: igsid }, sender_action: 'react', payload: { message_id: String(igIn.json.id), reaction: 'love' },
      }, SEED_SECRETS.pageToken);
      assert.equal(msgrReact.status, 200);
      assert.equal(igReact.status, 200);
      assert.equal(captured.length, 0);
    } finally {
      await server.close();
    }
  });

  it('rejects unsupported Instagram attachment formats and oversized images with code 100/2018047', async () => {
    const { server, base } = await createTestServer();
    try {
      const igsid = '900000000051';
      await jsonReq(base, 'POST', `/_sim/instagram/chats/${SEED_IDS.igUserId}/${igsid}/messages`, { type: 'text', text: 'hi' });

      const badImage = await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.igUserId}/messages`, {
        recipient: { id: igsid },
        message: { attachment: { type: 'image', payload: { url: 'https://assets.example/photo.webp' } } },
      }, SEED_SECRETS.pageToken);
      assert.equal(badImage.status, 400);
      assert.equal((badImage.json.error as Record<string, unknown>).code, 100);
      assert.equal((badImage.json.error as Record<string, unknown>).error_subcode, 2018047);

      const badAudio = await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.igUserId}/messages`, {
        recipient: { id: igsid },
        message: { attachment: { type: 'audio', payload: { url: 'https://assets.example/voice.ogg' } } },
      }, SEED_SECRETS.pageToken);
      assert.equal(badAudio.status, 400);
      assert.equal((badAudio.json.error as Record<string, unknown>).error_subcode, 2018047);

      const badFile = await jsonReq(base, 'POST', `/v26.0/${SEED_IDS.igUserId}/messages`, {
        recipient: { id: igsid },
        message: { attachment: { type: 'file', payload: { url: 'https://assets.example/notes.txt' } } },
      }, SEED_SECRETS.pageToken);
      assert.equal(badFile.status, 400);
      assert.equal((badFile.json.error as Record<string, unknown>).error_subcode, 2018047);

      // Oversized PNG upload (> 8 MB) must be rejected.
      const form = new FormData();
      form.append('message', JSON.stringify({ attachment: { type: 'image', payload: { is_reusable: true } } }));
      form.append('filedata', new Blob([new Uint8Array(8 * 1024 * 1024 + 1)], { type: 'image/png' }), 'big.png');
      const uploadRes = await fetch(`${base}/v26.0/${SEED_IDS.igUserId}/message_attachments`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
        body: form,
      });
      const uploadJson = (await uploadRes.json()) as Record<string, unknown>;
      assert.equal(uploadRes.status, 400);
      assert.equal((uploadJson.error as Record<string, unknown>).error_subcode, 2018047);
    } finally {
      await server.close();
    }
  });
});
