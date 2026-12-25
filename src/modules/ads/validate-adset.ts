// Validation rules for AdSet budgets, bidding, schedules, promoted_object and targeting.
// docs: ads-commerce/marketing-api/error-reference.md
// docs: ads-commerce/marketing-api/audiences/special-ad-category.md
import type { GraphObject, Params, RequestContext } from '../../core/types.ts';
import {
  BID_STRATEGIES,
  EU_COUNTRY_CODES,
  MANUAL_BID_STRATEGIES,
  OBJECTIVE_BILLING_EVENTS,
  OBJECTIVE_OPTIMIZATION_GOALS,
  PROMOTED_OBJECT_REQUIRED_GOALS,
  RESTRICTED_SAC_CATEGORIES,
  adsError,
} from './constants.ts';
import {
  asInteger,
  asString,
  assertAccountWritable,
  computeMinDailyBudget,
  getCurrencySpec,
  parseRecord,
  parseStringList,
  parseTimeMs,
} from './helpers.ts';
import { checkRateBucket } from './validate.ts';

function validateGeoLocations(geo: Record<string, unknown> | undefined): string[] {
  if (!geo) {
    throw adsError({ code: 100, message: '(#100) targeting.geo_locations is required.', userTitle: 'Missing geo locations', userMessage: 'Include geo_locations in targeting.', blame: [['targeting', 'geo_locations']] });
  }
  if (geo.location_types !== undefined) {
    throw adsError({ code: 1870199, message: '(#1870199) Remove location_types from geo_locations.', userTitle: 'Deprecated location_types field', userMessage: 'Remove geo_locations.location_types from targeting.', blame: [['targeting', 'geo_locations', 'location_types']] });
  }
  const hasAny = (Array.isArray(geo.countries) && geo.countries.length > 0)
    || (Array.isArray(geo.regions) && geo.regions.length > 0)
    || (Array.isArray(geo.cities) && geo.cities.length > 0)
    || (Array.isArray(geo.zips) && geo.zips.length > 0)
    || (Array.isArray(geo.custom_locations) && geo.custom_locations.length > 0)
    || (Array.isArray(geo.country_groups) && geo.country_groups.length > 0);
  if (!hasAny) {
    throw adsError({ code: 100, message: '(#100) targeting.geo_locations must include at least one location.', userTitle: 'Empty geo targeting', userMessage: 'Specify countries, regions, cities, zips, or custom_locations.', blame: [['targeting', 'geo_locations']] });
  }
  return Array.isArray(geo.countries) ? geo.countries.map((c) => String(c).toUpperCase()) : [];
}

function validateSacAndDsa(
  targeting: Record<string, unknown>,
  countries: readonly string[],
  specialCategories: readonly string[],
  existingAdSet?: GraphObject,
  params?: Params,
): void {
  const ageMin = asInteger(targeting.age_min) ?? 18;
  const ageMax = asInteger(targeting.age_max) ?? 65;
  if (specialCategories.some((c) => RESTRICTED_SAC_CATEGORIES.has(c))) {
    if (ageMin > 18 || ageMax < 65) {
      throw adsError({ code: 100, message: '(#100) Special Ad Category requires age range 18-65+.', userTitle: 'Special Ad Category age restriction', userMessage: 'Use age_min 18 and age_max 65 for restricted special categories.', blame: [['targeting', 'age_min'], ['targeting', 'age_max']] });
    }
    if (Array.isArray(targeting.genders) && targeting.genders.length > 0 && !(targeting.genders.length === 1 && targeting.genders[0] === 0)) {
      throw adsError({ code: 100, message: '(#100) Special Ad Category does not allow gender restrictions.', userTitle: 'Special Ad Category gender restriction', userMessage: 'Target all genders for restricted special categories.', blame: [['targeting', 'genders']] });
    }
    if (targeting.exclusions !== undefined) {
      throw adsError({ code: 100, message: '(#100) Special Ad Category does not allow detailed targeting exclusions.', userTitle: 'Special Ad Category exclusion restriction', userMessage: 'Remove exclusions from targeting.', blame: [['targeting', 'exclusions']] });
    }
  }
  const beneficiary = asString(params?.dsa_beneficiary) ?? asString(existingAdSet?.fields.dsa_beneficiary);
  const payor = asString(params?.dsa_payor) ?? asString(existingAdSet?.fields.dsa_payor);
  if (countries.some((c) => EU_COUNTRY_CODES.has(c)) && (!beneficiary || !payor)) {
    throw adsError({ code: 3858152, message: '(#3858152) This ad set targets EU countries and requires dsa_beneficiary and dsa_payor.', userTitle: 'Beneficiary and payor required', userMessage: 'Provide both dsa_beneficiary and dsa_payor when targeting EU countries.', blame: [['dsa_beneficiary'], ['dsa_payor']] });
  }
}

function validateTargeting(
  targeting: Record<string, unknown>,
  specialCategories: readonly string[],
  existingAdSet?: GraphObject,
  params?: Params,
): void {
  const countries = validateGeoLocations(parseRecord(targeting.geo_locations));
  const ageMin = asInteger(targeting.age_min) ?? 18;
  const ageMax = asInteger(targeting.age_max) ?? 65;
  if (ageMin < 13 || ageMax > 65 || ageMin > ageMax) {
    throw adsError({ code: 100, message: '(#100) Invalid age range in targeting.', userTitle: 'Invalid age range', userMessage: 'Adjust age_min and age_max to a valid range (13-65).', blame: [['targeting', 'age_min'], ['targeting', 'age_max']] });
  }
  if (ageMin < 18 && targeting.flexible_spec !== undefined) {
    throw adsError({ code: 1870165, message: '(#1870165) Audience contains targeting options that cannot be used for people under 18.', userTitle: 'Restricted under-18 targeting', userMessage: 'Increase age_min to 18 or remove detailed targeting options.', blame: [['targeting', 'age_min']] });
  }
  validateSacAndDsa(targeting, countries, specialCategories, existingAdSet, params);
}

function validateAdSetBudgetAndBid(
  ctx: RequestContext,
  account: GraphObject,
  campaign: GraphObject | null,
  params: Params,
  existing?: GraphObject,
): void {
  const campHasBudget = campaign !== null && ((asInteger(campaign.fields.daily_budget) ?? 0) > 0 || (asInteger(campaign.fields.lifetime_budget) ?? 0) > 0);
  const daily = params.daily_budget !== undefined ? asInteger(params.daily_budget) : asInteger(existing?.fields.daily_budget);
  const lifetime = params.lifetime_budget !== undefined ? asInteger(params.lifetime_budget) : asInteger(existing?.fields.lifetime_budget);

  if (campHasBudget && ((daily ?? 0) > 0 || (lifetime ?? 0) > 0)) {
    throw adsError({ code: 1885621, message: '(#1885621) You can only set an ad set budget or a campaign budget.', userTitle: 'Budget level conflict', userMessage: 'Remove ad set budget fields when the parent campaign uses CBO.', blame: [['daily_budget'], ['lifetime_budget']] });
  }
  if ((daily ?? 0) > 0 && (lifetime ?? 0) > 0) {
    throw adsError({ code: 1885621, message: '(#1885621) You can only set daily_budget or lifetime_budget, not both.', userTitle: 'Conflicting budgets', userMessage: 'Provide either daily_budget or lifetime_budget.', blame: [['daily_budget'], ['lifetime_budget']] });
  }

  const bidAmount = params.bid_amount !== undefined ? asInteger(params.bid_amount) : asInteger(existing?.fields.bid_amount);
  const bidStrategy = asString(params.bid_strategy) ?? asString(existing?.fields.bid_strategy) ?? asString(campaign?.fields.bid_strategy) ?? 'LOWEST_COST_WITHOUT_CAP';
  if (params.bid_strategy !== undefined && !BID_STRATEGIES.has(bidStrategy)) {
    throw adsError({ code: 100, message: `(#100) Param bid_strategy must be one of {${[...BID_STRATEGIES].join(', ')}} - got "${bidStrategy}".`, userTitle: 'Invalid bid strategy', userMessage: 'Use a supported bid_strategy.', blame: [['bid_strategy']] });
  }
  if (MANUAL_BID_STRATEGIES.has(bidStrategy) && (bidAmount === undefined || bidAmount <= 0)) {
    throw adsError({ code: 1885204, message: `(#1885204) bid_amount is required for bid_strategy ${bidStrategy}.`, userTitle: 'Missing bid amount', userMessage: 'Set bid_amount or switch bid_strategy.', blame: [['bid_amount'], ['bid_strategy']] });
  }
  if (bidStrategy === 'LOWEST_COST_WITHOUT_CAP' && bidAmount !== undefined && bidAmount > 0) {
    throw adsError({ code: 1885204, message: '(#1885204) Remove bid_amount when using LOWEST_COST_WITHOUT_CAP.', userTitle: 'Bid amount not allowed', userMessage: 'Remove bid_amount or choose a manual bid strategy.', blame: [['bid_amount'], ['bid_strategy']] });
  }

  const minDaily = computeMinDailyBudget(account.fields.currency, bidAmount);
  if (daily !== undefined && daily > 0 && daily < minDaily) {
    const spec = getCurrencySpec(account.fields.currency);
    throw adsError({ code: 1885272, message: `(#1885272) Budget is too low. Minimum daily budget is ${minDaily} in ${spec.code}.`, userTitle: 'Budget too low', userMessage: `Set daily_budget to at least ${minDaily} (${spec.code} minor units).`, blame: [['daily_budget']] });
  }
  if (existing && (params.daily_budget !== undefined || params.lifetime_budget !== undefined)) {
    checkRateBucket(ctx, existing, '_budget_changes', 4, 60 * 60 * 1000, 613, 1487632, 'You can only change your ad set budget 4 times per hour. Please wait to make more changes.');
  }
}

function validateObjectiveAndSchedule(
  ctx: RequestContext,
  campaign: GraphObject | null,
  params: Params,
  existing?: GraphObject,
): void {
  const optGoal = asString(params.optimization_goal) ?? asString(existing?.fields.optimization_goal);
  const billingEvent = asString(params.billing_event) ?? asString(existing?.fields.billing_event);
  const objective = asString(campaign?.fields.objective);

  if (objective && optGoal) {
    const allowedGoals = OBJECTIVE_OPTIMIZATION_GOALS[objective];
    if (allowedGoals && !allowedGoals.includes(optGoal)) {
      throw adsError({ code: 100, message: `(#100) Param optimization_goal must be one of {${allowedGoals.join(', ')}} - got "${optGoal}".`, userTitle: 'Incompatible optimization goal', userMessage: `Allowed goals for ${objective}: ${allowedGoals.join(', ')}.`, blame: [['optimization_goal']] });
    }
  }
  if (objective && billingEvent) {
    const allowedBilling = OBJECTIVE_BILLING_EVENTS[objective];
    if (allowedBilling && !allowedBilling.includes(billingEvent)) {
      throw adsError({ code: 100, message: `(#100) Param billing_event must be one of {${allowedBilling.join(', ')}} - got "${billingEvent}".`, userTitle: 'Incompatible billing event', userMessage: `Allowed billing events for ${objective}: ${allowedBilling.join(', ')}.`, blame: [['billing_event']] });
    }
  }
  const startMs = params.start_time !== undefined ? parseTimeMs(params.start_time) : parseTimeMs(existing?.fields.start_time);
  const endMs = params.end_time !== undefined ? parseTimeMs(params.end_time) : parseTimeMs(existing?.fields.end_time);
  if (startMs !== undefined && endMs !== undefined && endMs <= startMs) {
    throw adsError({ code: 100, message: '(#100) end_time must be after start_time.', userTitle: 'Invalid schedule', userMessage: 'Set end_time after start_time.', blame: [['end_time'], ['start_time']] });
  }
  if (!existing && endMs !== undefined && endMs <= ctx.clock.nowMs()) {
    throw adsError({ code: 1487033, message: '(#1487033) Ad set end_time must be in the future.', userTitle: 'Invalid end date', userMessage: 'Choose an end_time in the future.', blame: [['end_time']] });
  }

  const promoted = params.promoted_object !== undefined ? parseRecord(params.promoted_object) : parseRecord(existing?.fields.promoted_object);
  if (optGoal && PROMOTED_OBJECT_REQUIRED_GOALS.has(optGoal) && !promoted) {
    throw adsError({ code: 100, message: `(#100) promoted_object is required for optimization_goal '${optGoal}'.`, userTitle: 'Missing promoted object', userMessage: 'Provide promoted_object (e.g., page_id, pixel_id, or application_id).', blame: [['promoted_object']] });
  }
  if (promoted) {
    const coreTargets = ['page_id', 'pixel_id', 'application_id', 'event_id', 'offer_id', 'product_catalog_id'].filter((k) => promoted[k] !== undefined && promoted[k] !== null && promoted[k] !== '');
    if (coreTargets.length > 2) {
      throw adsError({ code: 1487929, message: '(#1487929) The object you are trying to promote is ambiguous.', userTitle: 'Ambiguous promoted object', userMessage: 'Provide a single primary identifier in promoted_object.', blame: [['promoted_object']] });
    }
  }
}

export function validateAdSetParams(
  ctx: RequestContext,
  account: GraphObject,
  campaign: GraphObject | null,
  params: Params,
  existing?: GraphObject,
): Params {
  assertAccountWritable(ctx, account);
  if (existing && (existing.fields.status === 'DELETED' || existing.fields.configured_status === 'DELETED')) {
    const keys = Object.keys(params).filter((k) => k !== 'name' && k !== 'execution_options');
    if (keys.length > 0) {
      throw adsError({ code: 1487056, message: '(#1487056) This ad set has been deleted, so you can only edit the name.', userTitle: 'Ad set deleted', userMessage: 'Duplicate this ad set to edit fields other than name.', blame: keys.map((k) => [k]) });
    }
  }
  validateAdSetBudgetAndBid(ctx, account, campaign, params, existing);
  validateObjectiveAndSchedule(ctx, campaign, params, existing);

  const targeting = params.targeting !== undefined ? parseRecord(params.targeting) : parseRecord(existing?.fields.targeting);
  if (!existing && !targeting) {
    throw adsError({ code: 100, message: '(#100) The parameter targeting is required.', userTitle: 'Missing targeting', userMessage: 'Provide a targeting specification when creating an ad set.', blame: [['targeting']] });
  }
  if (targeting) {
    validateTargeting(targeting, parseStringList(campaign?.fields.special_ad_categories).map((c) => c.toUpperCase()), existing, params);
  }
  return params;
}
