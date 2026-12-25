// Pre-recipient validation checks for Messenger Send API requests.
// Order observed on real API (December 2026): recipient format -> tag/attachment type -> PSID validity.
import {
  messengerInvalidParam,
  messengerOnlyOneMessageField,
  messengerQuickReplyTitleRequired,
  messengerTooManyQuickReplies,
} from './errors.ts';
import { DEPRECATED_MESSAGE_TAGS, MESSENGER_LIMITS, SUPPORTED_MESSAGE_TAGS } from './types.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export interface ValidatedRecipient {
  kind: 'psid' | 'user_ref' | 'post_id' | 'comment_id' | 'one_time_notif_token' | 'notification_messages_token' | 'customer_matching' | 'login_id';
  id: string;
}

function validateRecipientObject(rec: Record<string, unknown>): ValidatedRecipient {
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

export function validateRecipient(raw: unknown): ValidatedRecipient {
  if (raw === undefined || raw === null || raw === '') {
    // Observed on the real API, December 2026: missing recipient has no error_data.
    throw messengerInvalidParam('The parameter recipient is required');
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) throw messengerInvalidParam('The parameter recipient is required');
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!isRecord(parsed)) throw messengerInvalidParam('param recipient must be non-empty.');
      return validateRecipientObject(parsed);
    } catch (err) {
      if (err instanceof Error && err.name === 'GraphError') throw err;
      throw messengerInvalidParam('param recipient must be non-empty.');
    }
  }
  if (!isRecord(raw)) throw messengerInvalidParam('param recipient must be non-empty.');
  return validateRecipientObject(raw);
}

const SUPPORTED_ATTACHMENT_TYPES = new Set([
  'image',
  'video',
  'audio',
  'file',
  'template',
  'location',
  'fallback',
  'sticker',
]);

/** Pre-checks tag validity before recipient existence (observed on real API, December 2026). */
export function validateTagEnumPrecheck(params: Record<string, unknown>): void {
  const tag = asNonEmptyString(params.tag);
  if (!tag) return;
  if (DEPRECATED_MESSAGE_TAGS.has(tag)) {
    throw messengerInvalidParam(`Message tag ${tag} is no longer supported (effective April 27, 2026).`, undefined, 'tag');
  }
  if (!SUPPORTED_MESSAGE_TAGS.has(tag)) {
    throw messengerInvalidParam('Invalid tag.');
  }
}

/** Pre-checks notification_type enum before recipient existence (observed on real API, December 2026). */
export function validateNotificationTypePrecheck(params: Record<string, unknown>): void {
  const raw = asNonEmptyString(params.notification_type);
  if (!raw) return;
  const allowed = ['REGULAR', 'SILENT_PUSH', 'NO_PUSH'];
  if (!allowed.includes(raw)) {
    throw messengerInvalidParam(`Param notification_type must be one of {${allowed.join(', ')}}`);
  }
}

const VALID_QUICK_REPLY_TYPES = new Set(['text', 'user_phone_number', 'user_email', 'location']);

/** Pre-checks message.text length, quick_replies content_type and attachment.type before recipient existence. */
export function validateMessageAttachmentTypePrecheck(params: Record<string, unknown>): void {
  const rawMessage = params.message;
  let msg: Record<string, unknown> | undefined;
  if (isRecord(rawMessage)) {
    msg = rawMessage;
  } else if (typeof rawMessage === 'string') {
    try {
      const parsed = JSON.parse(rawMessage) as unknown;
      if (isRecord(parsed)) msg = parsed;
    } catch {
      msg = undefined;
    }
  }
  if (!msg) return;
  if (typeof msg.text === 'string' && msg.text.length > MESSENGER_LIMITS.maxTextLength) {
    throw messengerInvalidParam(`Length of param message[text] must be less than or equal to ${MESSENGER_LIMITS.maxTextLength}`);
  }
  const bodyFieldCount = [msg.text, msg.attachment, msg.dynamic_text].filter((v) => v !== undefined && v !== null).length;
  if (bodyFieldCount > 1) {
    throw messengerOnlyOneMessageField();
  }
  if (Array.isArray(msg.quick_replies)) {
    if (msg.quick_replies.length > MESSENGER_LIMITS.maxQuickReplies) {
      throw messengerTooManyQuickReplies();
    }
    for (let i = 0; i < msg.quick_replies.length; i += 1) {
      const qr = msg.quick_replies[i];
      if (!isRecord(qr)) continue;
      const ct = asNonEmptyString(qr.content_type);
      if (!ct || !VALID_QUICK_REPLY_TYPES.has(ct)) {
        throw messengerInvalidParam(`Param message[quick_replies][${i}][content_type] has an invalid value. Please check our developer doc for details.`);
      }
      if (ct === 'text') {
        const title = typeof qr.title === 'string' ? qr.title : '';
        const imageUrl = asNonEmptyString(qr.image_url);
        if (!title && !imageUrl) {
          throw messengerQuickReplyTitleRequired();
        }
      }
    }
  }
  const att = isRecord(msg.attachment) ? msg.attachment : undefined;
  const attType = att ? asNonEmptyString(att.type) : undefined;
  if (attType && !SUPPORTED_ATTACHMENT_TYPES.has(attType)) {
    throw messengerInvalidParam('Param message[attachment][type] is not supported. Please check developer docs for details');
  }
}
