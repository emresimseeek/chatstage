// Unit tests for rate limits, messaging limits, and webhook retry schedules using FakeClock (no sleeps, no network).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { EventBus } from '../../src/core/events.ts';
import { FaultManager } from '../../src/core/faults.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { RateLimitManager } from '../../src/core/limits.ts';
import { computeAdsBucLimit, computeCatalogBucLimit } from '../../src/core/limit-rules.ts';
import { GraphRouter } from '../../src/core/router.ts';
import { SpecRegistry } from '../../src/core/spec.ts';
import { SimStore } from '../../src/core/store.ts';
import type { IncomingRequest, SimContext } from '../../src/core/types.ts';
import { UsageTracker } from '../../src/core/usage.ts';
import { WebhookDispatcher } from '../../src/core/webhooks.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';
import whatsappModule from '../../src/modules/whatsapp/index.ts';
import messengerModule from '../../src/modules/messenger/index.ts';
import instagramModule from '../../src/modules/instagram/index.ts';
import adsModule from '../../src/modules/ads/index.ts';
import {
  checkAndRecordPortfolioLimit,
  enforceWhatsappSendRateLimits,
  getMessagingLimitSnapshot,
  maybeAutoScalePortfolio,
  setPortfolioMessagingTier,
} from '../../src/modules/whatsapp/limits.ts';
import { saveChat, getChat, TYPE_PHONE } from '../../src/modules/whatsapp/state.ts';

function createHarness(dbPath = ':memory:', webhookStatus = 200) {
  const clock = new FakeClock(Date.UTC(2026, 5, 1, 12, 0, 0));
  const ids = new SequentialIdSource(900000000000n);
  const spec = new SpecRegistry();
  const store = new SimStore(dbPath);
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
  const config = loadConfig({ CHATSTAGE_DATA: tmpdir() });
  const sim: SimContext = { config, spec, store, clock, ids, events, webhooks, faults, usage };
  seedWorld(sim);
  for (const mod of [whatsappModule, messengerModule, instagramModule, adsModule]) mod.seed?.(sim);
  const router = new GraphRouter(sim, [whatsappModule, messengerModule, instagramModule, adsModule]);
  return {
    sim, router, clock, dispatched,
    setWebhookStatus: (s: number) => { status = s; },
    close: () => { events.close(); store.close(); },
  };
}

function makeReq(opts: {
  method: string; path: string; token?: string;
  query?: Record<string, string>; params?: Record<string, unknown>;
}): IncomingRequest {
  const path = opts.path.startsWith('/') ? opts.path : `/${opts.path}`;
  const segments = path.split('/').filter(Boolean);
  const q = new URLSearchParams(opts.query ?? {});
  const token = opts.token ?? SEED_SECRETS.systemToken;
  return {
    method: opts.method, rawMethod: opts.method, host: 'graph.facebook.com', path: `/v27.0${path}`,
    version: 'v27.0', explicitVersion: true, segments, query: q,
    headers: { authorization: `Bearer ${token}` }, params: opts.params ?? {},
    files: [], rawBody: Buffer.alloc(0), remoteAddress: '127.0.0.1', isHttps: true,
  };
}

describe('RateLimitManager rolling, token bucket, score, exhaust, aging', () => {
  it('enforces rolling window: last allowed, first refused, free after window', () => {
    const clock = new FakeClock(1_000_000);
    const mgr = new RateLimitManager(() => clock.nowMs());
    for (let i = 0; i < 10; i += 1) {
      assert.equal(mgr.consumeRolling('msgr_profile', 'msgr_profile:p1').allowed, true);
    }
    const refused = mgr.consumeRolling('msgr_profile', 'msgr_profile:p1');
    assert.equal(refused.allowed, false);
    assert.equal(refused.rule.code, 613);
    assert.equal(refused.retryAfterMs, 10 * 60 * 1000);
    clock.advanceMs(10 * 60 * 1000 + 1);
    assert.equal(mgr.consumeRolling('msgr_profile', 'msgr_profile:p1').allowed, true);
  });

  it('enforces token bucket burst 45 and 6s recovery', () => {
    const clock = new FakeClock(1_000_000);
    const mgr = new RateLimitManager(() => clock.nowMs());
    for (let i = 0; i < 45; i += 1) {
      assert.equal(mgr.consumeTokenBucket('wa_pair', 'wa_pair:1:2', { capacity: 45, refillMs: 6000 }).allowed, true);
    }
    const refused = mgr.consumeTokenBucket('wa_pair', 'wa_pair:1:2', { capacity: 45, refillMs: 6000 });
    assert.equal(refused.allowed, false);
    assert.equal(refused.rule.code, 131056);
    clock.advanceMs(5999);
    assert.equal(mgr.consumeTokenBucket('wa_pair', 'wa_pair:1:2', { capacity: 45, refillMs: 6000 }).allowed, false);
    clock.advanceMs(1);
    assert.equal(mgr.consumeTokenBucket('wa_pair', 'wa_pair:1:2', { capacity: 45, refillMs: 6000 }).allowed, true);
  });

  it('enforces weighted Marketing API score limit (dev max 60, block 300s)', () => {
    const clock = new FakeClock(1_000_000);
    const mgr = new RateLimitManager(() => clock.nowMs());
    for (let i = 0; i < 20; i += 1) {
      assert.equal(mgr.consumeScore('ads_score_dev', 'ads:1', 3).allowed, true);
    }
    const refused = mgr.consumeScore('ads_score_dev', 'ads:1', 3);
    assert.equal(refused.allowed, false);
    assert.equal(refused.rule.code, 17);
    assert.equal(refused.rule.subcode, 2446079);
    clock.advanceMs(300_001);
    assert.equal(mgr.consumeScore('ads_score_dev', 'ads:1', 1).allowed, true);
  });

  it('computes documented Marketing and Catalog BUC formulas and supports exhaust/reset', () => {
    assert.equal(computeAdsBucLimit('ads_management', 'development_access', 5), 500);
    assert.equal(computeAdsBucLimit('ads_management', 'standard_access', 5), 100200);
    assert.equal(computeAdsBucLimit('custom_audience', 'standard_access', 20000), 700000);
    assert.equal(computeCatalogBucLimit('batch', 1), 200);
    assert.equal(computeCatalogBucLimit('management', 4), 60000);

    const clock = new FakeClock(1_000_000);
    const mgr = new RateLimitManager(() => clock.nowMs());
    mgr.exhaust('buc_waba');
    assert.equal(mgr.peek('buc_waba:default')?.allowed, false);
    mgr.reset(undefined, 'buc_waba');
    assert.equal(mgr.peek('buc_waba:default'), null);
  });
});

describe('WhatsApp throughput, pair, messaging limits, and auto-scaling', () => {
  it('enforces 80 mps default throughput and pair burst 45', () => {
    const h = createHarness();
    try {
      const phone = h.sim.store.getObject(SEED_IDS.phoneId)!;
      assert.equal(phone.type, TYPE_PHONE);
      for (let i = 0; i < 80; i += 1) {
        enforceWhatsappSendRateLimits(h.sim, phone, `user_${i}`);
      }
      assert.throws(() => enforceWhatsappSendRateLimits(h.sim, phone, 'user_81'), /130429/);
      h.clock.advanceMs(1001);
      enforceWhatsappSendRateLimits(h.sim, phone, 'user_82');

      h.sim.usage.limits.reset(undefined, 'wa_throughput');
      for (let i = 0; i < 45; i += 1) {
        if (i > 0 && i % 40 === 0) h.clock.advanceMs(1001);
        enforceWhatsappSendRateLimits(h.sim, phone, 'same_user');
      }
      assert.throws(() => enforceWhatsappSendRateLimits(h.sim, phone, 'same_user'), /131056/);
    } finally {
      h.close();
    }
  });

  it('tracks unique portfolio users outside CSW, refuses over limit, and auto-scales after 6h', async () => {
    const h = createHarness();
    try {
      const phone = h.sim.store.getObject(SEED_IDS.phoneId)!;
      setPortfolioMessagingTier(h.sim, phone, 'TIER_250');
      const waba = h.sim.store.getObject(SEED_IDS.wabaId)!;
      h.sim.store.putApp({ id: SEED_IDS.appId, name: 'Test', secret: SEED_SECRETS.appSecret, created: h.clock.nowMs() });
      h.sim.store.putSubscription({
        appId: SEED_IDS.appId, object: 'whatsapp_business_account',
        callbackUrl: 'https://receiver.local/wh', verifyToken: 'vt', fields: ['business_capability_update', 'messages'],
        active: true, updatedAt: h.clock.nowMs(),
      });
      h.sim.store.putSubscribedApp({ objectId: waba.id, appId: SEED_IDS.appId, subscribedFields: [], updatedAt: h.clock.nowMs() });

      // Contact inside CSW does not count
      const chat = getChat(h.sim, phone.id, 'in_window');
      chat.last_inbound_at = h.clock.nowMs();
      saveChat(h.sim, chat);
      assert.equal(checkAndRecordPortfolioLimit(h.sim, phone, 'in_window', true).allowed, true);
      assert.equal(getMessagingLimitSnapshot(h.sim, phone).used, 0);

      // 250 unique outside CSW allowed; repeat user still allowed; 251st refused
      for (let i = 0; i < 250; i += 1) {
        assert.equal(checkAndRecordPortfolioLimit(h.sim, phone, `c_${i}`, false).allowed, true);
      }
      assert.equal(checkAndRecordPortfolioLimit(h.sim, phone, 'c_0', false).allowed, true);
      assert.equal(checkAndRecordPortfolioLimit(h.sim, phone, 'c_250', false).allowed, false);

      // Auto-scaling: verified business eligible immediately, upgrades after 6h
      assert.equal(await maybeAutoScalePortfolio(h.sim, phone), null);
      h.clock.advanceMs(6 * 60 * 60 * 1000 - 1);
      assert.equal(await maybeAutoScalePortfolio(h.sim, phone), null);
      h.clock.advanceMs(1);
      const upgraded = await maybeAutoScalePortfolio(h.sim, phone);
      assert.equal(upgraded, 'TIER_2K');
      assert.ok(h.dispatched.some((d) => d.body.includes('business_capability_update')));
    } finally {
      h.close();
    }
  });
});

describe('Messenger, Instagram, and Marketing API endpoint limits', () => {
  it('enforces Messenger conversations 2/s and profile 10/10m', async () => {
    const h = createHarness();
    try {
      const conv1 = await h.router.handle(makeReq({ method: 'GET', path: `/${SEED_IDS.pageId}/conversations`, token: SEED_SECRETS.pageToken }));
      const conv2 = await h.router.handle(makeReq({ method: 'GET', path: `/${SEED_IDS.pageId}/conversations`, token: SEED_SECRETS.pageToken }));
      const conv3 = await h.router.handle(makeReq({ method: 'GET', path: `/${SEED_IDS.pageId}/conversations`, token: SEED_SECRETS.pageToken }));
      assert.equal(conv1.status, 200);
      assert.equal(conv2.status, 200);
      assert.equal(conv3.status, 429);
      assert.equal((conv3.body as { error: { code: number } }).error.code, 613);
      h.clock.advanceMs(1001);
      const conv4 = await h.router.handle(makeReq({ method: 'GET', path: `/${SEED_IDS.pageId}/conversations`, token: SEED_SECRETS.pageToken }));
      assert.equal(conv4.status, 200);

      for (let i = 0; i < 10; i += 1) {
        const res = await h.router.handle(makeReq({ method: 'GET', path: `/${SEED_IDS.pageId}/messenger_profile`, query: { fields: 'greeting' }, token: SEED_SECRETS.pageToken }));
        assert.equal(res.status, 200);
      }
      const p11 = await h.router.handle(makeReq({ method: 'GET', path: `/${SEED_IDS.pageId}/messenger_profile`, query: { fields: 'greeting' }, token: SEED_SECRETS.pageToken }));
      assert.equal(p11.status, 429);
      assert.equal((p11.body as { error: { code: number } }).error.code, 613);
    } finally {
      h.close();
    }
  });

  it('enforces Ads ad_set budget edits 4/hr', async () => {
    const h = createHarness();
    try {
      const camp = await h.router.handle(makeReq({
        method: 'POST', path: `/${SEED_IDS.adAccountId}/campaigns`,
        params: { name: 'C1', objective: 'OUTCOME_TRAFFIC', status: 'PAUSED', special_ad_categories: '["NONE"]' },
      }));
      const campId = (camp.body as { id: string }).id;
      const adset = await h.router.handle(makeReq({
        method: 'POST', path: `/${SEED_IDS.adAccountId}/adsets`,
        params: {
          name: 'A1', campaign_id: campId, daily_budget: 1000, billing_event: 'IMPRESSIONS',
          optimization_goal: 'LINK_CLICKS', bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
          targeting: JSON.stringify({ geo_locations: { countries: ['US'] } }), status: 'PAUSED',
        },
      }));
      const adsetId = (adset.body as { id: string }).id;
      for (let i = 1; i <= 4; i += 1) {
        h.clock.advanceMs(31_000);
        const upd = await h.router.handle(makeReq({ method: 'POST', path: `/${adsetId}`, params: { daily_budget: 1000 + i * 100 } }));
        assert.equal(upd.status, 200);
      }
      h.clock.advanceMs(31_000);
      const upd5 = await h.router.handle(makeReq({ method: 'POST', path: `/${adsetId}`, params: { daily_budget: 2000 } }));
      assert.equal(upd5.status, 429);
      assert.equal((upd5.body as { error: { code: number; error_subcode: number } }).error.code, 613);
      assert.equal((upd5.body as { error: { code: number; error_subcode: number } }).error.error_subcode, 1487632);
    } finally {
      h.close();
    }
  });
});

describe('Webhook retries and restart persistence', () => {
  it('retries Page webhooks, emits alert at 15m, and unsubscribes after 1h', async () => {
    const h = createHarness(':memory:', 500);
    try {
      const seenEvents: string[] = [];
      h.sim.events.subscribe((ev) => seenEvents.push(ev.type));
      h.sim.store.putSubscription({
        appId: SEED_IDS.appId, object: 'page', callbackUrl: 'https://receiver.local/page',
        verifyToken: 'vt', fields: ['messages'], active: true, updatedAt: h.clock.nowMs(),
      });
      h.sim.store.putSubscribedApp({ objectId: SEED_IDS.pageId, appId: SEED_IDS.appId, subscribedFields: ['messages'], updatedAt: h.clock.nowMs() });

      const first = await h.sim.webhooks.dispatch({
        object: 'page', objectId: SEED_IDS.pageId, field: 'messages', payload: { object: 'page', entry: [] },
      });
      assert.equal(first[0]?.status, 'pending');

      for (let i = 0; i < 12; i += 1) {
        h.clock.advanceMs(10 * 60 * 1000);
        await h.sim.webhooks.processDueRetries();
      }
      assert.ok(seenEvents.includes('webhook.alert'));
      assert.ok(seenEvents.includes('webhook.disabled'));
      assert.equal(h.sim.store.getSubscribedApps(SEED_IDS.pageId).length, 0);
      assert.equal(h.sim.store.getWebhookDelivery(first[0]!.id)?.status, 'failed');
    } finally {
      h.close();
    }
  });

  it('persists WhatsApp pending retries across restarts and delivers after clock advance', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chatstage-wh-'));
    const dbFile = join(dir, 'test.sqlite');
    try {
      const h1 = createHarness(dbFile, 503);
      h1.sim.store.putSubscription({
        appId: SEED_IDS.appId, object: 'whatsapp_business_account', callbackUrl: 'https://receiver.local/wa',
        verifyToken: 'vt', fields: ['messages'], active: true, updatedAt: h1.clock.nowMs(),
      });
      h1.sim.store.putSubscribedApp({ objectId: SEED_IDS.wabaId, appId: SEED_IDS.appId, subscribedFields: [], updatedAt: h1.clock.nowMs() });
      const res = await h1.sim.webhooks.dispatch({
        object: 'whatsapp_business_account', objectId: SEED_IDS.wabaId, field: 'messages',
        payload: { object: 'whatsapp_business_account', entry: [] },
      });
      const deliveryId = res[0]!.id;
      const savedTime = h1.clock.nowMs();
      assert.equal(res[0]?.status, 'pending');
      h1.close();

      // Reopen the same SQLite DB with receiver returning 200
      const clock2 = new FakeClock(savedTime + 1500);
      const store2 = new SimStore(dbFile);
      const ids2 = new SequentialIdSource(900000001000n);
      const events2 = new EventBus(clock2, ids2);
      const faults2 = new FaultManager();
      const webhooks2 = new WebhookDispatcher({
        store: store2, clock: clock2, ids: ids2, events: events2, faults: faults2, trustPaths: [], timeoutMs: 1000,
        transport: async () => ({ status: 200, body: 'ok', error: null }),
      });
      const processed = await webhooks2.processDueRetries();
      assert.equal(processed, 1);
      assert.equal(store2.getWebhookDelivery(deliveryId)?.status, 'delivered');
      assert.equal(store2.getWebhookDelivery(deliveryId)?.attempt, 2);
      events2.close();
      store2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
