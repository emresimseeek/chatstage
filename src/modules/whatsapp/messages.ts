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
import { authError, resolveLocale, unknownObject } from '../../core/errors.ts';
import type { GraphObject, OutgoingResponse, RequestContext, SimContext } from '../../core/types.ts';
import { waExactError, waGraphError, waInvalidParamDetails, waParamError, waRecipientNotAllowedError } from './errors.ts';
import { validateInteractive } from './interactive.ts';
import {
  checkAndRecordPortfolioLimit,
  enforceWhatsappSendRateLimits,
  maybeAutoScalePortfolio,
  shouldFailMarketingPerUser,
  shouldFailSpamLimit,
} from './limits.ts';
import { scheduleLinkedMediaFetch, type LinkedMediaFetchJob } from './media-fetch.ts';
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
  isRecipientAllowed,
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
import { toAbsoluteUrl } from '../../core/url.ts';
import { dispatchStatusWebhook } from './webhooks.ts';

function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

export function toContractMessage(msg: WaMessageRecord, ctx?: SimContext): Record<string, unknown> {
  const abs = (u: string): string => (ctx ? toAbsoluteUrl(ctx, u) : u);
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
  if (msg.media) out.media = msg.media.url ? { ...msg.media, url: abs(msg.media.url) } : msg.media;
  if (msg.location) out.location = msg.location;
  if (msg.contacts) out.contacts = msg.contacts;
  if (msg.interactive) out.interactive = msg.interactive;
  if (msg.template) {
    const tpl = msg.template;
    const nextHeader = tpl.header && typeof tpl.header.url === 'string' && tpl.header.url.length > 0
      ? { ...tpl.header, url: abs(tpl.header.url) }
      : tpl.header;
    const cards = tpl.cards?.map((c) => (
      c.header && typeof c.header.url === 'string' && c.header.url.length > 0
        ? { ...c, header: { ...c.header, url: abs(c.header.url) } }
        : c
    ));
    out.template = {
      ...tpl,
      ...(nextHeader ? { header: nextHeader } : {}),
      ...(cards ? { cards } : {}),
    };
  }
  if (msg.reply_to) out.reply_to = msg.reply_to;
  if (msg.direction === 'out' && msg.status) out.status = msg.status;
  if (msg.error) out.error = { code: msg.error.code, title: msg.error.title };
  if (msg.click_count) out.click_count = msg.click_count;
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

function coerceScalarString(val: unknown): string | undefined {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  if (typeof val === 'boolean') return String(val);
  return undefined;
}

function validateMediaRef(ctx: SimContext, payload: Record<string, unknown>, kind: string): {
  media: NonNullable<WaMessageRecord['media']>;
  linkedMedia?: LinkedMediaFetchJob;
} {
  const mediaId = typeof payload.id === 'string' ? payload.id.trim() : '';
  const link = typeof payload.link === 'string' ? payload.link.trim() : '';
  if (!mediaId && !link) throw waGraphError(132018, 'Either one of media ID or link must be present');
  const caption = coerceScalarString(payload.caption);
  if (caption !== undefined && caption.length > 1024) {
    throw waParamError(`${kind}.caption exceeds 1024 characters.`);
  }
  const filename = coerceScalarString(payload.filename);
  const extras = {
    ...(caption !== undefined ? { caption } : {}),
    ...(typeof payload.voice === 'boolean' ? { voice: payload.voice } : {}),
  };
  if (mediaId) {
    const meta = getMediaMeta(ctx, mediaId);
    if (!meta || meta.expires_at <= ctx.clock.nowMs()) {
      throw waGraphError(131052, `Invalid or expired media id '${mediaId}'.`);
    }
    return {
      media: {
        id: meta.id,
        url: `/_sim/media/${encodeURIComponent(meta.id)}`,
        mime_type: meta.mime_type,
        size: meta.file_size,
        ...(filename ?? meta.filename ? { filename: filename ?? meta.filename } : {}),
        ...extras,
      },
    };
  }
  const fetchKind = (kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'document' || kind === 'sticker'
    ? kind
    : 'document') as LinkedMediaFetchJob['kind'];
  return {
    media: {
      id: `link:${ctx.ids.nextId()}`,
      // Never expose foreign URL to the browser; replaced with /_sim/media/<id> after outbound download.
      url: '',
      source_link: link,
      mime_type: kind === 'image' ? 'image/jpeg' : kind === 'video' ? 'video/mp4' : kind === 'audio' ? 'audio/mpeg' : kind === 'sticker' ? 'image/webp' : 'application/octet-stream',
      size: 0,
      ...(filename ? { filename } : {}),
      ...extras,
    },
    linkedMedia: { kind: fetchKind, link, ...(filename ? { filename } : {}) },
  };
}

function validateAndExtractContent(
  ctx: RequestContext,
  wabaId: string,
  msgType: string,
  sentToBsuid: boolean,
): {
  recordPatch: Partial<WaMessageRecord>;
  category: string;
  templateId?: string;
  isCallPermissionRequest?: boolean;
  linkedMedia?: LinkedMediaFetchJob;
} {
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
    const { media, linkedMedia } = validateMediaRef(ctx, raw, msgType);
    return {
      recordPatch: { media, ...(msgType === 'audio' && media.voice ? { is_voice: true } : {}), ...(media.caption ? { text: media.caption } : {}) },
      category: 'service',
      ...(linkedMedia ? { linkedMedia } : {}),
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
    const bodyText = coerceScalarString(asRecord(raw.body)?.text);
    return {
      recordPatch: { interactive: raw, ...(bodyText ? { text: bodyText } : {}) },
      category: 'service',
      ...(raw.type === 'call_permission_request' ? { isCallPermissionRequest: true } : {}),
    };
  }
  if (msgType === 'template') {
    const tplReq = asRecord(params.template);
    if (!tplReq) throw waParamError('Missing template payload.');
    const { template, rendered, linkedHeader } = resolveAndRenderTemplate(ctx, wabaId, tplReq, sentToBsuid);
    const isCallPermissionRequest = template.components.some(
      (c) => String(c.type ?? '').toUpperCase() === 'CALL_PERMISSION_REQUEST',
    );
    return {
      recordPatch: { template: rendered, text: rendered.body },
      category: template.category.toLowerCase(),
      templateId: template.id,
      ...(isCallPermissionRequest ? { isCallPermissionRequest: true } : {}),
      ...(linkedHeader ? { linkedMedia: { ...linkedHeader, isTemplateHeader: true } } : {}),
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
  ctx.events.emit('chat.message', toContractMessage(updated, ctx));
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

function readToString(raw: unknown): string {
  if (Array.isArray(raw)) return raw.length > 0 ? readToString(raw[0]) : '';
  if (typeof raw === 'string') return raw.trim();
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  return '';
}

function resolveRecipient(
  params: Record<string, unknown>,
  phone: GraphObject,
): { recipientInput: string; sentToBsuid: boolean; sentToParent: boolean } {
  const rawTo = readToString(params.to);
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

async function deliverPostAcceptStatuses(
  ctx: SimContext,
  phone: GraphObject,
  contact: WaContactRecord,
  msg: WaMessageRecord,
  failure?: { code: number; details: string },
): Promise<void> {
  if (failure) {
    await applyMessageStatus(ctx, phone, contact, msg, 'failed', failure.code, failure.details);
    return;
  }
  const settings = getSettings(ctx);
  if (settings.delivery !== 'auto') return;
  const order: WaMessageStatus[] = settings.unlucky_order
    ? (settings.read === 'auto' ? ['read', 'delivered', 'sent'] : ['delivered', 'sent'])
    : (settings.read === 'auto' ? ['sent', 'delivered', 'read'] : ['sent', 'delivered']);
  let current = msg;
  for (const st of order) {
    current = await applyMessageStatus(ctx, phone, contact, current, st);
  }
}

export async function handleSendMessage(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  if (!ctx.token || ctx.token.type === 'app') {
    throw authError();
  }
  const phoneId = pathParams.phoneId ?? '';
  const phone = ctx.store.getObject(phoneId);
  if (!phone || phone.type !== TYPE_PHONE) throw unknownObject(phoneId);
  const mode = validateMessageEnvelope(ctx.req.params);
  if (mode === 'read') return handleMarkAsRead(ctx, phone);

  const locale = resolveLocale(ctx.req);
  const waba = findWabaForPhone(ctx, phoneId);
  const msgType = typeof ctx.req.params.type === 'string' ? ctx.req.params.type : 'text';
  validateMessagePayloadSchema(msgType, ctx.req.params, locale, ctx);

  const settings = getSettings(ctx);
  const healthErr = resolveHealthErrorCode(phone, waba, settings);
  if (healthErr !== null) throw waGraphError(healthErr);

  const { recipientInput, sentToBsuid, sentToParent } = resolveRecipient(ctx.req.params, phone);
  if (ctx.req.params.recipient_type === 'group') {
    const groupObj = ctx.store.getObject(recipientInput);
    if (!groupObj || groupObj.type !== 'WhatsAppGroup') {
      throw waInvalidParamDetails(
        `Unsupported post request. Object with ID '${recipientInput}' does not exist, cannot be loaded due to missing permissions, or does not support this operation. Please read the Graph API documentation at https://developers.facebook.com/docs/graph-api`,
      );
    }
  }
  // Check test-number allowed recipients after `to`, schema, biz_opaque length & group id, before interactive contents/template lookup.
  if (!isRecipientAllowed(phone, recipientInput)) {
    throw waRecipientNotAllowedError(locale);
  }

  const now = ctx.clock.nowMs();
  const contact = ensureContact(ctx, recipientInput);
  const chat = getChat(ctx, phoneId, contact.id);
  const recentPair = chat.pair_send_timestamps.filter((t) => Number.isFinite(t) && t > now - 6000 && t <= now);
  if (isContactBlocked(phone, contact)) throw waGraphError(131026, 'Recipient is blocked by this business number.');

  const { recordPatch, category, templateId, isCallPermissionRequest, linkedMedia } = validateAndExtractContent(ctx, waba?.id ?? phoneId, msgType, sentToBsuid);
  const bizOpaque = coerceScalarString(ctx.req.params.biz_opaque_callback_data);
  if (bizOpaque && bizOpaque.length > 512) throw waExactError('Param biz_opaque_callback_data must be at most 512 characters long.');
  enforceWhatsappSendRateLimits(ctx, phone, contact.id);
  if (settings.pair_limit_per_6s > 0 && recentPair.length >= settings.pair_limit_per_6s) {
    throw waGraphError(131056);
  }
  if (settings.rate_limit_per_min > 0 && listAllOutboundSince(ctx, phoneId, now - 60_000) >= settings.rate_limit_per_min) {
    throw waGraphError(130429);
  }
  const ctxReply = asRecord(ctx.req.params.context);
  const replyTo = coerceScalarString(ctxReply?.message_id) ?? recordPatch.reply_to;
  if (isCallPermissionRequest) {
    ctx.events.emit('whatsapp.call_permission_request', { business: phoneId, contact: contact.wa_id || recipientInput });
  }
  const wamid = makeWamid(ctx, contact.wa_id);
  const msg: WaMessageRecord = {
    id: wamid, channel: 'whatsapp', business: phoneId, contact: contact.id, direction: 'out',
    type: msgType as WaMessageType, at: now, reactions: [], status: 'accepted', edited: false, unsent: false,
    ...recordPatch, ...(replyTo ? { reply_to: replyTo } : {}),
    ...(bizOpaque ? { biz_opaque_callback_data: bizOpaque } : {}),
    category, sent_to_bsuid: sentToBsuid, sent_to_parent_bsuid: sentToParent,
    recipient_input: recipientInput, status_history: ['accepted'],
    ...(templateId ? { template_id: templateId } : {}),
  };
  saveMessage(ctx, msg);
  const isReaction = msgType === 'reaction';
  // docs: business-messaging/whatsapp/messages/reaction-messages.md — reactions annotate a target message.
  if (!isReaction) chat.last_message_id = wamid;
  chat.business_typing = false;
  chat.pair_send_timestamps = [...recentPair, now];
  saveChat(ctx, chat);
  if (!isReaction) ctx.events.emit('chat.message', toContractMessage(msg, ctx));

  if (chat.last_inbound_at !== null && chat.last_inbound_at > now) { chat.last_inbound_at = now; saveChat(ctx, chat); }
  const windowOpen = chat.last_inbound_at !== null && now - chat.last_inbound_at <= CUSTOMER_SERVICE_WINDOW_MS;
  const suppliedHash = typeof ctx.req.params.recipient_identity_key_hash === 'string' ? ctx.req.params.recipient_identity_key_hash : undefined;
  if (settings.identity_check_enabled && suppliedHash && suppliedHash !== contact.identity_key_hash) {
    const failed = await applyMessageStatus(ctx, phone, contact, msg, 'failed', 137000);
    if (isReaction) ctx.events.emit('chat.message', toContractMessage(failed, ctx));
  } else if (isReaction) {
    const err = applyReactionMutation(ctx, msg.reply_to ?? '', msg.text ?? '');
    const updated = await applyMessageStatus(ctx, phone, contact, msg, err ? 'failed' : 'sent', err ?? undefined);
    if (err) ctx.events.emit('chat.message', toContractMessage(updated, ctx));
  } else if (msgType !== 'template' && !windowOpen) await applyMessageStatus(ctx, phone, contact, msg, 'failed', 131047);
  else if (shouldFailSpamLimit(ctx)) await applyMessageStatus(ctx, phone, contact, msg, 'failed', 131048);
  else if (shouldFailMarketingPerUser(ctx, category, windowOpen)) await applyMessageStatus(ctx, phone, contact, msg, 'failed', 131049);
  else if (!checkAndRecordPortfolioLimit(ctx, phone, contact.id, windowOpen).allowed) {
    await applyMessageStatus(ctx, phone, contact, msg, 'failed', 130429, 'Business portfolio messaging limit reached (unique users outside customer service window in 24h).');
  } else if (linkedMedia) {
    // Download linked media after returning 200 so failures report webhook failed (131053).
    scheduleLinkedMediaFetch(ctx, phone, contact, msg, linkedMedia, deliverPostAcceptStatuses, (m) => toContractMessage(m, ctx));
  } else {
    await deliverPostAcceptStatuses(ctx, phone, contact, msg);
    await maybeAutoScalePortfolio(ctx, phone);
  }

  return { status: 200, body: buildSendResponse(recipientInput, contact, wamid, sentToBsuid, sentToParent) };
}
