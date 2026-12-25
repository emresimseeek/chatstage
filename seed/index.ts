// Default starting world with visibly invented IDs, names, phone numbers and tokens.
import type { SimContext } from '../src/core/types.ts';
import { resolveSeedMode, setSeedMode, type SeedMode } from './mode.ts';

export { getSeedMode, isMinimalSeed, resolveSeedMode, setSeedMode, type SeedMode } from './mode.ts';

export const SEED_IDS = {
  businessId: '100000000010',
  appId: '100000000020',
  userId: '100000000030',
  pageId: '100000000040',
  igUserId: '100000000050',
  wabaId: '100000000060',
  phoneId: '100000000070',
  adAccountId: 'act_100000000080',
  customerOneId: '100000000091',
  customerTwoId: '100000000092',
} as const;

export const SEED_SECRETS = {
  appSecret: 'sim-app-secret-0001',
  userToken: 'sim-user-token-0001',
  pageToken: 'sim-page-token-0001',
  /** Local mode only: a Page token whose user declined reading and lead permissions. */
  limitedPageToken: 'sim-limited-page-token-0001',
  systemToken: 'sim-system-token-0001',
} as const;

function putSeedNode(ctx: SimContext, id: string, type: string, fields: Record<string, unknown>, now: number): void {
  ctx.store.putObject({ id, type, fields: { ...fields, id }, created: now, updated: now, deleted: false });
}

function seedObjects(ctx: SimContext, now: number): void {
  ctx.store.putApp({ id: SEED_IDS.appId, name: 'Example Local App', secret: SEED_SECRETS.appSecret, created: now });
  putSeedNode(ctx, SEED_IDS.appId, 'Application', { name: 'Example Local App', category: 'Business', link: 'https://example.invalid/app' }, now);
  putSeedNode(ctx, SEED_IDS.businessId, 'Business', {
    name: 'Example Retail Group',
    verification_status: 'verified',
    whatsapp_business_manager_messaging_limit: 'TIER_250',
  }, now);
  putSeedNode(ctx, SEED_IDS.userId, 'User', { name: 'Ada Example' }, now);
  putSeedNode(ctx, SEED_IDS.igUserId, 'IGUser', { username: 'example_retail', name: 'Example Retail' }, now);
  putSeedNode(ctx, SEED_IDS.pageId, 'Page', {
    name: 'Example Retail Page',
    category: 'Retail Company',
    category_list: [{ id: '2201', name: 'Retail Company' }],
    tasks: ['ANALYZE', 'ADVERTISE', 'MODERATE', 'CREATE_CONTENT', 'MANAGE'],
    access_token: SEED_SECRETS.pageToken,
    instagram_business_account: SEED_IDS.igUserId,
  }, now);
  putSeedNode(ctx, SEED_IDS.wabaId, 'WhatsAppBusinessAccount', {
    name: 'Example Retail Messaging', currency: 'USD', timezone_id: '0', message_template_namespace: 'sim_ns_0001',
  }, now);
  putSeedNode(ctx, SEED_IDS.phoneId, 'WhatsAppBusinessPhoneNumber', {
    display_phone_number: '+1 555-010-0070', verified_name: 'Example Retail', quality_rating: 'GREEN', status: 'CONNECTED',
    code_verification_status: 'VERIFIED', name_status: 'APPROVED', account_mode: 'SANDBOX', platform_type: 'CLOUD_API',
    messaging_limit_tier: 'TIER_250', whatsapp_business_manager_messaging_limit: 'TIER_250', is_official_business_account: false,
  }, now);
  putSeedNode(ctx, SEED_IDS.adAccountId, 'AdAccount', {
    account_id: '100000000080', name: 'Example Retail Ads', currency: 'USD', account_status: 1, timezone_name: 'UTC',
  }, now);
  putSeedNode(ctx, SEED_IDS.customerOneId, 'User', { name: 'Sample Customer One', wa_id: '15550100091', phone: '+1 555-010-0091' }, now);
  putSeedNode(ctx, SEED_IDS.customerTwoId, 'User', { name: 'Sample Customer Two', wa_id: '15550100092', phone: '+1 555-010-0092' }, now);
}

function seedConnections(ctx: SimContext): void {
  ctx.store.connect(SEED_IDS.userId, 'accounts', SEED_IDS.pageId);
  ctx.store.connect(SEED_IDS.userId, 'adaccounts', SEED_IDS.adAccountId);
  ctx.store.connect(SEED_IDS.userId, 'businesses', SEED_IDS.businessId);
  ctx.store.connect(SEED_IDS.businessId, 'owned_whatsapp_business_accounts', SEED_IDS.wabaId);
  ctx.store.connect(SEED_IDS.businessId, 'owned_pages', SEED_IDS.pageId);
  ctx.store.connect(SEED_IDS.businessId, 'owned_ad_accounts', SEED_IDS.adAccountId);
  ctx.store.connect(SEED_IDS.wabaId, 'phone_numbers', SEED_IDS.phoneId);
  ctx.store.connect(SEED_IDS.pageId, 'instagram_accounts', SEED_IDS.igUserId);
}

function seedGranularScopes(scopes: readonly string[]): Array<{ scope: string; target_ids?: string[] }> {
  const out: Array<{ scope: string; target_ids?: string[] }> = [];
  for (const scope of scopes) {
    if (scope.startsWith('pages_')) out.push({ scope, target_ids: [SEED_IDS.pageId] });
    else if (scope.startsWith('ads_')) out.push({ scope, target_ids: [SEED_IDS.adAccountId] });
    else if (scope.startsWith('whatsapp_business_')) out.push({ scope, target_ids: [SEED_IDS.wabaId] });
    else if (scope.startsWith('instagram_')) out.push({ scope, target_ids: [SEED_IDS.igUserId] });
    else if (scope === 'business_management') out.push({ scope, target_ids: [SEED_IDS.businessId] });
  }
  return out;
}

function seedTokens(ctx: SimContext, nowSec: number): void {
  const allScopes = [
    'public_profile', 'pages_show_list', 'pages_messaging', 'pages_manage_metadata', 'pages_read_engagement',
    'pages_manage_ads', 'page_events', 'leads_retrieval', 'catalog_management',
    'instagram_basic', 'instagram_manage_messages', 'instagram_manage_comments', 'instagram_content_publish',
    'whatsapp_business_management', 'whatsapp_business_messaging', 'whatsapp_business_manage_events',
    'business_management', 'ads_management', 'ads_read',
  ];
  // A Page token carries what its user granted; without the ad account permissions here, so that a refusal can be tried.
  const pageScopes = allScopes.filter((scope) => scope !== 'ads_management' && scope !== 'ads_read');
  const limitedPageScopes = [
    'pages_show_list', 'pages_messaging', 'pages_manage_metadata',
    'instagram_basic', 'instagram_manage_messages',
  ];
  ctx.store.putToken({
    token: SEED_SECRETS.userToken, appId: SEED_IDS.appId, type: 'user', userId: SEED_IDS.userId,
    scopes: allScopes, granularScopes: seedGranularScopes(allScopes),
    expiresAt: nowSec + 30 * 24 * 60 * 60, isValid: true, issuedAt: nowSec,
  });
  ctx.store.putToken({
    token: SEED_SECRETS.pageToken, appId: SEED_IDS.appId, type: 'page', userId: SEED_IDS.userId, pageId: SEED_IDS.pageId,
    scopes: pageScopes, granularScopes: seedGranularScopes(pageScopes),
    expiresAt: null, isValid: true, issuedAt: nowSec,
  });
  ctx.store.putToken({
    token: SEED_SECRETS.limitedPageToken, appId: SEED_IDS.appId, type: 'page', userId: SEED_IDS.userId, pageId: SEED_IDS.pageId,
    scopes: limitedPageScopes, granularScopes: seedGranularScopes(limitedPageScopes),
    expiresAt: null, isValid: true, issuedAt: nowSec,
  });
  ctx.store.putToken({
    token: SEED_SECRETS.systemToken, appId: SEED_IDS.appId, type: 'system_user', userId: SEED_IDS.userId,
    scopes: allScopes, granularScopes: seedGranularScopes(allScopes),
    expiresAt: null, isValid: true, issuedAt: nowSec,
  });
}

export function seedWorld(ctx: SimContext, mode?: SeedMode): void {
  const resolved = resolveSeedMode(mode);
  setSeedMode(ctx, resolved);
  seedObjects(ctx, ctx.clock.nowMs());
  seedConnections(ctx);
  seedTokens(ctx, ctx.clock.nowSeconds());
}
