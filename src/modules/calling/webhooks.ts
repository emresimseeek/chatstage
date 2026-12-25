// Meta webhook payload builders and dispatchers for calling events.
// docs: business-messaging/whatsapp/calling/reference.md#calling-api-webhooks
// docs: business-messaging/whatsapp/calling/user-initiated-calls.md
// docs: business-messaging/whatsapp/calling/business-initiated-calls.md
// docs: business-messaging/whatsapp/calling/call-settings.md#settings-update-webhooks
// docs: business-messaging/whatsapp/conversation-routing/calling-webhooks.md
import type { GraphObject, SimContext, WebhookDelivery } from '../../core/types.ts';
import { findCustomerByWaId, findWabaIdForPhone } from './store.ts';
import { normalizeDigits, type CallingRestriction, type CallingSettings, type StoredCall } from './types.ts';

function phoneDisplayDigits(phone: GraphObject): string {
  const raw = typeof phone.fields.display_phone_number === 'string' ? phone.fields.display_phone_number : phone.id;
  return normalizeDigits(raw) || phone.id;
}

function buildContactEntry(ctx: SimContext, waId: string): Record<string, unknown> {
  const user = findCustomerByWaId(ctx, waId);
  const name = typeof user?.fields.name === 'string' ? user.fields.name : 'WhatsApp User';
  const username = typeof user?.fields.username === 'string' ? user.fields.username : undefined;
  const userId = typeof user?.fields.bsuid === 'string' ? user.fields.bsuid : undefined;
  const parentUserId = typeof user?.fields.parent_bsuid === 'string' ? user.fields.parent_bsuid : undefined;
  return {
    profile: {
      name,
      ...(username ? { username } : {}),
    },
    wa_id: normalizeDigits(waId) || waId,
    ...(userId ? { user_id: userId } : {}),
    ...(parentUserId ? { parent_user_id: parentUserId } : {}),
  };
}

function wrapWabaWebhook(
  wabaId: string,
  field: string,
  value: Record<string, unknown>,
  timestampSec?: number,
): Record<string, unknown> {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: wabaId,
        ...(timestampSec !== undefined ? { time: timestampSec } : {}),
        changes: [{ field, value }],
      },
    ],
  };
}

function callEndpoints(call: StoredCall, businessDigits: string): { from: string; to: string; direction: string } {
  const contactDigits = normalizeDigits(call.contact) || call.contact;
  if (call.direction === 'in') {
    return { from: contactDigits, to: businessDigits, direction: 'USER_INITIATED' };
  }
  return { from: businessDigits, to: contactDigits, direction: 'BUSINESS_INITIATED' };
}

async function dispatchCallField(
  ctx: SimContext,
  wabaId: string,
  value: Record<string, unknown>,
  sendStandby: boolean,
): Promise<WebhookDelivery[]> {
  const primary = await ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: wabaId,
    field: 'calls',
    payload: wrapWabaWebhook(wabaId, 'calls', value),
  });
  if (sendStandby) {
    // docs: conversation-routing/calling-webhooks.md (standby copies on `standby` field)
    await ctx.webhooks.dispatch({
      object: 'whatsapp_business_account',
      objectId: wabaId,
      field: 'standby',
      payload: wrapWabaWebhook(wabaId, 'standby', value),
    });
  }
  return primary;
}

export async function sendCallConnectWebhook(
  ctx: SimContext,
  phone: GraphObject,
  call: StoredCall,
): Promise<WebhookDelivery[]> {
  const wabaId = findWabaIdForPhone(ctx, phone.id);
  const businessDigits = phoneDisplayDigits(phone);
  const { from, to, direction } = callEndpoints(call, businessDigits);
  const sdp = call.direction === 'in' ? call.sdp_offer : (call.sdp_answer ?? '');
  const sdpType = call.direction === 'in' ? 'offer' : 'answer';
  const contact = buildContactEntry(ctx, call.contact);
  const parentUserId = typeof contact.parent_user_id === 'string' ? contact.parent_user_id : undefined;
  const userId = typeof contact.user_id === 'string' ? contact.user_id : undefined;
  const callObj: Record<string, unknown> = {
    id: call.id,
    to,
    ...(call.direction === 'out' && userId ? { to_user_id: userId } : {}),
    ...(call.direction === 'out' && parentUserId ? { to_parent_user_id: parentUserId } : {}),
    from,
    ...(call.direction === 'in' && userId ? { from_user_id: userId } : {}),
    ...(call.direction === 'in' && parentUserId ? { from_parent_user_id: parentUserId } : {}),
    event: 'connect',
    timestamp: String(ctx.clock.nowSeconds()),
    direction,
    session: { sdp_type: sdpType, sdp },
    ...(call.direction === 'out' ? { connection: { webrtc: { sdp } } } : {}),
    ...(call.biz_opaque_callback_data ? { biz_opaque_callback_data: call.biz_opaque_callback_data } : {}),
    ...(call.deeplink_payload ? { deeplink_payload: call.deeplink_payload } : {}),
    ...(call.cta_payload ? { cta_payload: call.cta_payload } : {}),
  };
  const value: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: businessDigits, phone_number_id: phone.id },
    contacts: [contact],
    calls: [callObj],
  };
  // docs: conversation-routing/calling-webhooks.md (standby gets connect for USER_INITIATED only)
  return dispatchCallField(ctx, wabaId, value, call.direction === 'in');
}

export async function sendSipCallCreatedWebhook(
  ctx: SimContext,
  phone: GraphObject,
  call: StoredCall,
): Promise<WebhookDelivery[]> {
  const wabaId = findWabaIdForPhone(ctx, phone.id);
  const businessDigits = phoneDisplayDigits(phone);
  const { from, to, direction } = callEndpoints(call, businessDigits);
  const contact = buildContactEntry(ctx, call.contact);
  const userId = typeof contact.user_id === 'string' ? contact.user_id : undefined;
  const parentUserId = typeof contact.parent_user_id === 'string' ? contact.parent_user_id : undefined;
  // docs: calling/sip.md: SIP webhooks do not include SDP information
  const callObj: Record<string, unknown> = {
    id: call.id,
    to,
    ...(call.direction === 'out' && userId ? { to_user_id: userId } : {}),
    ...(call.direction === 'out' && parentUserId ? { to_parent_user_id: parentUserId } : {}),
    from,
    ...(call.direction === 'in' && userId ? { from_user_id: userId } : {}),
    ...(call.direction === 'in' && parentUserId ? { from_parent_user_id: parentUserId } : {}),
    event: 'call_created',
    timestamp: String(ctx.clock.nowSeconds()),
    direction,
    ...(call.biz_opaque_callback_data ? { biz_opaque_callback_data: call.biz_opaque_callback_data } : {}),
    ...(call.deeplink_payload ? { deeplink_payload: call.deeplink_payload } : {}),
    ...(call.cta_payload ? { cta_payload: call.cta_payload } : {}),
  };
  const value: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: businessDigits, phone_number_id: phone.id },
    contacts: [contact],
    calls: [callObj],
  };
  return dispatchCallField(ctx, wabaId, value, false);
}

export async function sendCallStatusWebhook(
  ctx: SimContext,
  phone: GraphObject,
  call: StoredCall,
  status: 'RINGING' | 'ACCEPTED' | 'REJECTED',
): Promise<WebhookDelivery[]> {
  const wabaId = findWabaIdForPhone(ctx, phone.id);
  const businessDigits = phoneDisplayDigits(phone);
  const contactDigits = normalizeDigits(call.contact) || call.contact;
  const contact = buildContactEntry(ctx, call.contact);
  const parentUserId = typeof contact.parent_user_id === 'string' ? contact.parent_user_id : undefined;
  const value: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: businessDigits, phone_number_id: phone.id },
    statuses: [
      {
        id: call.id,
        timestamp: String(ctx.clock.nowSeconds()),
        type: 'call',
        status,
        recipient_id: contactDigits,
        ...(typeof contact.user_id === 'string' ? { recipient_user_id: contact.user_id } : {}),
        ...(parentUserId ? { recipient_parent_user_id: parentUserId } : {}),
        ...(call.biz_opaque_callback_data ? { biz_opaque_callback_data: call.biz_opaque_callback_data } : {}),
      },
    ],
  };
  return dispatchCallField(ctx, wabaId, value, false);
}

export async function sendCallTerminateWebhook(
  ctx: SimContext,
  phone: GraphObject,
  call: StoredCall,
  status: 'COMPLETED' | 'FAILED',
  error?: { code: number; message: string; details?: string },
): Promise<WebhookDelivery[]> {
  const wabaId = findWabaIdForPhone(ctx, phone.id);
  const businessDigits = phoneDisplayDigits(phone);
  const { from, to, direction } = callEndpoints(call, businessDigits);
  const contact = buildContactEntry(ctx, call.contact);
  const userId = typeof contact.user_id === 'string' ? contact.user_id : undefined;
  const parentUserId = typeof contact.parent_user_id === 'string' ? contact.parent_user_id : undefined;
  const callObj: Record<string, unknown> = {
    id: call.id,
    to,
    ...(call.direction === 'out' && userId ? { to_user_id: userId } : {}),
    ...(call.direction === 'out' && parentUserId ? { to_parent_user_id: parentUserId } : {}),
    from,
    ...(call.direction === 'in' && userId ? { from_user_id: userId } : {}),
    ...(call.direction === 'in' && parentUserId ? { from_parent_user_id: parentUserId } : {}),
    event: 'terminate',
    direction,
    ...(call.biz_opaque_callback_data ? { biz_opaque_callback_data: call.biz_opaque_callback_data } : {}),
    timestamp: String(ctx.clock.nowSeconds()),
    status,
    ...(call.deeplink_payload ? { deeplink_payload: call.deeplink_payload } : {}),
    ...(call.cta_payload ? { cta_payload: call.cta_payload } : {}),
  };
  if (call.answered_at !== null && call.ended_at !== null) {
    const startSec = Math.floor(call.answered_at / 1000);
    const endSec = Math.floor(call.ended_at / 1000);
    callObj.start_time = String(startSec);
    callObj.end_time = String(endSec);
    callObj.duration = Math.max(0, endSec - startSec);
  }
  const value: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: businessDigits, phone_number_id: phone.id },
    contacts: [contact],
    calls: [callObj],
    ...(error ? {
      errors: [{
        code: error.code,
        message: error.message,
        href: 'https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/troubleshooting',
        error_data: { details: error.details ?? error.message },
      }],
    } : {}),
  };
  // docs: conversation-routing/calling-webhooks.md (standby gets terminate for both directions)
  return dispatchCallField(ctx, wabaId, value, true);
}

export async function sendCallPermissionReplyWebhook(
  ctx: SimContext,
  phone: GraphObject,
  input: {
    contact: string;
    response: 'accept' | 'reject';
    isPermanent?: boolean;
    expirationTimestampSec?: number;
    responseSource: 'user_action' | 'automatic';
    contextId?: string;
  },
): Promise<WebhookDelivery[]> {
  const wabaId = findWabaIdForPhone(ctx, phone.id);
  const businessDigits = phoneDisplayDigits(phone);
  const contactDigits = normalizeDigits(input.contact) || input.contact;
  const contact = buildContactEntry(ctx, input.contact);
  const parentUserId = typeof contact.parent_user_id === 'string' ? contact.parent_user_id : undefined;
  const reply: Record<string, unknown> = {
    response: input.response,
    ...(input.response === 'accept' ? { is_permanent: Boolean(input.isPermanent) } : {}),
    ...(input.response === 'accept' && !input.isPermanent && input.expirationTimestampSec !== undefined
      ? { expiration_timestamp: String(input.expirationTimestampSec) }
      : {}),
    response_source: input.responseSource,
  };
  const message: Record<string, unknown> = {
    from: contactDigits,
    ...(typeof contact.user_id === 'string' ? { from_user_id: contact.user_id } : {}),
    ...(parentUserId ? { from_parent_user_id: parentUserId } : {}),
    id: `wamid.${ctx.ids.nextOpaque('perm')}`,
    timestamp: String(ctx.clock.nowSeconds()),
    ...(input.contextId ? { context: { from: contactDigits, id: input.contextId } } : {}),
    type: 'interactive',
    interactive: {
      type: 'call_permission_reply',
      call_permission_reply: reply,
    },
  };
  const value: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: businessDigits, phone_number_id: phone.id },
    contacts: [contact],
    messages: [message],
  };
  const primary = await ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: wabaId,
    field: 'messages',
    payload: wrapWabaWebhook(wabaId, 'messages', value),
  });
  await ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: wabaId,
    field: 'standby',
    payload: wrapWabaWebhook(wabaId, 'standby', value),
  });
  return primary;
}

export async function sendSettingsUpdateWebhook(
  ctx: SimContext,
  phone: GraphObject,
  callingSettings: CallingSettings,
): Promise<WebhookDelivery[]> {
  const wabaId = findWabaIdForPhone(ctx, phone.id);
  const sanitizedSip = {
    status: callingSettings.sip.status,
    ...(callingSettings.sip.webhook_delivery !== undefined ? { webhook_delivery: callingSettings.sip.webhook_delivery } : {}),
    servers: callingSettings.sip.servers.map(({ sip_user_password: _hidden, ...rest }) => rest),
  };
  const value: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    timestamp: String(ctx.clock.nowSeconds()),
    type: 'phone_number_settings',
    phone_number_settings: {
      phone_number_id: phone.id,
      calling: {
        ...callingSettings,
        sip: sanitizedSip,
      },
    },
  };
  return ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: wabaId,
    field: 'account_settings_update',
    payload: wrapWabaWebhook(wabaId, 'account_settings_update', value),
  });
}

export async function sendAccountRestrictionWebhook(
  ctx: SimContext,
  phone: GraphObject,
  restrictions: readonly CallingRestriction[],
): Promise<WebhookDelivery[]> {
  const wabaId = findWabaIdForPhone(ctx, phone.id);
  const nowSec = ctx.clock.nowSeconds();
  const value: Record<string, unknown> = {
    phone_number: phoneDisplayDigits(phone),
    event: 'ACCOUNT_RESTRICTION',
    restriction_info: restrictions.map((r) => ({
      restriction_type: r.type,
      ...(r.expiration !== undefined ? { expiration: r.expiration } : {}),
      remediation: r.reason,
    })),
  };
  return ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: wabaId,
    field: 'account_update',
    payload: wrapWabaWebhook(wabaId, 'account_update', value, nowSec),
  });
}

export async function sendAccountViolationWebhook(
  ctx: SimContext,
  phone: GraphObject,
  violationType: string,
  remediation?: string,
): Promise<WebhookDelivery[]> {
  const wabaId = findWabaIdForPhone(ctx, phone.id);
  const nowSec = ctx.clock.nowSeconds();
  const value: Record<string, unknown> = {
    phone_number: phoneDisplayDigits(phone),
    event: 'ACCOUNT_VIOLATION',
    violation_info: {
      violation_type: violationType,
      ...(remediation ? { remediation } : {}),
    },
  };
  return ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: wabaId,
    field: 'account_update',
    payload: wrapWabaWebhook(wabaId, 'account_update', value, nowSec),
  });
}
