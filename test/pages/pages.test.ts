// Unit tests for Pages API module (no network, controlled clock and ids).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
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
  return {
    rawMethod: overrides.method,
    host: '127.0.0.1',
    version: versionMatch ? pathParts[0]! : 'v27.0',
    explicitVersion: Boolean(versionMatch),
    segments,
    query: overrides.query ?? new URLSearchParams(),
    headers: overrides.headers ?? { authorization: `Bearer ${SEED_SECRETS.pageToken}` },
    params: overrides.params ?? {},
    files: [],
    rawBody: Buffer.alloc(0),
    remoteAddress: '127.0.0.1',
    isHttps: false,
    ...overrides,
  };
}

async function createTestSim() {
  const clock = new FakeClock(1_760_000_000_000);
  const ids = new SequentialIdSource();
  const captured: Array<{ url: string; body?: string }> = [];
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
      captured.push({ url: opts.url, body: opts.body });
      return { status: 200, body: 'OK', error: null };
    },
  });
  // Add a messaging-only Page token to test permission denials.
  server.context.store.putToken({
    token: 'sim-msg-only-token',
    appId: SEED_IDS.appId,
    type: 'page',
    userId: SEED_IDS.userId,
    pageId: SEED_IDS.pageId,
    scopes: ['pages_messaging'],
    expiresAt: null,
    isValid: true,
    issuedAt: clock.nowSeconds(),
  });
  // Add full Page token with engagement and posts permissions.
  server.context.store.putToken({
    token: 'sim-full-page-token',
    appId: SEED_IDS.appId,
    type: 'page',
    userId: SEED_IDS.userId,
    pageId: SEED_IDS.pageId,
    scopes: ['pages_show_list', 'pages_messaging', 'pages_manage_metadata', 'pages_read_engagement', 'pages_manage_posts', 'pages_manage_engagement'],
    expiresAt: null,
    isValid: true,
    issuedAt: clock.nowSeconds(),
  });
  return { server, clock, captured };
}

describe('pages module', () => {
  it('denies reading restricted page fields with only pages_messaging', async () => {
    const sim = await createTestSim();
    try {
      const denied = await sim.server.router.handle(
        makeReq({
          method: 'GET',
          path: `/v27.0/${SEED_IDS.pageId}`,
          query: new URLSearchParams({ fields: 'about,website' }),
          headers: { authorization: 'Bearer sim-msg-only-token' },
        }),
      );
      assert.equal(denied.status, 400);
      assert.equal((denied.body as { error: { code: number } }).error.code, 100);

      const deniedDefault = await sim.server.router.handle(
        makeReq({
          method: 'GET',
          path: `/v27.0/${SEED_IDS.pageId}`,
          headers: { authorization: `Bearer ${SEED_SECRETS.limitedPageToken}` },
        }),
      );
      assert.equal(deniedDefault.status, 400);
      assert.equal((deniedDefault.body as { error: { code: number } }).error.code, 100);

      const deniedFeed = await sim.server.router.handle(
        makeReq({
          method: 'GET',
          path: `/v27.0/${SEED_IDS.pageId}/feed`,
          headers: { authorization: `Bearer ${SEED_SECRETS.limitedPageToken}` },
        }),
      );
      assert.equal(deniedFeed.status, 400);
      assert.equal((deniedFeed.body as { error: { code: number } }).error.code, 10);

      const allowed = await sim.server.router.handle(
        makeReq({
          method: 'GET',
          path: `/v27.0/${SEED_IDS.pageId}`,
          query: new URLSearchParams({ fields: 'id,name,about,website' }),
          headers: { authorization: 'Bearer sim-full-page-token' },
        }),
      );
      assert.equal(allowed.status, 200);
      assert.equal((allowed.body as { id: string }).id, SEED_IDS.pageId);
    } finally {
      await sim.server.close();
    }
  });

  it('publishes feed post, photo, comment and emits feed webhook', async () => {
    const sim = await createTestSim();
    try {
      sim.server.context.store.putSubscription({
        appId: SEED_IDS.appId,
        object: 'page',
        callbackUrl: 'http://127.0.0.1:9997/webhook',
        verifyToken: 'vt',
        fields: ['feed'],
        active: true,
        updatedAt: sim.clock.nowMs(),
      });
      await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: `/v27.0/${SEED_IDS.pageId}/subscribed_apps`,
          headers: { authorization: 'Bearer sim-full-page-token' },
          params: { subscribed_fields: 'feed' },
        }),
      );

      const postRes = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: `/v27.0/${SEED_IDS.pageId}/feed`,
          headers: { authorization: 'Bearer sim-full-page-token' },
          params: { message: 'Hello feed!' },
        }),
      );
      assert.equal(postRes.status, 200);
      const postId = (postRes.body as { id: string }).id;
      assert.equal(sim.captured.length, 1);

      const photoRes = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: `/v27.0/${SEED_IDS.pageId}/photos`,
          headers: { authorization: 'Bearer sim-full-page-token' },
          params: { url: 'https://example.invalid/photo.jpg', caption: 'Nice pic' },
        }),
      );
      assert.equal(photoRes.status, 200);
      assert.ok((photoRes.body as { post_id: string }).post_id);
      assert.equal(sim.captured.length, 2);

      // User token comment must fail with 1705.
      const userComment = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: `/v27.0/${postId}/comments`,
          headers: { authorization: `Bearer ${SEED_SECRETS.userToken}` },
          params: { message: 'user try' },
        }),
      );
      assert.equal(userComment.status, 400);
      assert.equal((userComment.body as { error: { code: number } }).error.code, 1705);

      const commentRes = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: `/v27.0/${postId}/comments`,
          headers: { authorization: 'Bearer sim-full-page-token' },
          params: { message: 'Page reply' },
        }),
      );
      assert.equal(commentRes.status, 200);
      assert.equal(sim.captured.length, 3);
      const feedEvent = JSON.parse(sim.captured[2]!.body ?? '{}') as { entry: Array<{ changes: Array<{ field: string; value: { item: string; verb: string } }> }> };
      assert.equal(feedEvent.entry[0]!.changes[0]!.field, 'feed');
      assert.equal(feedEvent.entry[0]!.changes[0]!.value.item, 'comment');
      assert.equal(feedEvent.entry[0]!.changes[0]!.value.verb, 'add');
    } finally {
      await sim.server.close();
    }
  });

  it('requires page token for settings and enforces scheduled post window', async () => {
    const sim = await createTestSim();
    try {
      const userSettings = await sim.server.router.handle(
        makeReq({
          method: 'GET',
          path: `/v27.0/${SEED_IDS.pageId}/settings`,
          headers: { authorization: `Bearer ${SEED_SECRETS.userToken}` },
        }),
      );
      assert.equal(userSettings.status, 401);
      assert.equal((userSettings.body as { error: { error_subcode: number } }).error.error_subcode, 2069032);

      const badSchedule = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: `/v27.0/${SEED_IDS.pageId}/feed`,
          headers: { authorization: 'Bearer sim-full-page-token' },
          params: { message: 'Too soon', published: false, scheduled_publish_time: sim.clock.nowSeconds() + 60 },
        }),
      );
      assert.equal(badSchedule.status, 400);

      const updateSetting = await sim.server.router.handle(
        makeReq({
          method: 'POST',
          path: `/v27.0/${SEED_IDS.pageId}/settings`,
          headers: { authorization: 'Bearer sim-full-page-token' },
          params: { option: { USERS_CAN_MESSAGE: false } },
        }),
      );
      assert.equal(updateSetting.status, 200);
    } finally {
      await sim.server.close();
    }
  });
});
