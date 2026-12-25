// Control routes under /_sim/login/* serving authoritative catalogs from the engine
// so the UI never maintains duplicate short lists of webhook fields or permissions.
// docs: graph-api/webhooks/getting-started.md
// docs: development/permissions.md
import type { OutgoingResponse, RequestContext, Route } from '../../core/types.ts';
import { VALID_SUBSCRIPTION_FIELDS, VALID_SUBSCRIPTION_OBJECTS } from './subscriptions.ts';
import { buildSampleWebhookPayload, hasSamplePayload } from './webhook-samples.ts';

// All 86 permissions extracted from Meta permissions documentation (development/permissions), grouped by product area.
export const PERMISSION_GROUPS: ReadonlyArray<{ group: string; permissions: readonly string[] }> = [
  {
    group: 'pages',
    permissions: [
      'pages_show_list', 'pages_messaging', 'pages_manage_metadata', 'pages_read_engagement',
      'pages_read_user_content', 'pages_manage_posts', 'pages_manage_engagement', 'pages_manage_ads',
      'pages_manage_cta', 'pages_manage_instant_articles', 'pages_events', 'pages_utility_messaging',
      'pages_user_gender', 'pages_user_locale', 'pages_user_timezone', 'marketing_messages_messenger',
      'paid_marketing_messages', 'read_insights', 'leads_retrieval', 'publish_video', 'live_shopping_manage_video',
    ],
  },
  {
    group: 'instagram',
    permissions: [
      'instagram_basic', 'instagram_manage_messages', 'instagram_manage_comments', 'instagram_manage_contents',
      'instagram_manage_engagement', 'instagram_manage_events', 'instagram_manage_insights',
      'instagram_manage_upcoming_events', 'instagram_content_publish', 'instagram_shopping_tag_products',
      'instagram_branded_content_ads_brand', 'instagram_branded_content_brand', 'instagram_branded_content_creator',
      'instagram_creator_marketplace_discovery', 'instagram_creator_marketplace_messaging',
      'instagram_business_basic', 'instagram_business_content_publish', 'instagram_business_manage_comments',
      'instagram_business_manage_messages',
    ],
  },
  {
    group: 'whatsapp',
    permissions: [
      'whatsapp_business_management', 'whatsapp_business_messaging', 'whatsapp_business_manage_events',
    ],
  },
  {
    group: 'ads',
    permissions: [
      'ads_management', 'ads_read', 'ads_mcp_management', 'attribution_read',
      'read_audience_network_insights', 'facebook_branded_content_ads_brand',
      'facebook_creator_marketplace_discovery',
    ],
  },
  {
    group: 'business',
    permissions: [
      'business_management', 'catalog_management', 'commerce_account_manage_orders',
      'commerce_account_read_orders', 'commerce_account_read_reports', 'commerce_account_read_settings',
      'commerce_manage_accounts', 'manage_app_solution', 'manage_fundraisers',
    ],
  },
  {
    group: 'login',
    permissions: [
      'public_profile', 'email', 'user_age_range', 'user_birthday', 'user_friends',
      'user_gender', 'user_hometown', 'user_likes', 'user_link', 'user_location',
      'user_messenger_contact', 'user_photos', 'user_posts', 'user_videos', 'gaming_user_locale',
    ],
  },
  {
    group: 'threads',
    permissions: [
      'threads_basic', 'threads_business_basic', 'threads_content_publish', 'threads_delete',
      'threads_keyword_search', 'threads_location_tagging', 'threads_manage_insights',
      'threads_manage_mentions', 'threads_manage_replies', 'threads_profile_discovery',
      'threads_read_replies', 'threads_share_to_instagram',
    ],
  },
];

function handleWebhookCatalog(ctx: RequestContext): OutgoingResponse {
  const objects = [...VALID_SUBSCRIPTION_OBJECTS].map((object) => {
    const rawSet = VALID_SUBSCRIPTION_FIELDS[object];
    const fields = rawSet
      ? [...rawSet].sort().map((name) => ({ name, version: ctx.spec.latestVersion, has_sample: hasSamplePayload(object, name) }))
      : [];
    return {
      object,
      fields,
      with_sample: fields.filter((f) => f.has_sample).length,
      without_sample: fields.filter((f) => !f.has_sample).length,
    };
  });
  const totalWith = objects.reduce((acc, o) => acc + o.with_sample, 0);
  const totalWithout = objects.reduce((acc, o) => acc + o.without_sample, 0);
  return {
    status: 200,
    body: {
      version: ctx.spec.latestVersion,
      totals: { objects: objects.length, fields: totalWith + totalWithout, with_sample: totalWith, without_sample: totalWithout },
      objects,
    },
  };
}

function handlePermissionsCatalog(): OutgoingResponse {
  const total = PERMISSION_GROUPS.reduce((acc, g) => acc + g.permissions.length, 0);
  return { status: 200, body: { total, groups: PERMISSION_GROUPS } };
}

async function handleTestWebhookSample(ctx: RequestContext): Promise<OutgoingResponse> {
  const appId = typeof ctx.req.params.app_id === 'string' ? ctx.req.params.app_id.trim() : '';
  const object = typeof ctx.req.params.object === 'string' ? ctx.req.params.object.trim().toLowerCase() : '';
  const field = typeof ctx.req.params.field === 'string' ? ctx.req.params.field.trim() : '';
  const objectId = typeof ctx.req.params.object_id === 'string' && ctx.req.params.object_id.trim()
    ? ctx.req.params.object_id.trim()
    : appId;
  if (!appId || !ctx.store.getApp(appId)) {
    return { status: 404, body: { error: { code: 'not_found', message: 'Application not found' } } };
  }
  const payload = buildSampleWebhookPayload(object, field, objectId, ctx.clock.nowSeconds());
  if (!payload) {
    return { status: 400, body: { error: { code: 'no_sample', message: `No documented sample payload for ${object}:${field}` } } };
  }
  const deliveries = await ctx.webhooks.dispatch({ object, objectId, field, appId, payload });
  return { status: 200, body: { ok: true, object, field, deliveries } };
}

export function buildLoginManageControlRoutes(): Route[] {
  return [
    { method: 'GET', pattern: '/webhook-catalog', handler: handleWebhookCatalog },
    { method: 'GET', pattern: '/permissions-catalog', handler: handlePermissionsCatalog },
    { method: 'POST', pattern: '/webhooks/test', handler: handleTestWebhookSample },
  ];
}
