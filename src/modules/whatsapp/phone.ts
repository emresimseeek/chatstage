// Phone number management, profile, settings, block list, QR codes, health status and Flows.
// docs: business-messaging/whatsapp/business-phone-numbers/phone-numbers.md
// docs: business-messaging/whatsapp/business-phone-numbers/registration.md
// docs: business-messaging/whatsapp/business-phone-numbers/two-step-verification.md
// docs: business-messaging/whatsapp/business-profiles.md
// docs: business-messaging/whatsapp/block-users.md
// docs: business-messaging/whatsapp/qr-codes.md
// docs: business-messaging/whatsapp/support/health-status.md
// docs: business-messaging/whatsapp/flows/guides/flowsapi.md
import { missingParameter, unknownObject } from '../../core/errors.ts';
import { parseFields } from '../../core/fields.ts';
import { paginate, parsePagingParams } from '../../core/paging.ts';
import type { GraphObject, OutgoingResponse, RequestContext, SimContext } from '../../core/types.ts';
import { waGraphError, waParamError } from './errors.ts';
import {
  CUSTOMER_SERVICE_WINDOW_MS,
  deleteQrCode,
  ensureContact,
  findBusinessForWaba,
  findWabaForPhone,
  getBlockedUsers,
  getChat,
  getFlow,
  getSettings,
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

export function computeHealthStatus(
  ctx: SimContext,
  node: GraphObject,
  kind: 'PHONE_NUMBER' | 'WABA' | 'MESSAGE_TEMPLATE',
): Record<string, unknown> {
  const settings = getSettings(ctx);
  const waba = kind === 'WABA' ? node : (kind === 'PHONE_NUMBER' ? findWabaForPhone(ctx, node.id) : ctx.store.getObject(String(node.fields.waba_id ?? '')));
  const biz = waba ? findBusinessForWaba(ctx, waba.id) : null;
  const app = ctx.store.listApps()[0];
  const entities: Array<Record<string, unknown>> = [];
  let overall: 'AVAILABLE' | 'LIMITED' | 'BLOCKED' = 'AVAILABLE';
  const bump = (s: 'AVAILABLE' | 'LIMITED' | 'BLOCKED') => {
    if (s === 'BLOCKED') overall = 'BLOCKED';
    else if (s === 'LIMITED' && overall === 'AVAILABLE') overall = 'LIMITED';
  };

  if (kind === 'PHONE_NUMBER') {
    const errors: Array<Record<string, unknown>> = [];
    const additionalInfo: string[] = [];
    let status: 'AVAILABLE' | 'LIMITED' | 'BLOCKED' = 'AVAILABLE';
    if (settings.business_health_state === 'locked' || node.fields.status === 'BANNED' || node.fields.status === 'RESTRICTED') {
      status = 'BLOCKED';
      errors.push({ error_code: 131031, error_description: 'Business Account locked', possible_solution: 'Resolve the policy violation.' });
    } else if (settings.business_health_state === 'unregistered' || node.fields.status === 'DISCONNECTED') {
      status = 'BLOCKED';
      errors.push({ error_code: 133010, error_description: 'Account not registered', possible_solution: 'Call POST /{phone_id}/register.' });
    } else if (node.fields.name_status && node.fields.name_status !== 'APPROVED') {
      status = 'LIMITED';
      additionalInfo.push('Your display name has not been approved yet. Your message limit will increase after approval.');
    }
    bump(status);
    entities.push({
      entity_type: 'PHONE_NUMBER',
      id: node.id,
      can_send_message: status,
      can_receive_call_sip: 'AVAILABLE',
      ...(errors.length > 0 ? { errors } : {}),
      ...(additionalInfo.length > 0 ? { additional_info: additionalInfo } : {}),
    });
  } else if (kind === 'MESSAGE_TEMPLATE') {
    const blocked = node.fields.status !== 'APPROVED';
    const status = blocked ? 'BLOCKED' : 'AVAILABLE';
    bump(status);
    entities.push({
      entity_type: 'MESSAGE_TEMPLATE',
      id: node.id,
      can_send_message: status,
      ...(blocked ? { errors: [{ error_code: 141002, error_description: 'Message templates can only be sent out if they are approved.', possible_solution: 'Edit or appeal the message template review decision.' }] } : {}),
    });
  }

  const wabaBlocked = settings.business_health_state === 'payment_missing';
  bump(wabaBlocked ? 'BLOCKED' : 'AVAILABLE');
  entities.push({
    entity_type: 'WABA',
    id: waba?.id ?? '',
    can_send_message: wabaBlocked ? 'BLOCKED' : 'AVAILABLE',
    ...(wabaBlocked ? { errors: [{ error_code: 141006, error_description: 'There is an error with the payment method.', possible_solution: 'Add a valid payment method.' }] } : {}),
  });
  entities.push({ entity_type: 'BUSINESS', id: biz?.id ?? '', can_send_message: 'AVAILABLE' });
  entities.push({ entity_type: 'APP', id: app?.id ?? '', can_send_message: 'AVAILABLE', can_receive_call_sip: 'AVAILABLE' });
  return { can_send_message: overall, entities };
}

export function handleListPhoneNumbers(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const wabaId = pathParams.wabaId ?? '';
  const waba = ctx.store.getObject(wabaId);
  if (!waba || waba.type !== TYPE_WABA) throw unknownObject(wabaId);
  let phones = ctx.store.listConnected(wabaId, 'phone_numbers');
  const filteringRaw = ctx.req.query.get('filtering');
  if (filteringRaw) {
    try {
      const filters = JSON.parse(filteringRaw) as Array<{ field?: string; operator?: string; value?: string }>;
      for (const f of filters) {
        if (f.field === 'account_mode' && f.operator === 'EQUAL' && f.value) {
          phones = phones.filter((p) => p.fields.account_mode === f.value);
        }
      }
    } catch {
      throw waParamError('Invalid filtering JSON.');
    }
  }
  const sortRaw = ctx.req.query.get('sort') ?? '';
  if (sortRaw.includes('last_onboarded_time_ascending')) {
    phones = [...phones].sort((a, b) => a.created - b.created);
  } else {
    phones = [...phones].sort((a, b) => b.created - a.created);
  }
  const selections = parseFields(ctx.req.query.get('fields') ?? undefined);
  const serialized = phones.map((p) => {
    if (selections.length === 0) {
      return {
        id: p.id,
        verified_name: p.fields.verified_name,
        display_phone_number: p.fields.display_phone_number,
        quality_rating: p.fields.quality_rating,
      };
    }
    const out: Record<string, unknown> = { id: p.id };
    for (const sel of selections) {
      if (sel.name === 'health_status') out.health_status = computeHealthStatus(ctx, p, 'PHONE_NUMBER');
      else if (Object.hasOwn(p.fields, sel.name)) out[sel.name] = p.fields[sel.name];
    }
    return out;
  });
  const paging = parsePagingParams(ctx.req.query, ctx.req.params);
  const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
  return { status: 200, body: paginate(serialized, paging, baseUrl, ctx.req.query) };
}

export async function handleRegisterPhone(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const phone = requirePhone(ctx, pathParams.phoneId ?? '');
  if (ctx.req.params.messaging_product !== 'whatsapp') throw waParamError("messaging_product must be 'whatsapp'.");
  const pin = typeof ctx.req.params.pin === 'string' ? ctx.req.params.pin.trim() : '';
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
  if (phone.fields.code_verification_status === 'VERIFIED') throw waGraphError(136024);
  const method = String(ctx.req.params.code_method ?? '').toUpperCase();
  const language = String(ctx.req.params.language ?? '');
  if (method !== 'SMS' && method !== 'VOICE') throw waParamError("code_method must be 'SMS' or 'VOICE'.");
  if (!language) throw missingParameter('language');
  updatePhoneFields(ctx, phone, { verification_code: '123456' });
  return { status: 200, body: { success: true } };
}

export function handleVerifyCode(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const phone = requirePhone(ctx, pathParams.phoneId ?? '');
  const code = String(ctx.req.params.code ?? '').trim();
  const expected = String(phone.fields.verification_code ?? '123456');
  if (!code || code !== expected) throw waParamError('Verification code is invalid.');
  updatePhoneFields(ctx, phone, { code_verification_status: 'VERIFIED' });
  return { status: 200, body: { success: true } };
}

export function handleBusinessProfile(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const phone = requirePhone(ctx, pathParams.phoneId ?? '');
  const current = (phone.fields.profile && typeof phone.fields.profile === 'object'
    ? (phone.fields.profile as Record<string, unknown>)
    : { about: '', address: '', description: '', email: '', websites: [], vertical: 'RETAIL' });
  if (ctx.req.method === 'GET') {
    return { status: 200, body: { data: [{ ...current, messaging_product: 'whatsapp' }] } };
  }
  if (ctx.req.params.messaging_product !== 'whatsapp') throw waParamError("messaging_product must be 'whatsapp'.");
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
  const current = (phone.fields.commerce_settings && typeof phone.fields.commerce_settings === 'object'
    ? (phone.fields.commerce_settings as Record<string, unknown>)
    : { id: phone.id, is_cart_enabled: false, is_catalog_visible: false });
  if (ctx.req.method === 'GET') {
    return { status: 200, body: { data: [current] } };
  }
  const next = {
    ...current,
    ...(ctx.req.params.is_cart_enabled !== undefined ? { is_cart_enabled: String(ctx.req.params.is_cart_enabled) === 'true' } : {}),
    ...(ctx.req.params.is_catalog_visible !== undefined ? { is_catalog_visible: String(ctx.req.params.is_catalog_visible) === 'true' } : {}),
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
  if (ctx.req.params.messaging_product !== 'whatsapp') throw waParamError("messaging_product must be 'whatsapp'.");
  const entries = Array.isArray(ctx.req.params.block_users) ? (ctx.req.params.block_users as Array<Record<string, unknown>>) : [];
  if (entries.length === 0 || entries.length > 1000) throw waParamError('block_users must have 1 to 1000 entries.');
  const ownDigits = normalizeDigits(String(phone.fields.display_phone_number ?? ''));
  const addedOrRemoved: Array<Record<string, unknown>> = [];
  const failed: Array<Record<string, unknown>> = [];
  let nextList = [...blocked];

  for (const entry of entries) {
    const userPhone = typeof entry.user === 'string' ? entry.user.trim() : '';
    const userId = typeof entry.user_id === 'string' ? entry.user_id.trim() : '';
    if (!userPhone && !userId) throw waParamError('Each block_users entry requires user or user_id.');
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
  const prefilled = typeof ctx.req.params.prefilled_message === 'string' ? ctx.req.params.prefilled_message : '';
  if (prefilled.length > 140) throw waParamError('prefilled_message exceeds 140 characters.');
  if (existingCode) {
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
  const categories = Array.isArray(ctx.req.params.categories) ? (ctx.req.params.categories as string[]) : [];
  if (!name) throw missingParameter('name');
  if (categories.length === 0) throw missingParameter('categories');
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
