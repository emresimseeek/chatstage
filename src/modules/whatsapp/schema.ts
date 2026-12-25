// JSON schema body validator for WhatsApp Cloud API POST /{phone}/messages.
// Matches real API schema constraint wording (observed on the real API, December 2026).
// docs: business-messaging/whatsapp/messages/send-messages.md
import { GraphError } from '../../core/errors.ts';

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
  reaction: ['message_id'],
  interactive: ['type'],
  template: ['name', 'language'],
  context: ['message_id'],
  typing_indicator: ['type'],
  pin: ['message_id'],
  revoke: ['message_id'],
};

const ALLOWED_RECIPIENT_TYPES = new Set(['individual']);
const ALLOWED_STATUS_VALUES = new Set(['read']);

const INTERACTIVE_TYPES: readonly string[] = [
  'address_message',
  'button',
  'call_permission_request',
  'carousel',
  'catalog_message',
  'cta_url',
  'flow',
  'list',
  'location_request_message',
  'product',
  'product_list',
  'request_contact_info',
  'voice_call',
];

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

function formatRequired(target: string, missingKey: string): string {
  return formatConstraint('required', target, `missing : '${missingKey}'`);
}

function formatEnum(field: string, expectedDisplay: string, got: unknown): string {
  return formatConstraint(
    'enum',
    `JSON field '${field}'`,
    `expected : '${expectedDisplay}' but got '${String(got)}'`,
  );
}

function formatType(field: string, expectedType: string, actual: unknown): string {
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
      violations.push(formatRequired(target, key));
    }
  }
  if (violations.length > 0) {
    throw schemaViolationError(violations.join(', '));
  }
}

/**
 * Validates root fields and unexpected nested keys of POST /{phone}/messages.
 * Returns `'read'` for mark-as-read requests, or `'send'` for outbound messages.
 * Order matches the real API:
 *   1. Root schema (`messaging_product`, `type`, `recipient_type`, `status`)
 *   2. Unexpected keys inside nested message objects
 *   3. If `status === 'read'`, stop before `to` check
 *   4. `to` / `recipient` required check
 */
export function validateMessageEnvelope(params: Record<string, unknown>): 'read' | 'send' {
  const rootTarget = 'main request body(JSON root)';
  if (!Object.hasOwn(params, 'messaging_product') || params.messaging_product === undefined) {
    throw schemaViolationError(formatRequired(rootTarget, 'messaging_product'));
  }
  if (params.messaging_product !== 'whatsapp') {
    throw schemaViolationError(formatEnum('messaging_product', '[whatsapp]', params.messaging_product));
  }
  if (params.type !== undefined) {
    if (params.type !== null && typeof params.type !== 'string') {
      throw schemaViolationError(formatType('type', 'string', params.type));
    }
    if (!WA_MESSAGE_TYPES.includes(params.type as string | null)) {
      throw schemaViolationError(formatEnum('type', JSON.stringify(WA_MESSAGE_TYPES), params.type));
    }
  }
  if (params.recipient_type !== undefined) {
    if (typeof params.recipient_type !== 'string' || !ALLOWED_RECIPIENT_TYPES.has(params.recipient_type)) {
      throw schemaViolationError(formatEnum('recipient_type', '[individual]', params.recipient_type));
    }
  }
  if (params.status !== undefined) {
    if (typeof params.status !== 'string' || !ALLOWED_STATUS_VALUES.has(params.status)) {
      throw schemaViolationError(formatEnum('status', '[read]', params.status));
    }
  }

  checkUnexpectedKeys(params);

  if (params.status === 'read') {
    return 'read';
  }

  const rawTo = typeof params.to === 'string' ? params.to.trim() : '';
  const rawRecipient = typeof params.recipient === 'string' ? params.recipient.trim() : '';
  if (!rawTo && !rawRecipient) {
    throw schemaViolationError('The parameter to is required.');
  }
  return 'send';
}

/** Validates the type-specific nested object for required keys against the JSON schema. */
export function validateMessagePayloadSchema(msgType: string, params: Record<string, unknown>): void {
  const required = REQUIRED_KEYS_BY_TYPE[msgType];
  if (required) {
    const raw = params[msgType];
    if (raw === undefined) {
      throw schemaViolationError(formatRequired('main request body(JSON root)', msgType));
    }
    const obj = asRecord(raw);
    if (!obj) {
      throw schemaViolationError(formatType(msgType, 'object', raw));
    }
    checkRequiredKeys(obj, msgType, required);
    if (msgType === 'interactive') {
      const itype = obj.type;
      if (typeof itype !== 'string') {
        throw schemaViolationError(formatType('type', 'string', itype));
      }
      if (!INTERACTIVE_TYPES.includes(itype)) {
        throw schemaViolationError(formatEnum('type', JSON.stringify(INTERACTIVE_TYPES), itype));
      }
      const ireq = INTERACTIVE_REQUIRED_BY_TYPE[itype];
      if (ireq) checkRequiredKeys(obj, 'interactive', ireq);
    }
    return;
  }
  if (msgType === 'image' || msgType === 'video' || msgType === 'audio' || msgType === 'document' || msgType === 'sticker' || msgType === 'gif') {
    const raw = params[msgType];
    if (raw === undefined) {
      throw schemaViolationError(formatRequired('main request body(JSON root)', msgType));
    }
    if (!asRecord(raw)) {
      throw schemaViolationError(formatType(msgType, 'object', raw));
    }
    return;
  }
  if (msgType === 'contacts') {
    const raw = params.contacts;
    if (raw === undefined) {
      throw schemaViolationError(formatRequired('main request body(JSON root)', 'contacts'));
    }
    if (!Array.isArray(raw)) {
      throw schemaViolationError(formatType('contacts', 'array', raw));
    }
  }
}
