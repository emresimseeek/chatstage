// Application webhook subscription field validation and /app/uploads alias handler.
// docs: graph-api/webhooks/getting-started.md
// docs: instagram-platform/content-publishing/resumable-uploads.md
import { GraphError, invalidParameter, missingPermission } from '../../core/errors.ts';
import type { OutgoingResponse, RequestContext } from '../../core/types.ts';

export const VALID_SUBSCRIPTION_OBJECTS = new Set([
  'user',
  'page',
  'permissions',
  'payments',
  'instagram',
  'whatsapp_business_account',
  'ad_account',
  'application',
  'workplace_security',
  'certificate_transparency',
  'group',
  'link',
  'messenger_bot',
  'threads',
  'product_catalog',
]);

// Documented webhook fields per subscription object (observed real API returns 1/1929002 on invalid fields).
export const VALID_SUBSCRIPTION_FIELDS: Record<string, ReadonlySet<string>> = {
  page: new Set([
    'messages', 'messaging_postbacks', 'messaging_optins', 'messaging_optouts',
    'messaging_referrals', 'messaging_handovers', 'messaging_policy_enforcement',
    'messaging_account_linking', 'messaging_checkout_updates', 'messaging_customer_information',
    'messaging_feedback', 'messaging_game_plays', 'messaging_payments', 'messaging_pre_checkouts',
    'message_deliveries', 'message_reads', 'message_echoes', 'message_edits',
    'message_reactions', 'message_context', 'standby', 'feed', 'mention', 'leadgen',
    'leadgen_fat', 'name', 'picture', 'phone', 'website', 'hours', 'description',
    'emails', 'company_overview', 'general_info', 'personal_info', 'inbox_labels',
    'marketing_message_deliveries', 'marketing_message_reads', 'marketing_message_echoes',
    'marketing_message_clicks', 'messaging_integrity', 'calls', 'call_permission_reply', 'call_settings_update',
    'response_feedback', 'send_cart', 'group_feed', 'live_videos', 'videos',
  ]),
  instagram: new Set([
    'comments', 'live_comments', 'mentions', 'story_insights', 'messages',
    'messaging_seen', 'messaging_postbacks', 'messaging_optins', 'messaging_referral',
    'messaging_handover', 'messaging_integrity', 'message_reactions', 'message_edit',
    'messaging_reactions', 'standby', 'creator_marketplace_invited_creator_onboarding',
    'creator_marketplace_projects', 'response_feedback',
  ]),
  whatsapp_business_account: new Set([
    'messages', 'calls', 'account_alerts', 'account_review_update',
    'account_settings_update', 'account_update', 'business_capability_update',
    'business_status_update', 'flows', 'group_lifecycle_update',
    'group_participants_update', 'group_settings_update', 'group_status_update',
    'history', 'message_echoes', 'message_template_components_update',
    'message_template_quality_update', 'message_template_status_update',
    'messaging_handovers', 'partner_solutions', 'payment_configuration_update',
    'phone_number_name_update', 'phone_number_quality_update', 'security',
    'smb_app_state_sync', 'smb_message_echoes', 'template_category_update',
    'user_preferences', 'tracking_events',
  ]),
  ad_account: new Set([
    'in_process_ad_objects', 'with_issues_ad_objects', 'subscriptions',
  ]),
  user: new Set([
    'email', 'about', 'birthday', 'books', 'favorite_athletes', 'favorite_teams',
    'feed', 'friends', 'gender', 'hometown', 'inspirational_people', 'languages',
    'likes', 'location', 'movies', 'music', 'name', 'permissions', 'photos',
    'pic', 'pic_big', 'pic_big_https', 'pic_https', 'pic_small', 'pic_small_https',
    'pic_square', 'pic_square_https', 'picture', 'quotes', 'relationship_status',
    'religion', 'significant_other', 'status', 'television', 'videos', 'website',
  ]),
  permissions: new Set(['connected', 'revoked', 'granted']),
};

export function assertValidSubscriptionFields(object: string, fields: readonly string[]): void {
  const allowed = VALID_SUBSCRIPTION_FIELDS[object.toLowerCase()];
  if (!allowed || fields.length === 0) return;
  const bad = fields.filter((f) => !allowed.has(f));
  if (bad.length > 0) {
    // Observed on the real API, December 2026: unknown webhook field returns 400 code 1 / subcode 1929002.
    throw new GraphError({
      status: 400,
      code: 1,
      subcode: 1929002,
      type: 'OAuthException',
      message: 'An unknown error occurred',
      userTitle: 'Invalid Permissions',
      userMessage: 'You could not subscribe to some of the fields requested due to a permissions error.',
      isTransient: false,
    });
  }
}

export function missingCallbackUrlError(): GraphError {
  // Observed on the real API, December 2026: exact message without (#100) prefix.
  return new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message: 'Missing callback_url',
  });
}

export function wabaSubscribedAppsDeniedError(): GraphError {
  // Observed on the real API, December 2026: Page token on /{waba}/subscribed_apps returns 403/200.
  return new GraphError({
    status: 403,
    code: 200,
    type: 'OAuthException',
    message: '(#200) You do not have permission to access this field.',
  });
}

/** Handles POST /app/uploads alias (observed real API accepts empty body and returns { id: "upload:..." }). */
export function handleAppUploadsAlias(ctx: RequestContext): OutgoingResponse {
  const appId = ctx.app?.id ?? ctx.token?.appId;
  if (!appId || !ctx.store.getApp(appId)) {
    throw missingPermission('valid app token');
  }
  const rawFileLen = ctx.req.params.file_length;
  let fileLength = 0;
  if (rawFileLen !== undefined && rawFileLen !== null && rawFileLen !== '') {
    const parsed = typeof rawFileLen === 'number'
      ? rawFileLen
      : (typeof rawFileLen === 'string' && /^\d+$/.test(rawFileLen.trim()) ? Number.parseInt(rawFileLen.trim(), 10) : Number.NaN);
    if (!Number.isFinite(parsed)) {
      throw invalidParameter('Param file_length must be a number', 'file_length');
    }
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw invalidParameter('file_length must be a positive integer.', 'file_length');
    }
    fileLength = parsed;
  }
  const fileType = typeof ctx.req.params.file_type === 'string' ? ctx.req.params.file_type.trim() : 'application/octet-stream';
  const fileName = typeof ctx.req.params.file_name === 'string' ? ctx.req.params.file_name.trim() : 'upload.bin';
  const sessionId = `upload:${ctx.ids.nextOpaque('sess')}`;
  const now = ctx.clock.nowMs();
  ctx.store.putObject({
    id: sessionId,
    type: 'WhatsAppUploadSession',
    fields: {
      id: sessionId,
      app_id: appId,
      file_length: fileLength,
      file_type: fileType,
      file_name: fileName,
      chunks_base64: '',
      file_offset: 0,
      completed: false,
      created_at: now,
    },
    created: now,
    updated: now,
    deleted: false,
  });
  return { status: 200, body: { id: sessionId } };
}
