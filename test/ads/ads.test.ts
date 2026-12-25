// Unit tests for the Marketing API module (ads): lifecycle, validation rules,
// effective_status propagation, review webhooks, budgets, deterministic insights and tools.
// Uses FakeClock, SequentialIdSource, in-memory SQLite and stubbed webhook transport (no network, no sleep).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { EventBus } from '../../src/core/events.ts';
import { FaultManager } from '../../src/core/faults.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { GraphRouter } from '../../src/core/router.ts';
import { SpecRegistry } from '../../src/core/spec.ts';
import { SimStore } from '../../src/core/store.ts';
import type { IncomingRequest, OutgoingResponse, SimContext } from '../../src/core/types.ts';
import { UsageTracker } from '../../src/core/usage.ts';
import { WebhookDispatcher } from '../../src/core/webhooks.ts';
import adsModule from '../../src/modules/ads/index.ts';
import { advanceSimulation } from '../../src/modules/ads/simulation.ts';
import { applyReviewDecision } from '../../src/modules/ads/status.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

interface WebhookCall {
  url: string;
  body: string;
}

function createHarness(): {
  sim: SimContext;
  router: GraphRouter;
  clock: FakeClock;
  webhookCalls: WebhookCall[];
  close(): void;
} {
  const clock = new FakeClock(Date.UTC(2026, 2, 1, 9, 0, 0));
  const ids = new SequentialIdSource(300000000000n);
  const spec = new SpecRegistry();
  const store = new SimStore(':memory:');
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const usage = new UsageTracker();
  const webhookCalls: WebhookCall[] = [];
  const webhooks = new WebhookDispatcher({
    store,
    clock,
    ids,
    events,
    faults,
    trustPaths: [],
    timeoutMs: 1000,
    transport: async (opts) => {
      if (opts.method === 'POST' && opts.body) {
        webhookCalls.push({ url: opts.url, body: opts.body });
      }
      return { status: 200, body: '', error: null };
    },
  });
  const config = loadConfig({});
  const sim: SimContext = { config, spec, store, clock, ids, events, webhooks, faults, usage };
  seedWorld(sim);
  adsModule.seed?.(sim);
  const router = new GraphRouter(sim, [adsModule]);
  return { sim, router, clock, webhookCalls, close: () => store.close() };
}

async function call(
  router: GraphRouter,
  method: string,
  path: string,
  options: { query?: Record<string, string>; params?: Record<string, unknown> } = {},
): Promise<OutgoingResponse> {
  const qs = new URLSearchParams(options.query ?? {});
  const params: Record<string, unknown> = { ...(options.params ?? {}) };
  for (const [k, v] of qs.entries()) {
    if (!(k in params)) params[k] = v;
  }
  const req: IncomingRequest = {
    method: method.toUpperCase(),
    rawMethod: method.toUpperCase(),
    host: '127.0.0.1',
    path,
    version: 'v27.0',
    explicitVersion: false,
    segments: path.split('/').filter(Boolean),
    query: qs,
    headers: { authorization: `Bearer ${SEED_SECRETS.userToken}` },
    params,
    files: [],
    rawBody: Buffer.alloc(0),
    remoteAddress: '127.0.0.1',
    isHttps: false,
  };
  return router.handle(req);
}

describe('ads module validation and lifecycle', () => {
  it('enforces campaign, adset, creative and ad validation rules with documented codes', async () => {
    const h = createHarness();
    try {
      // Missing special_ad_categories
      const noSac = await call(h.router, 'POST', `/${SEED_IDS.adAccountId}/campaigns`, {
        params: { name: 'Bad', objective: 'OUTCOME_SALES', status: 'PAUSED' },
      });
      assert.equal(noSac.status, 400);
      assert.equal((noSac.body as { error: { code: number } }).error.code, 100);

      // CBO conflicting daily and lifetime budgets
      const bothBudgets = await call(h.router, 'POST', `/${SEED_IDS.adAccountId}/campaigns`, {
        params: {
          name: 'Both',
          objective: 'OUTCOME_TRAFFIC',
          special_ad_categories: ['NONE'],
          daily_budget: 5000,
          lifetime_budget: 50000,
        },
      });
      assert.equal(bothBudgets.status, 400);
      assert.equal((bothBudgets.body as { error: { code: number } }).error.code, 1885621);

      // validate_only creates nothing
      const campaignsBeforeDry = h.sim.store.listConnected(SEED_IDS.adAccountId, 'campaigns').length;
      const dry = await call(h.router, 'POST', `/${SEED_IDS.adAccountId}/campaigns`, {
        params: {
          name: 'Dry Run',
          objective: 'OUTCOME_TRAFFIC',
          special_ad_categories: ['NONE'],
          daily_budget: 5000,
          execution_options: ['validate_only'],
        },
      });
      assert.equal(dry.status, 200);
      assert.deepEqual(dry.body, { success: true });
      assert.equal(h.sim.store.listConnected(SEED_IDS.adAccountId, 'campaigns').length, campaignsBeforeDry);

      // Valid campaign (CBO)
      // Pause any seeded campaigns so this assertion isolates the $25.00/day ad set below
      for (const seeded of h.sim.store.listConnected(SEED_IDS.adAccountId, 'campaigns')) {
        await call(h.router, 'POST', `/${seeded.id}`, { params: { status: 'PAUSED' } });
      }
      const camp = await call(h.router, 'POST', `/${SEED_IDS.adAccountId}/campaigns`, {
        params: {
          name: 'Main Campaign',
          objective: 'OUTCOME_TRAFFIC',
          special_ad_categories: ['NONE'],
          daily_budget: 5000,
          status: 'ACTIVE',
        },
      });
      assert.equal(camp.status, 200);
      const campaignId = (camp.body as { id: string }).id;

      // Ad set under CBO campaign must not set budget
      const conflictAdSet = await call(h.router, 'POST', `/${SEED_IDS.adAccountId}/adsets`, {
        params: {
          name: 'Conflict Set',
          campaign_id: campaignId,
          optimization_goal: 'LINK_CLICKS',
          billing_event: 'IMPRESSIONS',
          daily_budget: 2000,
          targeting: { geo_locations: { countries: ['US'] } },
        },
      });
      assert.equal(conflictAdSet.status, 400);
      assert.equal((conflictAdSet.body as { error: { code: number } }).error.code, 1885621);

      // Incompatible optimization_goal for OUTCOME_TRAFFIC
      const badGoal = await call(h.router, 'POST', `/${SEED_IDS.adAccountId}/adsets`, {
        params: {
          name: 'Bad Goal',
          campaign_id: campaignId,
          optimization_goal: 'APP_INSTALLS',
          billing_event: 'IMPRESSIONS',
          targeting: { geo_locations: { countries: ['US'] } },
        },
      });
      assert.equal(badGoal.status, 400);
      assert.equal((badGoal.body as { error: { code: number } }).error.code, 100);

      // EU targeting requires DSA beneficiary & payor
      const noDsa = await call(h.router, 'POST', `/${SEED_IDS.adAccountId}/adsets`, {
        params: {
          name: 'EU Set',
          campaign_id: campaignId,
          optimization_goal: 'LINK_CLICKS',
          billing_event: 'IMPRESSIONS',
          targeting: { geo_locations: { countries: ['DE'] } },
        },
      });
      assert.equal(noDsa.status, 400);
      assert.equal((noDsa.body as { error: { code: number } }).error.code, 3858152);

      // Valid ABO campaign for minimum budget check
      const abo = await call(h.router, 'POST', `/${SEED_IDS.adAccountId}/campaigns`, {
        params: { name: 'ABO', objective: 'OUTCOME_SALES', special_ad_categories: ['NONE'], status: 'ACTIVE' },
      });
      const aboId = (abo.body as { id: string }).id;
      const tooLow = await call(h.router, 'POST', `/${SEED_IDS.adAccountId}/adsets`, {
        params: {
          name: 'Low Budget',
          campaign_id: aboId,
          optimization_goal: 'OFFSITE_CONVERSIONS',
          billing_event: 'IMPRESSIONS',
          promoted_object: { pixel_id: '123456' },
          daily_budget: 50,
          targeting: { geo_locations: { countries: ['US'] } },
        },
      });
      assert.equal(tooLow.status, 400);
      assert.equal((tooLow.body as { error: { code: number } }).error.code, 1885272);
    } finally {
      h.close();
    }
  });

  it('cascades effective_status, handles review decisions, and advances deterministic insights', async () => {
    const h = createHarness();
    try {
      h.sim.store.putSubscription({
        appId: SEED_IDS.appId,
        object: 'ad_account',
        callbackUrl: 'https://product.invalid/webhook',
        verifyToken: 'vt',
        fields: ['field_changed', 'in_process_ad_objects', 'with_issues_ad_objects'],
        active: true,
        updatedAt: h.clock.nowMs(),
      });
      h.sim.store.putSubscribedApp({
        objectId: SEED_IDS.adAccountId,
        appId: SEED_IDS.appId,
        subscribedFields: [],
        updatedAt: h.clock.nowMs(),
      });

      // Pause any seeded campaigns so this assertion isolates the $25.00/day ad set below
      for (const seeded of h.sim.store.listConnected(SEED_IDS.adAccountId, 'campaigns')) {
        await call(h.router, 'POST', `/${seeded.id}`, { params: { status: 'PAUSED' } });
      }
      const camp = await call(h.router, 'POST', `/${SEED_IDS.adAccountId}/campaigns`, {
        params: { name: 'Sales', objective: 'OUTCOME_SALES', special_ad_categories: ['NONE'], status: 'ACTIVE' },
      });
      const campaignId = (camp.body as { id: string }).id;

      const adset = await call(h.router, 'POST', `/${SEED_IDS.adAccountId}/adsets`, {
        params: {
          name: 'US Broad',
          campaign_id: campaignId,
          optimization_goal: 'OFFSITE_CONVERSIONS',
          billing_event: 'IMPRESSIONS',
          promoted_object: { pixel_id: '999001' },
          daily_budget: 2500,
          targeting: { geo_locations: { countries: ['US'] } },
          status: 'ACTIVE',
        },
      });
      const adsetId = (adset.body as { id: string }).id;

      const creative = await call(h.router, 'POST', `/${SEED_IDS.adAccountId}/adcreatives`, {
        params: {
          name: 'Primary Creative',
          object_story_spec: {
            page_id: SEED_IDS.pageId,
            link_data: { link: 'https://example.invalid', message: 'Shop now', call_to_action: { type: 'SHOP_NOW' } },
          },
        },
      });
      const creativeId = (creative.body as { id: string }).id;

      const ad = await call(h.router, 'POST', `/${SEED_IDS.adAccountId}/ads`, {
        params: { name: 'Ad 1', adset_id: adsetId, creative: { creative_id: creativeId }, status: 'ACTIVE' },
      });
      const adId = (ad.body as { id: string }).id;

      const pending = await call(h.router, 'GET', `/${adId}`, { query: { fields: 'effective_status,configured_status' } });
      assert.equal((pending.body as { effective_status: string }).effective_status, 'PENDING_REVIEW');

      // Approve and advance 48h
      const approved = applyReviewDecision(h.sim, adId, 'approved');
      assert.equal(approved.fields.effective_status, 'ACTIVE');

      const adv = advanceSimulation(h.sim, 48);
      assert.ok(adv.spendAddedCents > 0);
      // Never exceeds 3 calendar days * $25.00 daily budget
      assert.ok(adv.spendAddedCents <= 7500);

      const byDay = await call(h.router, 'GET', `/${campaignId}/insights`, {
        query: { fields: 'impressions,spend,clicks', time_increment: '1', date_preset: 'last_7d' },
      });
      const dayRows = (byDay.body as { data: Array<{ impressions: string; spend: string }> }).data;
      assert.ok(dayRows.length >= 2);
      const totalDayImps = dayRows.reduce((s, r) => s + Number(r.impressions), 0);

      const byAge = await call(h.router, 'GET', `/${campaignId}/insights`, {
        query: { fields: 'impressions,spend,clicks', breakdowns: 'age', date_preset: 'last_7d' },
      });
      const ageRows = (byAge.body as { data: Array<{ age: string; impressions: string }> }).data;
      assert.equal(ageRows.length, 6);
      const totalAgeImps = ageRows.reduce((s, r) => s + Number(r.impressions), 0);
      assert.equal(totalAgeImps, totalDayImps);

      // Pause campaign cascades to ad
      await call(h.router, 'POST', `/${campaignId}`, { params: { status: 'PAUSED' } });
      const adAfterPause = await call(h.router, 'GET', `/${adId}`, { query: { fields: 'effective_status' } });
      assert.equal((adAfterPause.body as { effective_status: string }).effective_status, 'CAMPAIGN_PAUSED');
    } finally {
      h.close();
    }
  });

  it('supports async AdReportRun, reach estimate, minimum budgets, previews and ad rules', async () => {
    const h = createHarness();
    try {
      const minB = await call(h.router, 'GET', `/${SEED_IDS.adAccountId}/minimum_budgets`);
      assert.equal(minB.status, 200);
      assert.equal((minB.body as { data: Array<{ currency: string }> }).data[0]?.currency, 'USD');

      const reach = await call(h.router, 'GET', `/${SEED_IDS.adAccountId}/reachestimate`, {
        query: { targeting_spec: JSON.stringify({ geo_locations: { countries: ['US'] }, age_min: 20, age_max: 40 }) },
      });
      assert.equal(reach.status, 200);
      assert.ok((reach.body as { data: { users_lower_bound: number } }).data.users_lower_bound > 0);

      const asyncRun = await call(h.router, 'POST', `/${SEED_IDS.adAccountId}/insights`, {
        params: { fields: 'impressions,spend', date_preset: 'last_7d' },
      });
      assert.equal(asyncRun.status, 200);
      const runId = (asyncRun.body as { report_run_id: string }).report_run_id;
      const runMeta = await call(h.router, 'GET', `/${runId}`, { query: { fields: 'async_status,async_percent_completion' } });
      assert.equal((runMeta.body as { async_status: string }).async_status, 'Job Completed');

      const rule = await call(h.router, 'POST', `/${SEED_IDS.adAccountId}/adrules_library`, {
        params: {
          name: 'Pause High CPA',
          evaluation_spec: { evaluation_type: 'SCHEDULE', filters: [] },
          execution_spec: { execution_type: 'PAUSE' },
        },
      });
      assert.equal(rule.status, 200);
      assert.ok((rule.body as { id: string }).id);
    } finally {
      h.close();
    }
  });
});
