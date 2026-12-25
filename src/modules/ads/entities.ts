// CRUD and validate_only handlers for Campaigns, AdSets, Ads and AdCreatives.
// docs: ads-commerce/marketing-api/reference/ad-account.md
// docs: ads-commerce/marketing-api/reference/ad-campaign-group.md
import { unknownObject } from '../../core/errors.ts';
import { parseFields } from '../../core/fields.ts';
import { paginate, parsePagingParams } from '../../core/paging.ts';
import type { GraphObject, OutgoingResponse, RequestContext } from '../../core/types.ts';
import { toAbsoluteUrl } from '../../core/url.ts';
import { validateEndpointParams } from '../../core/validate.ts';
import { adsError } from './constants.ts';
import {
  applyAdsHeadersAndThrottle,
  asString,
  emitAdAccountWebhook,
  emitAdsChanged,
  formatIsoTime,
  getAdsSettings,
  isValidateOnly,
  requireAdAccount,
  stripActPrefix,
} from './helpers.ts';
import {
  computeAdEffectiveStatus,
  computeAdSetEffectiveStatus,
  computeCampaignEffectiveStatus,
} from './status.ts';
import { validateAdSetParams } from './validate-adset.ts';
import {
  validateAdParams,
  validateCampaignParams,
  validateCreativeParams,
} from './validate.ts';

function pickResponseFields(ctx: RequestContext, obj: GraphObject, rawFields: string | null): Record<string, unknown> {
  const selections = parseFields(rawFields);
  // Default response for Marketing API ad objects is `id` only.
  if (selections.length === 0) {
    return { id: obj.id };
  }
  const out: Record<string, unknown> = { id: obj.id };
  for (const sel of selections) {
    if (Object.hasOwn(obj.fields, sel.name)) {
      const val = obj.fields[sel.name];
      if (sel.name === 'thumbnail_url' && typeof val === 'string' && val.length > 0) {
        out[sel.name] = toAbsoluteUrl(ctx, val, { req: ctx.req });
      } else {
        out[sel.name] = val;
      }
    } else if (sel.name === 'created_time') {
      out[sel.name] = formatIsoTime(obj.created);
    } else if (sel.name === 'updated_time') {
      out[sel.name] = formatIsoTime(obj.updated);
    }
  }
  return out;
}

export function handleAccountCampaigns(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  if (ctx.req.method === 'POST') {
    validateEndpointParams(ctx.spec, 'AdAccount', 'campaigns', 'POST', ctx.req.params);
  }
  const account = requireAdAccount(ctx, pathParams.id ?? '');
  applyAdsHeadersAndThrottle(ctx, account.id, 'management');

  if (ctx.req.method === 'GET') {
    const rawFields = ctx.req.query.get('fields') ?? asString(ctx.req.params.fields) ?? null;
    const list = ctx.store.listConnected(account.id, 'campaigns').map((c) => pickResponseFields(ctx, c, rawFields));
    const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
    return { status: 200, body: paginate(list, parsePagingParams(ctx.req.query, ctx.req.params), baseUrl, ctx.req.query) };
  }

  const validated = validateCampaignParams(ctx, account, ctx.req.params);
  if (isValidateOnly(ctx.req.params)) {
    return { status: 200, body: { success: true } };
  }

  const id = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const status = asString(validated.status) ?? 'PAUSED';
  const obj: GraphObject = {
    id,
    type: 'Campaign',
    fields: {
      ...validated,
      id,
      account_id: stripActPrefix(account.id),
      buying_type: asString(validated.buying_type) ?? 'AUCTION',
      status,
      configured_status: status,
      amount_spent: 0,
    },
    created: now,
    updated: now,
    deleted: false,
  };
  obj.fields.effective_status = computeCampaignEffectiveStatus(ctx, obj);
  ctx.store.putObject(obj);
  ctx.store.connect(account.id, 'campaigns', id);
  emitAdsChanged(ctx, 'Campaign', id);
  emitAdAccountWebhook(ctx, account.id, 'in_process_ad_objects', { id, level: 'CAMPAIGN', status_name: status });
  return { status: 200, body: { id } };
}

export function handleAccountAdSets(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const account = requireAdAccount(ctx, pathParams.id ?? '');
  applyAdsHeadersAndThrottle(ctx, account.id, 'management');

  if (ctx.req.method === 'GET') {
    const rawFields = ctx.req.query.get('fields') ?? asString(ctx.req.params.fields) ?? null;
    const list = ctx.store.listConnected(account.id, 'adsets').map((c) => pickResponseFields(ctx, c, rawFields));
    const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
    return { status: 200, body: paginate(list, parsePagingParams(ctx.req.query, ctx.req.params), baseUrl, ctx.req.query) };
  }

  const campaignId = asString(ctx.req.params.campaign_id);
  if (!campaignId) {
    throw adsError({
      code: 100,
      message: '(#100) The parameter campaign_id is required.',
      userTitle: 'Missing campaign',
      userMessage: 'Provide campaign_id when creating an ad set.',
      blame: [['campaign_id']],
    });
  }
  const campaign = ctx.store.getObject(campaignId);
  if (!campaign || campaign.type !== 'Campaign') throw unknownObject(campaignId);

  const validated = validateAdSetParams(ctx, account, campaign, ctx.req.params);
  if (isValidateOnly(ctx.req.params)) {
    return { status: 200, body: { success: true } };
  }

  const id = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const status = asString(validated.status) ?? 'PAUSED';
  const obj: GraphObject = {
    id,
    type: 'AdSet',
    fields: {
      ...validated,
      id,
      account_id: stripActPrefix(account.id),
      campaign_id: campaign.id,
      status,
      configured_status: status,
      amount_spent: 0,
    },
    created: now,
    updated: now,
    deleted: false,
  };
  obj.fields.effective_status = computeAdSetEffectiveStatus(ctx, obj);
  ctx.store.putObject(obj);
  ctx.store.connect(account.id, 'adsets', id);
  ctx.store.connect(campaign.id, 'adsets', id);
  emitAdsChanged(ctx, 'AdSet', id);
  emitAdAccountWebhook(ctx, account.id, 'in_process_ad_objects', { id, level: 'AD_SET', status_name: status });
  return { status: 200, body: { id } };
}

export function handleAccountAds(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const account = requireAdAccount(ctx, pathParams.id ?? '');
  applyAdsHeadersAndThrottle(ctx, account.id, 'management');

  if (ctx.req.method === 'GET') {
    const rawFields = ctx.req.query.get('fields') ?? asString(ctx.req.params.fields) ?? null;
    const list = ctx.store.listConnected(account.id, 'ads').map((c) => pickResponseFields(ctx, c, rawFields));
    const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
    return { status: 200, body: paginate(list, parsePagingParams(ctx.req.query, ctx.req.params), baseUrl, ctx.req.query) };
  }

  const adsetId = asString(ctx.req.params.adset_id);
  if (!adsetId) {
    throw adsError({
      code: 100,
      message: '(#100) The parameter adset_id is required.',
      userTitle: 'Missing ad set',
      userMessage: 'Provide adset_id when creating an ad.',
      blame: [['adset_id']],
    });
  }
  const adset = ctx.store.getObject(adsetId);
  if (!adset || adset.type !== 'AdSet') throw unknownObject(adsetId);

  const validated = validateAdParams(ctx, account, adset, ctx.req.params);
  if (isValidateOnly(ctx.req.params)) {
    return { status: 200, body: { success: true } };
  }

  const settings = getAdsSettings(ctx);
  const id = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const status = asString(validated.status) ?? 'PAUSED';
  const reviewState = settings.autoApproveAds || settings.defaultReviewState === 'ACTIVE' ? 'APPROVED' : 'PENDING_REVIEW';
  const obj: GraphObject = {
    id,
    type: 'Ad',
    fields: {
      ...validated,
      id,
      account_id: stripActPrefix(account.id),
      campaign_id: adset.fields.campaign_id,
      adset_id: adset.id,
      status,
      configured_status: status,
      review_state: reviewState,
      issues_info: [],
    },
    created: now,
    updated: now,
    deleted: false,
  };
  obj.fields.effective_status = computeAdEffectiveStatus(ctx, obj);
  ctx.store.putObject(obj);
  ctx.store.connect(account.id, 'ads', id);
  ctx.store.connect(adset.id, 'ads', id);
  if (typeof adset.fields.campaign_id === 'string') ctx.store.connect(adset.fields.campaign_id, 'ads', id);
  emitAdsChanged(ctx, 'Ad', id);
  emitAdAccountWebhook(ctx, account.id, 'in_process_ad_objects', { id, level: 'AD', status_name: obj.fields.effective_status });
  return { status: 200, body: { id } };
}

export function handleAccountCreatives(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const account = requireAdAccount(ctx, pathParams.id ?? '');
  applyAdsHeadersAndThrottle(ctx, account.id, 'management');

  if (ctx.req.method === 'GET') {
    const rawFields = ctx.req.query.get('fields') ?? asString(ctx.req.params.fields) ?? null;
    const list = ctx.store.listConnected(account.id, 'adcreatives').map((c) => pickResponseFields(ctx, c, rawFields));
    const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
    return { status: 200, body: paginate(list, parsePagingParams(ctx.req.query, ctx.req.params), baseUrl, ctx.req.query) };
  }

  const validated = validateCreativeParams(ctx, account, ctx.req.params);
  if (isValidateOnly(ctx.req.params)) {
    return { status: 200, body: { success: true } };
  }

  const id = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const obj: GraphObject = {
    id,
    type: 'AdCreative',
    fields: {
      ...validated,
      id,
      account_id: stripActPrefix(account.id),
      status: 'ACTIVE',
      thumbnail_url: `/_sim/media/${id}`,
    },
    created: now,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(obj);
  ctx.store.connect(account.id, 'adcreatives', id);
  emitAdsChanged(ctx, 'AdCreative', id);
  return { status: 200, body: { id } };
}
