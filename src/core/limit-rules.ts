// Documented rate limit rule definitions and error metadata.
// Every published value cites its Meta documentation page and section.
// Unpublished limits are marked `published: false` and documented in docs/limits-and-faults.md.

export type LimitKind = 'rolling' | 'token_bucket' | 'score' | 'switch';
export type LimitGroup = 'graph' | 'whatsapp' | 'messenger' | 'instagram' | 'ads' | 'catalog';

export interface LimitRuleConfig {
  key: string;
  group: LimitGroup;
  label: string;
  labelTr: string;
  kind: LimitKind;
  enabled: boolean;
  published: boolean;
  limit: number;
  windowMs: number;
  burst?: number;
  refillMs?: number;
  blockMs?: number;
  code: number;
  subcode?: number;
  httpStatus: number;
  message: string;
  docRef: string;
  switchOnly?: boolean;
}

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const TOO_MANY_API = 'Calls to this api have exceeded the rate limit.';
const TOO_MANY_WABA = 'There have been too many calls to this WhatsApp Business account. Wait a bit and try again. For more info, please refer to /docs/graph-api/overview/rate-limiting.';

function r(
  key: string, group: LimitGroup, label: string, labelTr: string,
  limit: number, windowMs: number, code: number, message: string, docRef: string,
  extra?: Partial<LimitRuleConfig>,
): LimitRuleConfig {
  return { key, group, label, labelTr, kind: 'rolling', enabled: true, published: true, limit, windowMs, code, httpStatus: 429, message, docRef, ...extra };
}

export const DEFAULT_LIMIT_RULES: readonly LimitRuleConfig[] = [
  // General Graph API limits (capacity unpublished; see docs/limits-and-faults.md)
  r('graph_app', 'graph', 'App-level calls / hour', 'Uygulama düzeyi çağrı / saat', 5000, HOUR, 4, 'Application request limit reached', 'ads-commerce/marketing-api/overview/rate-limiting.md:95 (code 4; capacity gap)', { published: false }),
  r('graph_user', 'graph', 'User-level calls / hour', 'Kullanıcı düzeyi çağrı / saat', 5000, HOUR, 17, 'User request limit reached', 'ads-commerce/marketing-api/error-reference.md:14 (code 17; capacity gap)', { published: false }),
  r('graph_page', 'graph', 'Page-level calls / hour', 'Sayfa düzeyi çağrı / saat', 4800, HOUR, 32, 'Page request limit reached', 'graph-api/overview/rate-limiting (code 32; capacity unpublished)', { published: false }),
  r('buc_pages', 'graph', 'BUC Pages / hour', 'BUC Sayfa / saat', 4800, HOUR, 80001, 'There have been too many calls to this Page. Wait a bit and try again.', 'graph-api/overview/rate-limiting (code 80001; capacity unpublished)', { published: false }),
  r('buc_instagram', 'instagram', 'BUC Instagram account / hour', 'BUC Instagram hesabı / saat', 200, HOUR, 80002, 'There have been too many calls to this Instagram account. Wait a bit and try again. For more info, please refer to /docs/graph-api/overview/rate-limiting.', 'ads-commerce/marketing-api/reference/ad-account/instagram_accounts.md:123 (code 80002; capacity gap)', { published: false }),
  r('buc_waba', 'whatsapp', 'WABA management / hour (inactive)', 'WABA yönetim / saat (pasif)', 200, HOUR, 80008, TOO_MANY_WABA, 'business-messaging/whatsapp/about-the-platform.md:260'),
  r('buc_waba_active', 'whatsapp', 'WABA management / hour (active)', 'WABA yönetim / saat (aktif)', 5000, HOUR, 80008, TOO_MANY_WABA, 'business-messaging/whatsapp/about-the-platform.md:260'),
  r('buc_credit_line', 'whatsapp', 'Credit Line API / hour', 'Credit Line API / saat', 5000, HOUR, 80008, TOO_MANY_WABA, 'business-messaging/whatsapp/about-the-platform.md:271'),

  // WhatsApp Cloud API messaging limits
  r('wa_throughput', 'whatsapp', 'WA throughput (mps, standard)', 'WA throughput (mps, standart)', 80, SEC, 130429, 'Rate limit hit', 'business-messaging/whatsapp/throughput.md:5'),
  r('wa_throughput_high', 'whatsapp', 'WA throughput (mps, high)', 'WA throughput (mps, yüksek)', 1000, SEC, 130429, 'Rate limit hit', 'business-messaging/whatsapp/throughput.md:5'),
  r('wa_throughput_coex', 'whatsapp', 'WA throughput (mps, Business app)', 'WA throughput (mps, Business uygulaması)', 20, SEC, 130429, 'Rate limit hit', 'business-messaging/whatsapp/throughput.md:13'),
  r('wa_pair', 'whatsapp', 'WA pair limit (1 / 6s, burst 45)', 'WA pair limiti (1 / 6sn, burst 45)', 45, 6 * SEC, 131056, 'Pair rate limit hit', 'business-messaging/whatsapp/about-the-platform.md:291', { kind: 'token_bucket', burst: 45, refillMs: 6 * SEC }),
  r('wa_marketing_per_user', 'whatsapp', 'WA per-user marketing limit (131049)', 'WA kullanıcı başı pazarlama limiti (131049)', 1, DAY, 131049, 'This message was not delivered to maintain healthy ecosystem engagement.', 'business-messaging/whatsapp/templates/marketing-templates/per-user-limits.md:7', { kind: 'switch', enabled: false, published: false, httpStatus: 400, switchOnly: true }),
  r('wa_spam', 'whatsapp', 'WA spam rate limit (131048)', 'WA spam rate limit (131048)', 1, DAY, 131048, 'Spam rate limit hit', 'business-messaging/whatsapp/support/error-codes (131048 rule unpublished)', { kind: 'switch', enabled: false, published: false, httpStatus: 400, switchOnly: true }),

  // Messenger Platform limits
  r('msgr_24h', 'messenger', 'Messenger calls / 24h (200 × engaged)', 'Messenger çağrı / 24sa (200 × etkileşimli)', 200, DAY, 32, 'Page request limit reached', 'business-messaging/messenger-platform/overview/rate-limiting.md:11'),
  r('msgr_conversations', 'messenger', 'Messenger Conversations API / sec', 'Messenger Conversations API / sn', 2, SEC, 613, TOO_MANY_API, 'business-messaging/messenger-platform/overview/rate-limiting.md:19'),
  r('msgr_send_text', 'messenger', 'Messenger Send API text / sec', 'Messenger Send API metin / sn', 300, SEC, 613, TOO_MANY_API, 'business-messaging/messenger-platform/overview/rate-limiting.md:23'),
  r('msgr_send_media', 'messenger', 'Messenger Send API audio/video / sec', 'Messenger Send API ses/video / sn', 10, SEC, 613, TOO_MANY_API, 'business-messaging/messenger-platform/overview/rate-limiting.md:24'),
  r('msgr_private_reply', 'messenger', 'Messenger Private Replies / hour', 'Messenger Private Replies / saat', 750, HOUR, 613, TOO_MANY_API, 'business-messaging/messenger-platform/overview/rate-limiting.md:29'),
  r('msgr_profile', 'messenger', 'Messenger Profile API / 10 min', 'Messenger Profile API / 10 dk', 10, 10 * MIN, 613, TOO_MANY_API, 'business-messaging/messenger-platform/reference/messenger-profile-api.md:130'),
  r('msgr_user_settings', 'messenger', 'Messenger Custom User Settings / 10 min', 'Messenger Özel Kullanıcı Ayarı / 10 dk', 10, 10 * MIN, 613, TOO_MANY_API, 'business-messaging/messenger-platform/send-messages/persistent-menu.md:112'),
  r('msgr_high_volume', 'messenger', 'Messenger high-volume msg / sec', 'Messenger yüksek hacim mesaj / sn', 40, SEC, 613, TOO_MANY_API, 'business-messaging/messenger-platform/overview/rate-limiting.md:54'),

  // Instagram Messaging & Publishing limits
  r('ig_conversations', 'instagram', 'IG Conversations API / sec', 'IG Conversations API / sn', 2, SEC, 613, TOO_MANY_API, 'business-messaging/messenger-platform/overview/rate-limiting.md:37'),
  r('ig_send_text', 'instagram', 'IG Send API text / sec', 'IG Send API metin / sn', 300, SEC, 613, TOO_MANY_API, 'business-messaging/messenger-platform/overview/rate-limiting.md:41'),
  r('ig_send_media', 'instagram', 'IG Send API audio/video / sec', 'IG Send API ses/video / sn', 10, SEC, 613, TOO_MANY_API, 'business-messaging/messenger-platform/overview/rate-limiting.md:42'),
  r('ig_private_reply', 'instagram', 'IG Private Replies (post/reel) / hour', 'IG Private Replies (post/reel) / saat', 750, HOUR, 613, TOO_MANY_API, 'business-messaging/messenger-platform/overview/rate-limiting.md:48'),
  r('ig_private_reply_live', 'instagram', 'IG Private Replies (Live) / sec', 'IG Private Replies (Canlı) / sn', 100, SEC, 613, TOO_MANY_API, 'business-messaging/messenger-platform/overview/rate-limiting.md:47'),
  r('ig_publishing', 'instagram', 'IG Content Publishing / 24h', 'IG Content Publishing / 24sa', 50, DAY, 9, 'You reached maximum number of posts that is allowed to be published by Content Publishing API.', 'instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit.md:47', { subcode: 2207042, httpStatus: 400 }),

  // Marketing API limits
  r('ads_score_dev', 'ads', 'Ads score (dev tier, 300s decay)', 'Ads skoru (dev tier, 300sn decay)', 60, 300 * SEC, 17, 'User request limit reached', 'ads-commerce/marketing-api/overview/rate-limiting.md:28', { kind: 'score', blockMs: 300 * SEC, subcode: 2446079 }),
  r('ads_score_full', 'ads', 'Ads score (full tier, 300s decay)', 'Ads skoru (full tier, 300sn decay)', 9000, 300 * SEC, 17, 'User request limit reached', 'ads-commerce/marketing-api/overview/rate-limiting.md:32', { kind: 'score', blockMs: 60 * SEC, subcode: 2446079 }),
  r('ads_qps', 'ads', 'Ads mutations QPS / sec', 'Ads mutation QPS / sn', 100, SEC, 613, 'Your ad account has exceeded the maximum allowed rate of mutation requests.', 'ads-commerce/marketing-api/overview/rate-limiting.md:43', { subcode: 5044001 }),
  r('ads_object_edit', 'ads', 'Ads concurrent edit (1 / 30s)', 'Ads eşzamanlı düzenleme (1 / 30sn)', 1, 30 * SEC, 613, TOO_MANY_API, 'ads-commerce/marketing-api/overview/rate-limiting.md:66', { subcode: 4841018 }),
  r('ads_spend_cap', 'ads', 'Ads spend_cap edits / 24h', 'Ads spend_cap düzenleme / 24sa', 10, DAY, 17, 'You can only change your account spending limit 10 times per day. Please wait to make more changes.', 'ads-commerce/marketing-api/overview/rate-limiting.md:115', { subcode: 1885172 }),
  r('ads_adset_budget', 'ads', 'Ad set budget edits / hour', 'Ad set bütçe düzenleme / saat', 4, HOUR, 613, 'You can only change your ad set budget 4 times per hour. Please wait to make more changes.', 'ads-commerce/marketing-api/overview/rate-limiting.md:125', { subcode: 1487632 }),
  r('buc_ads_management', 'ads', 'BUC ads_management (dev base) / hour', 'BUC ads_management (dev taban) / saat', 300, HOUR, 80004, 'There have been too many calls to this ad-account. Wait a bit and try again. For more info, please refer to /docs/graph-api/overview/rate-limiting#ads-management.', 'ads-commerce/marketing-api/overview/rate-limiting.md:103'),
  r('buc_custom_audience', 'ads', 'BUC custom_audience (dev base) / hour', 'BUC custom_audience (dev taban) / saat', 5000, HOUR, 80003, 'There have been too many calls to this ad-account. Wait a bit and try again. For more info, please refer to /docs/graph-api/overview/rate-limiting#custom-audience.', 'ads-commerce/marketing-api/overview/rate-limiting.md:104'),
  r('buc_ads_insights', 'ads', 'BUC ads_insights (dev base) / hour', 'BUC ads_insights (dev taban) / saat', 600, HOUR, 4, 'There have been too many calls from this app. Wait a bit and try again.', 'ads-commerce/marketing-api/overview/rate-limiting.md:85,105', { subcode: 1504022 }),

  // Catalog limits
  r('buc_catalog', 'catalog', 'Catalog Management / hour (base)', 'Catalog Management / saat (taban)', 20000, HOUR, 80009, 'There have been too many calls to this Catalog account. Wait a bit and try again. For more info, please refer to /docs/graph-api/overview/rate-limiting.', 'ads-commerce/marketing-api/overview/rate-limiting.md:106'),
  r('buc_catalog_batch', 'catalog', 'Catalog Batch / hour (base)', 'Catalog Batch / saat (taban)', 200, HOUR, 80014, 'There have been too many calls for the batch uploads to this catalog account. Wait a bit and try again. For more info, please refer to /docs/graph-api/overview/rate-limiting#catalog.', 'ads-commerce/marketing-api/overview/rate-limiting.md:107'),
];

export const DEFAULT_RULE_MAP = new Map<string, LimitRuleConfig>(DEFAULT_LIMIT_RULES.map((rule) => [rule.key, rule]));

// Helper formulas from ads-commerce/marketing-api/overview/rate-limiting.md:103-107
export function computeAdsBucLimit(
  kind: 'ads_management' | 'custom_audience' | 'ads_insights',
  tier: 'development_access' | 'standard_access',
  activeCount: number,
): number {
  const safeCount = Math.max(0, activeCount);
  if (kind === 'ads_management') return (tier === 'standard_access' ? 100000 : 300) + 40 * safeCount;
  if (kind === 'custom_audience') return Math.min(700000, (tier === 'standard_access' ? 190000 : 5000) + 40 * safeCount);
  return (tier === 'standard_access' ? 190000 : 600) + 400 * safeCount;
}

export function computeCatalogBucLimit(kind: 'management' | 'batch', uniqueUsers: number): number {
  const logTerm = Math.log2(Math.max(1, uniqueUsers));
  return kind === 'batch' ? Math.floor(200 + 200 * logTerm) : Math.floor(20000 + 20000 * logTerm);
}
