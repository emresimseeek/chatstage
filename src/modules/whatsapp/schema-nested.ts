// Complete nested JSON schema validators for WhatsApp Cloud API POST /{phone}/messages.
// Derived from reference/spec/openapi/business-messaging-api_v23.0.yaml and recorded API errors (December 2026).
// docs: business-messaging/whatsapp/messages/send-messages.md
import type { ErrorLocale } from '../../core/errors.ts';
import type { SimContext } from '../../core/types.ts';
import { waExactError, waGraphError, waInvalidParamDetails, waNullParamError, waParamError } from './errors.ts';
import {
  asRecord,
  checkObjectAllowedKeys,
  checkRequiredKeys,
  formatSchemaEnum,
  formatSchemaRequired,
  formatSchemaType,
  INTERACTIVE_ACTION_ALLOWED_KEYS,
  INTERACTIVE_ALLOWED_KEYS,
  INTERACTIVE_BODY_FOOTER_ALLOWED_KEYS,
  INTERACTIVE_BUTTON_ALLOWED_KEYS,
  INTERACTIVE_HEADER_ALLOWED_KEYS,
  INTERACTIVE_PRODUCT_ITEM_ALLOWED_KEYS,
  INTERACTIVE_REPLY_ALLOWED_KEYS,
  INTERACTIVE_ROW_ALLOWED_KEYS,
  INTERACTIVE_SECTION_ALLOWED_KEYS,
  isValidMediaUri,
  schemaViolationError,
  TEMPLATE_BUTTON_SUB_TYPES,
  TEMPLATE_LANGUAGE_POLICIES,
  TEMPLATE_PARAM_MANDATORY_FIELD,
  validateByRules,
} from './schema-tables.ts';
import { getMediaMeta } from './state.ts';

export {
  asRecord,
  checkObjectAllowedKeys,
  checkRequiredKeys,
  formatSchemaEnum,
  formatSchemaRequired,
  formatSchemaType,
  INTERACTIVE_ALLOWED_KEYS,
  isValidMediaUri,
  schemaViolationError,
};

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

export const INTERACTIVE_HEADER_TYPES: readonly string[] = ['document', 'image', 'text', 'video'];
export const INTERACTIVE_BUTTON_TYPES: readonly string[] = ['cta_url', 'otp', 'quick_reply', 'reply', 'single_select'];

export const TEMPLATE_SEND_COMPONENT_TYPES: readonly string[] = [
  'album', 'attachment', 'body', 'button', 'call_permission_request', 'carousel',
  'footer', 'header', 'limited_time_offer', 'order_status', 'tap_target_configuration',
];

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

function checkOptionalString(obj: Record<string, unknown>, field: string, key: string, expected = '[string, null]'): void {
  if (obj[key] !== undefined && obj[key] !== null && typeof obj[key] !== 'string') {
    throw schemaViolationError(formatSchemaType(`${field}.${key}`, expected));
  }
}

function checkOptionalScalarString(obj: Record<string, unknown>, field: string, key: string): void {
  const val = obj[key];
  if (val === undefined || val === null || typeof val === 'string') return;
  if (typeof val === 'number' && Number.isFinite(val)) return;
  if (typeof val === 'boolean') return;
  throw schemaViolationError(formatSchemaType(`${field}.${key}`, '[string, null]'));
}

export function validateTextSchema(raw: unknown, locale: ErrorLocale = 'en'): void {
  if (raw === undefined || raw === null) throw waNullParamError('text', locale);
  const obj = asRecord(raw);
  if (!obj) throw schemaViolationError(formatSchemaType('text', '[object, null]'));
  validateByRules(obj, 'text', [
    { key: 'body', type: 'string', required: true, minLen: 1, maxLen: 4096 },
    { key: 'preview_url', type: 'boolean', nullable: true },
  ]);
}

export function validateMediaObjectSchema(
  kind: string,
  raw: unknown,
  locale: ErrorLocale,
  fieldPrefix = kind,
  ctx?: SimContext,
): void {
  if (raw === undefined || raw === null) throw waNullParamError(fieldPrefix, locale);
  const obj = asRecord(raw);
  if (!obj) throw schemaViolationError(formatSchemaType(fieldPrefix, '[object, null]'));
  // Validate link URI and field types before checking media id existence (observed December 2026).
  const hasLink = Object.hasOwn(obj, 'link') && obj.link !== undefined && obj.link !== null;
  if (hasLink && !isValidMediaUri(obj.link)) {
    throw waExactError(`(#100) Param ${fieldPrefix}.link is not a valid URI.`);
  }
  validateByRules(obj, fieldPrefix, [
    { key: 'caption', type: 'string', nullable: true },
    { key: 'filename', type: 'string', nullable: true },
    { key: 'voice', type: 'boolean', nullable: true },
  ]);
  const hasId = Object.hasOwn(obj, 'id') && obj.id !== undefined && obj.id !== null;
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
}

function validateContactSubArray(
  rawArr: unknown,
  field: string,
  allowedKeys: ReadonlySet<string>,
  requiredKey: string,
  stringKeys: readonly string[],
): void {
  if (rawArr === undefined || rawArr === null) return;
  if (!Array.isArray(rawArr)) {
    throw waExactError('Failed to parse the request body parameters. Please validate your request body.');
  }
  for (let i = 0; i < rawArr.length; i += 1) {
    const itemField = `${field}.${i}`;
    const item = asRecord(rawArr[i]);
    if (!item) throw schemaViolationError(formatSchemaType(itemField, 'object'));
    checkObjectAllowedKeys(item, itemField, allowedKeys);
    if (requiredKey) checkRequiredKeys(item, itemField, [requiredKey]);
    for (const k of stringKeys) checkOptionalScalarString(item, itemField, k);
    // docs: business-messaging/whatsapp/messages/contacts-messages.md (type is free-form, e.g. CELL).
    checkOptionalScalarString(item, itemField, 'type');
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
      checkOptionalScalarString(nameObj, `${field}.name`, k);
    }
    if (contact.org !== undefined && contact.org !== null) {
      const orgObj = asRecord(contact.org);
      if (!orgObj) throw schemaViolationError(formatSchemaType(`${field}.org`, '[object, null]'));
      checkObjectAllowedKeys(orgObj, `${field}.org`, CONTACT_ORG_ALLOWED_KEYS);
      for (const k of ['company', 'department', 'title']) checkOptionalScalarString(orgObj, `${field}.org`, k);
    }
    checkOptionalScalarString(contact, field, 'birthday');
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
  validateByRules(
    header,
    prefix,
    [
      { key: 'type', type: 'enum', required: true, enumValues: INTERACTIVE_HEADER_TYPES, bareEnum: true },
      { key: 'text', type: 'string', nullable: true },
      { key: 'sub_text', type: 'string', nullable: true },
    ],
    { allowedKeys: INTERACTIVE_HEADER_ALLOWED_KEYS },
  );
  for (const kind of ['image', 'video', 'document'] as const) {
    if (header[kind] !== undefined && header[kind] !== null) {
      validateMediaObjectSchema(kind, header[kind], locale, `${prefix}.${kind}`, ctx);
    }
  }
}

function validateInteractiveAction(action: Record<string, unknown>, prefix: string, itype?: string): void {
  const allowedActionKeys = itype ? INTERACTIVE_ACTION_ALLOWED_KEYS[itype] : undefined;
  if (allowedActionKeys) {
    checkObjectAllowedKeys(action, prefix, allowedActionKeys);
  }
  if (Array.isArray(action.buttons)) {
    for (let i = 0; i < action.buttons.length; i += 1) {
      const btnField = `${prefix}.buttons.${i}`;
      const btn = asRecord(action.buttons[i]);
      if (!btn) throw schemaViolationError(formatSchemaType(btnField, 'object'));
      checkObjectAllowedKeys(btn, btnField, INTERACTIVE_BUTTON_ALLOWED_KEYS);
      if (btn.type !== undefined && btn.type !== null) {
        validateByRules(btn, btnField, [
          { key: 'type', type: 'enum', enumValues: INTERACTIVE_BUTTON_TYPES, bareEnum: true },
        ]);
      }
      if (btn.reply !== undefined && btn.reply !== null) {
        const reply = asRecord(btn.reply);
        if (!reply) throw schemaViolationError(formatSchemaType(`${btnField}.reply`, '[object, null]'));
        checkObjectAllowedKeys(reply, `${btnField}.reply`, INTERACTIVE_REPLY_ALLOWED_KEYS);
      }
    }
  }
  if (Array.isArray(action.sections)) {
    for (let i = 0; i < action.sections.length; i += 1) {
      const secField = `${prefix}.sections.${i}`;
      const sec = asRecord(action.sections[i]);
      if (!sec) throw schemaViolationError(formatSchemaType(secField, 'object'));
      checkObjectAllowedKeys(sec, secField, INTERACTIVE_SECTION_ALLOWED_KEYS);
      checkOptionalString(sec, secField, 'title');
      if (Array.isArray(sec.rows)) {
        for (let j = 0; j < sec.rows.length; j += 1) {
          const rowField = `${secField}.rows.${j}`;
          const row = asRecord(sec.rows[j]);
          if (!row) throw schemaViolationError(formatSchemaType(rowField, 'object'));
          checkObjectAllowedKeys(row, rowField, INTERACTIVE_ROW_ALLOWED_KEYS);
          checkRequiredKeys(row, rowField, ['id', 'title']);
          checkOptionalString(row, rowField, 'description');
        }
      }
      if (Array.isArray(sec.product_items)) {
        for (let j = 0; j < sec.product_items.length; j += 1) {
          const itemField = `${secField}.product_items.${j}`;
          const item = asRecord(sec.product_items[j]);
          if (!item) throw schemaViolationError(formatSchemaType(itemField, 'object'));
          checkObjectAllowedKeys(item, itemField, INTERACTIVE_PRODUCT_ITEM_ALLOWED_KEYS);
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
  validateByRules(obj, 'interactive', [
    { key: 'type', type: 'enum', required: true, enumValues: INTERACTIVE_TYPES, bareEnum: true },
  ]);
  const itype = String(obj.type);
  validateInteractiveHeader(obj.header, 'interactive.header', locale, ctx);
  if (obj.body !== undefined && obj.body !== null) {
    const body = asRecord(obj.body);
    if (!body) throw schemaViolationError(formatSchemaType('interactive.body', '[object, null]'));
    validateByRules(
      body,
      'interactive.body',
      [{ key: 'text', type: 'string', required: true }],
      { allowedKeys: INTERACTIVE_BODY_FOOTER_ALLOWED_KEYS },
    );
  }
  if (obj.footer !== undefined && obj.footer !== null) {
    const footer = asRecord(obj.footer);
    if (!footer) throw schemaViolationError(formatSchemaType('interactive.footer', '[object, null]'));
    checkObjectAllowedKeys(footer, 'interactive.footer', INTERACTIVE_BODY_FOOTER_ALLOWED_KEYS);
    checkOptionalString(footer, 'interactive.footer', 'text');
  }
  if (!Object.hasOwn(obj, 'action') || obj.action === undefined || obj.action === null) {
    throw schemaViolationError("The parameter interactive['action'] is required.");
  }
  const action = asRecord(obj.action);
  if (!action) throw schemaViolationError(formatSchemaType('interactive.action', 'object'));
  validateInteractiveAction(action, 'interactive.action', itype);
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

function validateTemplateComponentParams(
  compType: string,
  paramsArr: unknown[],
  field: string,
  locale: ErrorLocale,
  ctx?: SimContext,
): void {
  const detailsPrefix = compType === 'button' ? 'button: ' : '';
  for (let j = 0; j < paramsArr.length; j += 1) {
    const pField = `${field}.parameters.${j}`;
    const param = asRecord(paramsArr[j]);
    if (!param) throw schemaViolationError(formatSchemaType(pField, 'object'));
    let paramType = '';
    if (param.type !== undefined && param.type !== null) {
      if (typeof param.type !== 'string') throw schemaViolationError(formatSchemaType(`${pField}.type`, 'string'));
      paramType = param.type.toLowerCase();
      if (!TEMPLATE_PARAM_TYPES.includes(paramType)) {
        throw schemaViolationError(formatSchemaEnum(`${pField}.type`, `[${TEMPLATE_PARAM_TYPES.join(', ')}]`, param.type));
      }
    }
    const mandatoryKey = TEMPLATE_PARAM_MANDATORY_FIELD[paramType];
    if (mandatoryKey && (!Object.hasOwn(param, mandatoryKey) || param[mandatoryKey] === undefined || param[mandatoryKey] === null)) {
      throw waInvalidParamDetails(`${detailsPrefix}Parameter '${mandatoryKey}' is mandatory for component parameter type '${paramType}'`);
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

export function validateTemplateSchema(raw: unknown, locale: ErrorLocale, ctx?: SimContext): void {
  if (raw === undefined || raw === null) throw waNullParamError('template', locale);
  const obj = asRecord(raw);
  if (!obj) throw schemaViolationError(formatSchemaType('template', 'object'));
  validateByRules(obj, 'template', [
    { key: 'name', type: 'coerce_string', required: true },
    { key: 'language', type: 'object', required: true },
  ]);
  const langObj = asRecord(obj.language)!;
  validateByRules(langObj, 'template.language', [
    { key: 'code', type: 'string', required: true },
    { key: 'policy', type: 'enum', nullable: true, enumValues: TEMPLATE_LANGUAGE_POLICIES },
  ]);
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
    if (comp.sub_type !== undefined) {
      validateByRules(comp, field, [
        { key: 'sub_type', type: 'enum', nullable: true, enumValues: TEMPLATE_BUTTON_SUB_TYPES },
      ]);
    }
    if (compType === 'button') {
      if (comp.index === undefined || comp.index === null || String(comp.index).trim() === '') {
        throw waInvalidParamDetails('button: Missing parameter index for button component');
      }
    }
    if (Array.isArray(comp.parameters)) {
      validateTemplateComponentParams(compType, comp.parameters, field, locale, ctx);
    }
  }
}
