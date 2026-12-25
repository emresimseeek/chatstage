// Validation for Messenger Platform Send API requests, attachments, templates, quick replies and buttons.
// docs: business-messaging/messenger-platform/reference/messenger-platform-send-api.md
// docs: business-messaging/messenger-platform/send-messages/quick-replies.md
// docs: business-messaging/messenger-platform/send-messages/templates.md
// docs: business-messaging/messenger-platform/send-messages/template/*.md
import type { SimContext } from '../../core/types.ts';
import {
  invalidAttachmentId,
  invalidProductId,
  mediaTemplateError,
  messengerEnumError,
  messengerInvalidParam,
  productTemplateVersionUnsupported,
} from './errors.ts';
import { getReusableAttachment } from './state.ts';
import {
  DEPRECATED_MESSAGE_TAGS,
  MESSENGER_LIMITS,
  MESSAGING_TYPES_LIST,
  NOTIFICATION_TYPES_LIST,
  SENDER_ACTIONS_LIST,
  SUPPORTED_MESSAGE_TAGS,
  SUPPORTED_MESSAGING_TYPES,
  SUPPORTED_NOTIFICATION_TYPES,
  SUPPORTED_SENDER_ACTIONS,
} from './types.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export function parseJsonObject(value: unknown, fieldName: string): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined;
  if (isRecord(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (isRecord(parsed)) return parsed;
    } catch {
      throw messengerInvalidParam(`Invalid JSON in ${fieldName}`, undefined, fieldName);
    }
  }
  throw messengerInvalidParam(`${fieldName} must be an object`, undefined, fieldName);
}

export interface ValidatedRecipient {
  kind: 'psid' | 'user_ref' | 'post_id' | 'comment_id' | 'one_time_notif_token' | 'notification_messages_token' | 'customer_matching' | 'login_id';
  id: string;
}

export function validateRecipient(raw: unknown): ValidatedRecipient {
  const rec = parseJsonObject(raw, 'recipient');
  if (!rec) {
    // Observed on the real API, December 2026: missing recipient has no error_data.
    throw messengerInvalidParam('The parameter recipient is required');
  }
  const present: ValidatedRecipient[] = [];
  if (asNonEmptyString(rec.id)) present.push({ kind: 'psid', id: String(rec.id).trim() });
  if (asNonEmptyString(rec.user_ref)) present.push({ kind: 'user_ref', id: String(rec.user_ref).trim() });
  if (asNonEmptyString(rec.post_id)) present.push({ kind: 'post_id', id: String(rec.post_id).trim() });
  if (asNonEmptyString(rec.comment_id)) present.push({ kind: 'comment_id', id: String(rec.comment_id).trim() });
  if (asNonEmptyString(rec.one_time_notif_token)) {
    present.push({ kind: 'one_time_notif_token', id: String(rec.one_time_notif_token).trim() });
  }
  if (asNonEmptyString(rec.notification_messages_token)) {
    present.push({ kind: 'notification_messages_token', id: String(rec.notification_messages_token).trim() });
  }
  if (asNonEmptyString(rec.phone_number)) {
    present.push({ kind: 'customer_matching', id: String(rec.phone_number).trim() });
  }
  if (asNonEmptyString(rec.login_id)) present.push({ kind: 'login_id', id: String(rec.login_id).trim() });
  if (present.length === 0) {
    throw messengerInvalidParam('recipient must include one identifier (id, user_ref, post_id, comment_id, or token)', undefined, 'recipient');
  }
  if (present.length > 1) {
    throw messengerInvalidParam('recipient must include only one identifier', undefined, 'recipient');
  }
  return present[0]!;
}

/**
 * Validates messaging_type enum first, matching real API check order (observed December 2026).
 */
export function validateMessagingTypeEnum(params: Record<string, unknown>): string {
  const rawType = asNonEmptyString(params.messaging_type);
  const messagingType = rawType ?? (params.tag ? 'MESSAGE_TAG' : 'RESPONSE');
  if (!SUPPORTED_MESSAGING_TYPES.has(messagingType)) {
    throw messengerEnumError('messaging_type', MESSAGING_TYPES_LIST, messagingType);
  }
  return messagingType;
}

export function validateMessagingTypeAndTag(params: Record<string, unknown>): {
  messagingType: string;
  tag?: string;
  notificationType: string;
} {
  const messagingType = validateMessagingTypeEnum(params);
  const tag = asNonEmptyString(params.tag);
  if (tag) {
    if (DEPRECATED_MESSAGE_TAGS.has(tag)) {
      throw messengerInvalidParam(
        `Message tag ${tag} is no longer supported (effective April 27, 2026).`,
        undefined,
        'tag',
      );
    }
    if (!SUPPORTED_MESSAGE_TAGS.has(tag)) {
      throw messengerEnumError('tag', [...SUPPORTED_MESSAGE_TAGS].filter((t) => !DEPRECATED_MESSAGE_TAGS.has(t)), tag);
    }
    if (messagingType !== 'MESSAGE_TAG') {
      throw messengerInvalidParam('messaging_type must be MESSAGE_TAG when tag is supplied', undefined, 'messaging_type');
    }
  } else if (messagingType === 'MESSAGE_TAG') {
    throw messengerInvalidParam('tag is required when messaging_type is MESSAGE_TAG', undefined, 'tag');
  }
  const notificationType = asNonEmptyString(params.notification_type) ?? 'REGULAR';
  if (!SUPPORTED_NOTIFICATION_TYPES.has(notificationType)) {
    throw messengerEnumError('notification_type', NOTIFICATION_TYPES_LIST, notificationType);
  }
  return { messagingType, ...(tag ? { tag } : {}), notificationType };
}

export function validateSenderAction(action: string, params: Record<string, unknown>): {
  action: 'mark_seen' | 'typing_on' | 'typing_off' | 'react' | 'unreact';
  messageId?: string;
  reaction?: string;
} {
  if (!SUPPORTED_SENDER_ACTIONS.has(action)) {
    throw messengerEnumError('sender_action', SENDER_ACTIONS_LIST, action);
  }
  if (params.message !== undefined) {
    throw messengerInvalidParam('sender_action cannot be combined with message', undefined, 'sender_action');
  }
  if (action === 'react' || action === 'unreact') {
    const payload = parseJsonObject(params.payload, 'payload');
    const messageId = asNonEmptyString(payload?.message_id);
    if (!messageId) {
      throw messengerInvalidParam('payload.message_id is required for react/unreact', undefined, 'payload');
    }
    if (action === 'react') {
      const reaction = asNonEmptyString(payload?.reaction);
      if (!reaction) {
        throw messengerInvalidParam('payload.reaction is required for react', undefined, 'payload');
      }
      return { action, messageId, reaction };
    }
    return { action, messageId };
  }
  return { action: action as 'mark_seen' | 'typing_on' | 'typing_off' };
}

export function validateButtons(raw: unknown, allowedTypes?: ReadonlySet<string>): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) {
    throw messengerInvalidParam('buttons must be an array', undefined, 'message');
  }
  const validTypes = allowedTypes ?? new Set(['web_url', 'postback', 'phone_number', 'account_link', 'account_unlink', 'game_play']);
  const out: Array<Record<string, unknown>> = [];
  for (const item of raw) {
    if (!isRecord(item)) throw messengerInvalidParam('Each button must be an object', undefined, 'message');
    const type = asNonEmptyString(item.type);
    if (!type || !validTypes.has(type)) {
      throw messengerEnumError('button.type', [...validTypes], String(item.type));
    }
    if (type !== 'account_link' && type !== 'account_unlink' && !asNonEmptyString(item.title)) {
      throw messengerInvalidParam(`Button type ${type} requires title`, undefined, 'message');
    }
    if ((type === 'web_url' || type === 'account_link') && !asNonEmptyString(item.url)) {
      throw messengerInvalidParam(`Button type ${type} requires url`, undefined, 'message');
    }
    if (type === 'postback' && item.payload === undefined) {
      throw messengerInvalidParam('postback button requires payload', undefined, 'message');
    }
    if (type === 'phone_number' && !asNonEmptyString(item.payload)) {
      throw messengerInvalidParam('phone_number button requires payload', undefined, 'message');
    }
    if (item.webview_height_ratio !== undefined) {
      const ratio = String(item.webview_height_ratio);
      if (ratio !== 'compact' && ratio !== 'tall' && ratio !== 'full') {
        throw messengerEnumError('webview_height_ratio', ['compact', 'tall', 'full'], ratio);
      }
    }
    out.push(item);
  }
  return out;
}

export function validateQuickReplies(raw: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) {
    throw messengerInvalidParam('quick_replies must be an array', undefined, 'message');
  }
  if (raw.length > MESSENGER_LIMITS.maxQuickReplies) {
    throw messengerInvalidParam(`quick_replies exceeds maximum of ${MESSENGER_LIMITS.maxQuickReplies}`, undefined, 'message');
  }
  const out: Array<Record<string, unknown>> = [];
  for (const item of raw) {
    if (!isRecord(item)) throw messengerInvalidParam('Each quick reply must be an object', undefined, 'message');
    const contentType = asNonEmptyString(item.content_type);
    if (contentType !== 'text' && contentType !== 'user_phone_number' && contentType !== 'user_email' && contentType !== 'location') {
      throw messengerEnumError('quick_reply.content_type', ['text', 'user_phone_number', 'user_email', 'location'], String(item.content_type));
    }
    if (contentType === 'text') {
      const title = typeof item.title === 'string' ? item.title : '';
      const imageUrl = asNonEmptyString(item.image_url);
      if (!title && !imageUrl) {
        throw messengerInvalidParam('text quick_reply requires title or image_url', undefined, 'message');
      }
      if (title.length > MESSENGER_LIMITS.maxQuickReplyTitleLength) {
        throw messengerInvalidParam(`quick_reply title exceeds ${MESSENGER_LIMITS.maxQuickReplyTitleLength} characters`, undefined, 'message');
      }
      const payload = item.payload !== undefined ? String(item.payload) : '';
      if (payload.length > MESSENGER_LIMITS.maxQuickReplyPayloadLength) {
        throw messengerInvalidParam(`quick_reply payload exceeds ${MESSENGER_LIMITS.maxQuickReplyPayloadLength} characters`, undefined, 'message');
      }
    }
    out.push(item);
  }
  return out;
}

function isFacebookMediaUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'facebook.com' || parsed.hostname.endsWith('.facebook.com');
  } catch {
    return false;
  }
}

function parseVersionNumber(version: string): number {
  const m = /^v?(\d+(?:\.\d+)?)$/.exec(version);
  return m?.[1] ? Number.parseFloat(m[1]) : 99;
}

function validateTemplateGeneric(payload: Record<string, unknown>): void {
  const elements = payload.elements;
  if (!Array.isArray(elements) || elements.length === 0 || elements.length > MESSENGER_LIMITS.maxGenericElements) {
    throw messengerInvalidParam(`generic template requires 1-${MESSENGER_LIMITS.maxGenericElements} elements`, undefined, 'message');
  }
  for (const el of elements) {
    if (!isRecord(el)) throw messengerInvalidParam('generic template element must be an object', undefined, 'message');
    const title = asNonEmptyString(el.title);
    if (!title || title.length > MESSENGER_LIMITS.maxTitleLength) {
      throw messengerInvalidParam(`generic template element requires title (max ${MESSENGER_LIMITS.maxTitleLength} chars)`, undefined, 'message');
    }
    if (typeof el.subtitle === 'string' && el.subtitle.length > MESSENGER_LIMITS.maxSubtitleLength) {
      throw messengerInvalidParam(`generic template subtitle exceeds ${MESSENGER_LIMITS.maxSubtitleLength} chars`, undefined, 'message');
    }
    if (el.buttons !== undefined) {
      const buttons = validateButtons(el.buttons);
      if (buttons.length > MESSENGER_LIMITS.maxButtonsPerElement) {
        throw messengerInvalidParam(`generic template allows at most ${MESSENGER_LIMITS.maxButtonsPerElement} buttons per element`, undefined, 'message');
      }
    }
  }
}

function validateTemplateMedia(ctx: SimContext, pageId: string, payload: Record<string, unknown>): void {
  const elements = payload.elements;
  if (!Array.isArray(elements) || elements.length !== 1 || !isRecord(elements[0])) {
    throw mediaTemplateError(2018182, 'media template requires exactly 1 element');
  }
  const el = elements[0];
  const mediaType = asNonEmptyString(el.media_type);
  if (mediaType !== 'image' && mediaType !== 'video') {
    throw mediaTemplateError(2018182, 'Media type not valid. Must be image or video.');
  }
  const attachmentId = asNonEmptyString(el.attachment_id);
  const url = asNonEmptyString(el.url);
  if (!attachmentId && !url) {
    throw mediaTemplateError(2018187, 'Either URL or attachment ID is required.');
  }
  if (attachmentId && url) {
    throw messengerInvalidParam('media template element cannot have both url and attachment_id', undefined, 'message');
  }
  if (attachmentId) {
    const saved = getReusableAttachment(ctx, attachmentId);
    if (!saved || saved.page_id !== pageId || saved.expires_at < ctx.clock.nowMs()) {
      throw mediaTemplateError(2018183, 'Attachment ID is missing or invalid.');
    }
  }
  if (url && !isFacebookMediaUrl(url)) {
    throw mediaTemplateError(2018185, 'Non-Facebook URL in URL parameter. External URL is not supported.');
  }
  if (el.buttons !== undefined) {
    const buttons = validateButtons(el.buttons);
    if (buttons.length > MESSENGER_LIMITS.maxButtonsPerElement) {
      throw messengerInvalidParam(`media template allows at most ${MESSENGER_LIMITS.maxButtonsPerElement} buttons`, undefined, 'message');
    }
  }
}

function validateTemplateReceipt(payload: Record<string, unknown>): void {
  for (const key of ['recipient_name', 'order_number', 'currency', 'payment_method']) {
    if (!asNonEmptyString(payload[key])) {
      throw messengerInvalidParam(`receipt template requires ${key}`, undefined, 'message');
    }
  }
  if (!isRecord(payload.summary) || typeof payload.summary.total_cost !== 'number') {
    throw messengerInvalidParam('receipt template requires summary.total_cost', undefined, 'message');
  }
  if (payload.elements !== undefined) {
    if (!Array.isArray(payload.elements) || payload.elements.length > MESSENGER_LIMITS.maxReceiptElements) {
      throw messengerInvalidParam(`receipt template allows at most ${MESSENGER_LIMITS.maxReceiptElements} elements`, undefined, 'message');
    }
  }
}

function validateTemplateCoupon(payload: Record<string, unknown>): void {
  const title = asNonEmptyString(payload.title);
  if (!title || title.length > MESSENGER_LIMITS.maxTitleLength) {
    throw messengerInvalidParam(`coupon template requires title (max ${MESSENGER_LIMITS.maxTitleLength} chars)`, undefined, 'message');
  }
  if (typeof payload.subtitle === 'string' && payload.subtitle.length > MESSENGER_LIMITS.maxSubtitleLength) {
    throw messengerInvalidParam(`coupon template subtitle exceeds ${MESSENGER_LIMITS.maxSubtitleLength} chars`, undefined, 'message');
  }
  const code = asNonEmptyString(payload.coupon_code);
  const url = asNonEmptyString(payload.coupon_url);
  if (!code && !url) {
    throw messengerInvalidParam('coupon template requires coupon_code or coupon_url', undefined, 'message');
  }
  if (code && /\s/.test(code)) {
    throw messengerInvalidParam('coupon_code cannot contain spaces', undefined, 'message');
  }
}

function validateTemplateImageGrid(payload: Record<string, unknown>): void {
  const elements = payload.elements;
  if (!Array.isArray(elements) || elements.length !== 1 || !isRecord(elements[0])) {
    throw messengerInvalidParam('image_grid template requires exactly 1 element', undefined, 'message');
  }
  const el = elements[0];
  const images = el.images;
  if (!Array.isArray(images) || images.length < MESSENGER_LIMITS.minImageGridImages || images.length > MESSENGER_LIMITS.maxImageGridImages) {
    throw messengerInvalidParam('image_grid requires 2 to 6 images', undefined, 'message');
  }
  let heroCount = 0;
  for (const img of images) {
    if (!isRecord(img) || (!asNonEmptyString(img.url) && !asNonEmptyString(img.attachment_id))) {
      throw messengerInvalidParam('Each image_grid image requires url or attachment_id', undefined, 'message');
    }
    if (img.is_hero_image === true) heroCount += 1;
    if (img.action !== undefined) {
      if (!isRecord(img.action)) throw messengerInvalidParam('image action must be an object', undefined, 'message');
      const actType = asNonEmptyString(img.action.type);
      if (actType === 'web_url') {
        if (!asNonEmptyString(img.action.url)) throw messengerInvalidParam('web_url image action requires url', undefined, 'message');
        if (img.action.payload !== undefined || img.action.text !== undefined) {
          throw messengerInvalidParam('web_url image action cannot include payload or text', undefined, 'message');
        }
      } else if (actType === 'postback') {
        if (!asNonEmptyString(img.action.payload) || !asNonEmptyString(img.action.text)) {
          throw messengerInvalidParam('postback image action requires payload and text', undefined, 'message');
        }
        if (img.action.url !== undefined) throw messengerInvalidParam('postback image action cannot include url', undefined, 'message');
      } else {
        throw messengerInvalidParam(`Invalid image action type: ${String(img.action.type)}`, undefined, 'message');
      }
    }
  }
  if (heroCount > 1) throw messengerInvalidParam('At most one image in image_grid can have is_hero_image=true', undefined, 'message');
  if (typeof el.title === 'string' && el.title.length > MESSENGER_LIMITS.maxImageGridTitleLength) {
    throw messengerInvalidParam(`image_grid title exceeds ${MESSENGER_LIMITS.maxImageGridTitleLength} chars`, undefined, 'message');
  }
  if (typeof el.subtitle === 'string' && el.subtitle.length > MESSENGER_LIMITS.maxSubtitleLength) {
    throw messengerInvalidParam(`image_grid subtitle exceeds ${MESSENGER_LIMITS.maxSubtitleLength} chars`, undefined, 'message');
  }
  if (el.buttons !== undefined) {
    const buttons = validateButtons(el.buttons, new Set(['web_url', 'postback']));
    if (buttons.length > MESSENGER_LIMITS.maxButtonsPerElement) {
      throw messengerInvalidParam('image_grid allows at most 3 buttons', undefined, 'message');
    }
  }
}

function validateTemplateFeedback(payload: Record<string, unknown>): void {
  const title = asNonEmptyString(payload.title);
  const subtitle = asNonEmptyString(payload.subtitle);
  const buttonTitle = asNonEmptyString(payload.button_title);
  if (!title || title.length > MESSENGER_LIMITS.maxFeedbackTitleLength) {
    throw messengerInvalidParam('customer_feedback requires title (max 65 chars)', undefined, 'message');
  }
  if (!subtitle || subtitle.length > MESSENGER_LIMITS.maxFeedbackSubtitleLength) {
    throw messengerInvalidParam('customer_feedback requires subtitle (max 80 chars)', undefined, 'message');
  }
  if (!buttonTitle || buttonTitle.length > MESSENGER_LIMITS.maxFeedbackButtonTitleLength) {
    throw messengerInvalidParam('customer_feedback requires button_title (max 20 chars)', undefined, 'message');
  }
  const screens = payload.feedback_screens;
  if (!Array.isArray(screens) || screens.length !== 1 || !isRecord(screens[0])) {
    throw messengerInvalidParam('customer_feedback requires exactly 1 feedback_screens entry', undefined, 'message');
  }
  const questions = screens[0].questions;
  if (!Array.isArray(questions) || questions.length !== 1 || !isRecord(questions[0])) {
    throw messengerInvalidParam('customer_feedback supports 1 question per screen', undefined, 'message');
  }
  const q = questions[0];
  const qid = asNonEmptyString(q.id);
  if (!qid || !/^[A-Za-z0-9_]{1,80}$/.test(qid)) {
    throw messengerInvalidParam('customer_feedback question.id must be alphanumeric/underscore (max 80 chars)', undefined, 'message');
  }
  if (!isRecord(payload.business_privacy) || !asNonEmptyString(payload.business_privacy.url)) {
    throw messengerInvalidParam('customer_feedback requires business_privacy.url', undefined, 'message');
  }
  if (payload.expires_in_days !== undefined) {
    const days = Number(payload.expires_in_days);
    if (!Number.isInteger(days) || days < 1 || days > 7) {
      throw messengerInvalidParam('customer_feedback expires_in_days must be 1 to 7', undefined, 'message');
    }
  }
}

export function validateTemplateAttachment(
  ctx: SimContext,
  pageId: string,
  version: string,
  payload: Record<string, unknown>,
): string {
  const templateType = asNonEmptyString(payload.template_type);
  if (!templateType) {
    throw messengerInvalidParam('template attachment requires payload.template_type', undefined, 'message');
  }
  if (templateType === 'generic') {
    validateTemplateGeneric(payload);
  } else if (templateType === 'button') {
    const text = asNonEmptyString(payload.text);
    if (!text || text.length > MESSENGER_LIMITS.maxButtonTemplateTextLength) {
      throw messengerInvalidParam(`button template requires text (max ${MESSENGER_LIMITS.maxButtonTemplateTextLength} chars)`, undefined, 'message');
    }
    const buttons = validateButtons(payload.buttons);
    if (buttons.length < 1 || buttons.length > MESSENGER_LIMITS.maxButtonsPerElement) {
      throw messengerInvalidParam('button template requires 1 to 3 buttons', undefined, 'message');
    }
  } else if (templateType === 'media') {
    validateTemplateMedia(ctx, pageId, payload);
  } else if (templateType === 'receipt') {
    validateTemplateReceipt(payload);
  } else if (templateType === 'coupon') {
    validateTemplateCoupon(payload);
  } else if (templateType === 'product') {
    if (parseVersionNumber(version) < 8) {
      throw productTemplateVersionUnsupported();
    }
    const elements = payload.elements;
    if (!Array.isArray(elements) || elements.length === 0 || elements.length > MESSENGER_LIMITS.maxProductElements) {
      throw messengerInvalidParam('product template requires 1 to 10 elements', undefined, 'message');
    }
    for (const el of elements) {
      const pid = isRecord(el) ? asNonEmptyString(el.id) : undefined;
      if (!pid || !ctx.store.getObject(pid)) {
        throw invalidProductId(pid);
      }
    }
  } else if (templateType === 'image_grid') {
    validateTemplateImageGrid(payload);
  } else if (templateType === 'customer_feedback') {
    validateTemplateFeedback(payload);
  }
  return templateType;
}

export function validateMediaAttachmentPayload(
  ctx: SimContext,
  pageId: string,
  type: string,
  payload: Record<string, unknown>,
  hasUploadedFile: boolean,
): { attachmentId?: string; url?: string; isReusable: boolean } {
  const isReusable = payload.is_reusable === true;
  const attachmentId = asNonEmptyString(payload.attachment_id);
  const url = asNonEmptyString(payload.url);
  if (attachmentId && url) {
    throw messengerInvalidParam('attachment payload cannot contain both attachment_id and url', undefined, 'message');
  }
  if (attachmentId) {
    const saved = getReusableAttachment(ctx, attachmentId);
    if (!saved || saved.page_id !== pageId || saved.expires_at < ctx.clock.nowMs()) {
      throw invalidAttachmentId();
    }
    if (saved.type !== type) {
      throw invalidAttachmentId();
    }
    return { attachmentId, isReusable: false };
  }
  if (!url && !hasUploadedFile) {
    throw messengerInvalidParam(`${type} attachment requires payload.url, payload.attachment_id, or filedata`, undefined, 'message');
  }
  return { ...(url ? { url } : {}), isReusable };
}
