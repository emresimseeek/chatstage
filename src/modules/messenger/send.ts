// Messenger Platform Send API handlers.
// docs: business-messaging/messenger-platform/send-messages.md
// docs: business-messaging/messenger-platform/reference/messenger-platform-send-api.md
// docs: business-messaging/messenger-platform/discovery/private-replies.md
import { GraphError, resolveLocale } from '../../core/errors.ts';
import type { GraphObject, OutgoingResponse, RequestContext } from '../../core/types.ts';
import { validateEndpointParams } from '../../core/validate.ts';
import { handleSingleAttachment, handleUploadAttachment } from './attachments.ts';
import { runParamChecks } from '../../core/param-check.ts';
import {
  invalidPersonaIdError,
  isWellFormedPsid,
  messengerCannotSendToId,
  messengerInvalidParam,
  messengerMissingTagError,
  messengerUnexpectedInternalError,
  outsideMessagingWindow,
  personNotAvailable,
} from './errors.ts';
import { MESSAGE_POSTCHECK_RULES } from './schemas.ts';
import {
  assertMessagingAccess,
  getMessage,
  getOrCreateContact,
  getOrCreateThread,
  getSettings,
  hasOpenWindow,
  resolvePage,
  saveMessage,
  saveThread,
  toContractMessage,
} from './state.ts';
import {
  MESSENGER_LIMITS,
  type MessengerMessageRecord,
  type MessengerSettings,
  type MessengerThreadRecord,
  type StoredAttachment,
  type StoredMediaInfo,
} from './types.ts';
import {
  parseJsonObject,
  validateMessageAttachmentTypePrecheck,
  validateMessagingTypeAndTag,
  validateMessagingTypeEnum,
  validateNotificationTypePrecheck,
  validateQuickReplies,
  validateRecipient,
  validateSenderAction,
  validateTagEnumPrecheck,
  type ValidatedRecipient,
} from './validate-message.ts';
import {
  emitDeliveryWebhook,
  emitEchoWebhook,
  emitReadWebhook,
} from './webhooks.ts';

export { handleUploadAttachment };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function validatePrivateReply(ctx: RequestContext, page: GraphObject, rec: ValidatedRecipient): string {
  const target = ctx.store.getObject(rec.id);
  if (!target) {
    if (rec.kind === 'comment_id') {
      const isTr = resolveLocale(ctx.req) === 'tr';
      throw new GraphError({
        status: 400,
        code: 100,
        subcode: 1893060,
        type: 'OAuthException',
        message: 'Invalid parameter',
        userTitle: isTr ? 'Özel Yanıt Yorum Kodu Geçersiz' : 'Invalid Private Reply Comment ID',
        userMessage: isTr
          ? `Sağlanan comment_id (${rec.id}) geçerli değil. Yorum silinmiş olabilir veya kod formatı yanlış olabilir. Lütfen comment_id değerini doğrulayın ve tekrar deneyin.`
          : `The provided comment_id (${rec.id}) is not valid. The comment may have been deleted or the ID format may be incorrect. Please verify the comment_id and try again.`,
      });
    }
    throw messengerInvalidParam(`Target ${rec.kind} '${rec.id}' does not exist`, undefined, 'recipient');
  }
  const now = ctx.clock.nowMs();
  if (now > Math.min(target.created, now) + MESSENGER_LIMITS.privateReplyWindowMs) {
    throw outsideMessagingWindow();
  }
  const repliedKey = `msgr_private_reply_${page.id}_${rec.id}`;
  if (ctx.store.getObject(repliedKey)) {
    throw messengerInvalidParam('A private reply has already been sent for this post or comment', undefined, 'recipient');
  }
  const from = target.fields.from;
  let recipientId = rec.id;
  if (isRecord(from) && typeof from.id === 'string') {
    const senderObj = ctx.store.getObject(from.id);
    if (senderObj?.type === 'Page') {
      throw messengerInvalidParam('Cannot send private reply message to another Facebook Page', undefined, 'recipient');
    }
    recipientId = from.id;
  }
  ctx.store.putObject({
    id: repliedKey,
    type: 'MessengerPrivateReply',
    fields: { id: repliedKey, page_id: page.id, target_id: rec.id, recipient_id: recipientId },
    created: now,
    updated: now,
    deleted: false,
  });
  return recipientId;
}

async function handleSenderActionCall(
  ctx: RequestContext,
  page: GraphObject,
  thread: MessengerThreadRecord,
  action: string,
): Promise<OutgoingResponse> {
  const validated = validateSenderAction(action, ctx.req.params);
  if (validated.action === 'typing_on' || validated.action === 'typing_off') {
    ctx.events.emit('chat.typing', {
      channel: 'messenger',
      business: page.id,
      contact: thread.contact_id,
      by: 'business',
      on: validated.action === 'typing_on',
    });
    return { status: 200, body: { recipient_id: thread.contact_id } };
  }
  if (validated.action === 'mark_seen') {
    thread.unread = 0;
    thread.updated_at = ctx.clock.nowMs();
    saveThread(ctx, thread);
    ctx.events.emit('chat.read', {
      channel: 'messenger',
      business: page.id,
      contact: thread.contact_id,
      by: 'business',
      up_to: null,
    });
    return { status: 200, body: { recipient_id: thread.contact_id } };
  }
  const targetMsg = getMessage(ctx, validated.messageId!);
  if (!targetMsg || targetMsg.page_id !== page.id) {
    throw messengerInvalidParam(`Message '${validated.messageId}' not found`, undefined, 'payload');
  }
  const now = ctx.clock.nowMs();
  targetMsg.reactions = targetMsg.reactions.filter((r) => r.by !== 'business');
  if (validated.action === 'react' && validated.reaction) {
    targetMsg.reactions.push({ by: 'business', emoji: validated.reaction, reaction: 'other', at: now });
  }
  saveMessage(ctx, targetMsg);
  ctx.events.emit('chat.message', toContractMessage(targetMsg, ctx));
  // docs: business-messaging/messenger-platform/webhooks/webhook-events/message-reactions.md
  // message_reactions fires only when a customer reacts; business reactions have no echo webhook.
  return { status: 200, body: { recipient_id: thread.contact_id } };
}

async function emitOutboundLifecycle(
  ctx: RequestContext,
  pageId: string,
  recipientId: string,
  thread: MessengerThreadRecord,
  msg: MessengerMessageRecord,
  settings: MessengerSettings,
): Promise<void> {
  ctx.events.emit('chat.message', toContractMessage(msg, ctx));
  ctx.events.emit('chat.status', { channel: 'messenger', id: msg.id, status: 'accepted' });
  await emitEchoWebhook(ctx, thread, msg);

  if (settings.delivery !== 'auto' || settings.delivered_after_ms !== 0) return;
  msg.status = 'delivered';
  saveMessage(ctx, msg);
  thread.delivery_watermark = Math.max(thread.delivery_watermark, msg.at);
  saveThread(ctx, thread);
  ctx.events.emit('chat.status', { channel: 'messenger', id: msg.id, status: 'delivered' });
  await emitDeliveryWebhook(ctx, thread, [msg.id], thread.delivery_watermark);

  if (settings.read !== 'auto') return;
  msg.status = 'read';
  saveMessage(ctx, msg);
  thread.read_watermark = Math.max(thread.read_watermark, msg.at);
  saveThread(ctx, thread);
  ctx.events.emit('chat.status', { channel: 'messenger', id: msg.id, status: 'read' });
  ctx.events.emit('chat.read', { channel: 'messenger', business: pageId, contact: recipientId, by: 'customer', up_to: msg.id });
  await emitReadWebhook(ctx, thread, thread.read_watermark);
}

function buildOutboundMessageFields(
  ctx: RequestContext,
  pageId: string,
  rawMessage: Record<string, unknown>,
): {
  messageType: string;
  text?: string;
  attachments: StoredAttachment[];
  media?: StoredMediaInfo;
  location?: MessengerMessageRecord['location'];
  template?: Record<string, unknown>;
  quickReplies?: Array<Record<string, unknown>>;
  metadata?: string;
  attachmentId?: string;
  templateType?: string;
} {
  let metadata: string | undefined;
  runParamChecks({ message: rawMessage }, MESSAGE_POSTCHECK_RULES);
  if (rawMessage.metadata !== undefined) {
    metadata = String(rawMessage.metadata);
  }
  const quickReplies = rawMessage.quick_replies !== undefined ? validateQuickReplies(rawMessage.quick_replies) : undefined;
  const text = typeof rawMessage.text === 'string' ? rawMessage.text : undefined;
  if (text !== undefined) {
    if (text.length === 0) throw messengerInvalidParam('message.text cannot be empty', undefined, 'message');
    if (text.length > MESSENGER_LIMITS.maxTextLength) {
      throw messengerInvalidParam(`message.text exceeds ${MESSENGER_LIMITS.maxTextLength} characters`, undefined, 'message');
    }
  }
  if (rawMessage.sticker_id !== undefined) {
    return {
      messageType: 'sticker',
      attachments: [{ type: 'sticker', payload: { sticker_id: rawMessage.sticker_id } }],
      metadata,
      quickReplies,
    };
  }
  if (isRecord(rawMessage.attachment)) {
    const res = handleSingleAttachment(ctx, pageId, rawMessage.attachment);
    return {
      messageType: res.messageType,
      text,
      attachments: [res.stored],
      media: res.media,
      location: res.location,
      template: res.template,
      metadata,
      quickReplies,
      attachmentId: res.attachmentId,
      templateType: res.templateType,
    };
  }
  if (Array.isArray(rawMessage.attachments)) {
    if (rawMessage.attachments.length === 0 || rawMessage.attachments.length > MESSENGER_LIMITS.maxMultipleImages) {
      throw messengerInvalidParam(`message.attachments allows 1 to ${MESSENGER_LIMITS.maxMultipleImages} images`, undefined, 'message');
    }
    const stored: StoredAttachment[] = [];
    let firstMedia: StoredMediaInfo | undefined;
    for (const item of rawMessage.attachments) {
      if (!isRecord(item) || item.type !== 'image') {
        throw messengerInvalidParam('Multiple attachments only support type image', undefined, 'message');
      }
      const res = handleSingleAttachment(ctx, pageId, item);
      stored.push(res.stored);
      firstMedia ??= res.media;
    }
    return { messageType: 'image', text, attachments: stored, media: firstMedia, metadata, quickReplies };
  }
  if (text !== undefined) {
    return { messageType: 'text', text, attachments: [], metadata, quickReplies };
  }
  throw messengerInvalidParam('message must include text, attachment, attachments, or sticker_id', undefined, 'message');
}

function resolveSendRecipient(ctx: RequestContext, page: GraphObject, rec: ValidatedRecipient): { recipientId: string; isPrivateReply: boolean } {
  if (rec.kind === 'customer_matching') {
    const token = ctx.token;
    if (token && token.type !== 'app' && !token.scopes.includes('*') && !token.scopes.includes('pages_messaging_phone_number')) {
      throw new GraphError({
        status: 403,
        code: 230,
        type: 'OAuthException',
        message: '(#230) Requires pages_messaging_phone_number permission to manage the object',
      });
    }
  }
  const isPrivateReply = rec.kind === 'post_id' || rec.kind === 'comment_id';
  const recipientId = isPrivateReply ? validatePrivateReply(ctx, page, rec) : rec.id;
  const contact = ctx.store.getObject(recipientId);
  if (rec.kind === 'psid') {
    if (contact && contact.type === 'User') {
      if (contact.fields.messenger_blocked === true || contact.fields.messenger_unavailable === true) throw personNotAvailable(recipientId);
    } else if (!contact && isWellFormedPsid(rec.id)) {
      // Observed on real API, December 2026: MESSAGE_TAG without tag fails with 2018199 before the foreign-PSID (#-1) error.
      if (asNonEmptyString(ctx.req.params.messaging_type) === 'MESSAGE_TAG' && !asNonEmptyString(ctx.req.params.tag)) {
        throw messengerMissingTagError();
      }
      throw messengerUnexpectedInternalError(resolveLocale(ctx.req));
    } else {
      throw messengerCannotSendToId();
    }
  } else if (contact?.fields.messenger_blocked === true || contact?.fields.messenger_unavailable === true) {
    throw personNotAvailable(recipientId);
  } else if (!contact && (rec.kind === 'user_ref' || rec.kind === 'one_time_notif_token' || rec.kind === 'notification_messages_token' || isPrivateReply)) {
    getOrCreateContact(ctx, recipientId);
  } else if (!contact) {
    throw messengerCannotSendToId();
  }
  return { recipientId, isPrivateReply };
}

function assertCallingTemplateAllowed(
  ctx: RequestContext,
  pageId: string,
  recipientId: string,
  built: { templateType?: string; template?: Record<string, unknown> },
): void {
  const tpl = built.template;
  const checkButtons = (list: unknown): boolean => Array.isArray(list) && list.some((b) => isRecord(b) && b.type === 'audio_call');
  const hasAudioCallButton = Boolean(
    tpl && (checkButtons(tpl.buttons) || (Array.isArray(tpl.elements) && tpl.elements.some((el) => isRecord(el) && checkButtons(el.buttons)))),
  );
  if (built.templateType === 'calling_optin' || built.templateType === 'call_prompt' || hasAudioCallButton) {
    if (ctx.store.getObject(`msgr_call_sim_settings_${pageId}`)?.fields.feature_enabled === false) {
      throw messengerInvalidParam('Calling is not enabled for this Page', undefined, 'message');
    }
    if (ctx.store.getObject(`msgr_call_settings_${pageId}`)?.fields.audio_enabled === false) {
      throw messengerInvalidParam('Audio calling is not enabled for this Page', undefined, 'message');
    }
  }
  if (built.templateType === 'calling_optin') {
    const permObj = ctx.store.getObject(`msgr_call_perm_${pageId}_${recipientId}`);
    const cutoff = ctx.clock.nowMs() - MESSENGER_LIMITS.standardWindowMs;
    const recentReqs = Array.isArray(permObj?.fields.request_timestamps)
      ? permObj.fields.request_timestamps.filter((ts): ts is number => typeof ts === 'number' && ts >= cutoff && ts <= ctx.clock.nowMs())
      : [];
    if (recentReqs.length >= 2) {
      throw messengerInvalidParam('Rate limit reached: at most 2 call permission requests per thread per day', undefined, 'message');
    }
  }
}

export async function handleSendMessage(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): Promise<OutgoingResponse> {
  const page = resolvePage(ctx, pathParams.id ?? 'me');
  assertMessagingAccess(ctx, page);
  // Real API order (observed December 2026): spec param/enum checks -> recipient format -> tag/attachment type -> PSID validity -> message/sender_action.
  const rec = validateRecipient(ctx.req.params.recipient);
  validateEndpointParams(ctx.spec, 'Page', 'messages', 'POST', ctx.req.params, { skipRequired: true, skipParams: ['recipient', 'tag', 'messaging_type', 'notification_type'] });
  validateMessagingTypeEnum(ctx.req.params);
  validateNotificationTypePrecheck(ctx.req.params);
  validateTagEnumPrecheck(ctx.req.params);
  validateMessageAttachmentTypePrecheck(ctx.req.params);
  const personaId = asNonEmptyString(ctx.req.params.persona_id);
  if (personaId) {
    const persona = ctx.store.getObject(personaId);
    if (!persona || persona.type !== 'Persona' || persona.fields.page_id !== page.id) {
      throw invalidPersonaIdError();
    }
  }
  const { recipientId, isPrivateReply } = resolveSendRecipient(ctx, page, rec);

  const thread = getOrCreateThread(ctx, page.id, recipientId, 'messenger');
  const senderAction = asNonEmptyString(ctx.req.params.sender_action);
  if (senderAction) {
    return handleSenderActionCall(ctx, page, thread, senderAction);
  }

  const meta = validateMessagingTypeAndTag(ctx.req.params);

  const rawMessage = parseJsonObject(ctx.req.params.message, 'message');
  if (!rawMessage) {
    throw messengerInvalidParam('The parameter message or sender_action is required', undefined, 'message');
  }

  const built = buildOutboundMessageFields(ctx, page.id, rawMessage);
  const isAudioVideo = built.attachments.some((a) => a.type === 'audio' || a.type === 'video');
  const sendRule = isAudioVideo ? 'msgr_send_media' : 'msgr_send_text';
  const sendLimit = ctx.usage.checkNamedLimit(sendRule, `${sendRule}:${page.id}`);
  if (!sendLimit.allowed) throw ctx.usage.limits.toGraphError(sendLimit);
  const hvLimit = ctx.usage.checkNamedLimit('msgr_high_volume', `msgr_high_volume:${page.id}`);
  if (!hvLimit.allowed) throw ctx.usage.limits.toGraphError(hvLimit);
  if (isPrivateReply) {
    const prLimit = ctx.usage.checkNamedLimit('msgr_private_reply', `msgr_private_reply:${page.id}`);
    if (!prLimit.allowed) throw ctx.usage.limits.toGraphError(prLimit);
  }
  const engagedUsers = Math.max(1, ctx.store.listObjects('UnifiedThread', 500).filter((t) => t.fields.page_id === page.id).length);
  const dailyLimit = ctx.usage.checkNamedLimit('msgr_24h', `msgr_24h:${page.id}`, { limit: 200 * engagedUsers });
  if (!dailyLimit.allowed) throw ctx.usage.limits.toGraphError(dailyLimit);
  const settings = getSettings(ctx, page.id);
  if (!isPrivateReply && settings.enforce_window && rec.kind === 'psid' && !hasOpenWindow(ctx, thread, meta.tag, built.templateType)) {
    throw outsideMessagingWindow();
  }
  if (meta.tag === 'CUSTOMER_FEEDBACK' && built.templateType !== 'customer_feedback') {
    throw messengerInvalidParam('CUSTOMER_FEEDBACK tag can only be used with customer_feedback template', undefined, 'tag');
  }
  assertCallingTemplateAllowed(ctx, page.id, recipientId, built);

  const replyToMid = asNonEmptyString(parseJsonObject(ctx.req.params.reply_to, 'reply_to')?.mid);
  const replyTarget = replyToMid ? getMessage(ctx, replyToMid) : null;
  const now = ctx.clock.nowMs();
  const msg = createOutboundRecord({
    ctx, pageId: page.id, threadId: thread.id, recipientId, built, meta, now,
    ...(replyToMid ? { replyToMid, isSelfReply: replyTarget?.direction === 'out' } : {}),
    ...(personaId ? { personaId } : {}),
    ...(isPrivateReply ? { privateReplyTarget: rec.id } : {}),
  });
  saveMessage(ctx, msg);
  thread.updated_at = now;
  saveThread(ctx, thread);
  if (built.templateType === 'calling_optin') {
    ctx.events.emit('messenger.call_permission_request', { business: page.id, contact: recipientId, message_id: msg.id });
  }
  await emitOutboundLifecycle(ctx, page.id, recipientId, thread, msg, settings);
  const responseBody: Record<string, unknown> = { recipient_id: recipientId, message_id: msg.id };
  if (built.attachmentId) responseBody.attachment_id = built.attachmentId;
  return { status: 200, body: responseBody };
}

function createOutboundRecord(input: {
  ctx: RequestContext;
  pageId: string;
  threadId: string;
  recipientId: string;
  built: ReturnType<typeof buildOutboundMessageFields>;
  meta: ReturnType<typeof validateMessagingTypeAndTag>;
  now: number;
  replyToMid?: string;
  isSelfReply?: boolean;
  personaId?: string;
  privateReplyTarget?: string;
}): MessengerMessageRecord {
  const { ctx, built, meta, now } = input;
  return {
    id: `m_${ctx.ids.nextId()}`,
    thread_id: input.threadId,
    page_id: input.pageId,
    contact_id: input.recipientId,
    platform: 'messenger',
    direction: 'out',
    type: built.messageType,
    at: now,
    ...(built.text !== undefined ? { text: built.text } : {}),
    ...(built.attachments.length > 0 ? { attachments: built.attachments } : {}),
    ...(built.media ? { media: built.media } : {}),
    ...(built.location ? { location: built.location } : {}),
    ...(built.template ? { template: built.template } : {}),
    ...(built.quickReplies ? { quick_replies: built.quickReplies } : {}),
    ...(built.metadata ? { metadata: built.metadata } : {}),
    ...(input.replyToMid ? { reply_to: input.replyToMid, is_self_reply: input.isSelfReply } : {}),
    ...(ctx.app?.id ? { app_id: ctx.app.id } : {}),
    ...(input.personaId ? { persona_id: input.personaId } : {}),
    messaging_type: meta.messagingType,
    ...(meta.tag ? { tag: meta.tag } : {}),
    notification_type: meta.notificationType,
    ...(input.privateReplyTarget ? { private_reply_target: input.privateReplyTarget } : {}),
    reactions: [],
    status: 'accepted',
    edited: false,
    edit_count: 0,
    unsent: false,
  };
}
