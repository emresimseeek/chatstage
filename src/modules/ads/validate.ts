// Validation rules for AdAccount, Campaign, AdCreative and Ad mutations.
// docs: ads-commerce/marketing-api/error-reference.md
// docs: ads-commerce/marketing-api/audiences/special-ad-category.md
// docs: ads-commerce/marketing-api/currencies.md
import type { GraphObject, Params, RequestContext } from '../../core/types.ts';
import {
  BID_STRATEGIES,
  CURRENCIES,
  SPECIAL_AD_CATEGORIES,
  VALID_OBJECTIVES,
  adsError,
} from './constants.ts';
import {
  asInteger,
  asString,
  assertAccountWritable,
  computeMinDailyBudget,
  parseRecord,
  parseStringList,
  parseTimeMs,
} from './helpers.ts';

export function checkRateBucket(
  ctx: RequestContext,
  obj: GraphObject,
  key: string,
  maxChanges: number,
  windowMs: number,
  code: number,
  subcode: number,
  message: string,
): void {
  const now = ctx.clock.nowMs();
  const raw = Array.isArray(obj.fields[key]) ? obj.fields[key] : [];
  const recent = raw.map((v) => Number(v)).filter((ts) => Number.isFinite(ts) && ts > now - windowMs && ts <= now);
  if (recent.length >= maxChanges) {
    throw adsError({ status: 429, code, subcode, message, userTitle: 'Limit reached', userMessage: message, isTransient: true });
  }
  recent.push(now);
  obj.fields[key] = recent;
}

export function validateAdAccountUpdate(ctx: RequestContext, account: GraphObject, params: Params): Params {
  assertAccountWritable(ctx, account);
  if (params.currency !== undefined) {
    const code = asString(params.currency)?.toUpperCase();
    if (!code || !CURRENCIES[code]) {
      throw adsError({
        code: 2607,
        message: '(#2607) The given currency is invalid for use with ads.',
        userTitle: 'Invalid currency',
        userMessage: `Currency '${String(params.currency)}' is not supported for ad accounts.`,
        blame: [['currency']],
      });
    }
    if (ctx.store.listConnected(account.id, 'campaigns').length > 0 && code !== account.fields.currency) {
      throw adsError({
        code: 2615,
        message: '(#2615) Invalid call to update this adaccount.',
        userTitle: 'Cannot change currency',
        userMessage: 'Currency cannot be changed after campaigns exist on the ad account.',
        blame: [['currency']],
      });
    }
  }
  if (params.spend_cap !== undefined) {
    const cap = asInteger(params.spend_cap);
    if (cap === undefined || cap < 0) {
      throw adsError({
        code: 100,
        message: '(#100) spend_cap must be a non-negative integer in account currency minor units.',
        userTitle: 'Invalid spend cap',
        userMessage: 'Enter a valid non-negative spend cap.',
        blame: [['spend_cap']],
      });
    }
    checkRateBucket(
      ctx, account, '_spend_cap_changes', 10, 24 * 60 * 60 * 1000, 17, 1885172,
      'You can only change your account spending limit 10 times per day. Please wait to make more changes.',
    );
  }
  return params;
}

function validateSpecialAdCategories(params: Params, existing?: GraphObject): string[] {
  const hasParam = Object.hasOwn(params, 'special_ad_categories');
  if (!existing && !hasParam) {
    throw adsError({
      code: 100,
      message: '(#100) The parameter special_ad_categories is required.',
      userTitle: 'Missing special ad categories',
      userMessage: 'Specify special_ad_categories on campaign creation (use ["NONE"] or [] if not applicable).',
      blame: [['special_ad_categories']],
    });
  }
  const categories = hasParam
    ? parseStringList(params.special_ad_categories).map((c) => c.toUpperCase())
    : parseStringList(existing?.fields.special_ad_categories).map((c) => c.toUpperCase());

  for (const cat of categories) {
    if (!SPECIAL_AD_CATEGORIES.has(cat)) {
      throw adsError({
        code: 100,
        message: `(#100) Param special_ad_categories must be one of {${[...SPECIAL_AD_CATEGORIES].join(', ')}} - got "${cat}".`,
        userTitle: 'Invalid special ad category',
        userMessage: `Category '${cat}' is not a valid Special Ad Category.`,
        blame: [['special_ad_categories']],
      });
    }
  }
  const nonNone = categories.filter((c) => c !== 'NONE');
  const countries = Object.hasOwn(params, 'special_ad_category_country')
    ? parseStringList(params.special_ad_category_country)
    : parseStringList(existing?.fields.special_ad_category_country);

  if (nonNone.includes('ISSUES_ELECTIONS_POLITICS') && countries.length === 0) {
    throw adsError({
      code: 100,
      message: '(#100) special_ad_category_country is required when ISSUES_ELECTIONS_POLITICS is selected.',
      userTitle: 'Missing country for special ad category',
      userMessage: 'Provide ISO Alpha-2 country codes in special_ad_category_country.',
      blame: [['special_ad_category_country']],
    });
  }
  return nonNone;
}

function validateCampaignBudgets(account: GraphObject, params: Params, existing?: GraphObject): void {
  const daily = params.daily_budget !== undefined ? asInteger(params.daily_budget) : asInteger(existing?.fields.daily_budget);
  const lifetime = params.lifetime_budget !== undefined ? asInteger(params.lifetime_budget) : asInteger(existing?.fields.lifetime_budget);
  if (params.daily_budget !== undefined && daily === undefined) {
    throw adsError({ code: 100, message: '(#100) daily_budget must be an integer.', userTitle: 'Invalid daily budget', userMessage: 'Provide daily_budget in minor units.', blame: [['daily_budget']] });
  }
  if (params.lifetime_budget !== undefined && lifetime === undefined) {
    throw adsError({ code: 100, message: '(#100) lifetime_budget must be an integer.', userTitle: 'Invalid lifetime budget', userMessage: 'Provide lifetime_budget in minor units.', blame: [['lifetime_budget']] });
  }
  if ((daily ?? 0) > 0 && (lifetime ?? 0) > 0) {
    throw adsError({ code: 1885621, message: '(#1885621) You can only set daily_budget or lifetime_budget, not both.', userTitle: 'Conflicting budgets', userMessage: 'Set either daily_budget or lifetime_budget on a campaign.', blame: [['daily_budget'], ['lifetime_budget']] });
  }
  const minDaily = computeMinDailyBudget(account.fields.currency);
  if (daily !== undefined && daily > 0 && daily < minDaily) {
    throw adsError({ code: 1885272, message: `(#1885272) Budget is too low. Minimum daily budget is ${minDaily}.`, userTitle: 'Budget too low', userMessage: `Set daily_budget to at least ${minDaily}.`, blame: [['daily_budget']] });
  }
  if (params.spend_cap !== undefined) {
    const cap = asInteger(params.spend_cap);
    if (cap === undefined || (cap > 0 && cap < minDaily * 100)) {
      throw adsError({ code: 2446307, message: `(#2446307) Campaign group spend cap is less than minimum (${minDaily * 100}).`, userTitle: 'Spend cap too low', userMessage: `Campaign spend_cap must be at least ${minDaily * 100}.`, blame: [['spend_cap']] });
    }
  }
}

export function validateCampaignParams(ctx: RequestContext, account: GraphObject, params: Params, existing?: GraphObject): Params {
  assertAccountWritable(ctx, account);
  if (existing && (existing.fields.status === 'DELETED' || existing.fields.configured_status === 'DELETED')) {
    const keys = Object.keys(params).filter((k) => k !== 'name' && k !== 'execution_options');
    if (keys.length > 0) {
      throw adsError({ code: 1487566, message: '(#1487566) This campaign has been deleted, so you can only edit the name.', userTitle: 'Campaign deleted', userMessage: 'Duplicate this campaign to edit fields other than name.', blame: keys.map((k) => [k]) });
    }
  }
  const specialCategories = validateSpecialAdCategories(params, existing);
  const objective = asString(params.objective) ?? asString(existing?.fields.objective);
  if (params.objective !== undefined && (!objective || !VALID_OBJECTIVES.has(objective))) {
    throw adsError({
      code: 100,
      message: `(#100) Param objective must be one of {${[...VALID_OBJECTIVES].join(', ')}} - got "${String(params.objective)}".`,
      userTitle: 'Invalid objective',
      userMessage: 'Choose a valid Marketing API campaign objective.',
      blame: [['objective']],
    });
  }
  validateCampaignBudgets(account, params, existing);
  if (params.bid_strategy !== undefined) {
    const bs = asString(params.bid_strategy);
    if (!bs || !BID_STRATEGIES.has(bs)) {
      throw adsError({
        code: 100,
        message: `(#100) Param bid_strategy must be one of {${[...BID_STRATEGIES].join(', ')}} - got "${String(params.bid_strategy)}".`,
        userTitle: 'Invalid bid strategy',
        userMessage: 'Use a supported bid_strategy value.',
        blame: [['bid_strategy']],
      });
    }
  }
  if (params.stop_time !== undefined) {
    const stopMs = parseTimeMs(params.stop_time);
    if (stopMs === undefined || stopMs <= ctx.clock.nowMs()) {
      throw adsError({ code: 1487033, message: '(#1487033) Your campaign\'s end date must be in the future.', userTitle: 'Invalid end date', userMessage: 'Choose a stop_time in the future.', blame: [['stop_time']] });
    }
  }
  return { ...params, special_ad_categories: specialCategories, ...(objective ? { objective } : {}) };
}

export function validateCreativeParams(ctx: RequestContext, account: GraphObject, params: Params): Params {
  assertAccountWritable(ctx, account);
  if (params.instagram_user_id !== undefined && params.instagram_actor_id !== undefined) {
    throw adsError({ code: 2238055, message: '(#2238055) You cannot pass both instagram_user_id and instagram_actor_id in creative spec.', userTitle: 'Conflicting Instagram identity fields', userMessage: 'Pass only one of instagram_user_id or instagram_actor_id.', blame: [['instagram_user_id'], ['instagram_actor_id']] });
  }
  if (params.instagram_story_id !== undefined && params.source_instagram_media_id !== undefined) {
    throw adsError({ code: 2446149, message: '(#2446149) You cannot pass both instagram_story_id and source_instagram_media_id in creative spec.', userTitle: 'Conflicting Instagram media fields', userMessage: 'Pass only one of instagram_story_id or source_instagram_media_id.', blame: [['instagram_story_id'], ['source_instagram_media_id']] });
  }
  const oss = parseRecord(params.object_story_spec);
  if (oss) {
    const linkData = parseRecord(oss.link_data);
    if (linkData?.call_to_action !== undefined && !asString(parseRecord(linkData.call_to_action)?.type)) {
      throw adsError({ code: 1373054, message: '(#1373054) No Call To Action Type was parseable.', userTitle: 'Invalid call to action', userMessage: 'Provide a valid call_to_action.type string.', blame: [['object_story_spec', 'link_data', 'call_to_action']] });
    }
  }
  const ctaParam = parseRecord(params.call_to_action);
  if (ctaParam && !asString(ctaParam.type)) {
    throw adsError({ code: 1373054, message: '(#1373054) No Call To Action Type was parseable.', userTitle: 'Invalid call to action', userMessage: 'Provide a valid call_to_action.type string.', blame: [['call_to_action']] });
  }
  return params;
}

export function validateAdParams(
  ctx: RequestContext,
  account: GraphObject,
  adset: GraphObject | null,
  params: Params,
  existing?: GraphObject,
): Params {
  assertAccountWritable(ctx, account);
  if (existing && (existing.fields.configured_status === 'ARCHIVED' || existing.fields.status === 'ARCHIVED')) {
    const keys = Object.keys(params).filter((k) => k !== 'name' && k !== 'execution_options');
    if (keys.length > 0) {
      throw adsError({ code: 1885088, message: '(#1885088) This ad has been archived and cannot be edited. Only name is allowed to be edited.', userTitle: 'Ad archived', userMessage: 'Duplicate this ad to edit fields other than name.', blame: keys.map((k) => [k]) });
    }
  }
  if (existing && existing.fields.review_state === 'DISAPPROVED' && params.status === 'ACTIVE' && !params.creative) {
    throw adsError({ code: 2490427, message: '(#2490427) Your ad has been rejected in its latest review and is currently disabled.', userTitle: 'Ad rejected', userMessage: 'Update the creative before resubmitting this ad for review.', blame: [['status']] });
  }
  if (adset) {
    const endMs = parseTimeMs(adset.fields.end_time);
    if (endMs !== undefined && endMs <= ctx.clock.nowMs()) {
      throw adsError({ code: 1487007, message: '(#1487007) You cannot edit this ad because its ad set has reached its end date.', userTitle: 'Ad set ended', userMessage: 'Extend the ad set end_time into the future before editing this ad.', blame: [['adset_id']] });
    }
  }
  if (!existing) {
    const creative = parseRecord(params.creative);
    if (!creative || (!asString(creative.creative_id) && !creative.object_story_spec && !creative.object_story_id)) {
      throw adsError({ code: 100, message: '(#100) creative must include creative_id, object_story_spec, or object_story_id.', userTitle: 'Invalid creative', userMessage: 'Reference a valid creative_id or inline creative spec.', blame: [['creative']] });
    }
    const creativeId = asString(creative.creative_id);
    if (creativeId && !ctx.store.getObject(creativeId)) {
      throw adsError({ code: 100, message: `(#100) Creative ${creativeId} does not exist.`, userTitle: 'Creative not found', userMessage: 'Create the ad creative before referencing it in an ad.', blame: [['creative', 'creative_id']] });
    }
  }
  return params;
}
