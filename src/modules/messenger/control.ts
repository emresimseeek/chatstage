// Control API under /_sim/messenger/* implementing docs/control-api.md.
// docs: docs/control-api.md
import { controlError, parseControlLimit, storeBase64Media } from '../../core/chat/index.ts';
import type { OutgoingResponse, RequestContext, Route } from '../../core/types.ts';
import { toRelativeSimMediaUrl } from '../../core/url.ts';
import {
  getMessage,
  getOrCreateContact,
  getOrCreateThread,
  getSettings,
  listMessagesForThread,
  listMessengerContacts,
  listThreadsForPage,
  saveMessage,
  saveSettings,
  saveThread,
  toContractMessage,
} from './state.ts';
import {
  MESSENGER_LIMITS,
  type MessengerMessageRecord,
  type MessengerSettings,
  type StoredAttachment,
  type StoredMediaInfo,
} from './types.ts';
import {
  emitDeliveryWebhook,
  emitEditWebhook,
  emitFeedbackWebhook,
  emitInboundMessageWebhook,
  emitOptinWebhook,
  emitPostbackWebhook,
  emitReactionWebhook,
  emitReadWebhook,
  emitReferralWebhook,
} from './webhooks.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseLimit(raw: string | null): number {
  return parseControlLimit(raw, 50, MESSENGER_LIMITS.maxListLimit);
}

function requireBusinessPage(ctx: RequestContext, businessId: string): boolean {
  const obj = ctx.store.getObject(businessId);
  return obj !== null && obj.type === 'Page';
}

function storeControlMedia(
  ctx: RequestContext,
  pageId: string,
  mediaInput: Record<string, unknown>,
  fallbackType: string,
): StoredMediaInfo | null {
  const base64 = typeof mediaInput.data_base64 === 'string' ? mediaInput.data_base64 : undefined;
  if (!base64) return null;
  const mimeType = typeof mediaInput.mime_type === 'string' ? mediaInput.mime_type : `${fallbackType}/octet-stream`;
  const filename = typeof mediaInput.filename === 'string' ? mediaInput.filename : undefined;
  const caption = typeof mediaInput.caption === 'string' ? mediaInput.caption : undefined;
  return storeBase64Media(ctx, {
    ownerId: pageId,
    dataBase64: base64,
    mimeType,
    filename,
    caption,
    sha256Encoding: 'hex',
  });
}

function handleGetBusinesses(ctx: RequestContext): OutgoingResponse {
  const pages = ctx.store.listObjects('Page', MESSENGER_LIMITS.maxListLimit);
  return {
    status: 200,
    body: {
      data: pages.map((p) => ({
        id: p.id,
        name: String(p.fields.name ?? p.id),
        handle: String(p.fields.username ?? p.fields.category ?? p.id),
        picture: typeof p.fields.picture === 'string' ? p.fields.picture : '',
      })),
      next: null,
    },
  };
}

function handleGetContacts(ctx: RequestContext): OutgoingResponse {
  const limit = parseLimit(ctx.req.query.get('limit'));
  const users = listMessengerContacts(ctx).slice(0, limit);
  return {
    status: 200,
    body: {
      data: users.map((u) => ({
        id: u.id,
        name: String(u.fields.name ?? u.id),
        handle: String(u.fields.first_name ?? u.id),
        picture: typeof u.fields.profile_pic === 'string' ? u.fields.profile_pic : '',
      })),
      next: null,
    },
  };
}

function handleCreateContact(ctx: RequestContext): OutgoingResponse {
  const name = typeof ctx.req.params.name === 'string' ? ctx.req.params.name.trim() : '';
  if (!name) return controlError(400, 'invalid_param', 'name is required');
  const id = typeof ctx.req.params.id === 'string' && ctx.req.params.id.trim().length > 0
    ? ctx.req.params.id.trim()
    : ctx.ids.nextId();
  const user = getOrCreateContact(ctx, id, {
    name,
    profile_pic: typeof ctx.req.params.picture === 'string' ? ctx.req.params.picture : '',
    locale: typeof ctx.req.params.locale === 'string' ? ctx.req.params.locale : 'en_US',
    timezone: typeof ctx.req.params.timezone === 'number' ? ctx.req.params.timezone : 0,
    gender: typeof ctx.req.params.gender === 'string' ? ctx.req.params.gender : 'unknown',
    phone_account: ctx.req.params.phone_account === true,
  });
  return {
    status: 201,
    body: {
      id: user.id,
      name: String(user.fields.name ?? user.id),
      handle: String(user.fields.first_name ?? user.id),
      picture: typeof user.fields.profile_pic === 'string' ? user.fields.profile_pic : '',
    },
  };
}

function handleGetChats(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const business = pathParams.business ?? '';
  if (!requireBusinessPage(ctx, business)) {
    return controlError(404, 'not_found', `Page '${business}' not found`);
  }
  const limit = parseLimit(ctx.req.query.get('limit'));
  const threads = listThreadsForPage(ctx, business, 'messenger').slice(0, limit);
  return {
    status: 200,
    body: {
      data: threads.map((t) => {
        const last = listMessagesForThread(ctx, t.id, 1)[0];
        const maxWin = t.last_ad_referral_at !== null ? MESSENGER_LIMITS.adWindowMs : MESSENGER_LIMITS.standardWindowMs;
        const winUntil = t.window_open_until !== null ? Math.min(t.window_open_until, ctx.clock.nowMs() + maxWin) : null;
        return {
          contact: t.contact_id,
          last_message: last ? toContractMessage(last, ctx) : null,
          unread: t.unread,
          window_open_until: winUntil,
        };
      }),
      next: null,
    },
  };
}

function handleGetChatMessages(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const business = pathParams.business ?? '';
  const contact = pathParams.contact ?? '';
  if (!requireBusinessPage(ctx, business)) {
    return controlError(404, 'not_found', `Page '${business}' not found`);
  }
  const limit = parseLimit(ctx.req.query.get('limit'));
  const thread = getOrCreateThread(ctx, business, contact, 'messenger');
  const msgs = listMessagesForThread(ctx, thread.id, limit);
  return { status: 200, body: { data: msgs.map((m) => toContractMessage(m, ctx)), next: null } };
}

function buildStickerAttachment(
  ctx: RequestContext,
  params: Record<string, unknown>,
): { media: StoredMediaInfo; attachment: StoredAttachment } {
  const stickerId = typeof params.sticker_id === 'number' ? params.sticker_id : 369239263222822;
  const rawUrl = params.url;
  const hasCustomUrl = typeof rawUrl === 'string';
  const stickerUrl = hasCustomUrl
    ? toRelativeSimMediaUrl(rawUrl)
    : `/_sim/media/sticker_${stickerId}`;
  const storedSticker = !hasCustomUrl ? ctx.store.getMedia(`sticker_${stickerId}`) : null;
  return {
    media: {
      id: `sticker_${stickerId}`,
      url: stickerUrl,
      mime_type: storedSticker?.mimeType ?? 'image/png',
      size: storedSticker?.fileSize ?? 0,
    },
    attachment: { type: 'sticker', payload: { sticker_id: stickerId, url: stickerUrl } },
  };
}

async function handleCustomerMessage(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contact = pathParams.contact ?? '';
  if (!requireBusinessPage(ctx, business)) {
    return controlError(404, 'not_found', `Page '${business}' not found`);
  }
  const type = typeof ctx.req.params.type === 'string' ? ctx.req.params.type : 'text';
  // docs: business-messaging/messenger-platform/webhooks/webhook-events/messages.md — Messenger has no location or contact card customer messages.
  if (type === 'location' || type === 'contacts') {
    return controlError(400, 'unsupported_type', `Messenger does not support customer '${type}' messages.`);
  }
  const now = ctx.clock.nowMs();
  getOrCreateContact(ctx, contact);
  const thread = getOrCreateThread(ctx, business, contact, 'messenger');
  const attachments: StoredAttachment[] = [];
  let media: StoredMediaInfo | undefined;
  let location: MessengerMessageRecord['location'];
  const text = typeof ctx.req.params.text === 'string' ? ctx.req.params.text : undefined;

  if (isRecord(ctx.req.params.media)) {
    const stored = storeControlMedia(ctx, business, ctx.req.params.media, type);
    const url = stored
      ? stored.url
      : (typeof ctx.req.params.media.url === 'string' ? toRelativeSimMediaUrl(ctx.req.params.media.url) : '');
    if (stored) media = stored;
    else if (url) media = { id: ctx.ids.nextId(), url, mime_type: String(ctx.req.params.media.mime_type ?? 'application/octet-stream'), size: 0 };
    const attType = type === 'document' ? 'file' : type;
    attachments.push({ type: attType, payload: { url } });
  } else if (type === 'sticker') {
    const built = buildStickerAttachment(ctx, ctx.req.params);
    media = built.media;
    attachments.push(built.attachment);
  } else if (Array.isArray(ctx.req.params.attachments)) {
    for (const a of ctx.req.params.attachments) {
      if (isRecord(a) && typeof a.type === 'string') {
        const rawPayload = isRecord(a.payload) ? { ...a.payload } : {};
        if (typeof rawPayload.url === 'string' && rawPayload.url.length > 0) {
          rawPayload.url = toRelativeSimMediaUrl(rawPayload.url);
        }
        attachments.push({ type: a.type, payload: rawPayload });
      }
    }
  }

  const replyTo = typeof ctx.req.params.reply_to === 'string' ? ctx.req.params.reply_to : undefined;
  const replyTarget = replyTo ? getMessage(ctx, replyTo) : null;
  const referral = isRecord(ctx.req.params.referral) ? ctx.req.params.referral : undefined;
  const quickReplyPayload = typeof ctx.req.params.quick_reply_payload === 'string' ? ctx.req.params.quick_reply_payload : undefined;
  const commands = Array.isArray(ctx.req.params.commands)
    ? ctx.req.params.commands.filter((c): c is { name: string } => isRecord(c) && typeof c.name === 'string')
    : undefined;

  const isAdReferral = referral?.source === 'ADS';
  const windowDuration = isAdReferral ? MESSENGER_LIMITS.adWindowMs : MESSENGER_LIMITS.standardWindowMs;
  const msg: MessengerMessageRecord = {
    id: `m_${ctx.ids.nextId()}`,
    thread_id: thread.id,
    page_id: business,
    contact_id: contact,
    platform: 'messenger',
    direction: 'in',
    type,
    at: now,
    ...(text !== undefined ? { text } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(media ? { media } : {}),
    ...(location ? { location } : {}),
    ...(quickReplyPayload !== undefined ? { quick_reply_payload: quickReplyPayload } : {}),
    ...(referral ? { referral } : {}),
    ...(commands && commands.length > 0 ? { commands } : {}),
    ...(replyTo ? { reply_to: replyTo, is_self_reply: replyTarget?.direction === 'in' } : {}),
    reactions: [],
    edited: false,
    edit_count: 0,
    unsent: false,
  };
  saveMessage(ctx, msg);
  thread.updated_at = now;
  thread.unread += 1;
  thread.last_customer_message_at = now;
  thread.window_open_until = Math.max(thread.window_open_until ?? 0, now + windowDuration);
  if (isAdReferral) thread.last_ad_referral_at = now;
  saveThread(ctx, thread);

  const contractMsg = toContractMessage(msg, ctx);
  ctx.events.emit('chat.message', contractMsg);
  await emitInboundMessageWebhook(ctx, thread, msg);
  return { status: 201, body: contractMsg };
}

async function handleCustomerRead(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contact = pathParams.contact ?? '';
  if (!requireBusinessPage(ctx, business)) return controlError(404, 'not_found', `Page '${business}' not found`);
  const thread = getOrCreateThread(ctx, business, contact, 'messenger');
  const upToId = typeof ctx.req.params.message_id === 'string' ? ctx.req.params.message_id : undefined;
  const target = upToId ? getMessage(ctx, upToId) : null;
  const watermark = target ? target.at : ctx.clock.nowMs();
  const prevWatermark = thread.read_watermark;
  thread.unread = 0;
  thread.read_watermark = Math.max(thread.read_watermark, watermark);
  saveThread(ctx, thread);
  const msgs = listMessagesForThread(ctx, thread.id, MESSENGER_LIMITS.maxListLimit);
  let markedCount = 0;
  for (const m of msgs) {
    if (m.direction !== 'out' || m.at > watermark || m.status === 'read') continue;
    m.status = 'read'; saveMessage(ctx, m);
    ctx.events.emit('chat.status', { channel: 'messenger', id: m.id, status: 'read' });
    markedCount += 1;
  }
  if (markedCount === 0 && watermark <= prevWatermark) return { status: 200, body: { ok: true, watermark } };
  ctx.events.emit('chat.read', { channel: 'messenger', business, contact, by: 'customer', up_to: upToId ?? null });
  await emitReadWebhook(ctx, thread, watermark);
  return { status: 200, body: { ok: true, watermark } };
}

function handleCustomerTyping(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const business = pathParams.business ?? '';
  const contact = pathParams.contact ?? '';
  const on = ctx.req.params.on !== false;
  ctx.events.emit('chat.typing', { channel: 'messenger', business, contact, by: 'customer', on });
  return { status: 200, body: { ok: true, on } };
}

async function handleCustomerReaction(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contact = pathParams.contact ?? '';
  const mid = typeof ctx.req.params.message_id === 'string' ? ctx.req.params.message_id : '';
  const emoji = typeof ctx.req.params.emoji === 'string' ? ctx.req.params.emoji : '';
  const msg = getMessage(ctx, mid);
  if (!msg || msg.page_id !== business) return controlError(404, 'not_found', `Message '${mid}' not found`);
  const thread = getOrCreateThread(ctx, business, contact, 'messenger');
  const now = ctx.clock.nowMs();
  msg.reactions = msg.reactions.filter((r) => r.by !== 'customer');
  const action: 'react' | 'unreact' = emoji ? 'react' : 'unreact';
  if (emoji) {
    msg.reactions.push({ by: 'customer', emoji, reaction: 'other', at: now });
    thread.last_customer_message_at = now;
    thread.window_open_until = Math.max(thread.window_open_until ?? 0, now + MESSENGER_LIMITS.standardWindowMs);
    saveThread(ctx, thread);
  }
  saveMessage(ctx, msg);
  const contractMsg = toContractMessage(msg, ctx);
  ctx.events.emit('chat.message', contractMsg);
  await emitReactionWebhook(ctx, thread, msg.id, emoji, action);
  return { status: 200, body: contractMsg };
}

async function handleCustomerEdit(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contact = pathParams.contact ?? '';
  const mid = pathParams.id ?? '';
  const newText = typeof ctx.req.params.text === 'string' ? ctx.req.params.text : '';
  if (!newText) return controlError(400, 'invalid_param', 'text is required');
  const msg = getMessage(ctx, mid);
  if (!msg || msg.page_id !== business || msg.direction !== 'in') {
    return controlError(404, 'not_found', `Inbound message '${mid}' not found`);
  }
  if (msg.edit_count >= MESSENGER_LIMITS.maxEditsPerMessage) {
    return controlError(409, 'edit_limit', 'Message cannot be edited more than 5 times');
  }
  msg.text = newText;
  msg.edited = true;
  msg.edit_count += 1;
  saveMessage(ctx, msg);
  const thread = getOrCreateThread(ctx, business, contact, 'messenger');
  const contractMsg = toContractMessage(msg, ctx);
  ctx.events.emit('chat.message', contractMsg);
  await emitEditWebhook(ctx, thread, msg.id, newText, msg.edit_count);
  return { status: 200, body: contractMsg };
}

function handleCustomerUnsend(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  // docs: business-messaging/messenger-platform/webhooks/webhook-events.md
  // docs: business-messaging/messenger-platform/webhooks/webhook-events/messages.md
  // Messenger Platform has no unsend/is_deleted webhook event for customer-deleted messages.
  const business = pathParams.business ?? '';
  const mid = pathParams.id ?? '';
  const msg = getMessage(ctx, mid);
  if (!msg || msg.page_id !== business) return controlError(404, 'not_found', `Message '${mid}' not found`);
  msg.unsent = true;
  msg.text = undefined;
  msg.attachments = undefined;
  msg.media = undefined;
  saveMessage(ctx, msg);
  const contractMsg = toContractMessage(msg, ctx);
  ctx.events.emit('chat.message', contractMsg);
  return { status: 200, body: contractMsg };
}

async function handleManualStatus(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const mid = pathParams.id ?? '';
  const status = typeof ctx.req.params.status === 'string' ? ctx.req.params.status : '';
  // docs: business-messaging/messenger-platform/webhooks/webhook-events.md
  // Messenger documents message_deliveries and message_reads webhooks, but no failed-delivery webhook.
  if (status !== 'delivered' && status !== 'read') {
    return controlError(400, 'invalid_param', 'status must be delivered or read (Messenger has no failed-delivery webhook)');
  }
  const msg = getMessage(ctx, mid);
  if (!msg || msg.direction !== 'out') return controlError(404, 'not_found', `Outbound message '${mid}' not found`);
  msg.status = status;
  saveMessage(ctx, msg);
  const thread = getOrCreateThread(ctx, msg.page_id, msg.contact_id, msg.platform);
  ctx.events.emit('chat.status', { channel: 'messenger', id: msg.id, status });
  if (status === 'delivered') {
    thread.delivery_watermark = Math.max(thread.delivery_watermark, msg.at);
    saveThread(ctx, thread);
    await emitDeliveryWebhook(ctx, thread, [msg.id], thread.delivery_watermark);
  } else if (status === 'read') {
    thread.read_watermark = Math.max(thread.read_watermark, msg.at);
    saveThread(ctx, thread);
    ctx.events.emit('chat.read', { channel: 'messenger', business: msg.page_id, contact: msg.contact_id, by: 'customer', up_to: msg.id });
    await emitReadWebhook(ctx, thread, thread.read_watermark);
  }
  return { status: 200, body: toContractMessage(msg, ctx) };
}

function handleGetSettings(ctx: RequestContext): OutgoingResponse {
  const pageId = ctx.req.query.get('business') ?? ctx.store.listObjects('Page', 1)[0]?.id ?? '';
  return { status: 200, body: getSettings(ctx, pageId) };
}

function handlePostSettings(ctx: RequestContext): OutgoingResponse {
  const pageId = typeof ctx.req.params.business === 'string' && ctx.req.params.business
    ? ctx.req.params.business
    : (ctx.store.listObjects('Page', 1)[0]?.id ?? '');
  const updated = saveSettings(ctx, pageId, ctx.req.params as Partial<MessengerSettings>);
  return { status: 200, body: updated };
}

async function handleCustomerPostback(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contact = pathParams.contact ?? '';
  if (!requireBusinessPage(ctx, business)) return controlError(404, 'not_found', `Page '${business}' not found`);
  const now = ctx.clock.nowMs();
  getOrCreateContact(ctx, contact);
  const thread = getOrCreateThread(ctx, business, contact, 'messenger');
  thread.last_customer_message_at = now;
  thread.window_open_until = Math.max(thread.window_open_until ?? 0, now + MESSENGER_LIMITS.standardWindowMs);
  thread.updated_at = now;
  saveThread(ctx, thread);
  const title = typeof ctx.req.params.title === 'string' ? ctx.req.params.title : '';
  const payload = typeof ctx.req.params.payload === 'string' ? ctx.req.params.payload : '';
  const referral = isRecord(ctx.req.params.referral) ? ctx.req.params.referral : undefined;
  const mid = `m_${ctx.ids.nextId()}`;
  await emitPostbackWebhook(ctx, thread, { mid, title, payload, referral });
  return { status: 200, body: { ok: true, mid } };
}

async function handleCustomerReferral(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contact = pathParams.contact ?? '';
  if (!requireBusinessPage(ctx, business)) return controlError(404, 'not_found', `Page '${business}' not found`);
  const now = ctx.clock.nowMs();
  getOrCreateContact(ctx, contact);
  const thread = getOrCreateThread(ctx, business, contact, 'messenger');
  const referral = isRecord(ctx.req.params.referral) ? ctx.req.params.referral : ctx.req.params;
  if (referral.source === 'ADS') {
    thread.last_ad_referral_at = now;
    thread.window_open_until = Math.max(thread.window_open_until ?? 0, now + MESSENGER_LIMITS.adWindowMs);
    saveThread(ctx, thread);
  }
  await emitReferralWebhook(ctx, thread, referral);
  return { status: 200, body: { ok: true } };
}

async function handleCustomerOptin(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contact = pathParams.contact ?? '';
  if (!requireBusinessPage(ctx, business)) return controlError(404, 'not_found', `Page '${business}' not found`);
  getOrCreateContact(ctx, contact);
  const thread = getOrCreateThread(ctx, business, contact, 'messenger');
  const optin = isRecord(ctx.req.params.optin) ? ctx.req.params.optin : ctx.req.params;
  await emitOptinWebhook(ctx, thread, optin);
  return { status: 200, body: { ok: true } };
}

async function handleCustomerFeedback(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contact = pathParams.contact ?? '';
  if (!requireBusinessPage(ctx, business)) return controlError(404, 'not_found', `Page '${business}' not found`);
  getOrCreateContact(ctx, contact);
  const thread = getOrCreateThread(ctx, business, contact, 'messenger');
  const screens = Array.isArray(ctx.req.params.feedback_screens)
    ? (ctx.req.params.feedback_screens as Array<Record<string, unknown>>)
    : [];
  await emitFeedbackWebhook(ctx, thread, screens);
  return { status: 200, body: { ok: true } };
}

export const messengerControlRoutes: Route[] = [
  { method: 'GET', pattern: '/businesses', public: true, handler: handleGetBusinesses },
  { method: 'GET', pattern: '/contacts', public: true, handler: handleGetContacts },
  { method: 'POST', pattern: '/contacts', public: true, handler: handleCreateContact },
  { method: 'GET', pattern: '/chats/:business', public: true, handler: handleGetChats },
  { method: 'GET', pattern: '/chats/:business/:contact/messages', public: true, handler: handleGetChatMessages },
  { method: 'POST', pattern: '/chats/:business/:contact/messages', public: true, handler: handleCustomerMessage },
  { method: 'POST', pattern: '/chats/:business/:contact/read', public: true, handler: handleCustomerRead },
  { method: 'POST', pattern: '/chats/:business/:contact/typing', public: true, handler: handleCustomerTyping },
  { method: 'POST', pattern: '/chats/:business/:contact/reactions', public: true, handler: handleCustomerReaction },
  { method: 'POST', pattern: '/chats/:business/:contact/messages/:id/edit', public: true, handler: handleCustomerEdit },
  { method: 'POST', pattern: '/chats/:business/:contact/messages/:id/unsend', public: true, handler: handleCustomerUnsend },
  { method: 'POST', pattern: '/chats/:business/:contact/postback', public: true, handler: handleCustomerPostback },
  { method: 'POST', pattern: '/chats/:business/:contact/referral', public: true, handler: handleCustomerReferral },
  { method: 'POST', pattern: '/chats/:business/:contact/optin', public: true, handler: handleCustomerOptin },
  { method: 'POST', pattern: '/chats/:business/:contact/feedback', public: true, handler: handleCustomerFeedback },
  { method: 'POST', pattern: '/messages/:id/status', public: true, handler: handleManualStatus },
  { method: 'GET', pattern: '/settings', public: true, handler: handleGetSettings },
  { method: 'POST', pattern: '/settings', public: true, handler: handlePostSettings },
];
