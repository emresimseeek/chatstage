// Documented Meta webhook sample payloads per subscription object and field.
// Only fields with a documented payload shape in Meta's webhook reference are included;
// unlisted fields return null so the UI disables the Test button honestly.
// docs: graph-api/webhooks/getting-started.md
// docs: business-messaging/whatsapp/webhooks/reference/messages.md
// docs: business-messaging/whatsapp/webhooks/reference/account_update.md
// docs: business-messaging/messenger-platform/webhooks.md
// docs: pages-api/webhooks-for-pages.md
// docs: instagram-platform/webhooks.md

export type SampleBuilder = (objectId: string, nowSec: number) => Record<string, unknown>;

const waEnvelope = (objectId: string, nowSec: number, field: string, value: Record<string, unknown>) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: objectId, time: nowSec, changes: [{ field, value }] }],
});

const pageChangeEnvelope = (objectId: string, nowSec: number, field: string, value: Record<string, unknown>) => ({
  object: 'page',
  entry: [{ id: objectId, time: nowSec, changes: [{ field, value }] }],
});

const pageMessagingEnvelope = (objectId: string, nowSec: number, event: Record<string, unknown>) => ({
  object: 'page',
  entry: [{ id: objectId, time: nowSec * 1000, messaging: [event] }],
});

const igChangeEnvelope = (objectId: string, nowSec: number, field: string, value: Record<string, unknown>) => ({
  object: 'instagram',
  entry: [{ id: objectId, time: nowSec, changes: [{ field, value }] }],
});

const igMessagingEnvelope = (objectId: string, nowSec: number, event: Record<string, unknown>) => ({
  object: 'instagram',
  entry: [{ id: objectId, time: nowSec * 1000, messaging: [event] }],
});

const WA_META = { display_phone_number: '15550100070', phone_number_id: '100000000070' };

export const WEBHOOK_SAMPLE_BUILDERS: Record<string, SampleBuilder> = {
  // WhatsApp Business Account
  'whatsapp_business_account:messages': (id, t) => waEnvelope(id, t, 'messages', {
    messaging_product: 'whatsapp',
    metadata: WA_META,
    contacts: [{ profile: { name: 'Sample Customer' }, wa_id: '15550100099' }],
    messages: [{ from: '15550100099', id: `wamid.sample_${t}`, timestamp: String(t), text: { body: 'Hello, I have a question about my order.' }, type: 'text' }],
  }),
  'whatsapp_business_account:calls': (id, t) => waEnvelope(id, t, 'calls', {
    messaging_product: 'whatsapp',
    metadata: WA_META,
    calls: [{ id: `wacid.sample_${t}`, to: '15550100070', from: '15550100099', timestamp: String(t), event: 'connect', direction: 'USER_INITIATED' }],
  }),
  'whatsapp_business_account:account_alerts': (id, t) => waEnvelope(id, t, 'account_alerts', {
    entity_type: 'BUSINESS', entity_id: id, alert_severity: 'WARNING', alert_status: 'ACTIVE', alert_type: 'INCREASED_CAPABILITIES_ELIGIBILITY_DEFERRED', alert_description: 'Sample account alert notification.',
  }),
  'whatsapp_business_account:account_review_update': (id, t) => waEnvelope(id, t, 'account_review_update', {
    decision: 'APPROVED',
  }),
  'whatsapp_business_account:account_settings_update': (id, t) => waEnvelope(id, t, 'account_settings_update', {
    calling: { status: 'ENABLED', call_icon_visibility: 'DEFAULT', callback_permission_status: 'ENABLED' },
  }),
  'whatsapp_business_account:account_update': (id, t) => waEnvelope(id, t, 'account_update', {
    phone_number: '15550100070', event: 'VERIFIED_ACCOUNT', waba_info: { waba_id: id, owner_business_id: '100000000010' },
  }),
  'whatsapp_business_account:business_capability_update': (id, t) => waEnvelope(id, t, 'business_capability_update', {
    max_daily_conversation_per_phone: 1000, max_phone_numbers_per_business: 2,
  }),
  'whatsapp_business_account:business_status_update': (id, t) => waEnvelope(id, t, 'business_status_update', {
    business_id: '100000000010', status: 'APPROVED',
  }),
  'whatsapp_business_account:flows': (id, t) => waEnvelope(id, t, 'flows', {
    event: 'FLOW_STATUS_CHANGE', flow_id: '100000000901', old_status: 'DRAFT', new_status: 'PUBLISHED',
  }),
  'whatsapp_business_account:history': (id, t) => waEnvelope(id, t, 'history', {
    messaging_product: 'whatsapp', metadata: WA_META, history: [{ metadata: { phase: 0, chunk_order: 1, progress: 100 }, threads: [] }],
  }),
  'whatsapp_business_account:message_echoes': (id, t) => waEnvelope(id, t, 'message_echoes', {
    messaging_product: 'whatsapp', metadata: WA_META, message_echoes: [{ from: '15550100070', to: '15550100099', id: `wamid.echo_${t}`, timestamp: String(t), type: 'text', text: { body: 'Sample echoed message' } }],
  }),
  'whatsapp_business_account:message_template_components_update': (id, t) => waEnvelope(id, t, 'message_template_components_update', {
    message_template_id: 100000000501, message_template_name: 'order_update', message_template_language: 'en_US', message_template_element: 'Your order is ready.',
  }),
  'whatsapp_business_account:message_template_quality_update': (id, t) => waEnvelope(id, t, 'message_template_quality_update', {
    previous_quality_score: 'GREEN', new_quality_score: 'YELLOW', message_template_id: 100000000501, message_template_name: 'order_update', message_template_language: 'en_US',
  }),
  'whatsapp_business_account:message_template_status_update': (id, t) => waEnvelope(id, t, 'message_template_status_update', {
    event: 'APPROVED', message_template_id: 100000000501, message_template_name: 'order_update', message_template_language: 'en_US', reason: 'NONE',
  }),
  'whatsapp_business_account:messaging_handovers': (id, t) => waEnvelope(id, t, 'messaging_handovers', {
    messaging_product: 'whatsapp', metadata: WA_META, control_passed: { recipient_id: '15550100099', new_owner_app_id: '100000000020', metadata: 'sample' },
  }),
  'whatsapp_business_account:phone_number_name_update': (id, t) => waEnvelope(id, t, 'phone_number_name_update', {
    display_phone_number: '15550100070', decision: 'APPROVED', requested_verified_name: 'Example Retail', rejection_reason: null,
  }),
  'whatsapp_business_account:phone_number_quality_update': (id, t) => waEnvelope(id, t, 'phone_number_quality_update', {
    display_phone_number: '15550100070', event: 'FLAGGED', current_limit: 'TIER_1K',
  }),
  'whatsapp_business_account:security': (id, t) => waEnvelope(id, t, 'security', {
    display_phone_number: '15550100070', event: 'PIN_CHANGED', requester: 'admin@example.invalid',
  }),
  'whatsapp_business_account:template_category_update': (id, t) => waEnvelope(id, t, 'template_category_update', {
    message_template_id: 100000000501, message_template_name: 'order_update', message_template_language: 'en_US', previous_category: 'UTILITY', new_category: 'MARKETING',
  }),
  'whatsapp_business_account:user_preferences': (id, t) => waEnvelope(id, t, 'user_preferences', {
    messaging_product: 'whatsapp', metadata: WA_META, user_preferences: [{ wa_id: '15550100099', detail: 'User stopped marketing messages.', category: 'marketing_messages', value: 'stop', timestamp: String(t) }],
  }),

  // Page / Messenger
  'page:messages': (id, t) => pageMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, timestamp: t * 1000, message: { mid: `m_sample_${t}`, text: 'Hello from sample Messenger event.' },
  }),
  'page:messaging_postbacks': (id, t) => pageMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, timestamp: t * 1000, postback: { title: 'Get started', payload: 'GET_STARTED', mid: `m_pb_${t}` },
  }),
  'page:messaging_optins': (id, t) => pageMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, timestamp: t * 1000, optin: { ref: 'sample_optin_ref', type: 'one_time_notif_req' },
  }),
  'page:messaging_referrals': (id, t) => pageMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, timestamp: t * 1000, referral: { ref: 'sample_ref', source: 'SHORTLINK', type: 'OPEN_THREAD' },
  }),
  'page:messaging_handovers': (id, t) => pageMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, timestamp: t * 1000, pass_thread_control: { new_owner_app_id: '100000000020', metadata: 'sample_handover' },
  }),
  'page:message_deliveries': (id, t) => pageMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, delivery: { mids: [`m_sample_${t}`], watermark: t * 1000 },
  }),
  'page:message_reads': (id, t) => pageMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, read: { watermark: t * 1000 },
  }),
  'page:message_echoes': (id, t) => pageMessagingEnvelope(id, t, {
    sender: { id }, recipient: { id: '15550100099' }, timestamp: t * 1000, message: { is_echo: true, app_id: 100000000020, mid: `m_echo_${t}`, text: 'Sample echoed reply.' },
  }),
  'page:message_edits': (id, t) => pageMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, timestamp: t * 1000, message_edit: { mid: `m_sample_${t}`, text: 'Edited sample message', num_edit: 1 },
  }),
  'page:message_reactions': (id, t) => pageMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, timestamp: t * 1000, reaction: { mid: `m_sample_${t}`, action: 'react', reaction: 'love', emoji: '❤' },
  }),
  'page:standby': (id, t) => ({
    object: 'page', entry: [{ id, time: t * 1000, standby: [{ sender: { id: '15550100099' }, recipient: { id }, timestamp: t * 1000, message: { mid: `m_stby_${t}`, text: 'Sample standby message.' } }] }],
  }),
  'page:feed': (id, t) => pageChangeEnvelope(id, t, 'feed', {
    item: 'post', verb: 'add', post_id: `${id}_${t}`, from: { id: '15550100099', name: 'Sample Visitor' }, message: 'Sample feed post.', created_time: t, is_hidden: false,
  }),
  'page:mention': (id, t) => pageChangeEnvelope(id, t, 'mention', {
    item: 'post', verb: 'add', post_id: `${id}_${t}`, message: 'Sample page mention.', created_time: t,
  }),
  'page:leadgen': (id, t) => pageChangeEnvelope(id, t, 'leadgen', {
    ad_id: '100000000801', form_id: '100000000301', leadgen_id: `lead_${t}`, created_time: t, page_id: id,
  }),
  'page:inbox_labels': (id, t) => pageChangeEnvelope(id, t, 'inbox_labels', {
    label_id: '100000000601', page_label_name: 'VIP', action: 'add',
  }),
  'page:calls': (id, t) => ({
    object: 'page',
    entry: [{
      id,
      time: t,
      calls: [{
        id: `c_sample_${t}`,
        to: id,
        from: '15550100099',
        event: 'connect',
        timestamp: t,
        call_direction: 'user_initiated',
      }],
    }],
  }),
  'page:call_permission_reply': (id, t) => ({
    object: 'page',
    entry: [{
      sender: { id: '15550100099' },
      recipient: { id },
      timestamp: t,
      call_permission_reply: { response: 'approve', expiration_timestamp: t + 7 * 86400 },
    }],
  }),
  'page:call_settings_update': (id, t) => ({
    object: 'page',
    entry: [{
      id,
      time: t,
      call_settings: { audio_enabled: true, icon_enabled: true, call_routing: 'PARTNERS' },
    }],
  }),

  // Instagram
  'instagram:messages': (id, t) => igMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, timestamp: t * 1000, message: { mid: `ig_mid_${t}`, text: 'Hello from Instagram DM!' },
  }),
  'instagram:messaging_seen': (id, t) => igMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, timestamp: t * 1000, read: { mid: `ig_mid_${t}` },
  }),
  'instagram:messaging_postbacks': (id, t) => igMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, timestamp: t * 1000, postback: { mid: `ig_pb_${t}`, title: 'View catalog', payload: 'VIEW_CATALOG' },
  }),
  'instagram:messaging_referral': (id, t) => igMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, timestamp: t * 1000, referral: { ref: 'sample_ig_ref', source: 'ADS', type: 'OPEN_THREAD' },
  }),
  'instagram:messaging_handover': (id, t) => igMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, timestamp: t * 1000, pass_thread_control: { new_owner_app_id: '100000000020', metadata: 'sample' },
  }),
  'instagram:message_reactions': (id, t) => igMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, timestamp: t * 1000, reaction: { mid: `ig_mid_${t}`, action: 'react', reaction: 'love', emoji: '❤' },
  }),
  'instagram:message_edit': (id, t) => igMessagingEnvelope(id, t, {
    sender: { id: '15550100099' }, recipient: { id }, timestamp: t * 1000, message_edit: { mid: `ig_mid_${t}`, text: 'Edited IG message', num_edit: 1 },
  }),
  'instagram:comments': (id, t) => igChangeEnvelope(id, t, 'comments', {
    from: { id: '15550100099', username: 'sample_user' }, id: `ig_c_${t}`, text: 'Great photo!', media: { id: '17900000000000001', media_product_type: 'FEED' },
  }),
  'instagram:live_comments': (id, t) => igChangeEnvelope(id, t, 'live_comments', {
    from: { id: '15550100099', username: 'sample_user' }, id: `ig_lc_${t}`, text: 'Hello from live!', media: { id: '17900000000000002', media_product_type: 'LIVE' },
  }),
  'instagram:mentions': (id, t) => igChangeEnvelope(id, t, 'mentions', {
    media_id: '17900000000000001', comment_id: `ig_c_${t}`,
  }),
  'instagram:story_insights': (id, t) => igChangeEnvelope(id, t, 'story_insights', {
    media_id: '17900000000000002', impressions: 42, reach: 38, taps_forward: 12, taps_back: 2, exits: 4, replies: 1,
  }),

  // Ad Account
  'ad_account:in_process_ad_objects': (id, t) => ({
    object: 'ad_account', entry: [{ id, time: t, changes: [{ field: 'in_process_ad_objects', value: { id: '100000000801', level: 'AD', status: 'PENDING_REVIEW' } }] }],
  }),
  'ad_account:with_issues_ad_objects': (id, t) => ({
    object: 'ad_account', entry: [{ id, time: t, changes: [{ field: 'with_issues_ad_objects', value: { id: '100000000801', level: 'AD', status: 'DISAPPROVED' } }] }],
  }),

  // User & Permissions
  'user:email': (id, t) => ({
    object: 'user', entry: [{ id, uid: id, time: t, changed_fields: ['email'], changes: [{ field: 'email', value: 'sample@example.invalid' }] }],
  }),
  'user:name': (id, t) => ({
    object: 'user', entry: [{ id, uid: id, time: t, changed_fields: ['name'], changes: [{ field: 'name', value: 'Sample User' }] }],
  }),
  'permissions:connected': (id, t) => ({
    object: 'permissions', entry: [{ id, uid: id, time: t, changed_fields: ['connected'], changes: [{ field: 'connected', value: { verb: 'connected', target_ids: [id] } }] }],
  }),
  'permissions:revoked': (id, t) => ({
    object: 'permissions', entry: [{ id, uid: id, time: t, changed_fields: ['revoked'], changes: [{ field: 'revoked', value: { verb: 'revoked', target_ids: [id] } }] }],
  }),
  'permissions:granted': (id, t) => ({
    object: 'permissions', entry: [{ id, uid: id, time: t, changed_fields: ['granted'], changes: [{ field: 'granted', value: { verb: 'granted', target_ids: [id] } }] }],
  }),
};

export function buildSampleWebhookPayload(object: string, field: string, objectId: string, nowSec: number): Record<string, unknown> | null {
  const builder = WEBHOOK_SAMPLE_BUILDERS[`${object.toLowerCase()}:${field}`];
  return builder ? builder(objectId, nowSec) : null;
}

export function hasSamplePayload(object: string, field: string): boolean {
  return Object.hasOwn(WEBHOOK_SAMPLE_BUILDERS, `${object.toLowerCase()}:${field}`);
}
