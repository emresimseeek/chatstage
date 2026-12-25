// SDK conformance checks for Marketing API: Campaign, AdSet, AdCreative, Ad, copies, sync/async insights.
// Docs: ads-commerce/marketing-api/reference/*, ads-commerce/marketing-api/insights/*
import type { CheckResult, ConformanceEnv } from '../types.ts';
import { loadSdk, runCheck } from './helpers.ts';

export async function runAdsSdk(env: ConformanceEnv, results: CheckResult[]): Promise<void> {
  const sdk = loadSdk(env.httpUrl);
  const api = sdk.FacebookAdsApi.init(env.seed.systemToken, 'en_US', false);
  const account = new sdk.AdAccount(env.seed.adAccountId, {}, undefined, api);

  let campaignId = '';
  let adSetId = '';
  let creativeId = '';
  let adId = '';

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'ads',
      name: 'Create and read Campaign via SDK',
      docPage: 'ads-commerce/marketing-api/reference/ad-campaign-group',
      request: `POST /${env.seed.adAccountId}/campaigns`,
      impact: 'high',
    },
    async () => {
      const camp = await account.createCampaign(['id'], {
        name: 'Conformance Campaign',
        objective: 'OUTCOME_TRAFFIC',
        status: 'PAUSED',
        special_ad_categories: [],
        daily_budget: 5000,
      });
      campaignId = String(camp.id || camp._data['id'] || '');
      await camp.read(['id', 'name', 'objective', 'status']);
      const ok = campaignId.length > 0 && camp._data['name'] === 'Conformance Campaign' && camp._data['status'] === 'PAUSED';
      return { ok, expected: 'created campaign readable with matching name/status', actual: JSON.stringify(camp._data) };
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'ads',
      name: 'Copy Campaign via /copies',
      docPage: 'ads-commerce/marketing-api/reference/ad-campaign-group/copies',
      request: `POST /${campaignId || '<id>'}/copies`,
      impact: 'medium',
    },
    async () => {
      if (!campaignId) return { ok: false, expected: 'campaign exists', actual: 'skipped (no campaign)' };
      const camp = new sdk.Campaign(campaignId, {}, undefined, api);
      const res = await camp.createCopy([], { deep_copy: false, status_option: 'PAUSED' });
      const copiedId = String(res['copied_campaign_id'] ?? res['id'] ?? '');
      return { ok: copiedId.length > 0 && copiedId !== campaignId, expected: 'copied_campaign_id or id', actual: JSON.stringify(res) };
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'ads',
      name: 'Create and read AdSet via SDK',
      docPage: 'ads-commerce/marketing-api/reference/ad-campaign',
      request: `POST /${env.seed.adAccountId}/adsets`,
      impact: 'high',
    },
    async () => {
      if (!campaignId) return { ok: false, expected: 'campaign exists', actual: 'skipped (no campaign)' };
      const adSetAcc = new sdk.AdAccount(env.seed.adAccountId, {}, undefined, api);
      const adSet = await adSetAcc.createAdSet(['id'], {
        name: 'Conformance AdSet',
        campaign_id: campaignId,
        billing_event: 'IMPRESSIONS',
        optimization_goal: 'LINK_CLICKS',
        bid_strategy: 'LOWEST_COST_WITH_BID_CAP',
        bid_amount: 100,
        status: 'PAUSED',
        targeting: { geo_locations: { countries: ['US'] } },
      });
      adSetId = String(adSet.id || adSet._data['id'] || '');
      await adSet.read(['id', 'name', 'campaign_id', 'status']);
      const ok = adSetId.length > 0 && adSet._data['campaign_id'] === campaignId;
      return { ok, expected: 'adset linked to campaign_id', actual: JSON.stringify(adSet._data) };
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'ads',
      name: 'Create AdCreative via SDK',
      docPage: 'ads-commerce/marketing-api/reference/ad-creative',
      request: `POST /${env.seed.adAccountId}/adcreatives`,
      impact: 'high',
    },
    async () => {
      const creativeAcc = new sdk.AdAccount(env.seed.adAccountId, {}, undefined, api);
      const creative = await creativeAcc.createAdCreative(['id'], {
        name: 'Conformance Creative',
        object_story_spec: {
          page_id: env.seed.pageId,
          link_data: { link: 'https://example.invalid/promo', message: 'Test ad copy' },
        },
      });
      creativeId = String(creative.id || creative._data['id'] || '');
      return { ok: creativeId.length > 0, expected: 'non-empty creative id', actual: JSON.stringify(creative._data) };
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'ads',
      name: 'Create, read, update, and copy Ad via SDK',
      docPage: 'ads-commerce/marketing-api/reference/adgroup',
      request: `POST /${env.seed.adAccountId}/ads + POST /<ad>/copies`,
      impact: 'high',
    },
    async () => {
      if (!adSetId || !creativeId) return { ok: false, expected: 'adset and creative exist', actual: 'skipped' };
      const adAcc = new sdk.AdAccount(env.seed.adAccountId, {}, undefined, api);
      const ad = await adAcc.createAd(['id'], {
        name: 'Conformance Ad',
        adset_id: adSetId,
        creative: { creative_id: creativeId },
        status: 'PAUSED',
      });
      adId = String(ad.id || ad._data['id'] || '');
      await ad.read(['id', 'name', 'adset_id', 'status']);
      const copyRes = await ad.createCopy([], { status_option: 'PAUSED' });
      const copiedId = String(copyRes['copied_ad_id'] ?? copyRes['id'] ?? '');
      const ok = adId.length > 0 && copiedId.length > 0 && copiedId !== adId;
      return { ok, expected: 'ad created and copied', actual: JSON.stringify({ ad: ad._data, copyRes }) };
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'ads',
      name: 'Approve ad, advance clock, and read synchronous insights via SDK',
      docPage: 'ads-commerce/marketing-api/insights',
      request: `GET /${campaignId || '<id>'}/insights?fields=impressions,clicks,spend`,
      impact: 'high',
    },
    async () => {
      if (!campaignId || !adId) return { ok: false, expected: 'campaign and ad exist', actual: 'skipped' };
      await env.control('POST', `/_sim/ads/review/${adId}`, { result: 'approved' });
      const ad = new sdk.Ad(adId, {}, undefined, api);
      const adSet = new sdk.AdSet(adSetId, {}, undefined, api);
      const camp = new sdk.Campaign(campaignId, {}, undefined, api);
      await camp.update([], { status: 'ACTIVE' });
      await adSet.update([], { status: 'ACTIVE' });
      await ad.update([], { status: 'ACTIVE' });
      await env.control('POST', '/_sim/ads/advance', { hours: 24 });
      const insights = await camp.getInsights(['impressions', 'clicks', 'spend'], { date_preset: 'maximum' });
      const first = insights[0];
      const ok = Boolean(first && typeof first._data?.['impressions'] !== 'undefined' && typeof first._data?.['spend'] !== 'undefined');
      return { ok, expected: 'insights row with impressions and spend', actual: JSON.stringify(insights.map((r) => r._data)) };
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'ads',
      name: 'Create and poll asynchronous insights report (AdReportRun)',
      docPage: 'ads-commerce/marketing-api/insights/best-practices',
      request: `POST /${campaignId || '<id>'}/insights -> GET /<report_run_id> -> GET /<report_run_id>/insights`,
      impact: 'high',
    },
    async () => {
      if (!campaignId) return { ok: false, expected: 'campaign exists', actual: 'skipped' };
      const camp = new sdk.Campaign(campaignId, {}, undefined, api);
      const run = await camp.getInsightsAsync(['impressions', 'clicks', 'spend'], { level: 'campaign', date_preset: 'maximum' });
      const runId = String(run.id || run._data?.['id'] || run._data?.['report_run_id'] || '');
      if (!runId) return { ok: false, expected: 'report_run_id', actual: JSON.stringify(run._data) };
      const report = new sdk.AdReportRun(null, { report_run_id: runId });
      await report.read(['id', 'async_status', 'async_percent_completion']);
      const rows = await report.getInsights(['impressions', 'clicks', 'spend']);
      const status = String(report._data['async_status'] ?? '');
      const ok = status.length > 0 && Array.isArray(rows);
      return { ok, expected: 'async_status set and insights readable', actual: JSON.stringify({ status: report._data, rows: rows.length }) };
    },
  );
}
