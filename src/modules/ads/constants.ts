// Marketing API constants, currency offsets, objective rules and documented error helpers.
// docs: ads-commerce/marketing-api/currencies.md
// docs: ads-commerce/marketing-api/error-reference.md
// docs: ads-commerce/marketing-api/audiences/special-ad-category.md
import { GraphError } from '../../core/errors.ts';

export interface CurrencySpec {
  code: string;
  offset: 1 | 100;
  minDailyBudget: number;
}

// Offset table from Meta Marketing API currencies documentation (ads-commerce/marketing-api/currencies).
// Minimum daily budgets for minor currencies are set in minor units (offset-scaled)
// using USD $1.00 = 100 as the baseline where Meta does not publish a fixed per-currency table.
export const CURRENCIES: Record<string, CurrencySpec> = {
  AED: { code: 'AED', offset: 100, minDailyBudget: 367 },
  ARS: { code: 'ARS', offset: 100, minDailyBudget: 10000 },
  AUD: { code: 'AUD', offset: 100, minDailyBudget: 150 },
  BDT: { code: 'BDT', offset: 100, minDailyBudget: 10000 },
  BGN: { code: 'BGN', offset: 100, minDailyBudget: 180 },
  BHD: { code: 'BHD', offset: 100, minDailyBudget: 38 },
  BOB: { code: 'BOB', offset: 100, minDailyBudget: 690 },
  BRL: { code: 'BRL', offset: 100, minDailyBudget: 500 },
  CAD: { code: 'CAD', offset: 100, minDailyBudget: 140 },
  CHF: { code: 'CHF', offset: 100, minDailyBudget: 100 },
  CLP: { code: 'CLP', offset: 1, minDailyBudget: 900 },
  CNY: { code: 'CNY', offset: 100, minDailyBudget: 700 },
  COP: { code: 'COP', offset: 1, minDailyBudget: 4000 },
  CRC: { code: 'CRC', offset: 1, minDailyBudget: 520 },
  CZK: { code: 'CZK', offset: 100, minDailyBudget: 2300 },
  DKK: { code: 'DKK', offset: 100, minDailyBudget: 700 },
  DZD: { code: 'DZD', offset: 100, minDailyBudget: 13500 },
  EGP: { code: 'EGP', offset: 100, minDailyBudget: 4800 },
  EUR: { code: 'EUR', offset: 100, minDailyBudget: 100 },
  FBZ: { code: 'FBZ', offset: 100, minDailyBudget: 100 },
  GBP: { code: 'GBP', offset: 100, minDailyBudget: 100 },
  GTQ: { code: 'GTQ', offset: 100, minDailyBudget: 780 },
  HKD: { code: 'HKD', offset: 100, minDailyBudget: 780 },
  HNL: { code: 'HNL', offset: 100, minDailyBudget: 2500 },
  HRK: { code: 'HRK', offset: 100, minDailyBudget: 700 },
  HUF: { code: 'HUF', offset: 1, minDailyBudget: 360 },
  IDR: { code: 'IDR', offset: 1, minDailyBudget: 16000 },
  ILS: { code: 'ILS', offset: 100, minDailyBudget: 370 },
  INR: { code: 'INR', offset: 100, minDailyBudget: 8500 },
  ISK: { code: 'ISK', offset: 1, minDailyBudget: 140 },
  JOD: { code: 'JOD', offset: 100, minDailyBudget: 71 },
  JPY: { code: 'JPY', offset: 1, minDailyBudget: 150 },
  KES: { code: 'KES', offset: 100, minDailyBudget: 13000 },
  KRW: { code: 'KRW', offset: 1, minDailyBudget: 1350 },
  LTL: { code: 'LTL', offset: 100, minDailyBudget: 300 },
  LVL: { code: 'LVL', offset: 100, minDailyBudget: 60 },
  MOP: { code: 'MOP', offset: 100, minDailyBudget: 800 },
  MXN: { code: 'MXN', offset: 100, minDailyBudget: 2000 },
  MYR: { code: 'MYR', offset: 100, minDailyBudget: 450 },
  NGN: { code: 'NGN', offset: 100, minDailyBudget: 150000 },
  NIO: { code: 'NIO', offset: 100, minDailyBudget: 3700 },
  NOK: { code: 'NOK', offset: 100, minDailyBudget: 1100 },
  NZD: { code: 'NZD', offset: 100, minDailyBudget: 170 },
  PEN: { code: 'PEN', offset: 100, minDailyBudget: 380 },
  PHP: { code: 'PHP', offset: 100, minDailyBudget: 5600 },
  PKR: { code: 'PKR', offset: 100, minDailyBudget: 28000 },
  PLN: { code: 'PLN', offset: 100, minDailyBudget: 400 },
  PYG: { code: 'PYG', offset: 1, minDailyBudget: 7500 },
  QAR: { code: 'QAR', offset: 100, minDailyBudget: 365 },
  RON: { code: 'RON', offset: 100, minDailyBudget: 460 },
  RSD: { code: 'RSD', offset: 100, minDailyBudget: 11000 },
  RUB: { code: 'RUB', offset: 100, minDailyBudget: 9000 },
  SAR: { code: 'SAR', offset: 100, minDailyBudget: 375 },
  SEK: { code: 'SEK', offset: 100, minDailyBudget: 1100 },
  SGD: { code: 'SGD', offset: 100, minDailyBudget: 135 },
  SKK: { code: 'SKK', offset: 100, minDailyBudget: 300 },
  THB: { code: 'THB', offset: 100, minDailyBudget: 3500 },
  TRY: { code: 'TRY', offset: 100, minDailyBudget: 3500 },
  TWD: { code: 'TWD', offset: 1, minDailyBudget: 32 },
  UAH: { code: 'UAH', offset: 100, minDailyBudget: 4000 },
  USD: { code: 'USD', offset: 100, minDailyBudget: 100 },
  UYU: { code: 'UYU', offset: 100, minDailyBudget: 4000 },
  VEF: { code: 'VEF', offset: 100, minDailyBudget: 100 },
  VES: { code: 'VES', offset: 100, minDailyBudget: 3600 },
  VND: { code: 'VND', offset: 1, minDailyBudget: 25000 },
  ZAR: { code: 'ZAR', offset: 100, minDailyBudget: 1850 },
};

export const ACCOUNT_STATUS = {
  ACTIVE: 1,
  DISABLED: 2,
  UNSETTLED: 3,
  PENDING_RISK_REVIEW: 7,
  PENDING_SETTLEMENT: 8,
  IN_GRACE_PERIOD: 9,
  PENDING_CLOSURE: 100,
  CLOSED: 101,
  ANY_ACTIVE: 201,
  ANY_CLOSED: 202,
} as const;

export const SPECIAL_AD_CATEGORIES = new Set([
  'NONE',
  'HOUSING',
  'EMPLOYMENT',
  'FINANCIAL_PRODUCTS_SERVICES',
  'CREDIT',
  'ISSUES_ELECTIONS_POLITICS',
]);

export const RESTRICTED_SAC_CATEGORIES = new Set([
  'HOUSING',
  'EMPLOYMENT',
  'FINANCIAL_PRODUCTS_SERVICES',
  'CREDIT',
]);

export const EU_COUNTRY_CODES = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR',
  'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
  'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
]);

export const BID_STRATEGIES = new Set([
  'LOWEST_COST_WITHOUT_CAP',
  'LOWEST_COST_WITH_BID_CAP',
  'COST_CAP',
  'LOWEST_COST_WITH_MIN_ROAS',
]);

export const MANUAL_BID_STRATEGIES = new Set([
  'LOWEST_COST_WITH_BID_CAP',
  'COST_CAP',
]);

export const CONFIGURABLE_STATUSES = new Set(['ACTIVE', 'PAUSED', 'ARCHIVED', 'DELETED']);

export const OBJECTIVE_OPTIMIZATION_GOALS: Record<string, readonly string[]> = {
  OUTCOME_AWARENESS: ['REACH', 'IMPRESSIONS', 'AD_RECALL_LIFT', 'THRUPLAY', 'TWO_SECOND_CONTINUOUS_VIDEO_VIEWS'],
  OUTCOME_TRAFFIC: ['LINK_CLICKS', 'LANDING_PAGE_VIEWS', 'IMPRESSIONS', 'REACH', 'PROFILE_VISIT', 'CONVERSATIONS', 'MEANINGFUL_CALL_ATTEMPT'],
  OUTCOME_ENGAGEMENT: ['POST_ENGAGEMENT', 'PAGE_LIKES', 'EVENT_RESPONSES', 'THRUPLAY', 'TWO_SECOND_CONTINUOUS_VIDEO_VIEWS', 'CONVERSATIONS', 'IMPRESSIONS', 'REACH', 'LINK_CLICKS', 'PROFILE_AND_PAGE_ENGAGEMENT'],
  OUTCOME_LEADS: ['LEAD_GENERATION', 'QUALITY_LEAD', 'OFFSITE_CONVERSIONS', 'CONVERSATIONS', 'LINK_CLICKS', 'IMPRESSIONS', 'REACH', 'QUALITY_CALL'],
  OUTCOME_APP_PROMOTION: ['APP_INSTALLS', 'OFFSITE_CONVERSIONS', 'IN_APP_VALUE', 'VALUE', 'LINK_CLICKS', 'APP_INSTALLS_AND_OFFSITE_CONVERSIONS'],
  OUTCOME_SALES: ['OFFSITE_CONVERSIONS', 'VALUE', 'LINK_CLICKS', 'LANDING_PAGE_VIEWS', 'IMPRESSIONS', 'REACH', 'CONVERSATIONS', 'MESSAGING_PURCHASE_CONVERSION'],
  BRAND_AWARENESS: ['AD_RECALL_LIFT', 'REACH', 'IMPRESSIONS'],
  REACH: ['REACH', 'IMPRESSIONS'],
  LINK_CLICKS: ['LINK_CLICKS', 'LANDING_PAGE_VIEWS', 'IMPRESSIONS', 'REACH'],
  POST_ENGAGEMENT: ['POST_ENGAGEMENT', 'IMPRESSIONS', 'REACH'],
  PAGE_LIKES: ['PAGE_LIKES', 'IMPRESSIONS', 'REACH'],
  EVENT_RESPONSES: ['EVENT_RESPONSES', 'IMPRESSIONS', 'REACH'],
  VIDEO_VIEWS: ['THRUPLAY', 'TWO_SECOND_CONTINUOUS_VIDEO_VIEWS', 'IMPRESSIONS', 'REACH'],
  LEAD_GENERATION: ['LEAD_GENERATION', 'QUALITY_LEAD', 'IMPRESSIONS', 'REACH'],
  MESSAGES: ['CONVERSATIONS', 'LINK_CLICKS', 'IMPRESSIONS', 'REACH'],
  CONVERSIONS: ['OFFSITE_CONVERSIONS', 'VALUE', 'LINK_CLICKS', 'LANDING_PAGE_VIEWS', 'IMPRESSIONS', 'REACH'],
  APP_INSTALLS: ['APP_INSTALLS', 'OFFSITE_CONVERSIONS', 'VALUE', 'LINK_CLICKS'],
  PRODUCT_CATALOG_SALES: ['OFFSITE_CONVERSIONS', 'VALUE', 'LINK_CLICKS', 'IMPRESSIONS', 'REACH'],
  LOCAL_AWARENESS: ['REACH', 'IMPRESSIONS', 'LINK_CLICKS'],
  OFFER_CLAIMS: ['OFFSITE_CONVERSIONS', 'LINK_CLICKS', 'IMPRESSIONS', 'REACH'],
  STORE_VISITS: ['REACH', 'IMPRESSIONS'],
};

export const OBJECTIVE_BILLING_EVENTS: Record<string, readonly string[]> = {
  OUTCOME_AWARENESS: ['IMPRESSIONS', 'THRUPLAY'],
  OUTCOME_TRAFFIC: ['IMPRESSIONS', 'LINK_CLICKS'],
  OUTCOME_ENGAGEMENT: ['IMPRESSIONS', 'POST_ENGAGEMENT', 'PAGE_LIKES', 'THRUPLAY'],
  OUTCOME_LEADS: ['IMPRESSIONS', 'LINK_CLICKS'],
  OUTCOME_APP_PROMOTION: ['IMPRESSIONS', 'LINK_CLICKS', 'APP_INSTALLS'],
  OUTCOME_SALES: ['IMPRESSIONS', 'LINK_CLICKS'],
  BRAND_AWARENESS: ['IMPRESSIONS'],
  REACH: ['IMPRESSIONS'],
  LINK_CLICKS: ['IMPRESSIONS', 'LINK_CLICKS'],
  POST_ENGAGEMENT: ['IMPRESSIONS', 'POST_ENGAGEMENT'],
  PAGE_LIKES: ['IMPRESSIONS', 'PAGE_LIKES'],
  EVENT_RESPONSES: ['IMPRESSIONS'],
  VIDEO_VIEWS: ['IMPRESSIONS', 'THRUPLAY'],
  LEAD_GENERATION: ['IMPRESSIONS'],
  MESSAGES: ['IMPRESSIONS'],
  CONVERSIONS: ['IMPRESSIONS', 'LINK_CLICKS'],
  APP_INSTALLS: ['IMPRESSIONS', 'APP_INSTALLS'],
  PRODUCT_CATALOG_SALES: ['IMPRESSIONS', 'LINK_CLICKS'],
  LOCAL_AWARENESS: ['IMPRESSIONS'],
  OFFER_CLAIMS: ['IMPRESSIONS', 'OFFER_CLAIMS'],
  STORE_VISITS: ['IMPRESSIONS'],
};

export const VALID_OBJECTIVES = new Set(Object.keys(OBJECTIVE_OPTIMIZATION_GOALS));

export const PROMOTED_OBJECT_REQUIRED_GOALS = new Set([
  'OFFSITE_CONVERSIONS',
  'LEAD_GENERATION',
  'APP_INSTALLS',
  'PAGE_LIKES',
  'EVENT_RESPONSES',
  'CONVERSATIONS',
  'MESSAGING_PURCHASE_CONVERSION',
]);

export const AD_PREVIEW_FORMATS = new Set([
  'DESKTOP_FEED_STANDARD',
  'MOBILE_FEED_STANDARD',
  'MOBILE_FEED_BASIC',
  'RIGHT_COLUMN_STANDARD',
  'MARKETPLACE_MOBILE',
  'INSTAGRAM_STANDARD',
  'INSTAGRAM_STORY',
  'INSTAGRAM_REELS',
  'INSTAGRAM_EXPLORE_CONTEXTUAL',
  'INSTAGRAM_EXPLORE_GRID_HOME',
  'INSTAGRAM_SEARCH_CHAIN',
  'FACEBOOK_STORY_MOBILE',
  'FACEBOOK_REELS_MOBILE',
  'AUDIENCE_NETWORK_OUTSTREAM_VIDEO',
  'MESSENGER_MOBILE_INBOX_MEDIA',
  'MESSENGER_MOBILE_STORY_MEDIA',
]);

export const SUPPORTED_BREAKDOWNS = new Set([
  'age',
  'gender',
  'country',
  'region',
  'publisher_platform',
  'platform_position',
  'device_platform',
  'impression_device',
  'pa_creator_ig_handle',
  'action_type',
  'action_destination',
  'action_device',
  'action_reaction',
  'hourly_stats_aggregated_by_advertiser_time_zone',
  'hourly_stats_aggregated_by_audience_time_zone',
]);

export const UNAVAILABLE_FIELDS_WITH_BREAKDOWNS = new Set([
  'app_store_clicks',
  'newsfeed_avg_position',
  'newsfeed_clicks',
  'relevance_score',
  'newsfeed_impressions',
]);

export const SUPPORTED_ACTION_BREAKDOWNS = new Set([
  'action_type',
  'action_destination',
  'action_device',
  'action_reaction',
  'action_target_id',
  'action_video_sound',
  'action_video_type',
  'action_carousel_card_id',
  'action_carousel_card_name',
  'action_canvas_component_name',
]);

export const SUPPORTED_DATE_PRESETS = new Set([
  'today',
  'yesterday',
  'this_month',
  'last_month',
  'this_quarter',
  'last_quarter',
  'this_year',
  'last_year',
  'this_week_mon_today',
  'this_week_sun_today',
  'last_week_mon_sun',
  'last_week_sun_sat',
  'last_3d',
  'last_7d',
  'last_14d',
  'last_28d',
  'last_30d',
  'last_90d',
  'maximum',
  'data_maximum',
]);

export interface AdsErrorOptions {
  status?: number;
  code: number;
  subcode?: number;
  message: string;
  userTitle: string;
  userMessage: string;
  blame?: string[][];
  isTransient?: boolean;
}

export function adsError(opts: AdsErrorOptions): GraphError {
  return new GraphError({
    status: opts.status ?? 400,
    code: opts.code,
    subcode: opts.subcode,
    type: 'OAuthException',
    message: opts.message,
    userTitle: opts.userTitle,
    userMessage: opts.userMessage,
    ...(opts.blame ? { errorData: { blame_field_specs: opts.blame } } : {}),
    isTransient: opts.isTransient ?? false,
  });
}

export const ADS_OBJECT_TYPES = new Set([
  'AdAccount',
  'Campaign',
  'AdSet',
  'Ad',
  'AdCreative',
  'AdImage',
  'AdVideo',
  'AdRule',
  'AdReportRun',
  'AdLabel',
  'AdAsyncRequestSet',
  'AdAsyncRequest',
]);
