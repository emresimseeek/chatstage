// Complete nested JSON schema validators for WhatsApp Cloud API POST /{phone}/messages.
// Derived from reference/spec/openapi/business-messaging-api_v23.0.yaml and recorded API errors (December 2026).
// docs: business-messaging/whatsapp/messages/send-messages.md
import { GraphError, type ErrorLocale } from '../../core/errors.ts';
import type { SimContext } from '../../core/types.ts';
import { waExactError, waGraphError, waInvalidParamDetails, waNullParamError, waParamError } from './errors.ts';
import { getMediaMeta } from './state.ts';

// Exact enum list observed on the real API (December 2026).
export const INTERACTIVE_TYPES: readonly string[] = [
  'a2ui_message', 'account_authentication_request', 'address_message', 'booking_confirmation',
  'button', 'call_permission_request', 'carousel', 'catalog_message', 'copy_code', 'cta_url',
  'flow', 'form_message', 'galaxy_message', 'inapp_signup', 'inapp_signup_prompt', 'list',
  'location_request_message', 'menu_options', 'message', 'message_with_link',
  'message_with_link_status', 'offer_payment_account', 'order_details', 'order_status',
  'payment_request', 'phone_number', 'product', 'product_list', 'request_contact_info',
  'video_call', 'voice_call',
];

// Exact enum list observed on the real API (December 2026).
export const INTERACTIVE_HEADER_TYPES: readonly string[] = ['document', 'image', 'text', 'video'];

// Exact enum list observed on the real API (December 2026).
export const INTERACTIVE_BUTTON_TYPES: readonly string[] = [
  'cta_url', 'otp', 'quick_reply', 'reply', 'single_select',
];

// Exact enum list observed on the real API (December 2026).
export const TEMPLATE_SEND_COMPONENT_TYPES: readonly string[] = [
  'album', 'attachment', 'body', 'button', 'call_permission_request', 'carousel',
  'footer', 'header', 'limited_time_offer', 'order_status', 'tap_target_configuration',
];

// Exact enum list observed on the real API (December 2026).
export const TEMPLATE_PARAM_TYPES: readonly string[] = [
  'absolute_urls', 'action', 'coupon_code', 'currency', 'date_time', 'document',
  'expiration_time_ms', 'gif', 'group_id', 'image', 'limited_time_offer', 'location',
  'order_status', 'payload', 'product', 'rich_order_status', 'tap_target_configuration',
  'text', 'ttl_minutes', 'video', 'voice', 'webview_interaction', 'webview_presentation',
];

const CONTACT_ALLOWED_KEYS = new Set(['addresses', 'birthday', 'emails', 'name', 'org', 'phones', 'urls']);
const CONTACT_NAME_ALLOWED_KEYS = new Set(['formatted_name', 'first_name', 'last_name', 'middle_name', 'suffix', 'prefix']);
const CONTACT_ORG_ALLOWED_KEYS = new Set(['company', 'department', 'title']);
const CONTACT_ADDR_ALLOWED_KEYS = new Set(['city', 'country', 'country_code', 'state', 'street', 'type', 'zip']);
const CONTACT_EMAIL_ALLOWED_KEYS = new Set(['email', 'type']);
const CONTACT_PHONE_ALLOWED_KEYS = new Set(['phone', 'type', 'wa_id']);
const CONTACT_URL_ALLOWED_KEYS = new Set(['type', 'url']);

export const INTERACTIVE_ALLOWED_KEYS = new Set(['type', 'header', 'body', 'footer', 'action']);
const HEADER_ALLOWED_KEYS = new Set(['type', 'text', 'sub_text', 'document', 'image', 'video']);
const BODY_FOOTER_ALLOWED_KEYS = new Set(['text']);

export function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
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

function checkOptionalString(obj: Record<string, unknown>, field: string, key: string, expected = '[string, null]'): void {
  if (obj[key] !== undefined && obj[key] !== null && typeof obj[key] !== 'string') {
    throw schemaViolationError(formatSchemaType(`${field}.${key}`, expected));
  }
}

export function validateTextSchema(raw: unknown, locale: ErrorLocale = 'en'): void {
  if (raw === undefined || raw === null) {
    throw waNullParamError('text', locale);
  }
  const obj = asRecord(raw);
  if (!obj) throw schemaViolationError(formatSchemaType('text', '[object, null]'));
  checkRequiredKeys(obj, 'text', ['body']);
  if (typeof obj.body !== 'string') {
    throw schemaViolationError(formatSchemaType('text.body', 'string'));
  }
  if (obj.body.length === 0) {
    throw waExactError('The parameter text.body is required.');
  }
  if (obj.body.length > 4096) {
    throw waExactError('Param text.body must be at most 4096 characters long.');
  }
  if (obj.preview_url !== undefined && obj.preview_url !== null && typeof obj.preview_url !== 'boolean') {
    throw schemaViolationError(formatSchemaType('text.preview_url', '[boolean, null]'));
  }
}

export function validateMediaObjectSchema(
  kind: string,
  raw: unknown,
  locale: ErrorLocale,
  fieldPrefix = kind,
  ctx?: SimContext,
): void {
  if (raw === undefined || raw === null) {
    throw waNullParamError(fieldPrefix, locale);
  }
  const obj = asRecord(raw);
  if (!obj) throw schemaViolationError(formatSchemaType(fieldPrefix, '[object, null]'));
  const hasId = Object.hasOwn(obj, 'id') && obj.id !== undefined && obj.id !== null;
  const hasLink = Object.hasOwn(obj, 'link') && obj.link !== undefined && obj.link !== null;
  if (hasLink && !isValidMediaUri(obj.link)) {
    throw waExactError(`(#100) Param ${fieldPrefix}.link is not a valid URI.`);
  }
  if (hasId && typeof obj.id !== 'string') {
    throw waExactError(`Param ${fieldPrefix}.id is not a valid whatsapp business account media attachment ID`);
  }
  const idStr = typeof obj.id === 'string' ? obj.id.trim() : '';
  const linkStr = typeof obj.link === 'string' ? obj.link.trim() : '';
  if (!idStr && !linkStr) {
    throw waGraphError(132018, 'Either one of media ID or link must be present');
  }
  if (idStr && ctx) {
    const meta = getMediaMeta(ctx, idStr);
    if (!meta || meta.expires_at <= ctx.clock.nowMs()) {
      throw waExactError(`Param ${fieldPrefix}.id is not a valid whatsapp business account media attachment ID`);
    }
  }
  // Caption length is checked after recipient allowed-list (131030) in messages.ts.
  checkOptionalString(obj, fieldPrefix, 'caption');
  checkOptionalString(obj, fieldPrefix, 'filename');
  if (obj.voice !== undefined && obj.voice !== null && typeof obj.voice !== 'boolean') {
    throw schemaViolationError(formatSchemaType(`${fieldPrefix}.voice`, '[boolean, null]'));
  }
}

function validateContactSubArray(
  rawArr: unknown,
  field: string,
  allowedKeys: ReadonlySet<string>,
  requiredKey: string,
  stringKeys: readonly string[],
): void {
  if (rawArr === undefined || rawArr === null) return;
  // Observed on real API: non-array nested contact lists return body parse error.
  if (!Array.isArray(rawArr)) {
    throw waExactError('Failed to parse the request body parameters. Please validate your request body.');
  }
  for (let i = 0; i < rawArr.length; i += 1) {
    const itemField = `${field}.${i}`;
    const item = asRecord(rawArr[i]);
    if (!item) throw schemaViolationError(formatSchemaType(itemField, 'object'));
    checkObjectAllowedKeys(item, itemField, allowedKeys);
    if (requiredKey) checkRequiredKeys(item, itemField, [requiredKey]);
    for (const k of stringKeys) checkOptionalString(item, itemField, k);
    // docs: business-messaging/whatsapp/messages/contacts-messages.md (type is free-form, e.g. CELL, Home, Office).
    checkOptionalString(item, itemField, 'type');
  }
}

export function validateContactsSchema(raw: unknown, locale: ErrorLocale): void {
  if (raw === undefined || raw === null) throw waNullParamError('contacts', locale);
  if (!Array.isArray(raw)) throw schemaViolationError(formatSchemaType('contacts', '[array, null]'));
  if (raw.length === 0) throw waNullParamError('contacts', locale);
  if (raw.length > 257) throw waParamError('contacts must be an array of 1 to 257 contacts.');
  for (let i = 0; i < raw.length; i += 1) {
    const field = `contacts.${i}`;
    const contact = asRecord(raw[i]);
    if (!contact) throw schemaViolationError(formatSchemaType(field, 'object'));
    checkObjectAllowedKeys(contact, field, CONTACT_ALLOWED_KEYS);
    checkRequiredKeys(contact, field, ['name']);
    const nameObj = asRecord(contact.name);
    if (!nameObj) throw schemaViolationError(formatSchemaType(`${field}.name`, 'object'));
    checkObjectAllowedKeys(nameObj, `${field}.name`, CONTACT_NAME_ALLOWED_KEYS);
    checkRequiredKeys(nameObj, `${field}.name`, ['formatted_name']);
    for (const k of ['formatted_name', 'first_name', 'last_name', 'middle_name', 'suffix', 'prefix']) {
      checkOptionalString(nameObj, `${field}.name`, k);
    }
    if (contact.org !== undefined && contact.org !== null) {
      const orgObj = asRecord(contact.org);
      if (!orgObj) throw schemaViolationError(formatSchemaType(`${field}.org`, '[object, null]'));
      checkObjectAllowedKeys(orgObj, `${field}.org`, CONTACT_ORG_ALLOWED_KEYS);
      for (const k of ['company', 'department', 'title']) checkOptionalString(orgObj, `${field}.org`, k);
    }
    checkOptionalString(contact, field, 'birthday');
    validateContactSubArray(contact.addresses, `${field}.addresses`, CONTACT_ADDR_ALLOWED_KEYS, '', ['street', 'city', 'state', 'zip', 'country', 'country_code']);
    validateContactSubArray(contact.emails, `${field}.emails`, CONTACT_EMAIL_ALLOWED_KEYS, 'email', ['email']);
    validateContactSubArray(contact.phones, `${field}.phones`, CONTACT_PHONE_ALLOWED_KEYS, 'phone', ['phone', 'wa_id']);
    validateContactSubArray(contact.urls, `${field}.urls`, CONTACT_URL_ALLOWED_KEYS, 'url', ['url']);
  }
}

function validateInteractiveHeader(raw: unknown, prefix: string, locale: ErrorLocale, ctx?: SimContext): void {
  if (raw === undefined || raw === null) return;
  const header = asRecord(raw);
  if (!header) throw schemaViolationError(formatSchemaType(prefix, '[object, null]'));
  checkObjectAllowedKeys(header, prefix, HEADER_ALLOWED_KEYS);
  checkRequiredKeys(header, prefix, ['type']);
  if (typeof header.type !== 'string') throw schemaViolationError(formatSchemaType(`${prefix}.type`, 'string'));
  if (!INTERACTIVE_HEADER_TYPES.includes(header.type)) {
    throw schemaViolationError(formatSchemaEnum(`${prefix}.type`, `[${INTERACTIVE_HEADER_TYPES.join(', ')}]`, header.type));
  }
  checkOptionalString(header, prefix, 'text');
  checkOptionalString(header, prefix, 'sub_text');
  for (const kind of ['image', 'video', 'document'] as const) {
    if (header[kind] !== undefined && header[kind] !== null) {
      validateMediaObjectSchema(kind, header[kind], locale, `${prefix}.${kind}`, ctx);
    }
  }
}

function validateInteractiveAction(action: Record<string, unknown>, prefix: string): void {
  if (Array.isArray(action.buttons)) {
    for (let i = 0; i < action.buttons.length; i += 1) {
      const btnField = `${prefix}.buttons.${i}`;
      const btn = asRecord(action.buttons[i]);
      if (!btn) throw schemaViolationError(formatSchemaType(btnField, 'object'));
      if (btn.type !== undefined && btn.type !== null) {
        if (typeof btn.type !== 'string') throw schemaViolationError(formatSchemaType(`${btnField}.type`, 'string'));
        if (!INTERACTIVE_BUTTON_TYPES.includes(btn.type)) {
          throw schemaViolationError(formatSchemaEnum(`${btnField}.type`, `[${INTERACTIVE_BUTTON_TYPES.join(', ')}]`, btn.type));
        }
      }
      if (btn.reply !== undefined && btn.reply !== null && !asRecord(btn.reply)) {
        throw schemaViolationError(formatSchemaType(`${btnField}.reply`, '[object, null]'));
      }
    }
  }
  if (Array.isArray(action.sections)) {
    for (let i = 0; i < action.sections.length; i += 1) {
      const secField = `${prefix}.sections.${i}`;
      const sec = asRecord(action.sections[i]);
      if (!sec) throw schemaViolationError(formatSchemaType(secField, 'object'));
      checkOptionalString(sec, secField, 'title');
      if (Array.isArray(sec.rows)) {
        for (let j = 0; j < sec.rows.length; j += 1) {
          const rowField = `${secField}.rows.${j}`;
          const row = asRecord(sec.rows[j]);
          if (!row) throw schemaViolationError(formatSchemaType(rowField, 'object'));
          checkRequiredKeys(row, rowField, ['id', 'title']);
          checkOptionalString(row, rowField, 'description');
        }
      }
      if (Array.isArray(sec.product_items)) {
        for (let j = 0; j < sec.product_items.length; j += 1) {
          const itemField = `${secField}.product_items.${j}`;
          const item = asRecord(sec.product_items[j]);
          if (!item) throw schemaViolationError(formatSchemaType(itemField, 'object'));
          checkRequiredKeys(item, itemField, ['product_retailer_id']);
        }
      }
    }
  }
}

export function validateInteractiveSchema(raw: unknown, locale: ErrorLocale, ctx?: SimContext): void {
  if (raw === undefined || raw === null) throw waNullParamError('interactive', locale);
  const obj = asRecord(raw);
  if (!obj) throw schemaViolationError(formatSchemaType('interactive', 'object'));
  checkRequiredKeys(obj, 'interactive', ['type']);
  const itype = obj.type;
  if (typeof itype !== 'string') throw schemaViolationError(formatSchemaType('interactive.type', 'string'));
  if (!INTERACTIVE_TYPES.includes(itype)) {
    throw schemaViolationError(formatSchemaEnum('interactive.type', `[${INTERACTIVE_TYPES.join(', ')}]`, itype));
  }
  validateInteractiveHeader(obj.header, 'interactive.header', locale, ctx);
  if (obj.body !== undefined && obj.body !== null) {
    const body = asRecord(obj.body);
    if (!body) throw schemaViolationError(formatSchemaType('interactive.body', '[object, null]'));
    checkObjectAllowedKeys(body, 'interactive.body', BODY_FOOTER_ALLOWED_KEYS);
    checkOptionalString(body, 'interactive.body', 'text');
  }
  if (obj.footer !== undefined && obj.footer !== null) {
    const footer = asRecord(obj.footer);
    if (!footer) throw schemaViolationError(formatSchemaType('interactive.footer', '[object, null]'));
    checkObjectAllowedKeys(footer, 'interactive.footer', BODY_FOOTER_ALLOWED_KEYS);
    checkOptionalString(footer, 'interactive.footer', 'text');
  }
  // Real API requires interactive['action'] before 131030, while body is checked after 131030.
  if (!Object.hasOwn(obj, 'action') || obj.action === undefined || obj.action === null) {
    throw schemaViolationError("The parameter interactive['action'] is required.");
  }
  const action = asRecord(obj.action);
  if (!action) throw schemaViolationError(formatSchemaType('interactive.action', 'object'));
  validateInteractiveAction(action, 'interactive.action');
  if (Array.isArray(action.cards)) {
    for (let i = 0; i < action.cards.length; i += 1) {
      const cardField = `interactive.action.cards.${i}`;
      const card = asRecord(action.cards[i]);
      if (!card) throw schemaViolationError(formatSchemaType(cardField, 'object'));
      validateInteractiveHeader(card.header, `${cardField}.header`, locale, ctx);
      const cardAction = asRecord(card.action);
      if (cardAction) validateInteractiveAction(cardAction, `${cardField}.action`);
    }
  }
}

export function validateTemplateSchema(raw: unknown, locale: ErrorLocale, ctx?: SimContext): void {
  if (raw === undefined || raw === null) throw waNullParamError('template', locale);
  const obj = asRecord(raw);
  if (!obj) throw schemaViolationError(formatSchemaType('template', 'object'));
  checkRequiredKeys(obj, 'template', ['name', 'language']);
  if (typeof obj.name !== 'string') throw schemaViolationError(formatSchemaType('template.name', 'string'));
  const langObj = asRecord(obj.language);
  if (!langObj) throw schemaViolationError(formatSchemaType('template.language', 'object'));
  checkRequiredKeys(langObj, 'template.language', ['code']);
  if (typeof langObj.code !== 'string') throw schemaViolationError(formatSchemaType('template.language.code', 'string'));
  // Real API accepts non-array components at the schema stage (reaches 131030 on test numbers).
  if (!Array.isArray(obj.components)) return;
  for (let i = 0; i < obj.components.length; i += 1) {
    const field = `template.components.${i}`;
    const comp = asRecord(obj.components[i]);
    if (!comp) throw schemaViolationError(formatSchemaType(field, 'object'));
    checkRequiredKeys(comp, field, ['type']);
    if (typeof comp.type !== 'string') throw schemaViolationError(formatSchemaType(`${field}.type`, 'string'));
    const compType = comp.type.toLowerCase();
    if (!TEMPLATE_SEND_COMPONENT_TYPES.includes(compType)) {
      throw schemaViolationError(formatSchemaEnum(`${field}.type`, `[${TEMPLATE_SEND_COMPONENT_TYPES.join(', ')}]`, comp.type));
    }
    if (compType === 'button') {
      if (comp.index === undefined || comp.index === null || String(comp.index).trim() === '') {
        throw waInvalidParamDetails('button: Missing parameter index for button component');
      }
    }
    if (!Array.isArray(comp.parameters)) continue;
    for (let j = 0; j < comp.parameters.length; j += 1) {
      const pField = `${field}.parameters.${j}`;
      const param = asRecord(comp.parameters[j]);
      if (!param) throw schemaViolationError(formatSchemaType(pField, 'object'));
      let paramType = '';
      if (param.type !== undefined && param.type !== null) {
        if (typeof param.type !== 'string') throw schemaViolationError(formatSchemaType(`${pField}.type`, 'string'));
        paramType = param.type.toLowerCase();
        if (!TEMPLATE_PARAM_TYPES.includes(paramType)) {
          throw schemaViolationError(formatSchemaEnum(`${pField}.type`, `[${TEMPLATE_PARAM_TYPES.join(', ')}]`, param.type));
        }
      }
      if (paramType === 'text' && (!Object.hasOwn(param, 'text') || param.text === undefined || param.text === null)) {
        throw waInvalidParamDetails("Parameter 'text' is mandatory for component parameter type 'text'");
      }
      if (param.currency !== undefined && param.currency !== null) {
        const cur = asRecord(param.currency);
        if (!cur) throw schemaViolationError(formatSchemaType(`${pField}.currency`, '[object, null]'));
        checkRequiredKeys(cur, `${pField}.currency`, ['fallback_value', 'code', 'amount_1000']);
      }
      if (param.date_time !== undefined && param.date_time !== null) {
        const dt = asRecord(param.date_time);
        if (!dt) throw schemaViolationError(formatSchemaType(`${pField}.date_time`, '[object, null]'));
        checkRequiredKeys(dt, `${pField}.date_time`, ['fallback_value']);
      }
      for (const kind of ['image', 'video', 'document'] as const) {
        if (param[kind] !== undefined && param[kind] !== null) {
          validateMediaObjectSchema(kind, param[kind], locale, `${pField}.${kind}`, ctx);
        }
      }
    }
  }
}
