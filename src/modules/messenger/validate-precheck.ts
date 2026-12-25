// Pre-recipient validation checks for Messenger Send API requests.
// Order observed on real API (December 2026): recipient format -> tag/notification -> exclusives -> message table -> persona_id -> PSID validity.
import { isPlainObject, runExclusiveChecks, runParamChecks } from '../../core/param-check.ts';
import { messengerInvalidParam } from './errors.ts';
import {
  MESSAGE_BODY_EXCLUSIVES,
  MESSAGE_PRECHECK_RULES,
  SEND_TOP_LEVEL_EXCLUSIVES,
} from './schemas.ts';
import { DEPRECATED_MESSAGE_TAGS, SUPPORTED_MESSAGE_TAGS } from './types.ts';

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
      if (!isPlainObject(parsed)) throw messengerInvalidParam('param recipient must be non-empty.');
      return validateRecipientObject(parsed);
    } catch (err) {
      if (err instanceof Error && err.name === 'GraphError') throw err;
      throw messengerInvalidParam('param recipient must be non-empty.');
    }
  }
  if (!isPlainObject(raw)) throw messengerInvalidParam('param recipient must be non-empty.');
  return validateRecipientObject(raw);
}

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

/** Runs table-driven Send API prechecks (exclusives, unknown keys, attachment.type, quick_replies, text length). */
export function validateMessageAttachmentTypePrecheck(params: Record<string, unknown>): void {
  runExclusiveChecks(params, SEND_TOP_LEVEL_EXCLUSIVES);
  const rawMessage = params.message;
  let msg: Record<string, unknown> | undefined;
  if (isPlainObject(rawMessage)) {
    msg = rawMessage;
  } else if (typeof rawMessage === 'string') {
    try {
      const parsed = JSON.parse(rawMessage) as unknown;
      if (isPlainObject(parsed)) msg = parsed;
    } catch {
      msg = undefined;
    }
  }
  if (!msg) return;
  runExclusiveChecks(msg, MESSAGE_BODY_EXCLUSIVES);
  runParamChecks({ message: msg }, MESSAGE_PRECHECK_RULES);
}
