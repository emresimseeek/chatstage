// Seed data for Marketing API: account defaults (minimal & full) plus one active campaign,
// one ad set, two creatives with raster banner images, two ads and 7 days of deterministic insights.
// Dispatches zero webhooks.
import { loadSceneAsset, putSeedScene, upgradeSeedSvgMedia } from '../../../seed/assets.ts';
import { isMinimalSeed } from '../../../seed/mode.ts';
import type { GraphObject, SimContext } from '../../core/types.ts';
import { seedAdsDefaults } from './control.ts';
import { createRng, formatDateUtc, formatIsoTime } from './helpers.ts';
import { putLedgerRow, type DailyMetrics } from './simulation.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

export const ADS_SEED_IDS = {
  campaignId: '100000000501',
  adsetId: '100000000511',
  creativeOneId: '100000000521',
  creativeTwoId: '100000000522',
  adOneId: '100000000531',
  adTwoId: '100000000532',
} as const;

function putNode(ctx: SimContext, id: string, type: string, fields: Record<string, unknown>, created: number): GraphObject {
  const obj: GraphObject = { id, type, fields: { ...fields, id }, created, updated: created, deleted: false };
  ctx.store.putObject(obj);
  return obj;
}

function makeDailyRow(
  seedKey: string,
  date: string,
  meta: {
    accountId: string;
    accountName: string;
    campaignId: string;
    campaignName: string;
    adsetId: string;
    adsetName: string;
    adId: string;
    adName: string;
  },
  currencyOffset: number,
): DailyMetrics {
  const rng = createRng(`${seedKey}:${meta.adId}:${date}`);
  const spendCents = (1800 + Math.floor(rng() * 1400));
  const cpmCents = 650 + Math.floor(rng() * 450);
  const spendUnits = spendCents / currencyOffset;
  const impressions = Math.max(100, Math.round((spendUnits / (cpmCents / 100)) * 1000));
  const reach = Math.max(80, Math.round(impressions / (1.15 + rng() * 0.3)));
  const clicks = Math.max(5, Math.round(impressions * (0.015 + rng() * 0.014)));
  const linkClicks = Math.max(3, Math.round(clicks * (0.62 + rng() * 0.2)));
  const purchases = Math.max(1, Math.floor(linkClicks * (0.04 + rng() * 0.04)));
  const aovCents = (32 + Math.floor(rng() * 28)) * currencyOffset;
  const videoViews = Math.round(impressions * (0.18 + rng() * 0.12));

  return {
    date,
    ...meta,
    spendCents,
    impressions,
    reach,
    clicks,
    linkClicks,
    purchases,
    purchaseValueCents: purchases * aovCents,
    leads: 0,
    conversations: 0,
    videoViews,
    currencyOffset,
  };
}

function seedSevenDayMetrics(
  ctx: SimContext,
  account: GraphObject,
  campaign: GraphObject,
  adset: GraphObject,
  ads: readonly GraphObject[],
  now: number,
): void {
  const accountId = account.id;
  const accountName = String(account.fields.name ?? accountId);
  const campaignName = String(campaign.fields.name ?? campaign.id);
  const adsetName = String(adset.fields.name ?? adset.id);
  const currencyOffset = 100;
  let totalSpent = 0;

  for (let dayOffset = 6; dayOffset >= 0; dayOffset -= 1) {
    const date = formatDateUtc(now - dayOffset * DAY_MS);
    for (const ad of ads) {
      const row = makeDailyRow(
        'seed_ads_v1',
        date,
        {
          accountId,
          accountName,
          campaignId: campaign.id,
          campaignName,
          adsetId: adset.id,
          adsetName,
          adId: ad.id,
          adName: String(ad.fields.name ?? ad.id),
        },
        currencyOffset,
      );
      putLedgerRow(ctx, row);
      totalSpent += row.spendCents;
    }
  }

  ctx.store.putObject({
    ...account,
    fields: {
      ...account.fields,
      amount_spent: totalSpent,
      balance: totalSpent,
    },
    updated: now,
  });
  ctx.store.putObject({
    ...campaign,
    fields: { ...campaign.fields, amount_spent: totalSpent },
    updated: now,
  });
  ctx.store.putObject({
    ...adset,
    fields: { ...adset.fields, amount_spent: totalSpent },
    updated: now,
  });
  ctx.store.putObject({
    id: 'sim_ads_last_advance',
    type: 'SimAdsMeta',
    fields: { id: 'sim_ads_last_advance', lastMs: now },
    created: now,
    updated: now,
    deleted: false,
  });
}

function seedCreativesAndAds(
  ctx: SimContext,
  account: GraphObject,
  campaign: GraphObject,
  adset: GraphObject,
  pageId: string,
  startMs: number,
  now: number,
): [GraphObject, GraphObject] {
  const bannerOne = putSeedScene(ctx, 'seed_ad_banner_autumn', account.id, 'banner_autumn');
  const bannerTwo = putSeedScene(ctx, 'seed_ad_banner_brew', account.id, 'banner_brew');

  const creativeOne = putNode(ctx, ADS_SEED_IDS.creativeOneId, 'AdCreative', {
    account_id: account.id,
    name: 'Autumn Tote Banner',
    title: 'Everyday Canvas Tote',
    body: 'Organic cotton totes and merino basics ready for the new season.',
    image_url: bannerOne,
    object_story_spec: {
      page_id: pageId,
      link_data: {
        message: 'Organic cotton totes and merino basics ready for the new season.',
        link: 'https://example.invalid/products/tote-bag',
        name: 'Everyday Canvas Tote',
      },
    },
  }, startMs);
  const creativeTwo = putNode(ctx, ADS_SEED_IDS.creativeTwoId, 'AdCreative', {
    account_id: account.id,
    name: 'Morning Brew Banner',
    title: 'Morning Pour-Over Ritual',
    body: 'Handmade ceramic mugs paired with freshly roasted small-batch beans.',
    image_url: bannerTwo,
    object_story_spec: {
      page_id: pageId,
      link_data: {
        message: 'Handmade ceramic mugs paired with freshly roasted small-batch beans.',
        link: 'https://example.invalid/products/pour-over-mug',
        name: 'Morning Pour-Over Ritual',
      },
    },
  }, startMs);
  ctx.store.connect(account.id, 'adcreatives', creativeOne.id);
  ctx.store.connect(account.id, 'adcreatives', creativeTwo.id);

  const adOne = putNode(ctx, ADS_SEED_IDS.adOneId, 'Ad', {
    account_id: account.id,
    campaign_id: campaign.id,
    adset_id: adset.id,
    name: 'Tote Bag — Everyday Carry',
    status: 'ACTIVE',
    configured_status: 'ACTIVE',
    effective_status: 'ACTIVE',
    review_state: 'ACTIVE',
    creative: { id: creativeOne.id },
    issues_info: [],
    created_time: formatIsoTime(startMs),
    updated_time: formatIsoTime(now),
  }, startMs);
  const adTwo = putNode(ctx, ADS_SEED_IDS.adTwoId, 'Ad', {
    account_id: account.id,
    campaign_id: campaign.id,
    adset_id: adset.id,
    name: 'Pour-Over Mug — Morning Ritual',
    status: 'ACTIVE',
    configured_status: 'ACTIVE',
    effective_status: 'ACTIVE',
    review_state: 'ACTIVE',
    creative: { id: creativeTwo.id },
    issues_info: [],
    created_time: formatIsoTime(startMs),
    updated_time: formatIsoTime(now),
  }, startMs);
  for (const ad of [adOne, adTwo]) {
    ctx.store.connect(account.id, 'ads', ad.id);
    ctx.store.connect(campaign.id, 'ads', ad.id);
    ctx.store.connect(adset.id, 'ads', ad.id);
  }
  return [adOne, adTwo];
}

export function upgradeAdsSeedMedia(ctx: SimContext): void {
  upgradeSeedSvgMedia(ctx, 'seed_ad_banner_autumn', loadSceneAsset('banner_autumn'));
  upgradeSeedSvgMedia(ctx, 'seed_ad_banner_brew', loadSceneAsset('banner_brew'));
}

export function seedAds(ctx: SimContext): void {
  seedAdsDefaults(ctx);
  if (isMinimalSeed(ctx)) return;

  const account = ctx.store.listObjects('AdAccount', 1)[0];
  if (!account) return;
  if (ctx.store.getObject(ADS_SEED_IDS.campaignId)) return;

  const now = ctx.clock.nowMs();
  const startMs = now - 7 * DAY_MS;
  const page = ctx.store.listObjects('Page', 1)[0];
  const pageId = page?.id ?? '100000000040';

  const campaign = putNode(ctx, ADS_SEED_IDS.campaignId, 'Campaign', {
    account_id: account.id,
    name: 'Autumn Everyday Essentials',
    objective: 'OUTCOME_SALES',
    status: 'ACTIVE',
    configured_status: 'ACTIVE',
    effective_status: 'ACTIVE',
    buying_type: 'AUCTION',
    daily_budget: 5000,
    special_ad_categories: [],
    start_time: formatIsoTime(startMs),
    created_time: formatIsoTime(startMs),
    updated_time: formatIsoTime(now),
  }, startMs);
  ctx.store.connect(account.id, 'campaigns', campaign.id);

  const adset = putNode(ctx, ADS_SEED_IDS.adsetId, 'AdSet', {
    account_id: account.id,
    campaign_id: campaign.id,
    name: 'City Commuters & Home Brew',
    status: 'ACTIVE',
    configured_status: 'ACTIVE',
    effective_status: 'ACTIVE',
    billing_event: 'IMPRESSIONS',
    optimization_goal: 'OFFSITE_CONVERSIONS',
    bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
    daily_budget: 5000,
    targeting: {
      geo_locations: { countries: ['TR', 'US', 'GB'] },
      age_min: 22,
      age_max: 55,
    },
    start_time: formatIsoTime(startMs),
    created_time: formatIsoTime(startMs),
    updated_time: formatIsoTime(now),
  }, startMs);
  ctx.store.connect(account.id, 'adsets', adset.id);
  ctx.store.connect(campaign.id, 'adsets', adset.id);

  const ads = seedCreativesAndAds(ctx, account, campaign, adset, pageId, startMs, now);
  seedSevenDayMetrics(ctx, account, campaign, adset, ads, now);
}
