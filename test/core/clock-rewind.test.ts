// Unit tests for rewinding the controlled clock (forward 25h, send/act, rewind, send/act again).
// Covers rolling rate limits, token bucket, score, exhaust, webhook retries, tokens, 24h windows,
// template edit limits, media/upload sessions, portfolio limits, Instagram quotas, calling, and ads.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { EventBus } from '../../src/core/events.ts';
import { FaultManager } from '../../src/core/faults.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { RateLimitManager } from '../../src/core/limits.ts';
import { GraphRouter } from '../../src/core/router.ts';
import { SpecRegistry } from '../../src/core/spec.ts';
import { SimStore } from '../../src/core/store.ts';
import type { IncomingRequest, SimContext } from '../../src/core/types.ts';
import { UsageTracker } from '../../src/core/usage.ts';
import { WebhookDispatcher } from '../../src/core/webhooks.ts';
import { windowOpenUntil } from '../../src/core/chat/index.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';
import whatsappModule from '../../src/modules/whatsapp/index.ts';
import messengerModule from '../../src/modules/messenger/index.ts';
import instagramModule from '../../src/modules/instagram/index.ts';
import callingModule from '../../src/modules/calling/index.ts';
import adsModule from '../../src/modules/ads/index.ts';
import oauthModule from '../../src/modules/oauth/index.ts';
import {
  checkAndRecordPortfolioLimit,
  getMessagingLimitSnapshot,
  setPortfolioMessagingTier,
} from '../../src/modules/whatsapp/limits.ts';
import {
  getChat,
  getMediaMeta,
  getMessage,
  getTemplate,
  getUploadSession,
  saveChat,
  saveMessage,
  saveTemplate,
  saveUploadSession,
  SEVEN_DAYS_MS,
  FIVE_MINUTES_MS,
  TYPE_PHONE,
} from '../../src/modules/whatsapp/state.ts';
import { issueMediaDownloadUrl, storeMediaAsset } from '../../src/modules/whatsapp/media.ts';
import {
  getOrCreateThread,
  hasOpenWindow,
  saveThread,
} from '../../src/modules/messenger/state.ts';
import { MESSENGER_LIMITS } from '../../src/modules/messenger/types.ts';
import {
  countPublishEventsSince,
  getOrCreateConversation,
  getWindowOpenUntil,
  recordPublishEvent,
  saveConversation,
} from '../../src/modules/instagram/store.ts';
import { MS_24_HOURS } from '../../src/modules/instagram/types.ts';
import { getCall, getPermission, saveCall, savePermission, savePhoneSettingsEnvelope } from '../../src/modules/calling/store.ts';
import { CALL_RING_TIMEOUT_MS, PERM_TEMP_DURATION_SEC } from '../../src/modules/calling/types.ts';
import { tickCallTimeouts } from '../../src/modules/calling/calls.ts';
import { recordPermissionRequest } from '../../src/modules/calling/permissions.ts';
import { ensureUpToCurrentClock } from '../../src/modules/ads/simulation.ts';
import { getOAuthCode, saveOAuthCode } from '../../src/modules/oauth/state.ts';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const TWENTY_FIVE_HOURS = 25 * HOUR;

function createHarness(webhookStatus = 200) {
  const startMs = Date.UTC(2026, 5, 1, 12, 0, 0);
  const clock = new FakeClock(startMs);
  const ids = new SequentialIdSource(910000000000n);
  const spec = new SpecRegistry();
  const store = new SimStore(':memory:');
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const usage = new UsageTracker({ clock });
  const dispatched: Array<{ url: string; body: string }> = [];
  let status = webhookStatus;
  const webhooks = new WebhookDispatcher({
    store, clock, ids, events, faults, trustPaths: [], timeoutMs: 1000,
    transport: async (opts) => {
      dispatched.push({ url: opts.url, body: opts.body ?? '' });
      return { status, body: status === 200 ? 'ok' : 'fail', error: status === 200 ? null : `HTTP ${status}` };
    },
  });
  clock.onRewind((nowMs) => {
    usage.limits.pruneFuture();
    webhooks.clampFutureRetries(nowMs);
    store.clampFutureTokens(Math.floor(nowMs / 1000));
  });
  const config = loadConfig({ CHATSTAGE_DATA: tmpdir() });
  const sim: SimContext = { config, spec, store, clock, ids, events, webhooks, faults, usage };
  const modules = [whatsappModule, messengerModule, instagramModule, callingModule, adsModule, oauthModule];
  for (const mod of modules) mod.init?.(sim);
  seedWorld(sim);
  for (const mod of modules) mod.seed?.(sim);
  const router = new GraphRouter(sim, modules);
  return {
    startMs,
    sim,
    router,
    clock,
    dispatched,
    setWebhookStatus: (s: number) => { status = s; },
    close: () => { events.close(); store.close(); },
  };
}

function makeReq(opts: {
  method: string; path: string; token?: string;
  query?: Record<string, string>; params?: Record<string, unknown>;
}): IncomingRequest {
  const path = opts.path.startsWith('/') ? opts.path : `/${opts.path}`;
  return {
    method: opts.method, rawMethod: opts.method, host: 'graph.facebook.com', path: `/v27.0${path}`,
    version: 'v27.0', explicitVersion: true, segments: path.split('/').filter(Boolean),
    query: new URLSearchParams(opts.query ?? {}),
    headers: { authorization: `Bearer ${opts.token ?? SEED_SECRETS.systemToken}` },
    params: opts.params ?? {}, files: [], rawBody: Buffer.alloc(0),
    remoteAddress: '127.0.0.1', isHttps: true,
  };
}

describe('Clock moved back after advancing +25h', () => {
  it('clears future rolling, token bucket, score, and exhausted entries in RateLimitManager', () => {
    const startMs = Date.UTC(2026, 5, 1, 12, 0, 0);
    const clock = new FakeClock(startMs);
    const mgr = new RateLimitManager(() => clock.nowMs());
    clock.onRewind(() => mgr.pruneFuture());

    clock.advanceMs(TWENTY_FIVE_HOURS);
    for (let i = 0; i < 80; i += 1) {
      assert.equal(mgr.consumeRolling('wa_throughput', 'wa_throughput:p1').allowed, true);
    }
    assert.equal(mgr.consumeRolling('wa_throughput', 'wa_throughput:p1').allowed, false);

    for (let i = 0; i < 45; i += 1) {
      assert.equal(mgr.consumeTokenBucket('wa_pair', 'wa_pair:p1:c1', { capacity: 45, refillMs: 6000 }).allowed, true);
    }
    assert.equal(mgr.consumeTokenBucket('wa_pair', 'wa_pair:p1:c1', { capacity: 45, refillMs: 6000 }).allowed, false);

    assert.equal(mgr.consumeScore('ads_score_dev', 'ads_score_dev:a1', 61).allowed, true);
    assert.equal(mgr.consumeScore('ads_score_dev', 'ads_score_dev:a1', 1).allowed, false);

    mgr.exhaust('msgr_conversations');
    assert.equal(mgr.peek('msgr_conversations:default')?.allowed, false);

    // Move clock back to start: none of the future events/locks should stay active.
    clock.setNowMs(startMs);
    const tp = mgr.consumeRolling('wa_throughput', 'wa_throughput:p1');
    assert.equal(tp.allowed, true);
    assert.equal(tp.retryAfterMs, 0);

    const pair = mgr.consumeTokenBucket('wa_pair', 'wa_pair:p1:c1', { capacity: 45, refillMs: 6000 });
    assert.equal(pair.allowed, true);
    assert.equal(pair.used, 1);

    const score = mgr.consumeScore('ads_score_dev', 'ads_score_dev:a1', 1);
    assert.equal(score.allowed, true);
    assert.equal(score.used, 1);

    assert.equal(mgr.peek('msgr_conversations:default')?.allowed, true);
  });

  it('drops future events on forward 25h, send, rewind, send for WhatsApp throughput and pair limits', async () => {
    const h = createHarness();
    try {
      const customerId = SEED_IDS.customerOneId;
      const customerWaId = String(h.sim.store.getObject(customerId)?.fields.wa_id ?? '15550100001');
      const chat = getChat(h.sim, SEED_IDS.phoneId, customerId);
      chat.last_inbound_at = h.startMs;
      saveChat(h.sim, chat);

      h.clock.advanceMs(TWENTY_FIVE_HOURS);
      const futureChat = getChat(h.sim, SEED_IDS.phoneId, customerId);
      futureChat.last_inbound_at = h.clock.nowMs();
      saveChat(h.sim, futureChat);

      // Fill pair burst at T + 25h.
      for (let i = 0; i < 45; i += 1) {
        const res = await h.router.handle(makeReq({
          method: 'POST', path: `/${SEED_IDS.phoneId}/messages`,
          params: { messaging_product: 'whatsapp', to: customerWaId, type: 'text', text: { body: `f${i}` } },
        }));
        assert.equal(res.status, 200);
      }
      const blocked = await h.router.handle(makeReq({
        method: 'POST', path: `/${SEED_IDS.phoneId}/messages`,
        params: { messaging_product: 'whatsapp', to: customerWaId, type: 'text', text: { body: 'blocked' } },
      }));
      assert.equal(blocked.status, 429);

      // Rewind 25h: sending succeeds immediately and does not stay shut for hours.
      h.clock.setNowMs(h.startMs);
      const afterRewind = await h.router.handle(makeReq({
        method: 'POST', path: `/${SEED_IDS.phoneId}/messages`,
        params: { messaging_product: 'whatsapp', to: customerWaId, type: 'text', text: { body: 'after' } },
      }));
      assert.equal(afterRewind.status, 200);

      // Messages already sent in the future keep their original timestamp.
      const msg = getChat(h.sim, SEED_IDS.phoneId, customerId);
      assert.ok(msg.last_inbound_at !== null && msg.last_inbound_at <= h.startMs);
      const sentBeforeRewind = h.sim.store.listObjects('WhatsAppMessage', 100)
        .map((o) => getMessage(h.sim, o.id))
        .find((m) => m?.text === 'f0');
      assert.equal(sentBeforeRewind?.at, h.startMs + TWENTY_FIVE_HOURS);
    } finally {
      h.close();
    }
  });

  it('caps a 24h window opened from the future and removes future portfolio usage entries', () => {
    const h = createHarness();
    try {
      const phone = h.sim.store.getObject(SEED_IDS.phoneId)!;
      assert.equal(phone.type, TYPE_PHONE);
      setPortfolioMessagingTier(h.sim, phone, 'TIER_50');

      h.clock.advanceMs(TWENTY_FIVE_HOURS);
      const futureMs = h.clock.nowMs();
      const chat = getChat(h.sim, SEED_IDS.phoneId, SEED_IDS.customerOneId);
      chat.last_inbound_at = futureMs;
      saveChat(h.sim, chat);
      saveMessage(h.sim, {
        id: 'wamid.future_in', channel: 'whatsapp', business: SEED_IDS.phoneId, contact: SEED_IDS.customerOneId,
        direction: 'in', type: 'text', text: 'hi', at: futureMs, reactions: [], edited: false, unsent: false,
      });
      checkAndRecordPortfolioLimit(h.sim, phone, 'c_future', false);

      assert.equal(windowOpenUntil(futureMs, h.startMs), h.startMs + DAY);

      h.clock.setNowMs(h.startMs);
      const clampedChat = getChat(h.sim, SEED_IDS.phoneId, SEED_IDS.customerOneId);
      assert.equal(clampedChat.last_inbound_at, h.startMs);
      assert.equal(getMessage(h.sim, 'wamid.future_in')?.at, futureMs);

      const snap = getMessagingLimitSnapshot(h.sim, phone);
      assert.equal(snap.used, 0);
    } finally {
      h.close();
    }
  });

  it('clamps future webhook retries, tokens, template edits, media, and upload sessions', async () => {
    const h = createHarness(500);
    try {
      h.sim.store.putSubscription({
        appId: SEED_IDS.appId, object: 'whatsapp_business_account',
        callbackUrl: 'http://127.0.0.1:9999/hook', verifyToken: 'vt',
        fields: ['messages'], active: true, updatedAt: h.startMs,
      });
      h.sim.store.putSubscribedApp({
        objectId: SEED_IDS.wabaId, appId: SEED_IDS.appId, subscribedFields: ['messages'], updatedAt: h.startMs,
      });

      h.clock.advanceMs(TWENTY_FIVE_HOURS);
      const futureMs = h.clock.nowMs();
      const futureSec = h.clock.nowSeconds();

      const [delivery] = await h.sim.webhooks.dispatch({
        object: 'whatsapp_business_account', objectId: SEED_IDS.wabaId, field: 'messages', payload: { test: true },
      });
      assert.ok(delivery && delivery.status === 'pending');

      h.sim.store.putToken({
        token: 'future-tok', appId: SEED_IDS.appId, type: 'user', userId: SEED_IDS.userId,
        scopes: ['public_profile'], expiresAt: futureSec + 3600, isValid: true, issuedAt: futureSec,
      });
      h.sim.store.putToken({
        token: 'explicit-expired', appId: SEED_IDS.appId, type: 'user', userId: SEED_IDS.userId,
        scopes: ['public_profile'], expiresAt: futureSec - 10, isValid: true, issuedAt: futureSec,
      });
      saveOAuthCode(h.sim, {
        code: 'expired-oauth-code', app_id: SEED_IDS.appId, user_id: SEED_IDS.userId,
        redirect_uri: 'http://127.0.0.1/cb', scopes: ['public_profile'], declined_scopes: [],
        granular_scopes: [], page_ids: [], ad_account_ids: [], ig_account_ids: [],
        token_type: 'user', expires_at_s: futureSec - 10, expires_in_s: 0,
        used: false, issued_at_s: futureSec,
      });

      const media = storeMediaAsset(h.sim, {
        ownerId: SEED_IDS.phoneId, mimeType: 'text/plain', data: Buffer.from('x'), source: 'inbound',
      });
      const reqCtx = {
        ...h.sim, req: makeReq({ method: 'GET', path: `/${media.id}` }),
        token: null, app: null, traceId: 't1', responseHeaders: {},
      };
      issueMediaDownloadUrl(reqCtx, media);

      saveUploadSession(h.sim, {
        id: 'upload:future', app_id: SEED_IDS.appId, file_length: 10, file_type: 'text/plain',
        file_name: 'a.txt', chunks_base64: '', file_offset: 0, completed: false, created_at: futureMs,
      });

      const tpl = h.sim.store.listObjects('WhatsAppBusinessHSM', 1)[0];
      if (tpl) {
        const rec = getTemplate(h.sim, tpl.id)!;
        saveTemplate(h.sim, { ...rec, edit_timestamps: [futureMs] });
      }

      // Rewind 25h.
      h.clock.setNowMs(h.startMs);

      const clampedDelivery = h.sim.store.getWebhookDelivery(delivery.id)!;
      assert.equal(clampedDelivery.createdAt, h.startMs);
      assert.ok(clampedDelivery.nextRetryAt !== null && clampedDelivery.nextRetryAt <= h.startMs + 1000);
      h.setWebhookStatus(200);
      h.clock.advanceMs(1000);
      assert.equal(await h.sim.webhooks.processDueRetries(), 1);
      assert.equal(h.sim.store.getWebhookDelivery(delivery.id)?.status, 'delivered');

      const tok = h.sim.store.getToken('future-tok')!;
      assert.equal(tok.issuedAt, Math.floor(h.startMs / 1000));
      assert.equal(tok.expiresAt, Math.floor(h.startMs / 1000) + 3600);
      const expiredTok = h.sim.store.getToken('explicit-expired')!;
      assert.ok(expiredTok.expiresAt !== null && expiredTok.expiresAt <= Math.floor(h.startMs / 1000));
      const expiredCode = getOAuthCode(h.sim.store, 'expired-oauth-code')!;
      assert.ok(expiredCode.expires_at_s <= Math.floor(h.startMs / 1000));

      const clampedMedia = getMediaMeta(h.sim, media.id)!;
      assert.ok(clampedMedia.expires_at <= h.startMs + 1000 + SEVEN_DAYS_MS);
      for (const exp of Object.values(clampedMedia.download_tokens)) {
        assert.ok(exp <= h.startMs + 1000 + FIVE_MINUTES_MS);
      }
      assert.ok((getUploadSession(h.sim, 'upload:future')?.created_at ?? 0) <= h.startMs + 1000);
      if (tpl) {
        assert.equal(getTemplate(h.sim, tpl.id)?.edit_timestamps.length, 0);
      }
    } finally {
      h.close();
    }
  });

  it('caps Messenger/Instagram windows, IG publish logs, calling timers/limits, and ads cursor on rewind', async () => {
    const h = createHarness();
    try {
      h.clock.advanceMs(TWENTY_FIVE_HOURS);
      const futureMs = h.clock.nowMs();
      const futureSec = h.clock.nowSeconds();

      const thread = getOrCreateThread(h.sim, SEED_IDS.pageId, 'psid_rewind', 'messenger');
      thread.last_customer_message_at = futureMs;
      thread.window_open_until = futureMs + MESSENGER_LIMITS.standardWindowMs;
      saveThread(h.sim, thread);

      const conv = getOrCreateConversation(h.sim, SEED_IDS.igUserId, 'ig_rewind');
      conv.last_customer_message_at = futureMs;
      saveConversation(h.sim, conv);
      recordPublishEvent(h.sim, SEED_IDS.igUserId, 'ig_media_future');

      const phone = savePhoneSettingsEnvelope(h.sim, h.sim.store.getObject(SEED_IDS.phoneId)!, { calling: { status: 'ENABLED' } });
      savePermission(h.sim, {
        business: phone.id, contact: '15550001234', state: 'temporary',
        until: futureSec + PERM_TEMP_DURATION_SEC, declined: false,
        request_timestamps: [futureMs], connected_call_timestamps: [futureMs],
        quality_call_timestamps: [], unanswered_count: 0, warning_sent: false, updated_at: futureMs,
      });
      saveCall(h.sim, {
        id: 'wacid.rewind', business: phone.id, contact: '15550001234', direction: 'out',
        state: 'ringing', sdp_offer: '', sdp_answer: null, pre_accept_sdp: null,
        started_at: futureMs, answered_at: null, ended_at: null, end_reason: null,
        duration_s: null, ring_timeout_ms: CALL_RING_TIMEOUT_MS,
      });
      ensureUpToCurrentClock(h.sim);

      h.clock.setNowMs(h.startMs);

      const clampedThread = getOrCreateThread(h.sim, SEED_IDS.pageId, 'psid_rewind', 'messenger');
      assert.equal(clampedThread.window_open_until, h.startMs + MESSENGER_LIMITS.standardWindowMs);
      assert.equal(hasOpenWindow(h.sim, clampedThread), true);

      const clampedConv = getOrCreateConversation(h.sim, SEED_IDS.igUserId, 'ig_rewind');
      assert.equal(getWindowOpenUntil(clampedConv, false, h.startMs), h.startMs + MS_24_HOURS);
      assert.equal(countPublishEventsSince(h.sim, SEED_IDS.igUserId, h.startMs - MS_24_HOURS), 0);

      const perm = getPermission(h.sim, phone.id, '15550001234');
      assert.equal(perm.request_timestamps.length, 0);
      assert.equal(perm.connected_call_timestamps.length, 0);
      assert.equal(perm.until, Math.floor(h.startMs / 1000) + PERM_TEMP_DURATION_SEC);
      recordPermissionRequest(h.sim, phone, '15550001234');

      assert.equal(getCall(h.sim, 'wacid.rewind')?.started_at, h.startMs);
      h.clock.advanceMs(CALL_RING_TIMEOUT_MS);
      const expired = await tickCallTimeouts(h.sim);
      assert.equal(expired.some((c) => c.id === 'wacid.rewind'), true);
      assert.equal(h.sim.store.getObject('sim_ads_last_advance')?.fields.lastMs, h.startMs);
    } finally {
      h.close();
    }
  });
});
