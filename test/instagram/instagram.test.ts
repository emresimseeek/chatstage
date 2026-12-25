// Unit and integration tests for the Instagram module.
// Uses controlled clock, sequential IDs, and an in-memory webhook transport (no internet, no sleep).
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { createSimServer } from '../../src/core/server.ts';
import type { WebhookHttpResult } from '../../src/core/webhooks.ts';
import { SEED_IDS, SEED_SECRETS } from '../../seed/index.ts';
import instagramModule from '../../src/modules/instagram/index.ts';
import loginModule from '../../src/modules/login/index.ts';

interface CapturedWebhook {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
}

async function setupInstagramSim(startMs = 1_700_000_000_000) {
  const clock = new FakeClock(startMs);
  const ids = new SequentialIdSource();
  const captured: CapturedWebhook[] = [];

  const server = await createSimServer({
    config: { httpPort: 0, httpsPort: 0, logRequests: false },
    clock,
    ids,
    modules: [loginModule, instagramModule],
    dbPath: ':memory:',
    skipTls: true,
    webhookTransport: async (opts): Promise<WebhookHttpResult> => {
      captured.push({ method: opts.method, url: opts.url, headers: opts.headers, body: opts.body });
      if (opts.method === 'GET') {
        const u = new URL(opts.url);
        return { status: 200, body: u.searchParams.get('hub.challenge') ?? '', error: null };
      }
      return { status: 200, body: 'ok', error: null };
    },
  });

  // Seed an Instagram Login user token with instagram_business_* scopes.
  const igLoginToken = 'sim-ig-login-token-0001';
  server.context.store.putToken({
    token: igLoginToken,
    appId: SEED_IDS.appId,
    type: 'user',
    userId: SEED_IDS.userId,
    scopes: [
      'instagram_business_basic',
      'instagram_business_manage_messages',
      'instagram_business_manage_comments',
      'instagram_business_content_publish',
      'instagram_business_manage_insights',
    ],
    expiresAt: null,
    isValid: true,
    issuedAt: clock.nowSeconds(),
  });

  const base = `http://127.0.0.1:${String(server.httpPort)}`;
  const req = async (method: string, path: string, body?: unknown, headers?: Record<string, string>) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(headers ?? {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, body: json as Record<string, unknown> };
  };

  return { server, clock, captured, req, igLoginToken };
}

describe('instagram module', () => {
  it('verifies hub.challenge, subscribes app, receives signed inbound webhook, replies and marks seen', async () => {
    const { server, captured, req } = await setupInstagramSim();
    try {
      // 1. Read IG account id
      const igGet = await req('GET', `/v27.0/${SEED_IDS.igUserId}?fields=id,username`, undefined, {
        Authorization: `Bearer ${SEED_SECRETS.pageToken}`,
      });
      assert.equal(igGet.status, 200);
      assert.equal(igGet.body.id, SEED_IDS.igUserId);

      // 2. Register app webhook subscription (triggers hub.challenge GET)
      const subRes = await req(
        'POST',
        `/v27.0/${SEED_IDS.appId}/subscriptions`,
        {
          object: 'instagram',
          callback_url: 'http://127.0.0.1:9999/webhook',
          verify_token: 'sim-verify',
          fields: ['messages', 'messaging_seen', 'message_reactions'],
        },
        { Authorization: `Bearer ${SEED_IDS.appId}|${SEED_SECRETS.appSecret}` },
      );
      assert.equal(subRes.status, 200);
      assert.equal(captured[0]?.method, 'GET');

      // 3. Subscribe IG user to fields
      const igSub = await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/subscribed_apps`,
        { subscribed_fields: ['messages', 'messaging_seen'] },
        { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      );
      assert.equal(igSub.status, 200);

      // 4. Customer sends inbound text via control API
      const inbound = await req(
        'POST',
        `/_sim/instagram/chats/${SEED_IDS.igUserId}/${SEED_IDS.customerOneId}/messages`,
        { type: 'text', text: 'Hello from Instagram' },
      );
      assert.equal(inbound.status, 201);

      const postHooks = captured.filter((c) => c.method === 'POST');
      assert.equal(postHooks.length, 1);
      const hook = postHooks[0]!;
      const expectedSig = `sha256=${createHmac('sha256', SEED_SECRETS.appSecret).update(hook.body ?? '', 'utf8').digest('hex')}`;
      assert.equal(hook.headers['X-Hub-Signature-256'], expectedSig);
      const payload = JSON.parse(hook.body ?? '{}') as { object: string; entry: Array<{ messaging: Array<{ message: { text: string } }> }> };
      assert.equal(payload.object, 'instagram');
      assert.equal(payload.entry[0]?.messaging[0]?.message.text, 'Hello from Instagram');

      // 5. Business replies within 24h window and marks seen
      const reply = await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/messages`,
        { recipient: { id: SEED_IDS.customerOneId }, message: { text: 'Hi there!' } },
        { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      );
      assert.equal(reply.status, 200);
      assert.equal(reply.body.recipient_id, SEED_IDS.customerOneId);
      assert.equal(typeof reply.body.message_id, 'string');

      const seen = await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/messages`,
        { recipient: { id: SEED_IDS.customerOneId }, sender_action: 'mark_seen' },
        { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      );
      assert.equal(seen.status, 200);
    } finally {
      await server.close();
    }
  });

  it('enforces 24h messaging window and 7-day HUMAN_AGENT tag', async () => {
    const { server, clock, req } = await setupInstagramSim();
    try {
      await req('POST', `/_sim/instagram/chats/${SEED_IDS.igUserId}/${SEED_IDS.customerOneId}/messages`, {
        type: 'text',
        text: 'Need help',
      });

      clock.advanceMs(25 * 60 * 60 * 1000);
      const expired = await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/messages`,
        { recipient: { id: SEED_IDS.customerOneId }, message: { text: 'Too late' } },
        { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      );
      assert.equal(expired.status, 400);
      assert.equal((expired.body.error as { code: number }).code, 10);

      const tagged = await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/messages`,
        {
          recipient: { id: SEED_IDS.customerOneId },
          messaging_type: 'MESSAGE_TAG',
          tag: 'HUMAN_AGENT',
          message: { text: 'Following up as human agent' },
        },
        { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      );
      assert.equal(tagged.status, 200);

      clock.advanceMs(7 * 24 * 60 * 60 * 1000);
      const pastSeven = await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/messages`,
        {
          recipient: { id: SEED_IDS.customerOneId },
          tag: 'HUMAN_AGENT',
          message: { text: 'Too late even for agent' },
        },
        { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      );
      assert.equal(pastSeven.status, 400);
    } finally {
      await server.close();
    }
  });

  it('publishes image and carousel containers and enforces publishing quota', async () => {
    const { server, req, igLoginToken } = await setupInstagramSim();
    try {
      const img = await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/media`,
        { image_url: 'https://example.invalid/photo.jpg', caption: 'Launch day #launch' },
        { Authorization: `Bearer ${igLoginToken}` },
      );
      assert.equal(img.status, 200);
      const pub = await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/media_publish`,
        { creation_id: img.body.id },
        { Authorization: `Bearer ${igLoginToken}` },
      );
      assert.equal(pub.status, 200);
      assert.equal(typeof pub.body.id, 'string');

      const limit = await req('GET', `/v27.0/${SEED_IDS.igUserId}/content_publishing_limit`, undefined, {
        Authorization: `Bearer ${igLoginToken}`,
      });
      assert.equal(limit.status, 200);
      assert.equal((limit.body.data as Array<{ quota_usage: number }>)[0]?.quota_usage, 1);

      const singleChild = await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/media`,
        { image_url: 'https://example.invalid/c1.jpg', is_carousel_item: true },
        { Authorization: `Bearer ${igLoginToken}` },
      );
      const badCarousel = await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/media`,
        { media_type: 'CAROUSEL', children: [singleChild.body.id] },
        { Authorization: `Bearer ${igLoginToken}` },
      );
      assert.equal(badCarousel.status, 400);
      assert.equal((badCarousel.body.error as { error_subcode: number }).error_subcode, 2207028);
    } finally {
      await server.close();
    }
  });

  it('delivers story mention, story reply, and different comment webhook envelopes', async () => {
    const { server, captured, req } = await setupInstagramSim();
    try {
      await req(
        'POST',
        `/v27.0/${SEED_IDS.appId}/subscriptions`,
        {
          object: 'instagram',
          callback_url: 'http://127.0.0.1:9999/webhook',
          verify_token: 'sim-verify',
          fields: ['messages', 'comments', 'mentions'],
        },
        { Authorization: `Bearer ${SEED_IDS.appId}|${SEED_SECRETS.appSecret}` },
      );
      await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/subscribed_apps`,
        { subscribed_fields: ['messages', 'comments', 'mentions'] },
        { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      );

      // Story mention
      await req('POST', '/_sim/instagram/story-mention', {
        business: SEED_IDS.igUserId,
        contact: SEED_IDS.customerOneId,
        url: 'https://cdn.example.invalid/s1.jpg',
      });
      // Story reply
      await req('POST', '/_sim/instagram/story-reply', {
        business: SEED_IDS.igUserId,
        contact: SEED_IDS.customerOneId,
        story_id: '17900000000000002',
        text: 'Love this story!',
      });
      // Comment in Facebook Login mode -> entry[].changes[].value.comment_id
      await req('POST', '/_sim/instagram/media/17900000000000001/comments', {
        contact: SEED_IDS.customerOneId,
        text: 'Nice post!',
      });
      // Switch webhook mode to instagram login -> entry[].field & value.id
      await req('POST', '/_sim/instagram/settings', { webhook_mode: 'instagram' });
      await req('POST', '/_sim/instagram/media/17900000000000001/comments', {
        contact: SEED_IDS.customerOneId,
        text: 'Second comment!',
      });

      const posts = captured.filter((c) => c.method === 'POST').map((c) => JSON.parse(c.body ?? '{}') as Record<string, unknown>);
      assert.equal(posts.length, 4);
      const mentionEntry = (posts[0]?.entry as Array<{ messaging: Array<{ message: { attachments: Array<{ type: string }> } }> }>)[0];
      assert.equal(mentionEntry?.messaging[0]?.message.attachments[0]?.type, 'story_mention');
      const replyEntry = (posts[1]?.entry as Array<{ messaging: Array<{ message: { reply_to: { story: { id: string } } } }> }>)[0];
      assert.equal(replyEntry?.messaging[0]?.message.reply_to.story.id, '17900000000000002');
      const fbComment = (posts[2]?.entry as Array<{ changes: Array<{ field: string; value: { comment_id?: string } }> }>)[0];
      assert.equal(fbComment?.changes[0]?.field, 'comments');
      assert.equal(typeof fbComment?.changes[0]?.value.comment_id, 'string');
      const igComment = (posts[3]?.entry as Array<{ field: string; value: { id?: string } }>)[0];
      assert.equal(igComment?.field, 'comments');
      assert.equal(typeof igComment?.value.id, 'string');
    } finally {
      await server.close();
    }
  });

  it('supports private replies, quick reply validation, templates, comments and insights rules', async () => {
    const { server, req, igLoginToken } = await setupInstagramSim();
    try {
      // Customer comment creates IGComment
      const comment = await req('POST', '/_sim/instagram/media/17900000000000001/comments', {
        contact: SEED_IDS.customerOneId,
        text: 'Price please?',
      });
      assert.equal(comment.status, 201);
      const commentId = String(comment.body.id);

      // Private reply succeeds once, fails second time
      const pr1 = await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/messages`,
        { recipient: { comment_id: commentId }, message: { text: 'Sent you a DM!' } },
        { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      );
      assert.equal(pr1.status, 200);
      const pr2 = await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/messages`,
        { recipient: { comment_id: commentId }, message: { text: 'Duplicate DM' } },
        { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      );
      assert.equal(pr2.status, 400);

      // Quick replies: user_phone_number rejected on Instagram
      await req('POST', `/_sim/instagram/chats/${SEED_IDS.igUserId}/${SEED_IDS.customerOneId}/messages`, {
        type: 'text',
        text: 'Hi again',
      });
      const badQr = await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/messages`,
        {
          recipient: { id: SEED_IDS.customerOneId },
          message: { text: 'Share phone', quick_replies: [{ content_type: 'user_phone_number' }] },
        },
        { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      );
      assert.equal(badQr.status, 400);

      // Generic template succeeds
      const tpl = await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/messages`,
        {
          recipient: { id: SEED_IDS.customerOneId },
          message: {
            attachment: {
              type: 'template',
              payload: {
                template_type: 'generic',
                elements: [{ title: 'Welcome', buttons: [{ type: 'postback', title: 'Start', payload: 'START' }] }],
              },
            },
          },
        },
        { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      );
      assert.equal(tpl.status, 200);

      // Comment reply and hide
      const reply = await req(
        'POST',
        `/v27.0/${commentId}/replies`,
        { message: 'Thanks!' },
        { Authorization: `Bearer ${igLoginToken}` },
      );
      assert.equal(reply.status, 200);

      // Insights: FB-only metric rejected on Instagram Login
      const badInsight = await req(
        'GET',
        `/v27.0/${SEED_IDS.igUserId}/insights?metric=viewers&period=day&metric_type=total_value`,
        undefined,
        { Authorization: `Bearer ${igLoginToken}` },
      );
      assert.equal(badInsight.status, 400);

      // Hashtag search rejected on Instagram Login, allowed on Facebook Login
      const badTag = await req(
        'GET',
        `/v27.0/ig_hashtag_search?user_id=${SEED_IDS.igUserId}&q=retail`,
        undefined,
        { Authorization: `Bearer ${igLoginToken}` },
      );
      assert.equal(badTag.status, 400);
      const okTag = await req(
        'GET',
        `/v27.0/ig_hashtag_search?user_id=${SEED_IDS.igUserId}&q=retail`,
        undefined,
        { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      );
      assert.equal(okTag.status, 200);
      const hashtagId = (okTag.body.data as Array<{ id: string }>)[0]?.id;
      assert.equal(typeof hashtagId, 'string');

      // Contacts list returns unprefixed contact IDs (no igc_ prefix leak).
      const contactsRes = await req('GET', '/_sim/instagram/contacts');
      assert.equal(contactsRes.status, 200);
      const contactsData = (contactsRes.body.data as Array<{ id: string }>);
      assert.ok(contactsData.length > 0);
      assert.equal(contactsData.some((c) => c.id.startsWith('igc_')), false);

      // Send API checks messaging_type enum before recipient.
      const badMt = await req(
        'POST',
        `/v27.0/${SEED_IDS.igUserId}/messages`,
        { recipient: { id: '1' }, messaging_type: 'NOPE', message: { text: 'x' } },
        { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      );
      assert.equal(badMt.status, 400);
      assert.equal((badMt.body.error as { message: string }).message, '(#100) Param messaging_type must be one of {RESPONSE, UPDATE, MESSAGE_TAG, UTILITY} - got "NOPE".');

      // User Profile API returns documented fields for consented IGSID with Page token.
      const profOne = await req(
        'GET',
        `/v27.0/${SEED_IDS.customerOneId}?fields=name,username,profile_pic`,
        undefined,
        { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      );
      assert.equal(profOne.status, 200);
      assert.equal(profOne.body.name, 'Sample Customer One');
      assert.equal(profOne.body.username, 'customer_one');
      assert.equal(typeof profOne.body.profile_pic, 'string');

      // Unconsented IGSID returns consent error.
      const profTwo = await req(
        'GET',
        `/v27.0/${SEED_IDS.customerTwoId}?fields=name,username,profile_pic`,
        undefined,
        { Authorization: `Bearer ${SEED_SECRETS.pageToken}` },
      );
      assert.equal(profTwo.status, 400);
    } finally {
      await server.close();
    }
  });
});
