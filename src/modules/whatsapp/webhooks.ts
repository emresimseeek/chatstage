// Meta webhook payload builders and dispatcher wrappers for WhatsApp Cloud API.
// docs: business-messaging/whatsapp/webhooks/reference/messages.md
// docs: business-messaging/whatsapp/webhooks/reference/messages/status.md
// docs: business-messaging/whatsapp/webhooks/reference/messages/edit.md
// docs: business-messaging/whatsapp/webhooks/reference/messages/revoke.md
// docs: business-messaging/whatsapp/webhooks/reference/messages/reaction.md
// docs: business-messaging/whatsapp/webhooks/reference/messages/button.md
// docs: business-messaging/whatsapp/webhooks/reference/messages/interactive.md
// docs: business-messaging/whatsapp/webhooks/reference/messages/unsupported.md
// docs: business-messaging/whatsapp/webhooks/reference/messages/system.md
// docs: business-messaging/whatsapp/webhooks/reference/messages/errors.md
// docs: business-messaging/whatsapp/webhooks/reference/message_template_status_update.md
// docs: business-messaging/whatsapp/webhooks/reference/message_template_quality_update.md
// docs: business-messaging/whatsapp/webhooks/reference/message_template_components_update.md
// docs: business-messaging/whatsapp/webhooks/reference/template_category_update.md
// docs: business-messaging/whatsapp/webhooks/reference/phone_number_quality_update.md
// docs: business-messaging/whatsapp/webhooks/reference/account_update.md
import { createHash } from 'node:crypto';
import type { GraphObject, SimContext } from '../../core/types.ts';
import { waWebhookError } from './errors.ts';
import { findWabaForPhone, getChat, getSettings, normalizeDigits } from './state.ts';
import type {
  WaContactRecord,
  WaMessageRecord,
  WaMessageStatus,
  WaSettings,
  WaTemplateRecord,
} from './types.ts';

function buildMetadata(phone: GraphObject): Record<string, string> {
  const displayRaw = typeof phone.fields.display_phone_number === 'string'
    ? phone.fields.display_phone_number
    : phone.id;
  return {
    display_phone_number: normalizeDigits(displayRaw) || displayRaw,
    phone_number_id: phone.id,
  };
}

function buildContactPayload(
  contact: WaContactRecord,
  settings: WaSettings,
  options?: { includeUsername?: boolean; omitPhone?: boolean },
): Record<string, unknown> {
  const profile: Record<string, unknown> = { name: contact.name };
  if (options?.includeUsername && contact.username) {
    profile.username = contact.username;
  }
  const out: Record<string, unknown> = {
    profile,
    user_id: contact.user_id,
  };
  if (!options?.omitPhone && !contact.phone_hidden) {
    out.wa_id = contact.wa_id;
  }
  if (settings.parent_bsuid_enabled) {
    out.parent_user_id = contact.parent_user_id;
  }
  if (settings.identity_check_enabled) {
    out.identity_key_hash = contact.identity_key_hash;
  }
  return out;
}

function buildPricingObject(
  ctx: SimContext,
  msg: WaMessageRecord,
  settings: WaSettings,
  freeEntryPoint: boolean,
): Record<string, unknown> {
  const category = msg.category ?? 'service';
  if (freeEntryPoint) {
    return {
      billable: false,
      pricing_model: 'PMP',
      type: 'free_entry_point',
      category: 'referral_conversion',
    };
  }
  if (category === 'service') {
    if (settings.free_tier_remaining > 0) {
      return {
        billable: false,
        pricing_model: 'PMP',
        type: 'free_customer_service',
        category: 'service',
        subtype: 'free_tier',
      };
    }
    return {
      billable: true,
      pricing_model: 'PMP',
      type: 'regular',
      category: 'service',
    };
  }
  void ctx;
  return {
    billable: true,
    pricing_model: 'PMP',
    type: 'regular',
    category,
  };
}

export function wrapMessagesEnvelope(
  wabaId: string,
  value: Record<string, unknown>,
): Record<string, unknown> {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: wabaId,
        changes: [
          {
            value,
            field: 'messages',
          },
        ],
      },
    ],
  };
}

export async function dispatchStatusWebhook(
  ctx: SimContext,
  phone: GraphObject,
  contact: WaContactRecord,
  msg: WaMessageRecord,
  status: WaMessageStatus,
  errorCode?: number,
  errorDetails?: string,
): Promise<boolean> {
  const waba = findWabaForPhone(ctx, phone.id);
  const wabaId = waba?.id ?? phone.id;
  const settings = getSettings(ctx);
  const chat = getChat(ctx, phone.id, contact.id);
  const nowSec = ctx.clock.nowSeconds();
  const isFailed = status === 'failed';
  const omitPhone = Boolean(msg.sent_to_bsuid && contact.phone_hidden);
  const freeEntryPoint = chat.free_entry_point_until !== null && chat.free_entry_point_until > ctx.clock.nowMs();

  const statusEntry: Record<string, unknown> = {
    id: msg.id,
    status,
    timestamp: String(nowSec),
  };
  if (!omitPhone) {
    statusEntry.recipient_id = contact.wa_id;
  }
  if (!isFailed || msg.sent_to_bsuid) {
    statusEntry.recipient_user_id = contact.user_id;
  }
  if (!isFailed && settings.parent_bsuid_enabled) {
    statusEntry.recipient_parent_user_id = contact.parent_user_id;
  }
  if (settings.identity_check_enabled) {
    statusEntry.recipient_identity_key_hash = contact.identity_key_hash;
  }
  if (msg.biz_opaque_callback_data) {
    statusEntry.biz_opaque_callback_data = msg.biz_opaque_callback_data;
  }

  let emittedPricing = false;
  if (!isFailed && msg.type !== 'reaction') {
    const shouldIncludePricing =
      !msg.pricing_emitted && (status === 'sent' || status === 'delivered' || status === 'read');
    if (shouldIncludePricing) {
      statusEntry.pricing = buildPricingObject(ctx, msg, settings, freeEntryPoint);
      emittedPricing = true;
    }
    const includeConversation = settings.status_version === 'v23' || freeEntryPoint;
    if (includeConversation && (status === 'sent' || (shouldIncludePricing && status !== 'read'))) {
      const convId = msg.conversation_id ?? createHash('md5').update(`${msg.id}:${chat.id}`).digest('hex');
      const conv: Record<string, unknown> = {
        id: convId,
        origin: {
          type: freeEntryPoint ? 'referral_conversion' : (msg.category ?? 'service'),
        },
      };
      if (status === 'sent') {
        conv.expiration_timestamp = String(nowSec + 24 * 60 * 60);
      }
      statusEntry.conversation = conv;
    }
  }

  if (isFailed) {
    statusEntry.errors = [waWebhookError(errorCode ?? 131000, errorDetails)];
  }

  const value: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    metadata: buildMetadata(phone),
    statuses: [statusEntry],
  };
  if (!isFailed) {
    value.contacts = [
      buildContactPayload(contact, settings, {
        includeUsername: status === 'delivered' || status === 'read',
        omitPhone,
      }),
    ];
  }

  const payload = wrapMessagesEnvelope(wabaId, value);
  await ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: wabaId,
    field: 'messages',
    payload,
  });
  return emittedPricing;
}

export async function dispatchInboundWebhook(
  ctx: SimContext,
  phone: GraphObject,
  contact: WaContactRecord,
  messagePayload: Record<string, unknown>,
  options?: { omitContacts?: boolean },
): Promise<void> {
  const waba = findWabaForPhone(ctx, phone.id);
  const wabaId = waba?.id ?? phone.id;
  const settings = getSettings(ctx);
  const isSystem = messagePayload.type === 'system';

  const msgObj: Record<string, unknown> = { ...messagePayload };
  if (!isSystem) {
    if (!contact.phone_hidden) {
      msgObj.from = contact.wa_id;
    }
    msgObj.from_user_id = contact.user_id;
    if (settings.parent_bsuid_enabled) {
      msgObj.from_parent_user_id = contact.parent_user_id;
    }
  }

  const value: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    metadata: buildMetadata(phone),
    messages: [msgObj],
  };
  if (!isSystem && !options?.omitContacts) {
    value.contacts = [
      buildContactPayload(contact, settings, {
        includeUsername: true,
        omitPhone: contact.phone_hidden,
      }),
    ];
  }

  await ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: wabaId,
    field: 'messages',
    payload: wrapMessagesEnvelope(wabaId, value),
  });
}

export async function dispatchValueErrorWebhook(
  ctx: SimContext,
  phone: GraphObject,
  code: number,
  details?: string,
): Promise<void> {
  const waba = findWabaForPhone(ctx, phone.id);
  const wabaId = waba?.id ?? phone.id;
  const payload = wrapMessagesEnvelope(wabaId, {
    messaging_product: 'whatsapp',
    metadata: buildMetadata(phone),
    errors: [waWebhookError(code, details)],
  });
  await ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: wabaId,
    field: 'messages',
    payload,
  });
}

export async function dispatchTemplateStatusWebhook(
  ctx: SimContext,
  tpl: WaTemplateRecord,
  event: string,
  reason = 'NONE',
  extra?: {
    disable_date?: number;
    other_info?: { title: string; description: string };
    rejection_info?: { reason: string; recommendation: string };
  },
): Promise<void> {
  const value: Record<string, unknown> = {
    event,
    message_template_id: Number.parseInt(tpl.id, 10) || tpl.id,
    message_template_name: tpl.name,
    message_template_language: tpl.language,
    reason: event === 'PENDING_DELETION' ? null : reason,
    message_template_category: tpl.category,
  };
  if (extra?.disable_date !== undefined) {
    value.disable_info = { disable_date: extra.disable_date };
  }
  if (extra?.other_info) {
    value.other_info = extra.other_info;
  }
  if (extra?.rejection_info) {
    value.rejection_info = extra.rejection_info;
  }
  await ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: tpl.waba_id,
    field: 'message_template_status_update',
    payload: {
      entry: [{ id: tpl.waba_id, time: ctx.clock.nowSeconds(), changes: [{ value, field: 'message_template_status_update' }] }],
      object: 'whatsapp_business_account',
    },
  });
}

export async function dispatchTemplateQualityWebhook(
  ctx: SimContext,
  tpl: WaTemplateRecord,
  previousScore: string,
  newScore: string,
): Promise<void> {
  await ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: tpl.waba_id,
    field: 'message_template_quality_update',
    payload: {
      entry: [{
        id: tpl.waba_id,
        time: ctx.clock.nowSeconds(),
        changes: [{
          value: {
            previous_quality_score: previousScore,
            new_quality_score: newScore,
            message_template_id: Number.parseInt(tpl.id, 10) || tpl.id,
            message_template_name: tpl.name,
            message_template_language: tpl.language,
          },
          field: 'message_template_quality_update',
        }],
      }],
      object: 'whatsapp_business_account',
    },
  });
}

export async function dispatchTemplateComponentsWebhook(
  ctx: SimContext,
  tpl: WaTemplateRecord,
): Promise<void> {
  const header = tpl.components.find((c) => c.type.toUpperCase() === 'HEADER');
  const body = tpl.components.find((c) => c.type.toUpperCase() === 'BODY');
  const footer = tpl.components.find((c) => c.type.toUpperCase() === 'FOOTER');
  const buttonsComp = tpl.components.find((c) => c.type.toUpperCase() === 'BUTTONS');
  const value: Record<string, unknown> = {
    message_template_id: Number.parseInt(tpl.id, 10) || tpl.id,
    message_template_name: tpl.name,
    message_template_language: tpl.language,
    message_template_element: body?.text ?? '',
  };
  if (header?.text) value.message_template_title = header.text;
  if (footer?.text) value.message_template_footer = footer.text;
  if (Array.isArray(buttonsComp?.buttons) && buttonsComp.buttons.length > 0) {
    value.message_template_buttons = buttonsComp.buttons.map((b) => ({
      message_template_button_type: b.type,
      message_template_button_text: b.text,
      ...(typeof b.url === 'string' ? { message_template_button_url: b.url } : {}),
      ...(typeof b.phone_number === 'string' ? { message_template_button_phone_number: b.phone_number } : {}),
    }));
  }
  await ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: tpl.waba_id,
    field: 'message_template_components_update',
    payload: {
      entry: [{ id: tpl.waba_id, time: ctx.clock.nowSeconds(), changes: [{ value, field: 'message_template_components_update' }] }],
      object: 'whatsapp_business_account',
    },
  });
}

export async function dispatchTemplateCategoryWebhook(
  ctx: SimContext,
  tpl: WaTemplateRecord,
  fields: { previous_category?: string; new_category: string; correct_category?: string; category_update_timestamp?: number },
): Promise<void> {
  const value: Record<string, unknown> = {
    message_template_id: Number.parseInt(tpl.id, 10) || tpl.id,
    message_template_name: tpl.name,
    message_template_language: tpl.language,
    new_category: fields.new_category,
    ...(fields.previous_category ? { previous_category: fields.previous_category } : {}),
    ...(fields.correct_category ? { correct_category: fields.correct_category } : {}),
    ...(fields.category_update_timestamp !== undefined ? { category_update_timestamp: fields.category_update_timestamp } : {}),
  };
  await ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: tpl.waba_id,
    field: 'template_category_update',
    payload: {
      object: 'whatsapp_business_account',
      entry: [{ id: tpl.waba_id, time: ctx.clock.nowSeconds(), changes: [{ field: 'template_category_update', value }] }],
    },
  });
}

export async function dispatchAccountWebhook(
  ctx: SimContext,
  wabaId: string,
  field: 'account_update' | 'phone_number_quality_update' | 'phone_number_name_update' | 'business_capability_update',
  value: Record<string, unknown>,
): Promise<void> {
  await ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: wabaId,
    field,
    payload: {
      object: 'whatsapp_business_account',
      entry: [{ id: wabaId, time: ctx.clock.nowSeconds(), changes: [{ field, value }] }],
    },
  });
}

// docs: business-messaging/whatsapp/webhooks/reference/smb_message_echoes
export async function dispatchMessageEchoWebhook(
  ctx: SimContext,
  phone: GraphObject,
  contact: WaContactRecord,
  echoPayload: Record<string, unknown>,
): Promise<void> {
  const waba = findWabaForPhone(ctx, phone.id);
  const wabaId = waba?.id ?? phone.id;
  const metadata = buildMetadata(phone);
  const omitPhone = Boolean(contact.phone_hidden);
  const contactEntry: Record<string, unknown> = {
    ...(omitPhone ? {} : { wa_id: contact.wa_id }),
    user_id: contact.user_id,
  };
  const echoObj: Record<string, unknown> = {
    from: metadata.display_phone_number,
    ...(omitPhone ? {} : { to: contact.wa_id }),
    to_user_id: contact.user_id,
    ...echoPayload,
  };
  const value: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    metadata,
    contacts: [contactEntry],
    message_echoes: [echoObj],
  };
  await ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: wabaId,
    field: 'smb_message_echoes',
    payload: {
      object: 'whatsapp_business_account',
      entry: [{ id: wabaId, changes: [{ value, field: 'smb_message_echoes' }] }],
    },
  });
}
