// JSON schema body validator for WhatsApp Cloud API POST /{phone}/messages and block_users.
// Matches real API schema constraint wording (observed on the real API, December 2026).
// docs: business-messaging/whatsapp/messages/send-messages.md
import type { ErrorLocale } from '../../core/errors.ts';
import type { SimContext } from '../../core/types.ts';
import { waExactError, waNullParamError, waParamError } from './errors.ts';
import {
  asRecord,
  asSchemaObject,
  checkObjectAllowedKeys,
  checkRequiredKeys,
  formatSchemaEnum,
  formatSchemaRequired,
  formatSchemaType,
  INTERACTIVE_ALLOWED_KEYS,
  isValidMediaUri,
  schemaViolationError,
  TEMPLATE_SEND_COMPONENT_TYPES,
  validateContactsSchema,
  validateInteractiveSchema,
  validateMediaObjectSchema,
  validateTemplateSchema,
  validateTextSchema,
} from './schema-nested.ts';

export { isValidMediaUri, schemaViolationError, formatSchemaRequired, formatSchemaEnum, TEMPLATE_SEND_COMPONENT_TYPES };

export const WA_MESSAGE_TYPES: readonly (string | null)[] = [
  'audio',
  'contacts',
  'document',
  'gif',
  'image',
  'interactive',
  'link_preview',
  'location',
  'pin',
  'reaction',
  'revoke',
  'sticker',
  'template',
  'text',
  'thread_control_notification',
  'video',
  null,
];

const RECIPIENT_TYPE_VALUES: readonly (string | null)[] = ['group', 'individual', null];
const STATUS_VALUES: readonly (string | null)[] = ['read', null];
const TYPING_INDICATOR_TYPES: readonly string[] = ['text'];
const MEDIA_MESSAGE_TYPES = new Set(['image', 'video', 'audio', 'document', 'sticker', 'gif']);

const NESTED_ALLOWED_KEYS: Record<string, ReadonlySet<string>> = {
  text: new Set(['body', 'preview_url']),
  image: new Set(['id', 'link', 'caption']),
  video: new Set(['id', 'link', 'caption']),
  audio: new Set(['id', 'link', 'voice']),
  document: new Set(['id', 'link', 'caption', 'filename']),
  sticker: new Set(['id', 'link']),
  gif: new Set(['id', 'link', 'caption']),
  location: new Set(['latitude', 'longitude', 'name', 'address']),
  reaction: new Set(['message_id', 'emoji']),
  interactive: INTERACTIVE_ALLOWED_KEYS,
  template: new Set(['name', 'language', 'components', 'namespace']),
  context: new Set(['message_id']),
  typing_indicator: new Set(['type']),
  pin: new Set(['type', 'message_id', 'expiration_days']),
  revoke: new Set(['message_id']),
  link_preview: new Set(['url', 'title', 'description']),
  thread_control_notification: new Set(['type']),
};

// Required key order matches real API response order (observed December 2026).
const REQUIRED_KEYS_BY_TYPE: Record<string, readonly string[]> = {
  location: ['longitude', 'latitude'],
  reaction: ['message_id', 'emoji'],
  pin: ['message_id'],
  revoke: ['message_id'],
  link_preview: ['url'],
  thread_control_notification: ['type'],
};

function checkUnexpectedKeys(params: Record<string, unknown>): void {
  for (const [paramName, allowed] of Object.entries(NESTED_ALLOWED_KEYS)) {
    const val = asRecord(params[paramName]);
    if (!val) continue;
    checkObjectAllowedKeys(val, paramName, allowed);
  }
}

function readRecipientValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.length > 0 ? readRecipientValue(value[0]) : '';
  }
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function isScalar(value: unknown): boolean {
  return value === null || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean';
}

/** Validates root fields, unexpected nested keys, and read-mode envelope for POST /{phone}/messages. */
export function validateMessageEnvelope(params: Record<string, unknown>): 'read' | 'send' {
  const rootTarget = 'main request body(JSON root)';
  if (!Object.hasOwn(params, 'messaging_product') || params.messaging_product === undefined) {
    throw schemaViolationError(formatSchemaRequired(rootTarget, 'messaging_product'));
  }
  if (params.messaging_product !== 'whatsapp') {
    throw schemaViolationError(formatSchemaEnum('messaging_product', '[whatsapp]', params.messaging_product));
  }
  if (params.type !== undefined) {
    if (!isScalar(params.type)) {
      throw schemaViolationError(formatSchemaType('type', 'string'));
    }
    if (!WA_MESSAGE_TYPES.includes(params.type as string | null)) {
      throw schemaViolationError(formatSchemaEnum('type', JSON.stringify(WA_MESSAGE_TYPES), params.type));
    }
  }
  if (params.recipient_type !== undefined) {
    if (!isScalar(params.recipient_type)) {
      throw schemaViolationError(formatSchemaType('recipient_type', 'string'));
    }
    if (!RECIPIENT_TYPE_VALUES.includes(params.recipient_type as string | null)) {
      throw schemaViolationError(formatSchemaEnum('recipient_type', JSON.stringify(RECIPIENT_TYPE_VALUES), params.recipient_type));
    }
  }
  if (params.status !== undefined) {
    if (!isScalar(params.status)) {
      throw schemaViolationError(formatSchemaType('status', 'string'));
    }
    if (!STATUS_VALUES.includes(params.status as string | null)) {
      throw schemaViolationError(formatSchemaEnum('status', JSON.stringify(STATUS_VALUES), params.status));
    }
  }

  checkUnexpectedKeys(params);

  if (params.status === 'read') {
    if (params.typing_indicator !== undefined && params.typing_indicator !== null) {
      const ti = asRecord(params.typing_indicator);
      if (!ti) {
        throw schemaViolationError(formatSchemaType('typing_indicator', 'object'));
      }
      checkRequiredKeys(ti, 'typing_indicator', ['type']);
      if (typeof ti.type !== 'string') {
        throw schemaViolationError(formatSchemaType('typing_indicator.type', 'string'));
      }
      if (!TYPING_INDICATOR_TYPES.includes(ti.type)) {
        throw schemaViolationError(formatSchemaEnum('typing_indicator.type', `[${TYPING_INDICATOR_TYPES.join(', ')}]`, ti.type));
      }
    }
    const messageId = typeof params.message_id === 'string' ? params.message_id.trim() : '';
    if (!messageId) {
      throw schemaViolationError('The parameter to is required.');
    }
    return 'read';
  }

  // Real API accepts numeric `to` values (reaches 131030 on test numbers) and rejects empty/missing `to`.
  const rawTo = readRecipientValue(params.to);
  const rawRecipient = typeof params.recipient === 'string' ? params.recipient.trim() : '';
  if (!rawTo && !rawRecipient) {
    throw schemaViolationError('The parameter to is required.');
  }
  return 'send';
}

/** Validates nested context and type-specific payload schema before recipient allowed-list (131030). */
export function validateMessagePayloadSchema(
  msgType: string,
  params: Record<string, unknown>,
  locale: ErrorLocale = 'en',
  ctx?: SimContext,
): void {
  if (params.context !== undefined && params.context !== null) {
    const ctxObj = asSchemaObject(params.context);
    if (!ctxObj) {
      throw schemaViolationError(formatSchemaType('context', '[object, null]'));
    }
    checkRequiredKeys(ctxObj, 'context', ['message_id']);
    if (!isScalar(ctxObj.message_id) || ctxObj.message_id === null) {
      throw schemaViolationError(formatSchemaType('context.message_id', 'string'));
    }
  }
  if (params.biz_opaque_callback_data !== undefined && params.biz_opaque_callback_data !== null) {
    if (isScalar(params.biz_opaque_callback_data) && String(params.biz_opaque_callback_data).length > 512) {
      throw waExactError('Param biz_opaque_callback_data must be at most 512 characters long.');
    }
  }
  if (msgType === 'text') {
    validateTextSchema(params.text, locale);
    return;
  }
  if (MEDIA_MESSAGE_TYPES.has(msgType)) {
    validateMediaObjectSchema(msgType, params[msgType], locale, msgType, ctx);
    return;
  }
  if (msgType === 'contacts') {
    validateContactsSchema(params.contacts, locale);
    return;
  }
  if (msgType === 'interactive') {
    validateInteractiveSchema(params.interactive, locale, ctx);
    return;
  }
  if (msgType === 'template') {
    validateTemplateSchema(params.template, locale, ctx);
    return;
  }
  const required = REQUIRED_KEYS_BY_TYPE[msgType];
  if (!required) return;
  const raw = params[msgType];
  if (raw === undefined || raw === null) {
    throw waNullParamError(msgType, locale);
  }
  const obj = asSchemaObject(raw);
  if (!obj) {
    throw schemaViolationError(formatSchemaType(msgType, '[object, null]'));
  }
  checkRequiredKeys(obj, msgType, required);
}

export function validateBlockUsersSchema(params: Record<string, unknown>): Array<Record<string, unknown>> {
  const rootTarget = 'main request body(JSON root)';
  if (!Object.hasOwn(params, 'messaging_product') || params.messaging_product === undefined) {
    throw schemaViolationError(formatSchemaRequired(rootTarget, 'messaging_product'));
  }
  if (params.messaging_product !== 'whatsapp') {
    throw schemaViolationError(formatSchemaEnum('messaging_product', '[whatsapp]', params.messaging_product));
  }
  if (!Object.hasOwn(params, 'block_users') || params.block_users === undefined || params.block_users === null) {
    throw schemaViolationError(formatSchemaRequired(rootTarget, 'block_users'));
  }
  if (!Array.isArray(params.block_users)) {
    throw schemaViolationError(formatSchemaType('block_users', 'array'));
  }
  if (params.block_users.length === 0 || params.block_users.length > 1000) {
    throw waParamError('block_users must have 1 to 1000 entries.');
  }
  const entries: Array<Record<string, unknown>> = [];
  for (let i = 0; i < params.block_users.length; i += 1) {
    const rec = asRecord(params.block_users[i]);
    if (!rec) {
      throw schemaViolationError(formatSchemaType(`block_users.${i}`, 'object'));
    }
    entries.push(rec);
  }
  return entries;
}
