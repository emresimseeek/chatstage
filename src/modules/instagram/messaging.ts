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
import { runExclusiveChecks, runParamChecks } from '../../core/param-check.ts';
import type { OutgoingResponse, RequestContext } from '../../core/types.ts';
import { toRelativeSimMediaUrl } from '../../core/url.ts';
import { assertMessagesScope, resolveIgTarget } from './auth.ts';
import {
  IG_MESSAGE_PRECHECK_RULES,
  IG_SEND_EXCLUSIVES,
  validateIgButtons as validateButtons,
  validateIgQuickReplies as validateQuickReplies,
} from './schemas.ts';
import {
  igEnumParamError,
  igInvalidMediaUrl,
  igMediaNotFound,
  igOutsideMessagingWindow,
  igParamError,
  igPrivateReplyUnavailable,
} from './errors.ts';
import { validateIgAttachmentFile, validateIgAttachmentUrl } from './media-validate.ts';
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
  MAX_BUTTON_TEXT_CHARS,
  MAX_GENERIC_ELEMENTS,
  MAX_GENERIC_TEXT_CHARS,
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
  const now = ctx.clock.nowMs();
  if (conv.last_customer_message_at !== null && conv.last_customer_message_at > now) {
    conv.last_customer_message_at = now;
    saveConversation(ctx, conv);
  }
  const useHumanAgent = tag === 'HUMAN_AGENT';
  const until = getWindowOpenUntil(conv, useHumanAgent, now);
  if (until === null || now > until) {
    throw igOutsideMessagingWindow(useHumanAgent ? '7-day HUMAN_AGENT window' : '24-hour standard window');
  }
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
    ctx.events.emit('chat.message', toPublicMessage(msg, ctx));
    // docs: business-messaging/instagram-messaging/webhooks.md — message_reactions has no echo webhook for business reactions.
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
  const now = ctx.clock.nowMs();
  if (now - Math.min(comment.created, now) > MS_7_DAYS) {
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
    const relUrl = toRelativeSimMediaUrl(stored.url ?? `/_sim/media/${stored.media_id ?? refAttId}`);
    return { type: msgType, attachment: { type: lower, payload: { url: relUrl } }, media: { id: stored.id, url: relUrl } };
  }
  if (url) {
    if (!isValidUrl(url)) throw igInvalidMediaUrl(url);
    validateIgAttachmentUrl(ctx, lower, url, false);
    const storedUrl = toRelativeSimMediaUrl(url);
    let attachmentId: string | undefined;
    if (payload.is_reusable === true || att.is_reusable === true || att.is_reusable === 'true') {
      attachmentId = ctx.ids.nextId();
      saveIgAttachment(ctx, { id: attachmentId, owner_id: igUserId, type: lower, url: storedUrl, is_reusable: true, created_at: ctx.clock.nowMs() });
    }
    return { type: msgType, attachment: { type: lower, payload: { url: storedUrl } }, media: { url: storedUrl }, attachmentId };
  }
  const uploaded = ctx.req.files[0];
  if (!uploaded) throw missingParameter('message.attachment.payload.url');
  if (/[^\x00-\x7F]/.test(uploaded.filename)) {
    throw invalidParameter('Media file names containing non-ASCII characters are not supported', 'filedata');
  }
  validateIgAttachmentFile(lower, uploaded.contentType, uploaded.filename, uploaded.data.length, false);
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
  runExclusiveChecks(ctx.req.params, IG_SEND_EXCLUSIVES);
  const preMsgObj = parseJsonObject(ctx.req.params.message);
  if (preMsgObj) {
    runParamChecks({ message: preMsgObj }, IG_MESSAGE_PRECHECK_RULES);
  }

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
  const isAudioVideo = content.attachments?.some((a) => a.type === 'audio' || a.type === 'video') ?? false;
  const igSendRule = isAudioVideo ? 'ig_send_media' : 'ig_send_text';
  const igSendLimit = ctx.usage.checkNamedLimit(igSendRule, `${igSendRule}:${target.igUser.id}`);
  if (!igSendLimit.allowed) throw ctx.usage.limits.toGraphError(igSendLimit);
  if (privateReplyCommentId) {
    const commentObj = ctx.store.getObject(privateReplyCommentId);
    const mediaId = typeof commentObj?.fields.media_id === 'string' ? commentObj.fields.media_id : '';
    const mediaObj = mediaId ? ctx.store.getObject(mediaId) : null;
    const isLive = mediaObj?.fields.media_product_type === 'LIVE';
    const prRule = isLive ? 'ig_private_reply_live' : 'ig_private_reply';
    const prLimit = ctx.usage.checkNamedLimit(prRule, `${prRule}:${target.igUser.id}`);
    if (!prLimit.allowed) throw ctx.usage.limits.toGraphError(prLimit);
  }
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

  ctx.events.emit('chat.message', toPublicMessage(record, ctx));
  await emitMessageWebhook(ctx, record, target.loginMode);
  // docs: business-messaging/instagram-messaging/webhooks.md — no message_deliveries webhook exists for Instagram Messaging.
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
    validateIgAttachmentFile(rawType, file.contentType, file.filename, file.data.length, true);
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
  validateIgAttachmentUrl(ctx, rawType, url, true);
  const attachmentId = ctx.ids.nextId();
  saveIgAttachment(ctx, { id: attachmentId, owner_id: target.igUser.id, type: rawType, url: toRelativeSimMediaUrl(url), is_reusable: isReusable, created_at: ctx.clock.nowMs() });
  return { status: 200, body: { attachment_id: attachmentId } };
}
