// Deterministic delivery and spend simulation engine for invented local insights.
// Numbers are derived from a fixed seed, respect budget/spend caps, advance with ctx.clock,
// and split with largest-remainder rounding so levels, days and breakdowns always sum exactly.
// docs: ads-commerce/marketing-api/insights.md
// docs: ads-commerce/marketing-api/insights/breakdowns.md
import type { GraphObject, SimContext } from '../../core/types.ts';
import {
  asInteger,
  asString,
  createRng,
  formatDateUtc,
  getAdAccountById,
  getAdsSettings,
  hashSeed,
  parseTimeMs,
} from './helpers.ts';
import { computeAdEffectiveStatus, syncEffectiveStatusCascade } from './status.ts';

export interface DailyMetrics {
  date: string;
  adId: string;
  adName: string;
  adsetId: string;
  adsetName: string;
  campaignId: string;
  campaignName: string;
  accountId: string;
  accountName: string;
  spendCents: number;
  impressions: number;
  reach: number;
  clicks: number;
  linkClicks: number;
  purchases: number;
  purchaseValueCents: number;
  leads: number;
  conversations: number;
  videoViews: number;
  currencyOffset: number;
}

const LEDGER_TYPE = 'SimAdsLedger';
const LAST_ADVANCE_ID = 'sim_ads_last_advance';

function ledgerId(adId: string, date: string): string {
  return `ads_ledger:${adId}:${date}`;
}

export function getLedgerRow(ctx: SimContext, adId: string, date: string): DailyMetrics | null {
  const obj = ctx.store.getObject(ledgerId(adId, date));
  if (!obj) return null;
  return obj.fields.metrics as DailyMetrics;
}

export function putLedgerRow(ctx: SimContext, row: DailyMetrics): void {
  const now = ctx.clock.nowMs();
  const id = ledgerId(row.adId, row.date);
  ctx.store.putObject({
    id,
    type: LEDGER_TYPE,
    fields: { id, adId: row.adId, adsetId: row.adsetId, campaignId: row.campaignId, accountId: row.accountId, date: row.date, metrics: row },
    created: ctx.store.getObject(id)?.created ?? now,
    updated: now,
    deleted: false,
  });
}

export function listLedgerRows(ctx: SimContext, filter: { accountId?: string; campaignId?: string; adsetId?: string; adId?: string; since?: string; until?: string }): DailyMetrics[] {
  const objs = ctx.store.listObjects(LEDGER_TYPE, 5000);
  const out: DailyMetrics[] = [];
  for (const obj of objs) {
    const m = obj.fields.metrics as DailyMetrics | undefined;
    if (!m) continue;
    if (filter.accountId && m.accountId !== filter.accountId) continue;
    if (filter.campaignId && m.campaignId !== filter.campaignId) continue;
    if (filter.adsetId && m.adsetId !== filter.adsetId) continue;
    if (filter.adId && m.adId !== filter.adId) continue;
    if (filter.since && m.date < filter.since) continue;
    if (filter.until && m.date > filter.until) continue;
    out.push(m);
  }
  return out;
}

function getSumSpent(ctx: SimContext, filter: { accountId?: string; campaignId?: string; adsetId?: string; date?: string }): number {
  let total = 0;
  for (const row of listLedgerRows(ctx, { accountId: filter.accountId, campaignId: filter.campaignId, adsetId: filter.adsetId, since: filter.date, until: filter.date })) {
    total += row.spendCents;
  }
  return total;
}

function remainingCap(cap: number, spent: number): number {
  if (cap <= 0) return Number.POSITIVE_INFINITY;
  return Math.max(0, cap - spent);
}

function getAdSpendAllowances(
  ctx: SimContext,
  account: GraphObject,
  campaign: GraphObject,
  adset: GraphObject,
  date: string,
  hoursFraction: number,
  activeAdsInSet: number,
): number {
  const accountCap = remainingCap(asInteger(account.fields.spend_cap) ?? 0, asInteger(account.fields.amount_spent) ?? 0);
  const campCap = remainingCap(asInteger(campaign.fields.spend_cap) ?? 0, asInteger(campaign.fields.amount_spent) ?? 0);

  const campDaily = asInteger(campaign.fields.daily_budget) ?? 0;
  const campLifetime = asInteger(campaign.fields.lifetime_budget) ?? 0;
  const adsetDaily = asInteger(adset.fields.daily_budget) ?? 0;
  const adsetLifetime = asInteger(adset.fields.lifetime_budget) ?? 0;

  let dailyPool = 2000;
  let dailyLeft = Number.POSITIVE_INFINITY;
  let lifetimeLeft = Number.POSITIVE_INFINITY;

  if (adsetDaily > 0) {
    dailyPool = adsetDaily;
    dailyLeft = remainingCap(adsetDaily, getSumSpent(ctx, { adsetId: adset.id, date }));
  } else if (campDaily > 0) {
    dailyPool = campDaily;
    dailyLeft = remainingCap(campDaily, getSumSpent(ctx, { campaignId: campaign.id, date }));
  }

  if (adsetLifetime > 0) {
    const startMs = parseTimeMs(adset.fields.start_time) ?? adset.created;
    const endMs = parseTimeMs(adset.fields.end_time) ?? (startMs + 14 * 24 * 3600 * 1000);
    const days = Math.max(1, Math.ceil((endMs - startMs) / (24 * 3600 * 1000)));
    dailyPool = Math.floor(adsetLifetime / days);
    lifetimeLeft = remainingCap(adsetLifetime, getSumSpent(ctx, { adsetId: adset.id }));
  } else if (campLifetime > 0) {
    const startMs = parseTimeMs(campaign.fields.start_time) ?? campaign.created;
    const endMs = parseTimeMs(campaign.fields.stop_time) ?? (startMs + 14 * 24 * 3600 * 1000);
    const days = Math.max(1, Math.ceil((endMs - startMs) / (24 * 3600 * 1000)));
    dailyPool = Math.floor(campLifetime / days);
    lifetimeLeft = remainingCap(campLifetime, getSumSpent(ctx, { campaignId: campaign.id }));
  }

  const perAdShare = Math.max(1, Math.floor((dailyPool * hoursFraction) / Math.max(1, activeAdsInSet)));
  return Math.max(0, Math.floor(Math.min(perAdShare, accountCap, campCap, dailyLeft, lifetimeLeft)));
}

function generateDelta(
  seed: number,
  ad: GraphObject,
  campaign: GraphObject,
  adset: GraphObject,
  account: GraphObject,
  date: string,
  spendCents: number,
  currencyOffset: number,
): DailyMetrics {
  const rng = createRng(`${seed}:${ad.id}:${date}:${spendCents}`);
  const cpmCents = 450 + Math.floor(rng() * 1150);
  const spendUnits = spendCents / Math.max(1, currencyOffset);
  const impressions = spendCents > 0 ? Math.max(1, Math.round((spendUnits / (cpmCents / 100)) * 1000)) : 0;
  const freqFactor = 1.05 + rng() * 0.55;
  const reach = impressions > 0 ? Math.max(1, Math.min(impressions, Math.round(impressions / freqFactor))) : 0;
  const ctr = 0.008 + rng() * 0.028;
  const clicks = Math.round(impressions * ctr);
  const linkClicks = Math.round(clicks * (0.55 + rng() * 0.3));
  const objective = asString(campaign.fields.objective) ?? 'OUTCOME_TRAFFIC';
  const purchases = objective === 'OUTCOME_SALES' || objective === 'CONVERSIONS'
    ? Math.floor(linkClicks * (0.02 + rng() * 0.05))
    : Math.floor(linkClicks * rng() * 0.01);
  const aovCents = (25 + Math.floor(rng() * 85)) * currencyOffset;
  const leads = objective === 'OUTCOME_LEADS' || objective === 'LEAD_GENERATION'
    ? Math.floor(linkClicks * (0.05 + rng() * 0.1))
    : 0;
  const conversations = objective === 'OUTCOME_ENGAGEMENT' || objective === 'MESSAGES'
    ? Math.floor(linkClicks * (0.06 + rng() * 0.12))
    : 0;
  const videoViews = Math.floor(impressions * (0.12 + rng() * 0.25));

  return {
    date,
    adId: ad.id,
    adName: asString(ad.fields.name) ?? ad.id,
    adsetId: adset.id,
    adsetName: asString(adset.fields.name) ?? adset.id,
    campaignId: campaign.id,
    campaignName: asString(campaign.fields.name) ?? campaign.id,
    accountId: account.id,
    accountName: asString(account.fields.name) ?? account.id,
    spendCents,
    impressions,
    reach,
    clicks,
    linkClicks,
    purchases,
    purchaseValueCents: purchases * aovCents,
    leads,
    conversations,
    videoViews,
    currencyOffset,
  };
}

function addMetrics(base: DailyMetrics, delta: DailyMetrics): DailyMetrics {
  return {
    ...base,
    spendCents: base.spendCents + delta.spendCents,
    impressions: base.impressions + delta.impressions,
    reach: base.reach + delta.reach,
    clicks: base.clicks + delta.clicks,
    linkClicks: base.linkClicks + delta.linkClicks,
    purchases: base.purchases + delta.purchases,
    purchaseValueCents: base.purchaseValueCents + delta.purchaseValueCents,
    leads: base.leads + delta.leads,
    conversations: base.conversations + delta.conversations,
    videoViews: base.videoViews + delta.videoViews,
  };
}

function simulateHourSlice(ctx: SimContext, sliceStartMs: number, sliceHours: number, seed: number): number {
  const date = formatDateUtc(sliceStartMs);
  const accounts = ctx.store.listObjects('AdAccount', 50);
  let totalSpent = 0;

  for (const account of accounts) {
    const currencyOffset = String(account.fields.currency ?? 'USD').match(/^(JPY|KRW|CLP|COP|CRC|HUF|IDR|ISK|PYG|TWD|VND)$/) ? 1 : 100;
    const campaigns = ctx.store.listConnected(account.id, 'campaigns');
    for (const campaign of campaigns) {
      const adsets = ctx.store.listConnected(campaign.id, 'adsets');
      for (const adset of adsets) {
        const ads = ctx.store.listConnected(adset.id, 'ads');
        const activeAds = ads.filter((ad) => computeAdEffectiveStatus(ctx, ad) === 'ACTIVE');
        if (activeAds.length === 0) continue;
        for (const ad of activeAds) {
          const allowance = getAdSpendAllowances(ctx, account, campaign, adset, date, sliceHours / 24, activeAds.length);
          if (allowance <= 0) continue;
          const delta = generateDelta(seed, ad, campaign, adset, account, date, allowance, currencyOffset);
          const existing = getLedgerRow(ctx, ad.id, date);
          putLedgerRow(ctx, existing ? addMetrics(existing, delta) : delta);

          account.fields.amount_spent = (asInteger(account.fields.amount_spent) ?? 0) + allowance;
          account.fields.balance = (asInteger(account.fields.balance) ?? 0) + allowance;
          ctx.store.putObject({ ...account, updated: ctx.clock.nowMs() });

          campaign.fields.amount_spent = (asInteger(campaign.fields.amount_spent) ?? 0) + allowance;
          ctx.store.putObject({ ...campaign, updated: ctx.clock.nowMs() });

          adset.fields.amount_spent = (asInteger(adset.fields.amount_spent) ?? 0) + allowance;
          ctx.store.putObject({ ...adset, updated: ctx.clock.nowMs() });
          totalSpent += allowance;
        }
      }
    }
    syncEffectiveStatusCascade(ctx, account, true);
  }
  return totalSpent;
}

export function advanceSimulation(ctx: SimContext, hours: number): { hoursAdvanced: number; spendAddedCents: number; nowIso: string } {
  const safeHours = Math.max(0, Math.min(hours, 24 * 365));
  const settings = getAdsSettings(ctx);
  let remaining = safeHours;
  let spentTotal = 0;

  while (remaining > 0) {
    const startMs = ctx.clock.nowMs();
    const utcDateEndMs = Date.UTC(
      new Date(startMs).getUTCFullYear(),
      new Date(startMs).getUTCMonth(),
      new Date(startMs).getUTCDate() + 1,
    );
    const hoursToMidnight = Math.max(0.01, (utcDateEndMs - startMs) / (3600 * 1000));
    const step = Math.min(remaining, Math.min(6, hoursToMidnight));
    spentTotal += simulateHourSlice(ctx, startMs, step, settings.seed);
    ctx.clock.advanceMs(Math.round(step * 3600 * 1000));
    remaining -= step;
  }

  ctx.store.putObject({
    id: LAST_ADVANCE_ID,
    type: 'SimAdsMeta',
    fields: { id: LAST_ADVANCE_ID, lastMs: ctx.clock.nowMs() },
    created: ctx.store.getObject(LAST_ADVANCE_ID)?.created ?? ctx.clock.nowMs(),
    updated: ctx.clock.nowMs(),
    deleted: false,
  });

  return { hoursAdvanced: safeHours, spendAddedCents: spentTotal, nowIso: ctx.clock.nowIso() };
}

export function ensureUpToCurrentClock(ctx: SimContext): void {
  const meta = ctx.store.getObject(LAST_ADVANCE_ID);
  const now = ctx.clock.nowMs();
  if (!meta) {
    ctx.store.putObject({
      id: LAST_ADVANCE_ID,
      type: 'SimAdsMeta',
      fields: { id: LAST_ADVANCE_ID, lastMs: now },
      created: now,
      updated: now,
      deleted: false,
    });
    return;
  }
  const lastMs = asInteger(meta.fields.lastMs) ?? now;
  if (lastMs > now) {
    ctx.store.putObject({ ...meta, fields: { ...meta.fields, lastMs: now }, updated: now });
    return;
  }
  const diffHours = (now - lastMs) / (3600 * 1000);
  if (diffHours >= 1) {
    const settings = getAdsSettings(ctx);
    let cursor = lastMs;
    while (cursor < now) {
      const step = Math.min(6, (now - cursor) / (3600 * 1000));
      simulateHourSlice(ctx, cursor, step, settings.seed);
      cursor += Math.round(step * 3600 * 1000);
    }
    ctx.store.putObject({ ...meta, fields: { ...meta.fields, lastMs: now }, updated: now });
  }
}

export function splitIntegerByWeights(total: number, weights: readonly number[]): number[] {
  if (weights.length === 0) return [];
  if (total === 0) return weights.map(() => 0);
  const sum = weights.reduce((acc, w) => acc + w, 0) || 1;
  const exact = weights.map((w) => (total * w) / sum);
  const floored = exact.map((e) => Math.floor(e));
  let remainder = total - floored.reduce((acc, f) => acc + f, 0);
  const order = exact
    .map((e, i) => ({ i, frac: e - (floored[i] ?? 0) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; k < remainder && k < order.length; k += 1) {
    const idx = order[k]?.i ?? 0;
    floored[idx] = (floored[idx] ?? 0) + 1;
  }
  return floored;
}

export const BREAKDOWN_VALUES: Record<string, readonly string[]> = {
  age: ['18-24', '25-34', '35-44', '45-54', '55-64', '65+'],
  gender: ['female', 'male', 'unknown'],
  country: ['US', 'GB', 'DE', 'TR'],
  region: ['California', 'New York', 'Texas', 'Bavaria'],
  publisher_platform: ['facebook', 'instagram', 'audience_network', 'messenger'],
  platform_position: ['feed', 'instagram_stories', 'instagram_reels', 'right_hand_column'],
  device_platform: ['mobile_app', 'mobile_web', 'desktop'],
  impression_device: ['iphone', 'android_smartphone', 'desktop'],
  pa_creator_ig_handle: ['@example_creator_a', '@example_creator_b'],
  hourly_stats_aggregated_by_advertiser_time_zone: ['00:00:00 - 00:59:59', '08:00:00 - 08:59:59', '12:00:00 - 12:59:59', '18:00:00 - 18:59:59'],
  hourly_stats_aggregated_by_audience_time_zone: ['00:00:00 - 00:59:59', '08:00:00 - 08:59:59', '12:00:00 - 12:59:59', '18:00:00 - 18:59:59'],
};

export function breakdownWeights(seedKey: string, count: number): number[] {
  const weights: number[] = [];
  for (let i = 0; i < count; i += 1) {
    weights.push(10 + (hashSeed(`${seedKey}:${i}`) % 90));
  }
  return weights;
}

export function getBudgetRemaining(ctx: SimContext, obj: GraphObject): string {
  const daily = asInteger(obj.fields.daily_budget) ?? 0;
  const lifetime = asInteger(obj.fields.lifetime_budget) ?? 0;
  if (daily > 0) {
    const today = formatDateUtc(ctx.clock.nowMs());
    const spent = obj.type === 'AdSet'
      ? getSumSpent(ctx, { adsetId: obj.id, date: today })
      : getSumSpent(ctx, { campaignId: obj.id, date: today });
    return String(Math.max(0, daily - spent));
  }
  if (lifetime > 0) {
    const spent = asInteger(obj.fields.amount_spent) ?? 0;
    return String(Math.max(0, lifetime - spent));
  }
  return '0';
}

export function syncAccountMetricsFromObject(ctx: SimContext, accountId: string): GraphObject | null {
  return getAdAccountById(ctx, accountId);
}
