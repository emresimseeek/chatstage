// WhatsApp Cloud API /{phone}/messages handler: every message type, read marks, typing, window and statuses.
// docs: business-messaging/whatsapp/messages/send-messages.md
// docs: business-messaging/whatsapp/messages/text-messages.md
// docs: business-messaging/whatsapp/messages/mark-message-as-read.md
// docs: business-messaging/whatsapp/typing-indicators.md
// docs: business-messaging/whatsapp/messages/contextual-replies.md
// docs: business-messaging/whatsapp/messages/reaction-messages.md
// docs: business-messaging/whatsapp/messages/interactive-reply-buttons-messages.md
// docs: business-messaging/whatsapp/messages/interactive-list-messages.md
// docs: business-messaging/whatsapp/messages/interactive-cta-url-messages.md
// docs: business-messaging/whatsapp/messages/interactive-media-carousel-messages.md
// docs: business-messaging/whatsapp/messages/location-request-messages.md
// docs: business-messaging/whatsapp/messages/address-messages.md
import { unknownObject } from '../../core/errors.ts';
import type { GraphObject, OutgoingResponse, RequestContext, SimContext } from '../../core/types.ts';
import { waGraphError, waParamError } from './errors.ts';
import { validateMessageEnvelope, validateMessagePayloadSchema } from './schema.ts';
import {
  CUSTOMER_SERVICE_WINDOW_MS,
  ensureContact,
  findWabaForPhone,
  getChat,
  getMediaMeta,
  getMessage,
  getSettings,
  isBsuid,
  isContactBlocked,
  isParentBsuid,
  listAllOutboundSince,
  makeWamid,
  normalizeDigits,
  saveChat,
  saveMessage,
  saveSettings,
  THIRTY_DAYS_MS,
  TYPE_PHONE,
} from './state.ts';
import { resolveAndRenderTemplate } from './templates.ts';
import type { WaContactRecord, WaMessageRecord, WaMessageStatus, WaMessageType } from './types.ts';
import { dispatchStatusWebhook } from './webhooks.ts';

function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

export function toContractMessage(msg: WaMessageRecord): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: msg.id,
    channel: 'whatsapp',
    business: msg.business,
    contact: msg.contact,
    direction: msg.direction,
    type: msg.type,
    at: msg.at,
    reactions: msg.reactions,
    edited: msg.edited,
    unsent: msg.unsent,
  };
  if (msg.text !== undefined) out.text = msg.text;
  if (msg.media) out.media = msg.media;
  if (msg.location) out.location = msg.location;
  if (msg.contacts) out.contacts = msg.contacts;
  if (msg.interactive) out.interactive = msg.interactive;
  if (msg.template) out.template = msg.template;
  if (msg.reply_to) out.reply_to = msg.reply_to;
  if (msg.direction === 'out' && msg.status) out.status = msg.status;
  if (msg.error) out.error = { code: msg.error.code, title: msg.error.title };
  return out;
}

function handleMarkAsRead(ctx: RequestContext, phone: GraphObject): OutgoingResponse {
  const messageId = typeof ctx.req.params.message_id === 'string' ? ctx.req.params.message_id.trim() : '';
  if (!messageId) throw waGraphError(131009, 'message_id is required when status is read.');
  const target = getMessage(ctx, messageId);
  if (!target || target.business !== phone.id || target.direction !== 'in') {
    throw waGraphError(131009, 'Input parameter is invalid');
  }
  if (ctx.clock.nowMs() - target.at > THIRTY_DAYS_MS) {
    throw waGraphError(131009, 'Cannot mark messages older than 30 days as read.');
  }
  const chat = getChat(ctx, phone.id, target.contact);
  chat.unread = 0;
  const typing = asRecord(ctx.req.params.typing_indicator);
  if (typing) {
    if (typing.type !== 'text') throw waGraphError(131009, "typing_indicator.type must be 'text'.");
    chat.business_typing = true;
    ctx.events.emit('chat.typing', { channel: 'whatsapp', business: phone.id, contact: target.contact, by: 'business', on: true });
  }
  saveChat(ctx, chat);
  ctx.events.emit('chat.read', { channel: 'whatsapp', business: phone.id, contact: target.contact, by: 'business', up_to: messageId });
  return { status: 200, body: { success: true } };
}

function validateMediaRef(ctx: SimContext, payload: Record<string, unknown>, kind: string): {
  id: string;
  url: string;
  mime_type: string;
  size: number;
  filename?: string;
  caption?: string;
  voice?: boolean;
} {
  const mediaId = typeof payload.id === 'string' ? payload.id.trim() : '';
  const link = typeof payload.link === 'string' ? payload.link.trim() : '';
  if (!mediaId && !link) throw waParamError(`${kind} requires either id or link.`);
  if (typeof payload.caption === 'string' && payload.caption.length > 1024) {
    throw waParamError(`${kind}.caption exceeds 1024 characters.`);
  }
  if (mediaId) {
    const meta = getMediaMeta(ctx, mediaId);
    if (!meta || meta.expires_at <= ctx.clock.nowMs()) {
      throw waGraphError(131052, `Invalid or expired media id '${mediaId}'.`);
    }
    return {
      id: meta.id,
      url: `/_sim/media/${encodeURIComponent(meta.id)}`,
      mime_type: meta.mime_type,
      size: meta.file_size,
      filename: typeof payload.filename === 'string' ? payload.filename : meta.filename,
      ...(typeof payload.caption === 'string' ? { caption: payload.caption } : {}),
      ...(typeof payload.voice === 'boolean' ? { voice: payload.voice } : {}),
    };
  }
  return {
    id: `link:${ctx.ids.nextId()}`,
    url: link,
    mime_type: kind === 'image' ? 'image/jpeg' : kind === 'video' ? 'video/mp4' : kind === 'audio' ? 'audio/mpeg' : kind === 'sticker' ? 'image/webp' : 'application/octet-stream',
    size: 0,
    ...(typeof payload.filename === 'string' ? { filename: payload.filename } : {}),
    ...(typeof payload.caption === 'string' ? { caption: payload.caption } : {}),
    ...(typeof payload.voice === 'boolean' ? { voice: payload.voice } : {}),
  };
}

function validateInteractive(raw: Record<string, unknown>): void {
  const itype = String(raw.type ?? '');
  const body = asRecord(raw.body);
  const action = asRecord(raw.action);
  const footer = asRecord(raw.footer);
  if (footer && typeof footer.text === 'string' && footer.text.length > 60) {
    throw waParamError('interactive.footer.text exceeds 60 characters.');
  }
  if (itype === 'button') {
    if (!body || typeof body.text !== 'string' || body.text.length > 1024) throw waParamError('interactive.body.text required (max 1024).');
    const buttons = Array.isArray(action?.buttons) ? (action.buttons as Array<Record<string, unknown>>) : [];
    if (buttons.length < 1 || buttons.length > 3) throw waParamError('interactive button message requires 1 to 3 buttons.');
    const seenTitles = new Set<string>();
    const seenIds = new Set<string>();
    for (const b of buttons) {
      const reply = asRecord(b.reply);
      const id = String(reply?.id ?? '');
      const title = String(reply?.title ?? '');
      if (!id || id.length > 256) throw waParamError('button reply.id required (max 256).');
      if (!title || title.length > 20) throw waParamError('button reply.title required (max 20).');
      if (seenIds.has(id) || seenTitles.has(title)) throw waParamError('button reply ids and titles must be unique.');
      seenIds.add(id); seenTitles.add(title);
    }
    return;
  }
  if (itype === 'list') {
    if (!body || typeof body.text !== 'string' || body.text.length > 4096) throw waParamError('interactive.body.text required (max 4096).');
    const btnText = typeof action?.button === 'string' ? action.button : '';
    if (!btnText || btnText.length > 20) throw waParamError('interactive.action.button required (max 20).');
    const sections = Array.isArray(action?.sections) ? (action.sections as Array<Record<string, unknown>>) : [];
    if (sections.length < 1 || sections.length > 10) throw waParamError('interactive list requires 1 to 10 sections.');
    let rowCount = 0;
    for (const sec of sections) {
      if (typeof sec.title === 'string' && sec.title.length > 24) throw waParamError('section title max 24 chars.');
      const rows = Array.isArray(sec.rows) ? (sec.rows as Array<Record<string, unknown>>) : [];
      rowCount += rows.length;
      for (const r of rows) {
        if (!String(r.id ?? '') || String(r.id).length > 200) throw waParamError('row id required (max 200).');
        if (!String(r.title ?? '') || String(r.title).length > 24) throw waParamError('row title required (max 24).');
        if (typeof r.description === 'string' && r.description.length > 72) throw waParamError('row description max 72 chars.');
      }
    }
    if (rowCount < 1 || rowCount > 10) throw waParamError('interactive list requires 1 to 10 total rows.');
    return;
  }
  if (itype === 'cta_url') {
    const params = asRecord(action?.parameters);
    if (!params?.display_text || !params?.url) throw waParamError('cta_url requires display_text and url.');
    if (String(params.display_text).length > 20) throw waParamError('cta_url display_text max 20 chars.');
    return;
  }
  if (itype === 'location_request_message') {
    if (!body?.text || String(body.text).length > 1024) throw waParamError('location_request_message body.text required.');
    if (action?.name !== 'send_location') throw waParamError("location_request_message action.name must be 'send_location'.");
    return;
  }
  if (itype === 'carousel') {
    const cards = Array.isArray(action?.cards) ? (action.cards as Array<Record<string, unknown>>) : [];
    if (cards.length < 2 || cards.length > 10) throw waParamError('carousel requires 2 to 10 cards.');
    return;
  }
  if (itype === 'address_message') {
    const params = asRecord(action?.parameters);
    if (!params || typeof params.country !== 'string' || !params.country) throw waParamError('address_message requires action.parameters.country.');
    return;
  }
  if (itype === 'call_permission_request') {
    if (action?.name !== 'call_permission_request') {
      throw waParamError("call_permission_request action.name must be 'call_permission_request'.");
    }
    if (body?.text !== undefined && (typeof body.text !== 'string' || body.text.length > 1024)) {
      throw waParamError('call_permission_request body.text must be a string (max 1024).');
    }
    return;
  }
  if (['flow', 'request_contact_info', 'product', 'product_list', 'voice_call'].includes(itype)) return;
  throw waGraphError(131009, `Unsupported interactive message type '${itype}'.`);
}

function validateAndExtractContent(
  ctx: RequestContext,
  wabaId: string,
  msgType: string,
  sentToBsuid: boolean,
): { recordPatch: Partial<WaMessageRecord>; category: string; templateId?: string; isCallPermissionRequest?: boolean } {
  const params = ctx.req.params;
  if (msgType === 'text') {
    const textObj = asRecord(params.text);
    const body = typeof textObj?.body === 'string' ? textObj.body : '';
    if (!body) throw waParamError('text.body is required.');
    if (body.length > 4096) throw waParamError('text.body exceeds 4096 characters.');
    return { recordPatch: { text: body }, category: 'service' };
  }
  if (msgType === 'image' || msgType === 'video' || msgType === 'audio' || msgType === 'document' || msgType === 'sticker') {
    const raw = asRecord(params[msgType]);
    if (!raw) throw waParamError(`Missing '${msgType}' payload.`);
    const media = validateMediaRef(ctx, raw, msgType);
    return {
      recordPatch: { media, ...(msgType === 'audio' && media.voice ? { is_voice: true } : {}), ...(media.caption ? { text: media.caption } : {}) },
      category: 'service',
    };
  }
  if (msgType === 'location') {
    const loc = asRecord(params.location);
    const lat = Number(loc?.latitude);
    const lon = Number(loc?.longitude);
    if (!loc || !Number.isFinite(lat) || !Number.isFinite(lon)) throw waParamError('location.latitude and location.longitude are required.');
    return {
      recordPatch: {
        location: {
          latitude: lat,
          longitude: lon,
          ...(typeof loc.name === 'string' ? { name: loc.name } : {}),
          ...(typeof loc.address === 'string' ? { address: loc.address } : {}),
        },
      },
      category: 'service',
    };
  }
  if (msgType === 'contacts') {
    if (!Array.isArray(params.contacts) || params.contacts.length === 0 || params.contacts.length > 257) {
      throw waParamError('contacts must be an array of 1 to 257 contacts.');
    }
    for (const c of params.contacts) {
      const rec = asRecord(c);
      const name = asRecord(rec?.name);
      if (!name || typeof name.formatted_name !== 'string' || !name.formatted_name) {
        throw waParamError('Each contact requires name.formatted_name.');
      }
    }
    return { recordPatch: { contacts: params.contacts as Array<Record<string, unknown>> }, category: 'service' };
  }
  if (msgType === 'reaction') {
    if (params.context !== undefined) throw waParamError('Reaction messages cannot be sent as contextual replies.');
    const rx = asRecord(params.reaction);
    if (!rx || typeof rx.message_id !== 'string' || !rx.message_id) throw waParamError('reaction.message_id is required.');
    if (typeof rx.emoji !== 'string') throw waParamError('reaction.emoji must be a string.');
    return { recordPatch: { reply_to: rx.message_id, text: rx.emoji }, category: 'service' };
  }
  if (msgType === 'interactive') {
    const raw = asRecord(params.interactive);
    if (!raw) throw waParamError('Missing interactive payload.');
    validateInteractive(raw);
    const bodyText = typeof asRecord(raw.body)?.text === 'string' ? String(asRecord(raw.body)?.text) : undefined;
    return {
      recordPatch: { interactive: raw, ...(bodyText ? { text: bodyText } : {}) },
      category: 'service',
      ...(raw.type === 'call_permission_request' ? { isCallPermissionRequest: true } : {}),
    };
  }
  if (msgType === 'template') {
    const tplReq = asRecord(params.template);
    if (!tplReq) throw waParamError('Missing template payload.');
    const { template, rendered } = resolveAndRenderTemplate(ctx, wabaId, tplReq, sentToBsuid);
    const isCallPermissionRequest = template.components.some(
      (c) => String(c.type ?? '').toUpperCase() === 'CALL_PERMISSION_REQUEST',
    );
    return {
      recordPatch: { template: rendered, text: rendered.body },
      category: template.category.toLowerCase(),
      templateId: template.id,
      ...(isCallPermissionRequest ? { isCallPermissionRequest: true } : {}),
    };
  }
  throw waGraphError(131051, `Unsupported message type '${msgType}'.`);
}

export async function applyMessageStatus(
  ctx: SimContext,
  phone: GraphObject,
  contact: WaContactRecord,
  msg: WaMessageRecord,
  status: WaMessageStatus,
  errorCode?: number,
  errorDetails?: string,
): Promise<WaMessageRecord> {
  const settings = getSettings(ctx);
  const emittedPricing = await dispatchStatusWebhook(ctx, phone, contact, msg, status, errorCode, errorDetails);
  const next: WaMessageRecord = {
    ...msg,
    status,
    pricing_emitted: Boolean(msg.pricing_emitted || emittedPricing),
    status_history: [...(msg.status_history ?? []), status],
    ...(status === 'failed' && errorCode
      ? { error: { code: errorCode, title: errorDetails ?? `Error ${errorCode}` } }
      : {}),
  };
  if (emittedPricing && msg.category === 'service' && settings.free_tier_remaining > 0) {
    saveSettings(ctx, { free_tier_remaining: settings.free_tier_remaining - 1 });
  }
  saveMessage(ctx, next);
  ctx.events.emit('chat.status', {
    channel: 'whatsapp',
    id: next.id,
    status,
    ...(next.error ? { error: next.error } : {}),
  });
  return next;
}

function resolveHealthErrorCode(
  phone: GraphObject,
  waba: GraphObject | null,
  settings: ReturnType<typeof getSettings>,
): number | null {
  const phoneState = typeof phone.fields.health_state === 'string' ? phone.fields.health_state : undefined;
  const wabaState = typeof waba?.fields.health_state === 'string' ? waba.fields.health_state : undefined;
  const effective = (phoneState && phoneState !== 'ok' ? phoneState : undefined)
    ?? (wabaState && wabaState !== 'ok' ? wabaState : undefined)
    ?? settings.business_health_state;
  if (effective === 'locked' || phone.fields.status === 'BANNED' || phone.fields.status === 'RESTRICTED') return 131031;
  if (effective === 'unregistered' || phone.fields.status === 'DISCONNECTED') return 133010;
  if (effective === 'payment_missing') return 141006;
  return null;
}

function applyReactionMutation(ctx: SimContext, targetId: string, emoji: string): number | null {
  const target = getMessage(ctx, targetId);
  if (!target || target.unsent || target.type === 'reaction' || ctx.clock.nowMs() - target.at > THIRTY_DAYS_MS) {
    return 131009;
  }
  const others = target.reactions.filter((r) => r.by !== 'business');
  const nextReactions = emoji ? [...others, { by: 'business' as const, emoji }] : others;
  const updated = { ...target, reactions: nextReactions };
  saveMessage(ctx, updated);
  ctx.events.emit('chat.message', toContractMessage(updated));
  return null;
}

function buildSendResponse(recipientInput: string, contact: WaContactRecord, wamid: string, sentToBsuid: boolean, sentToParent: boolean): Record<string, unknown> {
  const contactOut: Record<string, unknown> = { input: recipientInput };
  if (sentToParent) {
    // Parent BSUID sends return only `input` per docs/messages/send-messages.md.
  } else if (sentToBsuid) {
    contactOut.user_id = contact.user_id;
  } else {
    contactOut.wa_id = contact.wa_id;
  }
  return {
    messaging_product: 'whatsapp',
    contacts: [contactOut],
    messages: [{ id: wamid }],
  };
}

function resolveRecipient(
  params: Record<string, unknown>,
  phone: GraphObject,
): { recipientInput: string; sentToBsuid: boolean; sentToParent: boolean } {
  const rawTo = typeof params.to === 'string' ? params.to.trim() : '';
  const rawRecipient = typeof params.recipient === 'string' ? params.recipient.trim() : '';
  const useTo = rawTo.length > 0;
  const recipientInput = useTo ? rawTo : rawRecipient;
  if (!useTo && !isBsuid(recipientInput)) throw waParamError('recipient must be a valid BSUID or parent BSUID.');
  if (useTo && normalizeDigits(recipientInput) === normalizeDigits(String(phone.fields.display_phone_number ?? ''))) {
    throw waGraphError(131021);
  }
  return {
    recipientInput,
    sentToBsuid: !useTo && isBsuid(recipientInput),
    sentToParent: !useTo && isParentBsuid(recipientInput),
  };
}

export async function handleSendMessage(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const phoneId = pathParams.phoneId ?? '';
  const phone = ctx.store.getObject(phoneId);
  if (!phone || phone.type !== TYPE_PHONE) throw unknownObject(phoneId);
  const mode = validateMessageEnvelope(ctx.req.params);
  if (mode === 'read') return handleMarkAsRead(ctx, phone);

  const waba = findWabaForPhone(ctx, phoneId);
  const msgType = typeof ctx.req.params.type === 'string' ? ctx.req.params.type : 'text';
  validateMessagePayloadSchema(msgType, ctx.req.params);

  const settings = getSettings(ctx);
  const healthErr = resolveHealthErrorCode(phone, waba, settings);
  if (healthErr !== null) throw waGraphError(healthErr);

  const { recipientInput, sentToBsuid, sentToParent } = resolveRecipient(ctx.req.params, phone);

  const now = ctx.clock.nowMs();
  if (settings.rate_limit_per_min > 0 && listAllOutboundSince(ctx, phoneId, now - 60_000) >= settings.rate_limit_per_min) {
    throw waGraphError(130429);
  }
  const contact = ensureContact(ctx, recipientInput);
  const chat = getChat(ctx, phoneId, contact.id);
  const recentPair = chat.pair_send_timestamps.filter((t) => now - t < 6000);
  if (settings.pair_limit_per_6s > 0 && recentPair.length >= settings.pair_limit_per_6s) {
    throw waGraphError(131056);
  }
  if (isContactBlocked(phone, contact)) throw waGraphError(131026, 'Recipient is blocked by this business number.');

  const { recordPatch, category, templateId, isCallPermissionRequest } = validateAndExtractContent(ctx, waba?.id ?? phoneId, msgType, sentToBsuid);
  const bizOpaque = typeof ctx.req.params.biz_opaque_callback_data === 'string' ? ctx.req.params.biz_opaque_callback_data : undefined;
  if (bizOpaque && bizOpaque.length > 512) throw waParamError('biz_opaque_callback_data exceeds 512 characters.');
  const ctxReply = asRecord(ctx.req.params.context);
  const replyTo = typeof ctxReply?.message_id === 'string' ? ctxReply.message_id : recordPatch.reply_to;
  if (isCallPermissionRequest) {
    // Dispatched synchronously so calling module can enforce limits and throw documented GraphErrors.
    ctx.events.emit('whatsapp.call_permission_request', {
      business: phoneId,
      contact: contact.wa_id || recipientInput,
    });
  }
  const wamid = makeWamid(ctx, contact.wa_id);

  let msg: WaMessageRecord = {
    id: wamid,
    channel: 'whatsapp',
    business: phoneId,
    contact: contact.id,
    direction: 'out',
    type: msgType as WaMessageType,
    at: now,
    reactions: [],
    status: 'accepted',
    edited: false,
    unsent: false,
    ...recordPatch,
    ...(replyTo ? { reply_to: replyTo } : {}),
    ...(bizOpaque ? { biz_opaque_callback_data: bizOpaque } : {}),
    category,
    sent_to_bsuid: sentToBsuid,
    sent_to_parent_bsuid: sentToParent,
    recipient_input: recipientInput,
    status_history: ['accepted'],
    ...(templateId ? { template_id: templateId } : {}),
  };
  saveMessage(ctx, msg);
  chat.last_message_id = wamid;
  chat.business_typing = false;
  chat.pair_send_timestamps = [...recentPair, now];
  saveChat(ctx, chat);
  ctx.events.emit('chat.message', toContractMessage(msg));

  const windowOpen = chat.last_inbound_at !== null && now - chat.last_inbound_at <= CUSTOMER_SERVICE_WINDOW_MS;
  const suppliedHash = typeof ctx.req.params.recipient_identity_key_hash === 'string' ? ctx.req.params.recipient_identity_key_hash : undefined;
  if (settings.identity_check_enabled && suppliedHash && suppliedHash !== contact.identity_key_hash) {
    await applyMessageStatus(ctx, phone, contact, msg, 'failed', 137000);
  } else if (msgType === 'reaction') {
    const err = applyReactionMutation(ctx, msg.reply_to ?? '', msg.text ?? '');
    await applyMessageStatus(ctx, phone, contact, msg, err ? 'failed' : 'sent', err ?? undefined);
  } else if (msgType !== 'template' && !windowOpen) {
    await applyMessageStatus(ctx, phone, contact, msg, 'failed', 131047);
  } else if (settings.delivery === 'auto') {
    const order: WaMessageStatus[] = settings.unlucky_order
      ? (settings.read === 'auto' ? ['read', 'delivered', 'sent'] : ['delivered', 'sent'])
      : (settings.read === 'auto' ? ['sent', 'delivered', 'read'] : ['sent', 'delivered']);
    for (const st of order) {
      msg = await applyMessageStatus(ctx, phone, contact, msg, st);
    }
  }

  return { status: 200, body: buildSendResponse(recipientInput, contact, wamid, sentToBsuid, sentToParent) };
}
