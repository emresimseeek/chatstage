// JSON schema body validator for WhatsApp Cloud API POST /{phone}/messages and block_users.
// Matches real API schema constraint wording (observed on the real API, December 2026).
// docs: business-messaging/whatsapp/messages/send-messages.md
import { GraphError, type ErrorLocale } from '../../core/errors.ts';
import { waExactError, waGraphError, waNullParamError, waParamError } from './errors.ts';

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

// Exact enum list observed on the real API (December 2026).
const INTERACTIVE_TYPES: readonly string[] = [
  'a2ui_message',
  'account_authentication_request',
  'address_message',
  'booking_confirmation',
  'button',
  'call_permission_request',
  'carousel',
  'catalog_message',
  'copy_code',
  'cta_url',
  'flow',
  'form_message',
  'galaxy_message',
  'inapp_signup',
  'inapp_signup_prompt',
  'list',
  'location_request_message',
  'menu_options',
  'message',
  'message_with_link',
  'message_with_link_status',
  'offer_payment_account',
  'order_details',
  'order_status',
  'payment_request',
  'phone_number',
  'product',
  'product_list',
  'request_contact_info',
  'video_call',
  'voice_call',
];

// Exact enum list observed on the real API (December 2026).
export const TEMPLATE_SEND_COMPONENT_TYPES: readonly string[] = [
  'album',
  'attachment',
  'body',
  'button',
  'call_permission_request',
  'carousel',
  'footer',
  'header',
  'limited_time_offer',
  'order_status',
  'tap_target_configuration',
];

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
  interactive: new Set(['type', 'header', 'body', 'footer', 'action']),
  template: new Set(['name', 'language', 'components', 'namespace']),
  context: new Set(['message_id']),
  typing_indicator: new Set(['type']),
  pin: new Set(['type', 'message_id', 'expiration_days']),
  revoke: new Set(['message_id']),
  link_preview: new Set(['url', 'title', 'description']),
  thread_control_notification: new Set(['type']),
};

const REQUIRED_KEYS_BY_TYPE: Record<string, readonly string[]> = {
  text: ['body'],
  location: ['latitude', 'longitude'],
  reaction: ['message_id', 'emoji'],
  interactive: ['type'],
  template: ['name', 'language'],
  pin: ['message_id'],
  revoke: ['message_id'],
  link_preview: ['url'],
  thread_control_notification: ['type'],
};

const INTERACTIVE_REQUIRED_BY_TYPE: Record<string, readonly string[]> = {
  button: ['body', 'action'],
  list: ['body', 'action'],
  cta_url: ['body', 'action'],
  location_request_message: ['body', 'action'],
  carousel: ['body', 'action'],
  address_message: ['body', 'action'],
  call_permission_request: ['action'],
  flow: ['body', 'action'],
  product: ['action'],
  product_list: ['header', 'body', 'action'],
  catalog_message: ['body', 'action'],
  voice_call: ['body', 'action'],
  request_contact_info: ['body', 'action'],
};

function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

export function schemaViolationError(message: string): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message,
  });
}

function formatConstraint(constraint: string, target: string, detail: string): string {
  return `Your request has violated JSON schema constraint '${constraint}' for the ${target}, please check the JSON schema for the ${target} and make sure your request is valid for ${detail}`;
}

export function formatSchemaRequired(target: string, missingKey: string): string {
  return formatConstraint('required', target, `missing : '${missingKey}'`);
}

export function formatSchemaEnum(field: string, expectedDisplay: string, got: unknown): string {
  return formatConstraint(
    'enum',
    `JSON field '${field}'`,
    `expected : '${expectedDisplay}' but got '${String(got)}'`,
  );
}

function formatSchemaType(field: string, expectedType: string, actual: unknown): string {
  const actualType = actual === null ? 'null' : Array.isArray(actual) ? 'array' : typeof actual;
  return formatConstraint(
    'type',
    `JSON field '${field}'`,
    `expected : '${expectedType}' but got '${actualType}'`,
  );
}

function checkUnexpectedKeys(params: Record<string, unknown>): void {
  for (const [paramName, allowed] of Object.entries(NESTED_ALLOWED_KEYS)) {
    const val = asRecord(params[paramName]);
    if (!val) continue;
    for (const key of Object.keys(val)) {
      if (!allowed.has(key)) {
        throw schemaViolationError(`Unexpected key "${key}" on param "${paramName}".`);
      }
    }
  }
}

function checkRequiredKeys(obj: Record<string, unknown>, fieldName: string, required: readonly string[]): void {
  const target = `JSON field '${fieldName}'`;
  const violations: string[] = [];
  for (const key of required) {
    if (!Object.hasOwn(obj, key) || obj[key] === undefined) {
      violations.push(formatSchemaRequired(target, key));
    }
  }
  if (violations.length > 0) {
    throw schemaViolationError(violations.join(', '));
  }
}

export function isValidMediaUri(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function validateMediaObjectSchema(kind: string, params: Record<string, unknown>, locale: ErrorLocale): void {
  const raw = params[kind];
  if (raw === undefined || raw === null) {
    throw waNullParamError(kind, locale);
  }
  const obj = asRecord(raw);
  if (!obj) {
    throw schemaViolationError(formatSchemaType(kind, 'object', raw));
  }
  const hasId = Object.hasOwn(obj, 'id') && obj.id !== undefined && obj.id !== null;
  const hasLink = Object.hasOwn(obj, 'link') && obj.link !== undefined && obj.link !== null;
  if (hasLink && !isValidMediaUri(obj.link)) {
    throw waExactError(`(#100) Param ${kind}.link is not a valid URI.`);
  }
  if (hasId && typeof obj.id !== 'string') {
    throw schemaViolationError(formatSchemaType(`${kind}.id`, 'string', obj.id));
  }
  const idStr = typeof obj.id === 'string' ? obj.id.trim() : '';
  const linkStr = typeof obj.link === 'string' ? obj.link.trim() : '';
  if (!idStr && !linkStr) {
    throw waGraphError(132018, 'Either one of media ID or link must be present');
  }
  if (obj.caption !== undefined && obj.caption !== null && typeof obj.caption !== 'string') {
    throw schemaViolationError(formatSchemaType(`${kind}.caption`, 'string', obj.caption));
  }
  if (obj.filename !== undefined && obj.filename !== null && typeof obj.filename !== 'string') {
    throw schemaViolationError(formatSchemaType(`${kind}.filename`, 'string', obj.filename));
  }
  if (obj.voice !== undefined && obj.voice !== null && typeof obj.voice !== 'boolean') {
    throw schemaViolationError(formatSchemaType(`${kind}.voice`, 'boolean', obj.voice));
  }
}

function validateInteractiveSchema(raw: unknown, locale: ErrorLocale): void {
  if (raw === undefined || raw === null) {
    throw waNullParamError('interactive', locale);
  }
  const obj = asRecord(raw);
  if (!obj) {
    throw schemaViolationError(formatSchemaType('interactive', 'object', raw));
  }
  checkRequiredKeys(obj, 'interactive', ['type']);
  const itype = obj.type;
  if (typeof itype !== 'string') {
    throw schemaViolationError(formatSchemaType('interactive.type', 'string', itype));
  }
  if (!INTERACTIVE_TYPES.includes(itype)) {
    throw schemaViolationError(formatSchemaEnum('interactive.type', `[${INTERACTIVE_TYPES.join(', ')}]`, itype));
  }
  const ireq = INTERACTIVE_REQUIRED_BY_TYPE[itype];
  if (ireq) {
    for (const key of ireq) {
      if (!Object.hasOwn(obj, key) || obj[key] === undefined || obj[key] === null) {
        throw schemaViolationError(`The parameter interactive['${key}'] is required.`);
      }
      if (!asRecord(obj[key])) {
        throw schemaViolationError(formatSchemaType(`interactive.${key}`, 'object', obj[key]));
      }
    }
  }
}

function validateTemplateSchema(raw: unknown, locale: ErrorLocale): void {
  if (raw === undefined || raw === null) {
    throw waNullParamError('template', locale);
  }
  const obj = asRecord(raw);
  if (!obj) {
    throw schemaViolationError(formatSchemaType('template', 'object', raw));
  }
  checkRequiredKeys(obj, 'template', ['name', 'language']);
  if (typeof obj.name !== 'string') {
    throw schemaViolationError(formatSchemaType('template.name', 'string', obj.name));
  }
  const langObj = asRecord(obj.language);
  if (!langObj) {
    throw schemaViolationError(formatSchemaType('template.language', 'object', obj.language));
  }
  checkRequiredKeys(langObj, 'template.language', ['code']);
  if (obj.components !== undefined && obj.components !== null) {
    if (!Array.isArray(obj.components)) {
      throw schemaViolationError(formatSchemaType('template.components', 'array', obj.components));
    }
    for (let i = 0; i < obj.components.length; i += 1) {
      const comp = asRecord(obj.components[i]);
      const field = `template.components.${i}`;
      if (!comp) {
        throw schemaViolationError(formatSchemaType(field, 'object', obj.components[i]));
      }
      checkRequiredKeys(comp, field, ['type']);
      if (typeof comp.type !== 'string') {
        throw schemaViolationError(formatSchemaType(`${field}.type`, 'string', comp.type));
      }
      if (!TEMPLATE_SEND_COMPONENT_TYPES.includes(comp.type)) {
        throw schemaViolationError(
          formatSchemaEnum(`${field}.type`, `[${TEMPLATE_SEND_COMPONENT_TYPES.join(', ')}]`, comp.type),
        );
      }
    }
  }
}

function validateContactsSchema(raw: unknown, locale: ErrorLocale): void {
  if (raw === undefined || raw === null) {
    throw waNullParamError('contacts', locale);
  }
  if (!Array.isArray(raw)) {
    throw schemaViolationError(formatSchemaType('contacts', 'array', raw));
  }
  if (raw.length === 0) {
    throw waNullParamError('contacts', locale);
  }
  if (raw.length > 257) {
    throw waParamError('contacts must be an array of 1 to 257 contacts.');
  }
  for (let i = 0; i < raw.length; i += 1) {
    const contact = asRecord(raw[i]);
    const field = `contacts.${i}`;
    if (!contact) {
      throw schemaViolationError(formatSchemaType(field, 'object', raw[i]));
    }
    checkRequiredKeys(contact, field, ['name']);
    const nameObj = asRecord(contact.name);
    if (!nameObj) {
      throw schemaViolationError(formatSchemaType(`${field}.name`, 'object', contact.name));
    }
  }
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
    if (params.type !== null && typeof params.type !== 'string') {
      throw schemaViolationError(formatSchemaType('type', 'string', params.type));
    }
    if (!WA_MESSAGE_TYPES.includes(params.type as string | null)) {
      throw schemaViolationError(formatSchemaEnum('type', JSON.stringify(WA_MESSAGE_TYPES), params.type));
    }
  }
  if (params.recipient_type !== undefined) {
    if (params.recipient_type !== null && typeof params.recipient_type !== 'string') {
      throw schemaViolationError(formatSchemaType('recipient_type', 'string', params.recipient_type));
    }
    if (!RECIPIENT_TYPE_VALUES.includes(params.recipient_type as string | null)) {
      throw schemaViolationError(formatSchemaEnum('recipient_type', JSON.stringify(RECIPIENT_TYPE_VALUES), params.recipient_type));
    }
  }
  if (params.status !== undefined) {
    if (params.status !== null && typeof params.status !== 'string') {
      throw schemaViolationError(formatSchemaType('status', 'string', params.status));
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
        throw schemaViolationError(formatSchemaType('typing_indicator', 'object', params.typing_indicator));
      }
      checkRequiredKeys(ti, 'typing_indicator', ['type']);
      if (typeof ti.type !== 'string') {
        throw schemaViolationError(formatSchemaType('typing_indicator.type', 'string', ti.type));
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

  const rawTo = typeof params.to === 'string' ? params.to.trim() : '';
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
): void {
  if (params.context !== undefined && params.context !== null) {
    const ctxObj = asRecord(params.context);
    if (!ctxObj) {
      throw schemaViolationError(formatSchemaType('context', 'object', params.context));
    }
    checkRequiredKeys(ctxObj, 'context', ['message_id']);
    if (typeof ctxObj.message_id !== 'string') {
      throw schemaViolationError(formatSchemaType('context.message_id', 'string', ctxObj.message_id));
    }
  }
  if (MEDIA_MESSAGE_TYPES.has(msgType)) {
    validateMediaObjectSchema(msgType, params, locale);
    return;
  }
  if (msgType === 'contacts') {
    validateContactsSchema(params.contacts, locale);
    return;
  }
  if (msgType === 'interactive') {
    validateInteractiveSchema(params.interactive, locale);
    return;
  }
  if (msgType === 'template') {
    validateTemplateSchema(params.template, locale);
    return;
  }
  const required = REQUIRED_KEYS_BY_TYPE[msgType];
  if (!required) return;
  const raw = params[msgType];
  if (raw === undefined || raw === null) {
    if (msgType === 'text') {
      throw schemaViolationError(formatSchemaRequired('main request body(JSON root)', msgType));
    }
    throw waNullParamError(msgType, locale);
  }
  const obj = asRecord(raw);
  if (!obj) {
    throw schemaViolationError(formatSchemaType(msgType, 'object', raw));
  }
  checkRequiredKeys(obj, msgType, required);
  if (msgType === 'text' && obj.preview_url !== undefined && obj.preview_url !== null && typeof obj.preview_url !== 'boolean') {
    throw schemaViolationError(formatSchemaType('text.preview_url', 'boolean', obj.preview_url));
  }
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
    throw schemaViolationError(formatSchemaType('block_users', 'array', params.block_users));
  }
  if (params.block_users.length === 0 || params.block_users.length > 1000) {
    throw waParamError('block_users must have 1 to 1000 entries.');
  }
  const entries: Array<Record<string, unknown>> = [];
  for (let i = 0; i < params.block_users.length; i += 1) {
    const rec = asRecord(params.block_users[i]);
    if (!rec) {
      throw schemaViolationError(formatSchemaType(`block_users.${i}`, 'object', params.block_users[i]));
    }
    entries.push(rec);
  }
  return entries;
}
