// Phone number management, profile, settings, block list, QR codes, health status and Flows.
// docs: business-messaging/whatsapp/business-phone-numbers/phone-numbers.md
// docs: business-messaging/whatsapp/business-phone-numbers/registration.md
// docs: business-messaging/whatsapp/business-phone-numbers/two-step-verification.md
// docs: business-messaging/whatsapp/business-profiles.md
// docs: business-messaging/whatsapp/block-users.md
// docs: business-messaging/whatsapp/qr-codes.md
// docs: business-messaging/whatsapp/support/health-status.md
// docs: business-messaging/whatsapp/flows/guides/flowsapi.md
import { invalidEnum, missingParameter, unknownObject } from '../../core/errors.ts';
import { parseFields } from '../../core/fields.ts';
import { paginate, parsePagingParams } from '../../core/paging.ts';
import type { GraphObject, OutgoingResponse, RequestContext, SimContext } from '../../core/types.ts';
import { waExactError, waGraphError, waParamError } from './errors.ts';
import { validateBlockUsersSchema } from './schema.ts';
import {
  PHONE_DEFAULT_FIELDS,
  computeHealthStatus,
  computePhoneThroughput,
  computePhoneWebhookConfig,
} from './health.ts';
import {
  CUSTOMER_SERVICE_WINDOW_MS,
  deleteQrCode,
  ensureContact,
  findWabaForPhone,
  getBlockedUsers,
  getChat,
  getFlow,
  isBsuid,
  listFlows,
  listQrCodes,
  normalizeDigits,
  saveFlow,
  saveQrCode,
  setBlockedUsers,
  TYPE_PHONE,
  TYPE_WABA,
} from './state.ts';
import type { WaFlowRecord } from './types.ts';
import { dispatchAccountWebhook } from './webhooks.ts';

const SEVENTY_TWO_HOURS_MS = 72 * 60 * 60 * 1000;
const PIN_RE = /^\d{6}$/;
const CODE_METHODS = ['SMS', 'VOICE', 'IVR'] as const;
// Exact order observed on the real API (December 2026).
const PROFILE_VERTICALS = [
  'OTHER', 'AUTO', 'BEAUTY', 'APPAREL', 'EDU', 'ENTERTAIN', 'EVENT_PLAN', 'FINANCE',
  'GROCERY', 'GOVT', 'HOTEL', 'HEALTH', 'NONPROFIT', 'PROF_SERVICES', 'RETAIL', 'TRAVEL',
  'RESTAURANT', 'ALCOHOL', 'ONLINE_GAMBLING', 'PHYSICAL_GAMBLING', 'OTC_DRUGS', 'MATRIMONY_SERVICE',
] as const;
// Exact order observed on the real API (December 2026).
const FLOW_CATEGORIES = [
  'SIGN_UP', 'SIGN_IN', 'APPOINTMENT_BOOKING', 'LEAD_GENERATION', 'SHOPPING',
  'CONTACT_US', 'CUSTOMER_SUPPORT', 'SURVEY', 'OTHER',
] as const;
const QR_IMAGE_FORMATS = ['PNG', 'SVG'] as const;

function requirePhone(ctx: RequestContext, phoneId: string): GraphObject {
  const phone = ctx.store.getObject(phoneId);
  if (!phone || phone.type !== TYPE_PHONE) throw unknownObject(phoneId);
  return phone;
}

function updatePhoneFields(ctx: SimContext, phone: GraphObject, patch: Record<string, unknown>): GraphObject {
  const updated: GraphObject = {
    ...phone,
    fields: { ...phone.fields, ...patch, id: phone.id },
    updated: ctx.clock.nowMs(),
  };
  ctx.store.putObject(updated);
  return updated;
}

export {
  PHONE_DEFAULT_FIELDS,
  WABA_DEFAULT_FIELDS,
  computeHealthStatus,
  computePhoneThroughput,
  computePhoneWebhookConfig,
  computeWabaOwnershipType,
  computeWabaReviewStatus,
  computeWabaVerificationStatus,
} from './health.ts';

export function handleListPhoneNumbers(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const wabaId = pathParams.wabaId ?? '';
  const waba = ctx.store.getObject(wabaId);
  if (!waba || waba.type !== TYPE_WABA) throw unknownObject(wabaId);
  let phones = ctx.store.listConnected(wabaId, 'phone_numbers');
  const filteringRaw = ctx.req.query.get('filtering');
  if (filteringRaw) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(filteringRaw);
    } catch {
      throw waExactError('(#100) param filtering must be an array.');
    }
    if (!Array.isArray(parsed)) {
      throw waExactError('(#100) param filtering must be an array.');
    }
    for (const rawFilter of parsed) {
      const f = rawFilter && typeof rawFilter === 'object' && !Array.isArray(rawFilter)
        ? (rawFilter as { field?: unknown; operator?: unknown; value?: unknown })
        : {};
      const field = typeof f.field === 'string' ? f.field : '';
      const op = typeof f.operator === 'string' ? f.operator.toUpperCase() : '';
      if (field !== 'account_mode' || op !== 'EQUAL') {
        throw waExactError(`(#100) Filtering field '${field}' with operation '${op.toLowerCase()}' is not supported`);
      }
      if (typeof f.value === 'string' && f.value) {
        phones = phones.filter((p) => p.fields.account_mode === f.value);
      }
    }
  }
  const sortRaw = (ctx.req.query.get('sort') ?? '').trim();
  if (sortRaw) {
    const normalized = sortRaw.endsWith('_ascending') || sortRaw.endsWith('_descending')
      ? sortRaw
      : `${sortRaw}_ascending`;
    if (normalized === 'last_onboarded_time_ascending') {
      phones = [...phones].sort((a, b) => a.created - b.created);
    } else if (normalized === 'last_onboarded_time_descending') {
      phones = [...phones].sort((a, b) => b.created - a.created);
    } else {
      throw waExactError(`(#100) Cannot sort by ${normalized}`);
    }
  } else {
    phones = [...phones].sort((a, b) => b.created - a.created);
  }
  const selections = parseFields(ctx.req.query.get('fields') ?? undefined);
  const serialized = phones.map((p) => {
    const requested = selections.length === 0 ? PHONE_DEFAULT_FIELDS : selections.map((s) => s.name);
    const out: Record<string, unknown> = { id: p.id };
    for (const name of requested) {
      if (name === 'health_status') out.health_status = computeHealthStatus(ctx, p, 'PHONE_NUMBER');
      else if (name === 'throughput') out.throughput = computePhoneThroughput(p);
      else if (name === 'webhook_configuration') out.webhook_configuration = computePhoneWebhookConfig(ctx, p);
      else if (Object.hasOwn(p.fields, name)) out[name] = p.fields[name];
    }
    return out;
  });
  const paging = parsePagingParams(ctx.req.query, ctx.req.params);
  const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
  return { status: 200, body: paginate(serialized, paging, baseUrl, ctx.req.query) };
}

export async function handleRegisterPhone(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const phone = requirePhone(ctx, pathParams.phoneId ?? '');
  if (ctx.req.params.messaging_product === undefined || ctx.req.params.messaging_product === null || ctx.req.params.messaging_product === '') {
    throw missingParameter('messaging_product');
  }
  if (ctx.req.params.messaging_product !== 'whatsapp') throw waParamError("messaging_product must be 'whatsapp'.");
  const rawPin = ctx.req.params.pin;
  if (rawPin === undefined || rawPin === null || String(rawPin).trim() === '') {
    throw missingParameter('pin');
  }
  const pin = String(rawPin).trim();
  if (pin.length !== 6) throw waExactError('(#100) Param pin must be 6 characters long.');
  if (!PIN_RE.test(pin)) throw waParamError('pin must be a 6-digit numeric string.');
  const now = ctx.clock.nowMs();
  const attempts = (Array.isArray(phone.fields.register_attempts) ? (phone.fields.register_attempts as number[]) : []).filter((t) => now - t < SEVENTY_TWO_HOURS_MS);
  if (attempts.length >= 10) throw waGraphError(133016);
  if (phone.fields.is_pin_enabled && phone.fields.pin && phone.fields.pin !== pin) {
    throw waParamError('Two-step verification PIN does not match.');
  }
  updatePhoneFields(ctx, phone, { status: 'CONNECTED', pin, is_pin_enabled: true, register_attempts: [...attempts, now] });
  const waba = findWabaForPhone(ctx, phone.id);
  if (waba) await dispatchAccountWebhook(ctx, waba.id, 'account_update', { event: 'ACCOUNT_RECONNECTED', phone_number: phone.fields.display_phone_number });
  return { status: 200, body: { success: true } };
}

export function handleDeregisterPhone(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const phone = requirePhone(ctx, pathParams.phoneId ?? '');
  const now = ctx.clock.nowMs();
  const attempts = (Array.isArray(phone.fields.deregister_attempts) ? (phone.fields.deregister_attempts as number[]) : []).filter((t) => now - t < SEVENTY_TWO_HOURS_MS);
  if (attempts.length >= 10) throw waGraphError(133016);
  updatePhoneFields(ctx, phone, { status: 'DISCONNECTED', deregister_attempts: [...attempts, now] });
  return { status: 200, body: { success: true } };
}

export function handleRequestCode(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const phone = requirePhone(ctx, pathParams.phoneId ?? '');
  const rawMethod = ctx.req.params.code_method;
  if (rawMethod === undefined || rawMethod === null || String(rawMethod).trim() === '') {
    throw missingParameter('code_method');
  }
  const method = String(rawMethod).trim();
  if (!CODE_METHODS.includes(method.toUpperCase() as (typeof CODE_METHODS)[number])) {
    throw invalidEnum('code_method', method, CODE_METHODS);
  }
  const language = String(ctx.req.params.language ?? '').trim();
  if (!language) throw missingParameter('language');
  if (phone.fields.code_verification_status === 'VERIFIED') throw waGraphError(136024);
  updatePhoneFields(ctx, phone, { verification_code: '123456' });
  return { status: 200, body: { success: true } };
}

export function handleVerifyCode(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const phone = requirePhone(ctx, pathParams.phoneId ?? '');
  const rawCode = ctx.req.params.code;
  if (rawCode === undefined || rawCode === null || String(rawCode).trim() === '') {
    throw missingParameter('code');
  }
  const code = String(rawCode).trim();
  const expected = String(phone.fields.verification_code ?? '123456');
  if (code !== expected) throw waParamError('Verification code is invalid.');
  updatePhoneFields(ctx, phone, { code_verification_status: 'VERIFIED' });
  return { status: 200, body: { success: true } };
}

export function handleBusinessProfile(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const phone = requirePhone(ctx, pathParams.phoneId ?? '');
  const current = (phone.fields.profile && typeof phone.fields.profile === 'object'
    ? (phone.fields.profile as Record<string, unknown>)
    : { vertical: 'RETAIL' });
  if (ctx.req.method === 'GET') {
    const selections = parseFields(ctx.req.query.get('fields') ?? undefined);
    const out: Record<string, unknown> = { messaging_product: 'whatsapp' };
    // Real API returns only messaging_product when ?fields= is omitted.
    for (const sel of selections) {
      if (sel.name === 'messaging_product') continue;
      const val = current[sel.name];
      if (val === undefined || val === null || val === '') continue;
      if (Array.isArray(val) && val.length === 0) continue;
      out[sel.name] = val;
    }
    return { status: 200, body: { data: [out] } };
  }
  if (ctx.req.params.messaging_product === undefined || ctx.req.params.messaging_product === null || ctx.req.params.messaging_product === '') {
    throw missingParameter('messaging_product');
  }
  if (ctx.req.params.messaging_product !== 'whatsapp') throw waParamError("messaging_product must be 'whatsapp'.");
  if (ctx.req.params.vertical !== undefined && ctx.req.params.vertical !== null && ctx.req.params.vertical !== '') {
    const vertical = String(ctx.req.params.vertical);
    if (!PROFILE_VERTICALS.includes(vertical as (typeof PROFILE_VERTICALS)[number])) {
      throw invalidEnum('vertical', vertical, PROFILE_VERTICALS);
    }
  }
  if (typeof ctx.req.params.address === 'string' && ctx.req.params.address.length > 256) {
    throw waParamError('address exceeds 256 characters.');
  }
  const next = { ...current };
  for (const k of ['about', 'address', 'description', 'email', 'profile_picture_handle', 'vertical', 'websites']) {
    if (ctx.req.params[k] !== undefined) next[k] = ctx.req.params[k];
  }
  updatePhoneFields(ctx, phone, { profile: next });
  return { status: 200, body: { success: true } };
}

export function handlePhoneSettings(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const phone = requirePhone(ctx, pathParams.phoneId ?? '');
  const current = (phone.fields.phone_settings && typeof phone.fields.phone_settings === 'object'
    ? (phone.fields.phone_settings as Record<string, unknown>)
    : { calling: { status: 'DISABLED', call_icon_visibility: 'DEFAULT', sip: { status: 'DISABLED' } }, storage_configuration: { status: 'DEFAULT' } });
  if (ctx.req.method === 'GET') {
    return { status: 200, body: current };
  }
  const next = { ...current };
  for (const k of ['calling', 'user_identity_change', 'payload_encryption', 'storage_configuration']) {
    if (ctx.req.params[k] !== undefined) next[k] = ctx.req.params[k];
  }
  updatePhoneFields(ctx, phone, { phone_settings: next });
  return { status: 200, body: { success: true } };
}

export function handleCommerceSettings(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const phone = requirePhone(ctx, pathParams.phoneId ?? '');
  const stored = phone.fields.commerce_settings && typeof phone.fields.commerce_settings === 'object'
    ? (phone.fields.commerce_settings as Record<string, unknown>)
    : null;
  if (ctx.req.method === 'GET') {
    return { status: 200, body: { data: stored ? [stored] : [] } };
  }
  const isJson = (ctx.req.headers['content-type'] ?? '').toLowerCase().includes('application/json');
  const parseStrictBool = (key: string, val: unknown): boolean => {
    if (typeof val === 'boolean') return val;
    if (!isJson && (val === 'true' || val === 'false')) return val === 'true';
    throw waExactError(`(#100) Param ${key} must be a boolean`);
  };
  const base = stored ?? { id: phone.id, is_cart_enabled: false, is_catalog_visible: false };
  const next = {
    ...base,
    ...(ctx.req.params.is_cart_enabled !== undefined ? { is_cart_enabled: parseStrictBool('is_cart_enabled', ctx.req.params.is_cart_enabled) } : {}),
    ...(ctx.req.params.is_catalog_visible !== undefined ? { is_catalog_visible: parseStrictBool('is_catalog_visible', ctx.req.params.is_catalog_visible) } : {}),
  };
  updatePhoneFields(ctx, phone, { commerce_settings: next });
  return { status: 200, body: { success: true } };
}

export function handleConversationalAutomation(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const phone = requirePhone(ctx, pathParams.phoneId ?? '');
  const commands = Array.isArray(ctx.req.params.commands) ? (ctx.req.params.commands as Array<Record<string, unknown>>) : [];
  const names = new Set<string>();
  for (const cmd of commands) {
    const name = String(cmd.command_name ?? '');
    if (!name || names.has(name)) throw waParamError('command_name must be non-empty and unique.');
    names.add(name);
  }
  updatePhoneFields(ctx, phone, {
    conversational_automation: {
      enable_welcome_message: Boolean(ctx.req.params.enable_welcome_message),
      prompts: Array.isArray(ctx.req.params.prompts) ? ctx.req.params.prompts : [],
      commands,
    },
  });
  return { status: 200, body: { success: true } };
}

export function handleBlockUsers(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const phone = requirePhone(ctx, pathParams.phoneId ?? '');
  const blocked = getBlockedUsers(phone);
  if (ctx.req.method === 'GET') {
    const data = blocked.map((u) => ({
      messaging_product: 'whatsapp',
      ...(u.wa_id ? { wa_id: u.wa_id } : {}),
      ...(u.user_id ? { user_id: u.user_id } : {}),
    }));
    const paging = parsePagingParams(ctx.req.query, ctx.req.params);
    return { status: 200, body: paginate(data, paging) };
  }
  const entries = validateBlockUsersSchema(ctx.req.params);
  const ownDigits = normalizeDigits(String(phone.fields.display_phone_number ?? ''));
  const addedOrRemoved: Array<Record<string, unknown>> = [];
  const failed: Array<Record<string, unknown>> = [];
  let nextList = [...blocked];

  for (const entry of entries) {
    const userPhone = typeof entry.user === 'string' ? entry.user.trim() : '';
    const userId = typeof entry.user_id === 'string' ? entry.user_id.trim() : '';
    if (!userPhone && !userId) throw waExactError('Each entry must specify "user" or "user_id".');
    if (userPhone && isBsuid(userPhone)) throw waParamError('BSUID must be passed in user_id, not user.');
    const input = userPhone || userId;
    if (userPhone && normalizeDigits(userPhone) === ownDigits) {
      failed.push({ input, errors: [{ message: 'Self block', code: 131021, error_data: { details: 'Cannot block your own phone number.' } }] });
      continue;
    }
    const contact = ensureContact(ctx, input);
    if (ctx.req.method === 'POST') {
      const chat = getChat(ctx, phone.id, contact.id);
      if (chat.last_inbound_at === null || ctx.clock.nowMs() - chat.last_inbound_at > CUSTOMER_SERVICE_WINDOW_MS) {
        failed.push({ input, errors: [{ message: 'Re-engagement required', code: 131047, error_data: { details: 'User has not messaged in the last 24 hours' } }] });
        continue;
      }
      if (nextList.length >= 64000) {
        failed.push({ input, errors: [{ message: 'Blocklist limit reached', code: 139101, error_data: { details: 'Blocklist has reached 64,000 users' } }] });
        continue;
      }
      nextList = nextList.filter((u) => (userPhone ? u.wa_id !== contact.wa_id : u.user_id !== userId));
      nextList.push(userPhone ? { wa_id: contact.wa_id, blocked_at: ctx.clock.nowMs() } : { user_id: userId, blocked_at: ctx.clock.nowMs() });
      addedOrRemoved.push(userPhone ? { input, wa_id: contact.wa_id } : { input, user_id: userId });
    } else {
      nextList = nextList.filter((u) => (userPhone ? u.wa_id !== contact.wa_id : u.user_id !== userId));
      addedOrRemoved.push(userPhone ? { input, wa_id: contact.wa_id } : { input, user_id: userId });
    }
  }
  setBlockedUsers(ctx, phone, nextList);
  const key = ctx.req.method === 'POST' ? 'added_users' : 'removed_users';
  const body: Record<string, unknown> = { messaging_product: 'whatsapp', block_users: { [key]: addedOrRemoved, ...(failed.length > 0 ? { failed_users: failed } : {}) } };
  if (failed.length > 0) {
    body.error = { message: '(#139100) Failed to block/unblock users', type: 'OAuthException', code: 139100, error_data: { details: 'Failed to update some users' }, fbtrace_id: ctx.traceId };
  }
  return { status: 200, body };
}

export function handleQrCodes(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const phone = requirePhone(ctx, pathParams.phoneId ?? '');
  const codeParam = pathParams.code;
  if (codeParam !== undefined && codeParam.length !== 14) {
    throw waExactError('(#100) Param code must be 14 characters long.');
  }
  if (ctx.req.method === 'DELETE' && codeParam) {
    if (!deleteQrCode(ctx, phone.id, codeParam)) throw unknownObject(codeParam);
    return { status: 200, body: { success: true } };
  }
  if (ctx.req.method === 'GET') {
    const all = listQrCodes(ctx, phone.id);
    const filtered = codeParam ? all.filter((q) => q.code === codeParam) : all;
    return { status: 200, body: { data: filtered.map((q) => ({ code: q.code, prefilled_message: q.prefilled_message, deep_link_url: q.deep_link_url, ...(q.qr_image_url ? { qr_image_url: q.qr_image_url } : {}) })) } };
  }
  const existingCode = typeof ctx.req.params.code === 'string' ? ctx.req.params.code.trim() : '';
  const rawPrefilled = ctx.req.params.prefilled_message;
  if (rawPrefilled === undefined || rawPrefilled === null || String(rawPrefilled) === '') {
    throw missingParameter('prefilled_message');
  }
  const prefilled = String(rawPrefilled);
  if (prefilled.length > 140) throw waParamError('prefilled_message exceeds 140 characters.');
  if (ctx.req.params.generate_qr_image !== undefined && ctx.req.params.generate_qr_image !== null && ctx.req.params.generate_qr_image !== '') {
    const rawFmt = String(ctx.req.params.generate_qr_image);
    if (!QR_IMAGE_FORMATS.includes(rawFmt as (typeof QR_IMAGE_FORMATS)[number])) {
      throw invalidEnum('generate_qr_image', rawFmt, QR_IMAGE_FORMATS);
    }
  }
  if (existingCode) {
    if (existingCode.length !== 14) throw waExactError('(#100) Param code must be 14 characters long.');
    const found = listQrCodes(ctx, phone.id).find((q) => q.code === existingCode);
    if (!found) throw unknownObject(existingCode);
    const updated = saveQrCode(ctx, { ...found, prefilled_message: prefilled });
    return { status: 200, body: { code: updated.code, prefilled_message: updated.prefilled_message, deep_link_url: updated.deep_link_url } };
  }
  if (listQrCodes(ctx, phone.id).length >= 2000) throw waParamError('Maximum of 2,000 QR codes per phone number reached.');
  const code = ctx.ids.nextOpaque('QR').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14);
  const fmt = ctx.req.params.generate_qr_image === 'PNG' ? 'PNG' : ctx.req.params.generate_qr_image === 'SVG' ? 'SVG' : undefined;
  const qr = saveQrCode(ctx, {
    code,
    phone_id: phone.id,
    prefilled_message: prefilled,
    deep_link_url: `https://wa.me/message/${code}`,
    ...(fmt ? { format: fmt, qr_image_url: `${ctx.config.publicUrl}/qr/${code}.${fmt.toLowerCase()}` } : {}),
  });
  return { status: 200, body: { code: qr.code, prefilled_message: qr.prefilled_message, deep_link_url: qr.deep_link_url, ...(qr.qr_image_url ? { qr_image_url: qr.qr_image_url } : {}) } };
}

export function handleWabaFlows(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const wabaId = pathParams.wabaId ?? '';
  const waba = ctx.store.getObject(wabaId);
  if (!waba || waba.type !== TYPE_WABA) throw unknownObject(wabaId);
  if (ctx.req.method === 'GET') {
    const data = listFlows(ctx, wabaId).map((f) => ({ id: f.id, name: f.name, status: f.status, categories: f.categories, validation_errors: f.validation_errors }));
    return { status: 200, body: { data } };
  }
  const name = typeof ctx.req.params.name === 'string' ? ctx.req.params.name.trim() : '';
  if (!name) throw missingParameter('name');
  let rawCats: unknown = ctx.req.params.categories;
  if (typeof rawCats === 'string' && rawCats.trim().startsWith('[')) {
    try { rawCats = JSON.parse(rawCats); } catch { /* validated below */ }
  }
  if (!Array.isArray(rawCats) || rawCats.length === 0) throw missingParameter('categories');
  const categories = rawCats.map((entry, idx) => {
    const cat = String(entry);
    if (!FLOW_CATEGORIES.includes(cat as (typeof FLOW_CATEGORIES)[number])) {
      throw invalidEnum(`categories[${idx}]`, cat, FLOW_CATEGORIES);
    }
    return cat;
  });
  const flowJson = typeof ctx.req.params.flow_json === 'string' ? ctx.req.params.flow_json : undefined;
  const errors: Array<Record<string, unknown>> = [];
  if (flowJson) {
    try { JSON.parse(flowJson); } catch { errors.push({ error: 'INVALID_JSON', error_type: 'FLOW_JSON_ERROR', message: 'flow_json is not valid JSON.' }); }
  }
  const shouldPublish = ctx.req.params.publish === true && flowJson && errors.length === 0;
  const flow: WaFlowRecord = saveFlow(ctx, {
    id: ctx.ids.nextId(),
    waba_id: wabaId,
    name,
    categories,
    status: shouldPublish ? 'PUBLISHED' : 'DRAFT',
    validation_errors: errors,
    ...(flowJson ? { flow_json: flowJson } : {}),
    ...(typeof ctx.req.params.endpoint_uri === 'string' ? { endpoint_uri: ctx.req.params.endpoint_uri } : {}),
  });
  return { status: 200, body: { id: flow.id, success: true, validation_errors: flow.validation_errors } };
}

export function handleFlowAction(ctx: RequestContext, pathParams: Record<string, string>, action: 'assets' | 'publish' | 'deprecate'): OutgoingResponse {
  const flow = getFlow(ctx, pathParams.flowId ?? '');
  if (!flow) throw unknownObject(pathParams.flowId ?? '');
  if (action === 'assets') {
    if (ctx.req.method === 'GET') {
      return { status: 200, body: { data: flow.flow_json ? [{ name: 'flow.json', asset_type: 'FLOW_JSON', download_url: `${ctx.config.httpPublicUrl}/${flow.id}/assets` }] : [] } };
    }
    const file = ctx.req.files[0];
    const jsonText = file ? file.data.toString('utf8') : (typeof ctx.req.params.file === 'string' ? ctx.req.params.file : '');
    const errors: Array<Record<string, unknown>> = [];
    try { JSON.parse(jsonText); } catch { errors.push({ error: 'INVALID_JSON', error_type: 'FLOW_JSON_ERROR', message: 'Invalid flow JSON file.' }); }
    saveFlow(ctx, { ...flow, flow_json: jsonText, validation_errors: errors });
    return { status: 200, body: { success: true, validation_errors: errors } };
  }
  if (action === 'publish') {
    if (flow.validation_errors.length > 0) throw waParamError('Cannot publish flow with validation errors.');
    saveFlow(ctx, { ...flow, status: 'PUBLISHED' });
    return { status: 200, body: { success: true } };
  }
  saveFlow(ctx, { ...flow, status: 'DEPRECATED' });
  return { status: 200, body: { success: true } };
}
