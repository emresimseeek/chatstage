// Data-driven validation tables and shared runner for WhatsApp Cloud API endpoints.
// docs: business-messaging/whatsapp/messages/send-messages.md
// docs: business-messaging/whatsapp/templates/template-management.md
// docs: business-messaging/whatsapp/reference/whatsapp-business-account/conversational-automation-api.md
import { GraphError } from '../../core/errors.ts';
import { waExactError } from './errors.ts';

export type FieldRuleType =
  | 'string'
  | 'coerce_string'
  | 'number'
  | 'boolean'
  | 'object'
  | 'array'
  | 'uri'
  | 'enum';

export interface FieldRule {
  key: string;
  type: FieldRuleType;
  nullable?: boolean;
  required?: boolean;
  enumValues?: readonly (string | null)[];
  bareEnum?: boolean;
  maxLen?: number;
  minLen?: number;
  minItems?: number;
  maxItems?: number;
  /** 'schema' emits Meta's JSON schema constraint text; 'graph100' emits (#100) Param ... wording. */
  errorMode?: 'schema' | 'graph100';
  missingMessage?: string;
}

export function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

/** Treats arrays (e.g. JSON `[]`) as empty objects so schema checks report missing required keys, matching Graph API. */
export function asSchemaObject(val: unknown): Record<string, unknown> | null {
  if (val !== null && typeof val === 'object') {
    return Array.isArray(val) ? {} : (val as Record<string, unknown>);
  }
  return null;
}

export function schemaViolationError(message: string): GraphError {
  return new GraphError({ status: 400, code: 100, type: 'OAuthException', message });
}

function formatConstraint(constraint: string, target: string, detail: string): string {
  return `Your request has violated JSON schema constraint '${constraint}' for the ${target}, please check the JSON schema for the ${target} and make sure your request is valid for ${detail}`;
}

export function formatSchemaRequired(target: string, missingKey: string): string {
  return formatConstraint('required', target, `missing : '${missingKey}'`);
}

export function formatSchemaEnum(field: string, expectedDisplay: string, got: unknown): string {
  return formatConstraint('enum', `JSON field '${field}'`, `expected : '${expectedDisplay}' but got '${String(got)}'`);
}

export function formatSchemaType(field: string, expectedType: string): string {
  return formatConstraint('type', `JSON field '${field}'`, `expected : '${expectedType}'`);
}

export function checkObjectAllowedKeys(obj: Record<string, unknown>, paramName: string, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw schemaViolationError(`Unexpected key "${key}" on param "${paramName}".`);
    }
  }
}

export function checkRequiredKeys(obj: Record<string, unknown>, fieldName: string, required: readonly string[]): void {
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

/** Loose URI check matching POST /{phone}/messages (allows host/path without scheme; rejects non-strings and non-http schemes). */
export function isValidMediaUri(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
  if (hasScheme) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return false;
  try {
    const parsed = new URL(`https://${trimmed}`);
    return parsed.hostname.includes('.');
  } catch {
    return false;
  }
}

/** Strict HTTP/HTTPS URI check for template URL buttons (observed on real API, December 2026). */
export function isValidHttpUri(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function formatExpectedType(rule: FieldRule): string {
  const base = rule.type === 'coerce_string' || rule.type === 'uri' || rule.type === 'enum' ? 'string' : rule.type;
  return rule.nullable ? `[${base}, null]` : base;
}

function bracketPath(path: string): string {
  const parts = path.split('.');
  let out = parts[0] ?? '';
  for (let i = 1; i < parts.length; i += 1) {
    const part = parts[i]!;
    out += /^\d+$/.test(part) ? `[${part}]` : `['${part}']`;
  }
  return out;
}

function throwTypeErr(rule: FieldRule, fieldPath: string): never {
  if (rule.errorMode === 'graph100') {
    const label = rule.type === 'coerce_string' ? 'string' : rule.type;
    throw waExactError(`(#100) Param ${bracketPath(fieldPath)} must be a ${label}`);
  }
  throw schemaViolationError(formatSchemaType(fieldPath, formatExpectedType(rule)));
}

function validateRuleValue(rule: FieldRule, val: unknown, fieldPath: string, isJson: boolean): void {
  if (val === null && rule.nullable) return;
  if (rule.type === 'string') {
    if (typeof val !== 'string') throwTypeErr(rule, fieldPath);
    if (rule.minLen !== undefined && val.length < rule.minLen) {
      throw waExactError(rule.missingMessage ?? `The parameter ${fieldPath} is required.`);
    }
    if (rule.maxLen !== undefined && val.length > rule.maxLen) {
      throw waExactError(`Param ${fieldPath} must be at most ${rule.maxLen} characters long.`);
    }
    return;
  }
  if (rule.type === 'coerce_string') {
    const isScalar = typeof val === 'string' || (typeof val === 'number' && Number.isFinite(val)) || typeof val === 'boolean';
    if (!isScalar) throwTypeErr(rule, fieldPath);
    const s = String(val);
    if (rule.minLen !== undefined && s.length < rule.minLen) {
      throw waExactError(rule.missingMessage ?? `(#100) The parameter ${bracketPath(fieldPath)} is required.`);
    }
    if (rule.maxLen !== undefined && s.length > rule.maxLen) {
      throw waExactError(`Param ${fieldPath} must be at most ${rule.maxLen} characters long.`);
    }
    return;
  }
  if (rule.type === 'boolean') {
    if (typeof val === 'boolean') return;
    if (!isJson && (val === 'true' || val === 'false')) return;
    throwTypeErr(rule, fieldPath);
  }
  if (rule.type === 'number') {
    if (typeof val === 'number' && Number.isFinite(val)) return;
    if (!isJson && typeof val === 'string' && val.trim() !== '' && Number.isFinite(Number(val))) return;
    throwTypeErr(rule, fieldPath);
  }
  if (rule.type === 'object') {
    if (!asRecord(val)) throwTypeErr(rule, fieldPath);
    return;
  }
  if (rule.type === 'array') {
    if (!Array.isArray(val)) throwTypeErr(rule, fieldPath);
    if (rule.minItems !== undefined && val.length < rule.minItems) {
      throw waExactError(`(#100) Param ${bracketPath(fieldPath)} must contain at least ${rule.minItems} item(s).`);
    }
    if (rule.maxItems !== undefined && val.length > rule.maxItems) {
      throw waExactError(`(#100) Param ${bracketPath(fieldPath)} must contain at most ${rule.maxItems} item(s).`);
    }
    return;
  }
  if (rule.type === 'uri') {
    if (!isValidMediaUri(val)) throw waExactError(`(#100) Param ${bracketPath(fieldPath)} is not a valid URI.`);
    return;
  }
  if (rule.type === 'enum' && rule.enumValues) {
    const isScalar =
      typeof val === 'string' || (typeof val === 'number' && Number.isFinite(val)) || typeof val === 'boolean' || val === null;
    if (!isScalar) {
      throwTypeErr(rule, fieldPath);
    }
    if (!rule.enumValues.includes(val as string | null)) {
      const display = rule.bareEnum
        ? `[${rule.enumValues.filter((v): v is string => v !== null).join(', ')}]`
        : JSON.stringify(rule.enumValues);
      throw schemaViolationError(formatSchemaEnum(fieldPath, display, val));
    }
  }
}

export function validateByRules(
  obj: Record<string, unknown>,
  prefix: string,
  rules: readonly FieldRule[],
  options?: { allowedKeys?: ReadonlySet<string>; isJson?: boolean },
): void {
  if (options?.allowedKeys && prefix) {
    checkObjectAllowedKeys(obj, prefix, options.allowedKeys);
  }
  const missingSchema: string[] = [];
  const target = prefix ? `JSON field '${prefix}'` : 'main request body(JSON root)';
  for (const rule of rules) {
    if (!rule.required) continue;
    const present = Object.hasOwn(obj, rule.key) && obj[rule.key] !== undefined;
    if (!present) {
      if (rule.errorMode === 'graph100') {
        const path = prefix ? `${prefix}.${rule.key}` : rule.key;
        throw waExactError(rule.missingMessage ?? `(#100) The parameter ${bracketPath(path)} is required.`);
      }
      missingSchema.push(formatSchemaRequired(target, rule.key));
    }
  }
  if (missingSchema.length > 0) {
    throw schemaViolationError(missingSchema.join(', '));
  }
  const isJson = options?.isJson ?? true;
  for (const rule of rules) {
    if (!Object.hasOwn(obj, rule.key) || obj[rule.key] === undefined) continue;
    const fieldPath = prefix ? `${prefix}.${rule.key}` : rule.key;
    validateRuleValue(rule, obj[rule.key], fieldPath, isJson);
  }
}

// --- Observed real API enum & key tables (December 2026) ---

export const TEMPLATE_LANGUAGE_POLICIES: readonly (string | null)[] = ['deterministic', null];

export const TEMPLATE_BUTTON_SUB_TYPES: readonly (string | null)[] = [
  'booking_status', 'catalog', 'copy_code', 'extension', 'flow', 'mpm',
  'offer_payment_account', 'order_details', 'payment_request', 'quick_reply',
  'reminder', 'url', 'video_call', 'voice_call', null,
];

export const TEMPLATE_PARAM_MANDATORY_FIELD: Record<string, string> = {
  text: 'text',
  image: 'image',
  video: 'video',
  document: 'document',
  gif: 'gif',
  payload: 'payload',
  coupon_code: 'coupon_code',
  currency: 'currency',
  date_time: 'date_time',
  location: 'location',
  action: 'action',
  limited_time_offer: 'limited_time_offer',
  order_status: 'order_status',
  product: 'product',
  voice: 'voice',
};

export const INTERACTIVE_ALLOWED_KEYS = new Set(['type', 'header', 'body', 'footer', 'action']);
export const INTERACTIVE_HEADER_ALLOWED_KEYS = new Set(['type', 'text', 'sub_text', 'document', 'image', 'video']);
export const INTERACTIVE_BODY_FOOTER_ALLOWED_KEYS = new Set(['text']);
export const INTERACTIVE_BUTTON_ALLOWED_KEYS = new Set(['type', 'reply']);
export const INTERACTIVE_REPLY_ALLOWED_KEYS = new Set(['id', 'title']);
export const INTERACTIVE_SECTION_ALLOWED_KEYS = new Set(['title', 'rows', 'product_items']);
export const INTERACTIVE_ROW_ALLOWED_KEYS = new Set(['id', 'title', 'description']);
export const INTERACTIVE_PRODUCT_ITEM_ALLOWED_KEYS = new Set(['product_retailer_id']);

export const INTERACTIVE_ACTION_ALLOWED_KEYS: Record<string, ReadonlySet<string>> = {
  button: new Set(['buttons']),
  list: new Set(['button', 'sections']),
  cta_url: new Set(['name', 'parameters']),
  location_request_message: new Set(['name']),
  address_message: new Set(['name', 'parameters']),
  call_permission_request: new Set(['name']),
  flow: new Set(['name', 'parameters']),
  carousel: new Set(['cards']),
  catalog_message: new Set(['name', 'parameters']),
  product: new Set(['catalog_id', 'product_retailer_id']),
  product_list: new Set(['catalog_id', 'sections']),
  voice_call: new Set(['name', 'parameters']),
};

export const VALID_PARAMETER_FORMAT_LIST = ['NAMED', 'POSITIONAL'] as const;
export const VALID_PARAMETER_FORMATS = new Set<string>(VALID_PARAMETER_FORMAT_LIST);

export const VALID_QUALITY_SCORE_LIST = ['GREEN', 'YELLOW', 'RED', 'UNKNOWN'] as const;
export const VALID_QUALITY_SCORES = new Set<string>(VALID_QUALITY_SCORE_LIST);

export const TEMPLATE_COMPONENT_LIMITS: Record<string, { maxChars?: number; maxVars?: number; label: string }> = {
  HEADER: { maxChars: 60, maxVars: 1, label: 'Header' },
  BODY: { maxChars: 1024, label: 'Body (or Content)' },
  FOOTER: { maxChars: 60, maxVars: 0, label: 'Footer' },
};

export const AUTH_COMPONENT_ALLOWED_KEYS: Record<string, ReadonlySet<string>> = {
  BODY: new Set(['type', 'add_security_recommendation']),
  FOOTER: new Set(['type', 'code_expiration_minutes']),
  BUTTONS: new Set(['type', 'buttons']),
};

export const AUTOMATION_ROOT_RULES: readonly FieldRule[] = [
  { key: 'enable_welcome_message', type: 'boolean', errorMode: 'graph100' },
  { key: 'prompts', type: 'array', maxItems: 4, errorMode: 'graph100' },
  { key: 'commands', type: 'array', maxItems: 30, errorMode: 'graph100' },
];

export const AUTOMATION_COMMAND_RULES: readonly FieldRule[] = [
  { key: 'command_name', type: 'coerce_string', required: true, minLen: 1, maxLen: 32, errorMode: 'graph100' },
  { key: 'command_description', type: 'coerce_string', required: true, minLen: 1, maxLen: 256, errorMode: 'graph100' },
];

export const PHONE_CREATE_RULES: readonly FieldRule[] = [
  { key: 'phone_number', type: 'coerce_string', required: true, minLen: 1, errorMode: 'graph100' },
  { key: 'cc', type: 'coerce_string', errorMode: 'graph100' },
  { key: 'verified_name', type: 'string', errorMode: 'graph100' },
  { key: 'migrate_phone_number', type: 'boolean', errorMode: 'graph100' },
  { key: 'preverified_id', type: 'string', errorMode: 'graph100' },
];
