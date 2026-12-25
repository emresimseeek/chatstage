// Instagram Messaging API: send, sender actions, reactions, private replies and attachments.
// docs: business-messaging/instagram-messaging/features/send-message.md
// docs: business-messaging/instagram-messaging/features/sender-actions.md
// docs: business-messaging/instagram-messaging/features/attachment-upload.md
// docs: business-messaging/instagram-messaging/generic-template.md
// docs: business-messaging/instagram-messaging/button-template.md
// docs: business-messaging/instagram-messaging/features/quick-replies.md
// docs: business-messaging/instagram-messaging/features/private-replies.md
import { createHash } from 'node:crypto';
import { invalidParameter, missingParameter } from '../../core/errors.ts';
import type { OutgoingResponse, RequestContext } from '../../core/types.ts';
import { assertMessagesScope, resolveIgTarget } from './auth.ts';
import {
  igEnumParamError,
  igInvalidMediaUrl,
  igMediaNotFound,
  igOutsideMessagingWindow,
  igParamError,
  igPrivateReplyUnavailable,
} from './errors.ts';
import {
  getIgAttachment,
  getIgMessage,
  getIgSettings,
  getOrCreateConversation,
  getWindowOpenUntil,
  listMessagesForChat,
  saveConversation,
  saveIgAttachment,
  saveIgMessage,
  toPublicMessage,
} from './store.ts';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_BUTTONS,
  MAX_BUTTON_TEXT_CHARS,
  MAX_GENERIC_ELEMENTS,
  MAX_GENERIC_TEXT_CHARS,
  MAX_IMAGE_BYTES,
  MAX_MEDIA_BYTES,
  MAX_QUICK_REPLIES,
  MAX_QUICK_REPLY_TITLE_CHARS,
  MAX_TEXT_BYTES,
  MS_7_DAYS,
  type IgMessageRecord,
  type IgMessageType,
} from './types.ts';
import { emitMessageWebhook } from './webhooks.ts';

const REACTION_TO_EMOJI: Record<string, string> = {
  love: '\u2764\uFE0F',
  like: '\uD83D\uDC4D',
  laugh: '\uD83D\uDE02',
  wow: '\uD83D\uDE2E',
  sad: '\uD83D\uDE22',
  angry: '\uD83D\uDE21',
};

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw.trim()) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch { return null; }
  }
  return null;
}

function asNonEmptyString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function isValidUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const IG_MESSAGING_TYPES = ['RESPONSE', 'UPDATE', 'MESSAGE_TAG', 'UTILITY'] as const;
const IG_SENDER_ACTIONS = ['mark_seen', 'typing_on', 'typing_off', 'react', 'unreact'] as const;

function checkMessagingWindow(ctx: RequestContext, igUserId: string, recipientId: string, tag?: string): void {
  const conv = getOrCreateConversation(ctx, igUserId, recipientId);
  const useHumanAgent = tag === 'HUMAN_AGENT';
  const until = getWindowOpenUntil(conv, useHumanAgent);
  if (until === null || ctx.clock.nowMs() > until) {
    throw igOutsideMessagingWindow(useHumanAgent ? '7-day HUMAN_AGENT window' : '24-hour standard window');
  }
}

function validateQuickReplies(raw: unknown): Array<Record<string, unknown>> | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw invalidParameter('quick_replies must be an array', 'message');
  if (raw.length > MAX_QUICK_REPLIES) {
    throw invalidParameter(`Maximum of ${String(MAX_QUICK_REPLIES)} quick replies are supported`, 'message');
  }
  return raw.map((item) => {
    const obj = parseJsonObject(item);
    if (!obj) throw invalidParameter('Each quick reply must be an object', 'message');
    const contentType = asNonEmptyString(obj.content_type);
    if (contentType === 'user_phone_number' || contentType === 'user_email') {
      throw invalidParameter(`Quick reply content_type '${contentType}' is disabled for Instagram`, 'message');
    }
    if (contentType !== 'text') {
      throw invalidParameter("Quick reply content_type must be 'text'", 'message');
    }
    const title = asNonEmptyString(obj.title);
    if (!title) throw invalidParameter('Quick reply title is required', 'message');
    return {
      content_type: 'text',
      title: title.slice(0, MAX_QUICK_REPLY_TITLE_CHARS),
      payload: asNonEmptyString(obj.payload) ?? title,
    };
  });
}

function validateButtons(raw: unknown, allowEmpty = true): Array<Record<string, unknown>> {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw invalidParameter('buttons must be an array', 'message');
  if (!allowEmpty && raw.length === 0) throw invalidParameter('At least 1 button is required', 'message');
  if (raw.length > MAX_BUTTONS) {
    throw invalidParameter(`Maximum of ${String(MAX_BUTTONS)} buttons are supported`, 'message');
  }
  return raw.map((btn) => {
    const obj = parseJsonObject(btn);
    if (!obj) throw invalidParameter('Each button must be an object', 'message');
    const btnType = asNonEmptyString(obj.type);
    if (btnType !== 'web_url' && btnType !== 'postback') {
      throw invalidParameter("Only 'web_url' and 'postback' buttons are supported on Instagram", 'message');
    }
    const title = asNonEmptyString(obj.title);
    if (!title) throw invalidParameter('Button title is required', 'message');
    if (btnType === 'web_url') {
      const url = asNonEmptyString(obj.url);
      if (!url || !isValidUrl(url)) throw invalidParameter('Button url must be a valid HTTP(S) URL', 'message');
      return { type: 'web_url', title, url };
    }
    const payload = asNonEmptyString(obj.payload);
    if (!payload) throw invalidParameter('Postback button payload is required', 'message');
    return { type: 'postback', title, payload };
  });
}

function validateTemplateAttachment(payload: Record<string, unknown>): Record<string, unknown> {
  const tplType = asNonEmptyString(payload.template_type);
  if (tplType === 'generic') {
    const elements = payload.elements;
    if (!Array.isArray(elements) || elements.length === 0 || elements.length > MAX_GENERIC_ELEMENTS) {
      throw invalidParameter(`Generic template requires 1-${String(MAX_GENERIC_ELEMENTS)} elements`, 'message');
    }
    for (const el of elements) {
      const elObj = parseJsonObject(el);
      if (!elObj) throw invalidParameter('Each template element must be an object', 'message');
      const title = asNonEmptyString(elObj.title);
      if (!title || title.length > MAX_GENERIC_TEXT_CHARS) {
        throw invalidParameter(`Generic template title is required (max ${String(MAX_GENERIC_TEXT_CHARS)} chars)`, 'message');
      }
      if (typeof elObj.subtitle === 'string' && elObj.subtitle.length > MAX_GENERIC_TEXT_CHARS) {
        throw invalidParameter(`Generic template subtitle exceeds ${String(MAX_GENERIC_TEXT_CHARS)} characters`, 'message');
      }
      validateButtons(elObj.buttons, true);
    }
    return payload;
  }
  if (tplType === 'button') {
    const text = asNonEmptyString(payload.text);
    if (!text || text.length > MAX_BUTTON_TEXT_CHARS) {
      throw invalidParameter(`Button template text is required (max ${String(MAX_BUTTON_TEXT_CHARS)} chars)`, 'message');
    }
    validateButtons(payload.buttons, false);
    return payload;
  }
  if (tplType === 'product' || tplType === 'notification_messages') {
    const elements = payload.elements;
    if (!Array.isArray(elements) || elements.length === 0 || elements.length > MAX_GENERIC_ELEMENTS) {
      throw invalidParameter(`Template '${tplType}' requires 1-${String(MAX_GENERIC_ELEMENTS)} elements`, 'message');
    }
    return payload;
  }
  throw invalidParameter(`Unsupported Instagram template_type: ${String(tplType)}`, 'message');
}

function handleSenderAction(
  ctx: RequestContext,
  igUserId: string,
  recipientId: string,
  action: string,
): OutgoingResponse {
  if (action === 'mark_seen') {
    const conv = getOrCreateConversation(ctx, igUserId, recipientId);
    const latest = listMessagesForChat(ctx, igUserId, recipientId, 1)[0];
    conv.unread = 0;
    conv.last_read_by_business = latest?.id ?? conv.last_read_by_business;
    saveConversation(ctx, conv);
    ctx.events.emit('chat.read', {
      channel: 'instagram',
      business: igUserId,
      contact: recipientId,
      by: 'business',
      up_to: conv.last_read_by_business,
    });
    return { status: 200, body: { recipient_id: recipientId } };
  }
  if (action === 'typing_on' || action === 'typing_off') {
    ctx.events.emit('chat.typing', {
      channel: 'instagram',
      business: igUserId,
      contact: recipientId,
      by: 'business',
      on: action === 'typing_on',
    });
    return { status: 200, body: { recipient_id: recipientId } };
  }
  if (action === 'react' || action === 'unreact') {
    const payload = parseJsonObject(ctx.req.params.payload);
    const mid = asNonEmptyString(payload?.message_id);
    if (!mid) throw missingParameter('payload.message_id');
    const msg = getIgMessage(ctx, mid);
    if (!msg || msg.business !== igUserId) throw igMediaNotFound(mid);
    msg.reactions = msg.reactions.filter((r) => r.by !== 'business');
    if (action === 'react') {
      const reaction = asNonEmptyString(payload?.reaction) ?? 'love';
      const emoji = REACTION_TO_EMOJI[reaction] ?? reaction;
      msg.reactions.push({ by: 'business', emoji, reaction });
    }
    saveIgMessage(ctx, msg);
    ctx.events.emit('chat.message', toPublicMessage(msg));
    return { status: 200, body: { recipient_id: recipientId } };
  }
  throw igEnumParamError('sender_action', IG_SENDER_ACTIONS, action);
}

function handlePrivateReplyTarget(ctx: RequestContext, commentId: string): string {
  const comment = ctx.store.getObject(commentId);
  if (!comment || comment.type !== 'IGComment') {
    throw igPrivateReplyUnavailable(`comment '${commentId}' does not exist`);
  }
  if (comment.fields.private_reply_sent === true) {
    throw igPrivateReplyUnavailable('only one private reply can be sent per comment');
  }
  const mediaId = asNonEmptyString(comment.fields.media_id);
  const media = mediaId ? ctx.store.getObject(mediaId) : null;
  if (media?.fields.media_product_type === 'LIVE' && media.fields.broadcast_status === 'ENDED') {
    throw igPrivateReplyUnavailable('Instagram Live broadcast has ended');
  }
  if (ctx.clock.nowMs() - comment.created > MS_7_DAYS) {
    throw igPrivateReplyUnavailable('comment is older than 7 days');
  }
  const fromObj = parseJsonObject(comment.fields.from);
  const recipientId = asNonEmptyString(fromObj?.id);
  if (!recipientId) throw igPrivateReplyUnavailable('commenter IGSID not found');
  comment.fields.private_reply_sent = true;
  ctx.store.putObject({ ...comment, updated: ctx.clock.nowMs() });
  return recipientId;
}

interface AttachmentResult {
  type: IgMessageType;
  attachment: { type: string; payload: Record<string, unknown> };
  media?: IgMessageRecord['media'];
  interactive?: Record<string, unknown>;
  attachmentId?: string;
}

function processAttachmentItem(ctx: RequestContext, igUserId: string, item: unknown): AttachmentResult {
  const att = parseJsonObject(item);
  if (!att) throw invalidParameter('Each attachment must be an object', 'message');
  const rawType = asNonEmptyString(att.type);
  if (!rawType) throw missingParameter('message.attachment.type');
  const payload = parseJsonObject(att.payload) ?? {};
  const upper = rawType.toUpperCase();

  if (upper === 'LIKE_HEART') {
    return { type: 'sticker', attachment: { type: 'like_heart', payload: {} } };
  }
  if (upper === 'TEMPLATE') {
    const validated = validateTemplateAttachment(payload);
    return { type: 'template', attachment: { type: 'template', payload: validated }, interactive: validated };
  }
  if (upper === 'MEDIA_SHARE') {
    const postId = asNonEmptyString(payload.id);
    const refAttId = asNonEmptyString(payload.attachment_id);
    if (!postId && !refAttId) throw missingParameter('message.attachment.payload.id');
    if (postId) {
      const post = ctx.store.getObject(postId);
      if (!post || post.fields.owner_id !== igUserId) throw igMediaNotFound(postId);
    }
    return { type: 'image', attachment: { type: 'media_share', payload } };
  }

  const lower = rawType.toLowerCase();
  if (lower !== 'image' && lower !== 'video' && lower !== 'audio' && lower !== 'file') {
    throw invalidParameter(`Unsupported attachment type: ${rawType}`, 'message.attachment.type');
  }
  const msgType: IgMessageType = lower === 'file' ? 'document' : lower;
  const refAttId = asNonEmptyString(payload.attachment_id);
  const url = asNonEmptyString(payload.url);

  if (refAttId) {
    const stored = getIgAttachment(ctx, refAttId);
    if (!stored) throw igMediaNotFound(refAttId);
    const resolved = stored.url ?? `/_sim/media/${stored.media_id ?? refAttId}`;
    return { type: msgType, attachment: { type: lower, payload: { url: resolved } }, media: { id: stored.id, url: resolved } };
  }
  if (url) {
    if (!isValidUrl(url)) throw igInvalidMediaUrl(url);
    let attachmentId: string | undefined;
    if (payload.is_reusable === true || att.is_reusable === true || att.is_reusable === 'true') {
      attachmentId = ctx.ids.nextId();
      saveIgAttachment(ctx, { id: attachmentId, owner_id: igUserId, type: lower, url, is_reusable: true, created_at: ctx.clock.nowMs() });
    }
    return { type: msgType, attachment: { type: lower, payload: { url } }, media: { url }, attachmentId };
  }
  const uploaded = ctx.req.files[0];
  if (!uploaded) throw missingParameter('message.attachment.payload.url');
  const mediaId = ctx.ids.nextId();
  ctx.store.putMedia({
    id: mediaId, ownerId: igUserId, mimeType: uploaded.contentType,
    sha256: createHash('sha256').update(uploaded.data).digest('hex'),
    fileSize: uploaded.data.length, data: uploaded.data, createdAt: ctx.clock.nowMs(),
  });
  const attachmentId = ctx.ids.nextId();
  const mediaUrl = `/_sim/media/${mediaId}`;
  saveIgAttachment(ctx, {
    id: attachmentId, owner_id: igUserId, type: lower, media_id: mediaId, url: mediaUrl,
    mime_type: uploaded.contentType, filename: uploaded.filename, is_reusable: true, created_at: ctx.clock.nowMs(),
  });
  return {
    type: msgType,
    attachment: { type: lower, payload: { url: mediaUrl } },
    media: { id: mediaId, url: mediaUrl, mime_type: uploaded.contentType, filename: uploaded.filename, size: uploaded.data.length },
    attachmentId,
  };
}

interface OutboundContent {
  type: IgMessageType;
  text?: string;
  media?: IgMessageRecord['media'];
  attachments?: Array<{ type: string; payload: Record<string, unknown> }>;
  interactive?: Record<string, unknown>;
  attachmentId?: string;
}

function buildOutboundContent(ctx: RequestContext, igUserId: string, msgObj: Record<string, unknown>): OutboundContent {
  const text = typeof msgObj.text === 'string' ? msgObj.text : undefined;
  const quickReplies = validateQuickReplies(msgObj.quick_replies);
  if (text !== undefined) {
    if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) {
      throw invalidParameter(`Message text must be ${String(MAX_TEXT_BYTES)} UTF-8 bytes or less`, 'message.text');
    }
    return { type: quickReplies ? 'interactive' : 'text', text, ...(quickReplies ? { interactive: { quick_replies: quickReplies } } : {}) };
  }
  const rawList = Array.isArray(msgObj.attachments) ? msgObj.attachments : msgObj.attachment ? [msgObj.attachment] : [];
  if (rawList.length === 0) throw invalidParameter('message must contain text, attachment, or attachments', 'message');
  if (rawList.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw invalidParameter(`Maximum of ${String(MAX_ATTACHMENTS_PER_MESSAGE)} attachments per message`, 'message');
  }
  const results = rawList.map((item) => processAttachmentItem(ctx, igUserId, item));
  const first = results[0]!;
  return {
    type: first.type,
    media: first.media,
    attachments: results.map((r) => r.attachment),
    interactive: first.interactive,
    attachmentId: results.find((r) => r.attachmentId)?.attachmentId,
  };
}

export async function handleSendMessage(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): Promise<OutgoingResponse> {
  const target = resolveIgTarget(ctx, pathParams.id ?? 'me');
  assertMessagesScope(ctx, target.loginMode);
  // Real API order (observed December 2026): messaging_type enum -> recipient -> valid ID -> message/sender_action.
  const rawMessagingType = asNonEmptyString(ctx.req.params.messaging_type);
  if (rawMessagingType && !(IG_MESSAGING_TYPES as readonly string[]).includes(rawMessagingType)) {
    throw igEnumParamError('messaging_type', IG_MESSAGING_TYPES, rawMessagingType);
  }
  const recipientObj = parseJsonObject(ctx.req.params.recipient);
  if (!recipientObj) throw igParamError('The parameter recipient is required');

  const senderAction = asNonEmptyString(ctx.req.params.sender_action);
  const recipientIdRaw = asNonEmptyString(recipientObj.id);
  const commentId = asNonEmptyString(recipientObj.comment_id);
  if (recipientIdRaw && !commentId) {
    const knownContact = ctx.store.getObject(`igc_${recipientIdRaw}`) ?? ctx.store.getObject(recipientIdRaw);
    if ((!knownContact || knownContact.type === 'Page' || knownContact.type === 'WhatsAppBusinessAccount' || knownContact.type === 'WhatsAppBusinessPhoneNumber') && !/^\d{5,}$/.test(recipientIdRaw)) {
      throw igParamError('Parameter error: You cannot send messages to this id');
    }
  }
  if (senderAction) {
    if (!recipientIdRaw) throw igParamError('The parameter recipient is required');
    return handleSenderAction(ctx, target.igUser.id, recipientIdRaw, senderAction);
  }

  let recipientId: string;
  let privateReplyCommentId: string | undefined;
  const tag = asNonEmptyString(ctx.req.params.tag);
  if (commentId) {
    recipientId = handlePrivateReplyTarget(ctx, commentId);
    privateReplyCommentId = commentId;
  } else if (recipientIdRaw) {
    recipientId = recipientIdRaw;
    checkMessagingWindow(ctx, target.igUser.id, recipientId, tag);
  } else {
    throw igParamError('The parameter recipient is required');
  }

  const msgObj = parseJsonObject(ctx.req.params.message);
  if (!msgObj) throw missingParameter('message');
  const replyToMid = asNonEmptyString(parseJsonObject(ctx.req.params.reply_to)?.mid);
  const content = buildOutboundContent(ctx, target.igUser.id, msgObj);
  const now = ctx.clock.nowMs();
  const messageId = ctx.ids.nextOpaque('ig_mid');
  const settings = getIgSettings(ctx);

  const record: IgMessageRecord = {
    id: messageId, channel: 'instagram', business: target.igUser.id, contact: recipientId,
    direction: 'out', type: content.type, at: now,
    ...(content.text !== undefined ? { text: content.text } : {}),
    ...(content.media !== undefined ? { media: content.media } : {}),
    ...(content.attachments && content.attachments.length > 0 ? { attachments: content.attachments } : {}),
    ...(content.interactive !== undefined ? { interactive: content.interactive } : {}),
    ...(replyToMid ? { reply_to: replyToMid } : {}),
    ...(privateReplyCommentId ? { private_reply_comment_id: privateReplyCommentId } : {}),
    ...(tag ? { messaging_tag: tag } : {}),
    reactions: [], status: settings.delivery === 'auto' ? 'sent' : 'accepted', edited: false, edit_count: 0, unsent: false,
  };
  saveIgMessage(ctx, record);
  const conv = getOrCreateConversation(ctx, target.igUser.id, recipientId);
  conv.updated_at = now;
  saveConversation(ctx, conv);

  ctx.events.emit('chat.message', toPublicMessage(record));
  await emitMessageWebhook(ctx, record, target.loginMode);
  if (settings.delivery === 'auto' && settings.delivered_after_ms === 0) {
    record.status = 'delivered';
    saveIgMessage(ctx, record);
    ctx.events.emit('chat.status', { channel: 'instagram', id: record.id, status: 'delivered' });
  }
  return {
    status: 200,
    body: { recipient_id: recipientId, message_id: messageId, ...(content.attachmentId ? { attachment_id: content.attachmentId } : {}) },
  };
}

export function handleUploadAttachment(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const target = resolveIgTarget(ctx, pathParams.id ?? 'me');
  assertMessagesScope(ctx, target.loginMode);
  const msgObj = parseJsonObject(ctx.req.params.message);
  const attObj = parseJsonObject(msgObj?.attachment);
  const rawType = asNonEmptyString(attObj?.type)?.toLowerCase();
  if (rawType !== 'image' && rawType !== 'video' && rawType !== 'audio' && rawType !== 'file') {
    throw invalidParameter('message.attachment.type must be image, video, audio, or file', 'message.attachment.type');
  }
  const payload = parseJsonObject(attObj?.payload) ?? {};
  const url = asNonEmptyString(payload.url);
  const isReusable = payload.is_reusable === true || payload.is_reusable === 'true' || attObj?.is_reusable === true || attObj?.is_reusable === 'true';

  const file = ctx.req.files[0];
  if (file) {
    if (/[^\x00-\x7F]/.test(file.filename)) {
      throw invalidParameter('Media file names containing non-ASCII characters are not supported', 'filedata');
    }
    const maxBytes = rawType === 'image' ? MAX_IMAGE_BYTES : MAX_MEDIA_BYTES;
    if (file.data.length > maxBytes) {
      throw invalidParameter(`Attachment exceeds maximum size of ${String(maxBytes)} bytes`, 'filedata');
    }
    const mediaId = ctx.ids.nextId();
    ctx.store.putMedia({
      id: mediaId, ownerId: target.igUser.id, mimeType: file.contentType,
      sha256: createHash('sha256').update(file.data).digest('hex'),
      fileSize: file.data.length, data: file.data, createdAt: ctx.clock.nowMs(),
    });
    const attachmentId = ctx.ids.nextId();
    saveIgAttachment(ctx, {
      id: attachmentId, owner_id: target.igUser.id, type: rawType, media_id: mediaId,
      url: `/_sim/media/${mediaId}`, mime_type: file.contentType, filename: file.filename,
      is_reusable: isReusable, created_at: ctx.clock.nowMs(),
    });
    return { status: 200, body: { attachment_id: attachmentId } };
  }
  if (!url || !isValidUrl(url)) throw igInvalidMediaUrl(url ?? '');
  const attachmentId = ctx.ids.nextId();
  saveIgAttachment(ctx, { id: attachmentId, owner_id: target.igUser.id, type: rawType, url, is_reusable: isReusable, created_at: ctx.clock.nowMs() });
  return { status: 200, body: { attachment_id: attachmentId } };
}
