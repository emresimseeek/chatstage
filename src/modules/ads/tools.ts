// Marketing API utility endpoints: targeting search, reach/delivery estimates,
// minimum budgets, ad previews, ad rules, ad library and async request sets.
// docs: ads-commerce/marketing-api/audiences/reference/targeting-search.md
// docs: ads-commerce/marketing-api/reference/ad-account/reachestimate.md
// docs: ads-commerce/marketing-api/reference/ad-account/delivery_estimate.md
// docs: ads-commerce/marketing-api/reference/ad-account/minimum_budgets.md
// docs: ads-commerce/marketing-api/generatepreview.md
// docs: ads-commerce/marketing-api/ad-rules.md
// docs: ads-commerce/marketing-api/asyncrequests.md
import { unknownObject, unsupportedRequest } from '../../core/errors.ts';
import type { GraphObject, OutgoingResponse, RequestContext } from '../../core/types.ts';
import { resolvePublicBaseUrl } from '../../core/url.ts';
import { AD_PREVIEW_FORMATS, adsError } from './constants.ts';
import {
  applyAdsHeadersAndThrottle,
  asInteger,
  asString,
  computeMinDailyBudget,
  formatIsoTime,
  getCurrencySpec,
  hashSeed,
  parseJsonParam,
  parseRecord,
  requireAdAccount,
} from './helpers.ts';

const SAMPLE_GEOS = [
  { key: 'US', name: 'United States', type: 'country', supports_city: true, supports_region: true },
  { key: 'GB', name: 'United Kingdom', type: 'country', supports_city: true, supports_region: true },
  { key: 'DE', name: 'Germany', type: 'country', supports_city: true, supports_region: true },
  { key: 'TR', name: 'Turkey', type: 'country', supports_city: true, supports_region: true },
  { key: 'FR', name: 'France', type: 'country', supports_city: true, supports_region: true },
  { key: '3847', name: 'California', type: 'region', country_code: 'US', country_name: 'United States', supports_city: true, supports_region: true },
  { key: '3843', name: 'Alabama', type: 'region', country_code: 'US', country_name: 'United States', supports_city: true, supports_region: true },
  { key: '2420379', name: 'San Francisco', type: 'city', country_code: 'US', region: 'California', supports_city: true, supports_region: true },
];

const SAMPLE_INTERESTS = [
  { id: '6003139266461', name: 'Online shopping', audience_size_lower_bound: 800000000, audience_size_upper_bound: 950000000, path: ['Interests', 'Shopping and fashion', 'Shopping'], topic: 'Shopping' },
  { id: '6003384248805', name: 'Technology', audience_size_lower_bound: 600000000, audience_size_upper_bound: 720000000, path: ['Interests', 'Technology'], topic: 'Technology' },
  { id: '6003020834693', name: 'Coffee', audience_size_lower_bound: 240000000, audience_size_upper_bound: 290000000, path: ['Interests', 'Food and drink', 'Coffee'], topic: 'Food and drink' },
  { id: '6003263110566', name: 'Fitness and wellness', audience_size_lower_bound: 450000000, audience_size_upper_bound: 540000000, path: ['Interests', 'Fitness and wellness'], topic: 'Fitness' },
  { id: '6003400123456', name: 'Home decor', audience_size_lower_bound: 190000000, audience_size_upper_bound: 230000000, path: ['Interests', 'Hobbies and activities', 'Home and garden'], topic: 'Home' },
];

const SUPPORTED_SEARCH_TYPES = new Set([
  'adinterest',
  'adinterestsuggestion',
  'adinterestvalid',
  'adgeolocation',
  'adcountry',
  'targetingoptionstatus',
  'adlocale',
  'adeducationschool',
  'adeducationmajor',
  'adworkemployer',
  'adworkposition',
  'adtargetingcategory',
  'adradiussuggestion',
]);

export function handleTargetingSearch(ctx: RequestContext): OutgoingResponse {
  const type = asString(ctx.req.query.get('type') ?? ctx.req.params.type);
  if (!type || !SUPPORTED_SEARCH_TYPES.has(type.toLowerCase())) {
    throw unsupportedRequest('GET', '/');
  }
  const q = (asString(ctx.req.query.get('q') ?? ctx.req.params.q) ?? '').toLowerCase();

  if (type === 'adgeolocation') {
    const locTypes = parseJsonParam(ctx.req.query.get('location_types') ?? ctx.req.params.location_types);
    const allowed = Array.isArray(locTypes) ? new Set(locTypes.map(String)) : null;
    const data = SAMPLE_GEOS.filter((g) => (!allowed || allowed.has(g.type)) && (!q || g.name.toLowerCase().includes(q) || g.key.toLowerCase().includes(q)));
    return { status: 200, body: { data } };
  }
  if (type === 'targetingoptionstatus') {
    const list = parseJsonParam(ctx.req.query.get('targeting_option_list') ?? ctx.req.params.targeting_option_list);
    const ids = Array.isArray(list) ? list.map(String) : [];
    return { status: 200, body: { data: ids.map((id) => ({ id, current_status: 'NORMAL' })) } };
  }
  if (type === 'adlocale') {
    return { status: 200, body: { data: [{ key: 6, name: 'English (US)' }, { key: 24, name: 'English (UK)' }, { key: 19, name: 'Turkish' }, { key: 5, name: 'German' }] } };
  }
  const data = SAMPLE_INTERESTS.filter((i) => !q || i.name.toLowerCase().includes(q));
  return { status: 200, body: { data } };
}

export function handleAccountTargetingSearch(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  requireAdAccount(ctx, pathParams.id ?? '');
  const q = (asString(ctx.req.query.get('q') ?? ctx.req.params.q) ?? '').toLowerCase();
  const data = SAMPLE_INTERESTS.filter((i) => !q || i.name.toLowerCase().includes(q));
  return { status: 200, body: { data } };
}

export function handleAccountTargetingBrowse(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  requireAdAccount(ctx, pathParams.id ?? '');
  return { status: 200, body: { data: SAMPLE_INTERESTS } };
}

export function handleAccountTargetingValidation(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  requireAdAccount(ctx, pathParams.id ?? '');
  const spec = parseJsonParam(ctx.req.query.get('targeting_list') ?? ctx.req.params.targeting_list);
  const items = Array.isArray(spec) ? spec : [];
  return { status: 200, body: { data: items.map((item) => ({ ...(typeof item === 'object' && item ? item : {}), valid: true })) } };
}

export function handleMinimumBudgets(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const account = requireAdAccount(ctx, pathParams.id ?? '');
  applyAdsHeadersAndThrottle(ctx, account.id, 'management');
  const spec = getCurrencySpec(account.fields.currency);
  const bidAmount = asInteger(ctx.req.query.get('bid_amount') ?? ctx.req.params.bid_amount);
  const base = computeMinDailyBudget(spec.code, bidAmount);
  return {
    status: 200,
    body: {
      data: [{
        currency: spec.code,
        min_daily_budget_imp: base,
        min_daily_budget_video_views: base,
        min_daily_budget_high_freq: base * 5,
        min_daily_budget_low_freq: base,
      }],
    },
  };
}

export function handleReachEstimate(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const account = requireAdAccount(ctx, pathParams.id ?? '');
  applyAdsHeadersAndThrottle(ctx, account.id, 'management');
  const spec = parseRecord(ctx.req.query.get('targeting_spec') ?? ctx.req.params.targeting_spec);
  if (!spec) {
    throw adsError({
      code: 100,
      message: '(#100) The parameter targeting_spec is required.',
      userTitle: 'Missing targeting_spec',
      userMessage: 'Provide a valid JSON targeting_spec.',
      blame: [['targeting_spec']],
    });
  }
  const h = hashSeed(`${account.id}:${JSON.stringify(spec)}`);
  const lower = 150000 + (h % 4500000);
  const upper = Math.round(lower * 1.18);
  return {
    status: 200,
    body: {
      data: {
        users_lower_bound: lower,
        users_upper_bound: upper,
        estimate_ready: true,
      },
    },
  };
}

export function handleDeliveryEstimate(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const node = ctx.store.getObject(pathParams.id ?? '');
  if (!node || (node.type !== 'AdAccount' && node.type !== 'AdSet')) {
    throw unsupportedRequest(ctx.req.method, `${pathParams.id ?? ''}/delivery_estimate`);
  }
  const h = hashSeed(`${node.id}:${String(ctx.req.query.get('optimization_goal') ?? 'LINK_CLICKS')}`);
  const lower = 80000 + (h % 2500000);
  return {
    status: 200,
    body: {
      data: [{
        estimate_mau_lower_bound: lower,
        estimate_mau_upper_bound: Math.round(lower * 1.2),
        estimate_ready: true,
        targeting_optimization_types: [{ key: 1, value: 1 }],
      }],
    },
  };
}

function buildPreviewHtml(label: string, adFormat: string, baseUrl: string): string {
  const safeLabel = label.replace(/[<>&"]/g, '');
  const src = `${baseUrl}/_sim/ads/preview?format=${encodeURIComponent(adFormat)}&label=${encodeURIComponent(safeLabel)}`;
  return `<iframe src="${src}" width="320" height="420" scrolling="yes" style="border: none;"></iframe>`;
}

export function handlePreviews(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const node = ctx.store.getObject(pathParams.id ?? '');
  if (!node || (node.type !== 'Ad' && node.type !== 'AdCreative')) {
    throw unknownObject(pathParams.id ?? '');
  }
  const adFormat = asString(ctx.req.query.get('ad_format') ?? ctx.req.params.ad_format);
  if (!adFormat || !AD_PREVIEW_FORMATS.has(adFormat)) {
    throw adsError({
      code: 2606,
      message: `(#2606) Unable to display a preview for ad_format '${adFormat ?? ''}'.`,
      userTitle: 'Unsupported ad format',
      userMessage: 'Provide a valid ad_format value for preview generation.',
      blame: [['ad_format']],
    });
  }
  return {
    status: 200,
    body: {
      data: [{
        body: buildPreviewHtml(asString(node.fields.name) ?? node.id, adFormat, resolvePublicBaseUrl(ctx, { req: ctx.req })),
      }],
    },
  };
}

export function handleGeneratePreviews(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  if (pathParams.id) requireAdAccount(ctx, pathParams.id);
  const adFormat = asString(ctx.req.query.get('ad_format') ?? ctx.req.params.ad_format);
  if (!adFormat || !AD_PREVIEW_FORMATS.has(adFormat)) {
    throw adsError({
      code: 2606,
      message: `(#2606) Unable to display a preview for ad_format '${adFormat ?? ''}'.`,
      userTitle: 'Unsupported ad format',
      userMessage: 'Provide a valid ad_format value for preview generation.',
      blame: [['ad_format']],
    });
  }
  const creative = parseRecord(ctx.req.query.get('creative') ?? ctx.req.params.creative);
  if (!creative) {
    throw adsError({ code: 100, message: '(#100) The parameter creative is required.', userTitle: 'Missing creative', userMessage: 'Pass a creative JSON spec.', blame: [['creative']] });
  }
  return {
    status: 200,
    body: {
      data: [{
        body: buildPreviewHtml('Generated Preview', adFormat, resolvePublicBaseUrl(ctx, { req: ctx.req })),
      }],
    },
  };
}

export function handleAdRulesLibrary(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const account = requireAdAccount(ctx, pathParams.id ?? '');
  if (ctx.req.method === 'GET') {
    const data = ctx.store.listConnected(account.id, 'adrules_library').map((r) => ({
      id: r.id,
      name: r.fields.name,
      status: r.fields.status,
      evaluation_spec: r.fields.evaluation_spec,
      execution_spec: r.fields.execution_spec,
      schedule_spec: r.fields.schedule_spec,
      created_time: formatIsoTime(r.created),
    }));
    return { status: 200, body: { data } };
  }
  const name = asString(ctx.req.params.name);
  const evalSpec = parseRecord(ctx.req.params.evaluation_spec);
  const execSpec = parseRecord(ctx.req.params.execution_spec);
  if (!name || !evalSpec || !execSpec) {
    throw adsError({
      code: 100,
      message: '(#100) name, evaluation_spec, and execution_spec are required for ad rules.',
      userTitle: 'Missing ad rule fields',
      userMessage: 'Provide name, evaluation_spec, and execution_spec.',
      blame: [['name'], ['evaluation_spec'], ['execution_spec']],
    });
  }
  const id = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const rule: GraphObject = {
    id,
    type: 'AdRule',
    fields: {
      id,
      account_id: account.id.replace(/^act_/, ''),
      name,
      status: asString(ctx.req.params.status) ?? 'ENABLED',
      evaluation_spec: evalSpec,
      execution_spec: execSpec,
      schedule_spec: parseRecord(ctx.req.params.schedule_spec) ?? { schedule_type: 'SEMI_HOURLY' },
      _history: [],
    },
    created: now,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(rule);
  ctx.store.connect(account.id, 'adrules_library', id);
  return { status: 200, body: { id } };
}

export function handleAdRuleAction(ctx: RequestContext, pathParams: Record<string, string>, action: 'execute' | 'preview' | 'history'): OutgoingResponse {
  const rule = ctx.store.getObject(pathParams.id ?? '');
  if (!rule || rule.type !== 'AdRule') throw unknownObject(pathParams.id ?? '');
  if (action === 'history') {
    return { status: 200, body: { data: Array.isArray(rule.fields._history) ? rule.fields._history : [] } };
  }
  if (action === 'preview') {
    return { status: 200, body: { id: rule.id, matched_objects: [] } };
  }
  const history = Array.isArray(rule.fields._history) ? [...rule.fields._history] : [];
  history.unshift({
    rule_id: rule.id,
    timestamp: formatIsoTime(ctx.clock.nowMs()),
    is_manual: true,
    results: [],
  });
  rule.fields._history = history.slice(0, 50);
  ctx.store.putObject({ ...rule, updated: ctx.clock.nowMs() });
  return { status: 200, body: { success: true } };
}

export function handleAdsArchive(ctx: RequestContext): OutgoingResponse {
  const terms = asString(ctx.req.query.get('search_terms') ?? ctx.req.params.search_terms);
  const countries = parseJsonParam(ctx.req.query.get('ad_reached_countries') ?? ctx.req.params.ad_reached_countries);
  if (!Array.isArray(countries) || countries.length === 0) {
    throw adsError({
      code: 100,
      message: '(#100) The parameter ad_reached_countries is required.',
      userTitle: 'Missing countries',
      userMessage: 'Specify ad_reached_countries as a JSON array of country codes.',
      blame: [['ad_reached_countries']],
    });
  }
  const ads = ctx.store.listObjects('Ad', 20).map((ad) => ({
    id: ad.id,
    page_name: 'Example Retail Page',
    ad_creative_bodies: [`Sample archived ad copy for ${asString(ad.fields.name) ?? ad.id}${terms ? ` (${terms})` : ''}`],
    ad_delivery_start_time: formatIsoTime(ad.created),
    publisher_platforms: ['facebook', 'instagram'],
    impressions: { lower_bound: '1000', upper_bound: '4999' },
    spend: { lower_bound: '50', upper_bound: '199' },
    currency: 'USD',
  }));
  return { status: 200, body: { data: ads } };
}

export function handleAsyncAdRequestSets(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const account = requireAdAccount(ctx, pathParams.id ?? '');
  if (ctx.req.method === 'GET') {
    const sets = ctx.store.listConnected(account.id, 'asyncadrequestsets').map((s) => ({
      id: s.id,
      owner_id: s.fields.owner_id,
      name: s.fields.name,
      is_completed: s.fields.is_completed,
      total_count: s.fields.total_count,
      success_count: s.fields.success_count,
      error_count: s.fields.error_count,
    }));
    return { status: 200, body: { data: sets } };
  }
  const name = asString(ctx.req.params.name) ?? 'Async Ad Request Set';
  const specs = parseJsonParam(ctx.req.params.ad_specs);
  const specList = Array.isArray(specs) ? specs : [];
  const setId = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const reqSet: GraphObject = {
    id: setId,
    type: 'AdAsyncRequestSet',
    fields: {
      id: setId,
      owner_id: account.id.replace(/^act_/, ''),
      name,
      is_completed: true,
      total_count: specList.length,
      initial_count: 0,
      in_progress_count: 0,
      success_count: specList.length,
      error_count: 0,
      canceled_count: 0,
      notification_mode: asString(ctx.req.params.notification_mode) ?? 'OFF',
    },
    created: now,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(reqSet);
  ctx.store.connect(account.id, 'asyncadrequestsets', setId);

  for (const item of specList) {
    const rid = ctx.ids.nextId();
    const rec: GraphObject = {
      id: rid,
      type: 'AdAsyncRequest',
      fields: {
        id: rid,
        scope_object_id: account.id.replace(/^act_/, ''),
        status: 'SUCCESS',
        input: item,
        result: [{ id: ctx.ids.nextId() }],
        async_request_set: { id: setId },
      },
      created: now,
      updated: now,
      deleted: false,
    };
    ctx.store.putObject(rec);
    ctx.store.connect(setId, 'requests', rid);
  }
  return { status: 200, body: { id: setId } };
}

export function handleAsyncRequestsList(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const parent = ctx.store.getObject(pathParams.id ?? '');
  if (!parent) throw unknownObject(pathParams.id ?? '');
  const data = ctx.store.listConnected(parent.id, 'requests').map((r) => ({
    id: r.id,
    scope_object_id: r.fields.scope_object_id,
    status: r.fields.status,
    result: r.fields.result,
    input: r.fields.input,
  }));
  return { status: 200, body: { data } };
}

export async function handleAsyncBatchRequests(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const account = requireAdAccount(ctx, pathParams.id ?? '');
  const batchRaw = parseJsonParam(ctx.req.params.adbatch);
  const items = Array.isArray(batchRaw) ? batchRaw : [];
  const results: Array<{ code: number; body: string }> = [];
  if (ctx.dispatchGraph) {
    for (const raw of items.slice(0, ctx.config.maxBatchSize)) {
      const rec = raw as Record<string, unknown>;
      const rel = asString(rec.relative_url) ?? '';
      const method = (asString(rec.method) ?? 'GET').toUpperCase();
      const [pathPart = '/', qs = ''] = rel.split('?');
      const subRes = await ctx.dispatchGraph({
        ...ctx.req,
        method,
        rawMethod: method,
        path: `/${ctx.req.version}/${pathPart.replace(/^\/+/, '')}`,
        segments: pathPart.split('/').filter(Boolean),
        query: new URLSearchParams(qs),
        params: typeof rec.body === 'string' ? Object.fromEntries(new URLSearchParams(rec.body)) : {},
        isBatchItem: true,
      });
      results.push({ code: subRes.status, body: JSON.stringify(subRes.body) });
    }
  }
  const jobId = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  ctx.store.putObject({
    id: jobId,
    type: 'AdAsyncRequestSet',
    fields: {
      id: jobId,
      owner_id: account.id.replace(/^act_/, ''),
      name: asString(ctx.req.params.name) ?? 'Async Batch Request',
      is_completed: true,
      total_count: results.length,
      success_count: results.filter((r) => r.code >= 200 && r.code < 300).length,
      error_count: results.filter((r) => r.code >= 400).length,
      results,
    },
    created: now,
    updated: now,
    deleted: false,
  });
  ctx.store.connect(account.id, 'async_requests', jobId);
  return { status: 200, body: { id: jobId } };
}
