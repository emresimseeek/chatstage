// GET/POST /{phone-number-id}/settings (calling settings, SIP storage, restrictions, webhook).
// docs: business-messaging/whatsapp/calling/call-settings.md
// docs: business-messaging/whatsapp/calling/reference.md#configure-or-update-calling-settings
import { unknownObject } from '../../core/errors.ts';
import type { GraphObject, OutgoingResponse, RequestContext, SimContext } from '../../core/types.ts';
import { phoneOverrideUrl } from '../../core/webhook-override.ts';
import { callSchemaEnumError, validateSettingsRequestBody } from './schema.ts';
import {
  parseAdditionalCodecs,
  parseCallHours,
  parseSipSettings,
  parseVoicemailSettings,
} from './settings-validate.ts';
import {
  findWabaIdForPhone,
  getCallingSettings,
  getPhoneObject,
  readPhoneSettingsEnvelope,
  savePhoneSettingsEnvelope,
} from './store.ts';
import {
  UNSUPPORTED_BIC_COUNTRIES,
  callingError,
  type CallingRestriction,
  type CallingSettings,
} from './types.ts';
import { sendSettingsUpdateWebhook } from './webhooks.ts';

function getNumericMessagingLimit(phone: GraphObject): number {
  const tier = typeof phone.fields.messaging_limit_tier === 'string' ? phone.fields.messaging_limit_tier : '';
  if (tier === 'TIER_UNLIMITED') return Number.MAX_SAFE_INTEGER;
  const m = /TIER_(\d+)(K)?/i.exec(tier);
  if (!m?.[1]) return 0;
  const n = Number.parseInt(m[1], 10);
  return m[2] ? n * 1000 : n;
}

function hasCallsWebhookApp(ctx: SimContext, phoneId: string): boolean {
  const wabaId = findWabaIdForPhone(ctx, phoneId);
  for (const app of ctx.store.listApps()) {
    const objSub = ctx.store.getSubscribedApps(wabaId).find((entry) => entry.appId === app.id);
    if (objSub?.overrideCallbackUri || (objSub && phoneOverrideUrl(ctx.store, phoneId))) return true;
    const appSub = ctx.store.getSubscriptions(app.id, 'whatsapp_business_account')[0];
    if (!appSub || !appSub.active) continue;
    if (appSub.fields.length === 0 || appSub.fields.includes('calls')) return true;
  }
  return false;
}

export function getActiveRestrictions(ctx: SimContext, settings: CallingSettings): CallingRestriction[] {
  const nowSec = ctx.clock.nowSeconds();
  return (settings.restrictions?.restrictions_list ?? []).filter((r) => r.expiration === undefined || r.expiration > nowSec);
}

export function isWithinCallHours(settings: CallingSettings, nowMs: number): boolean {
  const hours = settings.call_hours;
  if (hours.status !== 'ENABLED' || !hours.timezone_id) return true;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: hours.timezone_id,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(nowMs));
  const map = new Map(parts.map((p) => [p.type, p.value]));
  const dateStr = `${map.get('year') ?? ''}-${map.get('month') ?? ''}-${map.get('day') ?? ''}`;
  const weekday = (map.get('weekday') ?? '').toUpperCase();
  const hhmm = `${map.get('hour') ?? '00'}${map.get('minute') ?? '00'}`;
  const holidayMatches = (hours.holiday_schedule ?? []).filter((h) => h.date === dateStr);
  if (holidayMatches.length > 0) {
    return holidayMatches.some((h) => hhmm >= h.start_time && hhmm < h.end_time);
  }
  const weeklyMatches = (hours.weekly_operating_hours ?? []).filter((w) => w.day_of_week === weekday);
  if (weeklyMatches.length === 0) return false;
  return weeklyMatches.some((w) => hhmm >= w.open_time && hhmm < w.close_time);
}

function sanitizeCallingForResponse(
  ctx: SimContext,
  settings: CallingSettings,
  rawStored: Record<string, unknown> | null,
  includeSipCredentials: boolean,
): Record<string, unknown> {
  const activeRestrictions = getActiveRestrictions(ctx, settings);
  const out: Record<string, unknown> = {
    status: settings.status,
    call_icon_visibility: settings.call_icon_visibility,
    callback_permission_status: settings.callback_permission_status,
    call_permission_mode: settings.call_permission_mode,
  };
  if (rawStored?.call_icons && settings.call_icons) out.call_icons = settings.call_icons;
  if (rawStored?.call_hours) out.call_hours = settings.call_hours;
  if (rawStored?.sip) {
    const sipServers = settings.sip.servers.map((srv) => {
      const s: Record<string, unknown> = { hostname: srv.hostname };
      if (srv.app_id) s.app_id = srv.app_id;
      if (srv.port !== undefined) s.port = srv.port;
      if (srv.request_uri_user_params) s.request_uri_user_params = srv.request_uri_user_params;
      if (includeSipCredentials && srv.sip_user_password) s.sip_user_password = srv.sip_user_password;
      return s;
    });
    const sipOut: Record<string, unknown> = { status: settings.sip.status, servers: sipServers };
    if (settings.sip.webhook_delivery !== undefined) sipOut.webhook_delivery = settings.sip.webhook_delivery;
    out.sip = sipOut;
  }
  if (rawStored?.audio) out.audio = settings.audio;
  if (rawStored?.voicemail) out.voicemail = settings.voicemail;
  if (rawStored?.srtp_key_exchange_protocol && settings.srtp_key_exchange_protocol) {
    out.srtp_key_exchange_protocol = settings.srtp_key_exchange_protocol;
  }
  if (activeRestrictions.length > 0) out.restrictions = { restrictions_list: activeRestrictions };
  return out;
}

export function handleGetSettings(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const phoneId = pathParams.phoneId ?? '';
  const phone = getPhoneObject(ctx, phoneId);
  if (!phone) throw unknownObject(phoneId);
  const envelope = readPhoneSettingsEnvelope(phone);
  const rawCalling = envelope.calling && typeof envelope.calling === 'object' && !Array.isArray(envelope.calling)
    ? (envelope.calling as Record<string, unknown>)
    : null;
  const calling = getCallingSettings(phone);
  const includeCreds = ctx.req.query.get('include_sip_credentials') === 'true'
    || ctx.req.params.include_sip_credentials === true
    || ctx.req.params.include_sip_credentials === 'true';
  const storageConfig = envelope.storage_configuration ?? { status: 'DEFAULT' };
  return {
    status: 200,
    body: {
      ...envelope,
      storage_configuration: storageConfig,
      calling: sanitizeCallingForResponse(ctx, calling, rawCalling, includeCreds),
    },
  };
}

const ENABLED_DISABLED_ENUM: readonly (string | null)[] = ['ENABLED', 'DISABLED', null];
const ICON_VISIBILITY_ENUM: readonly (string | null)[] = ['DEFAULT', 'DISABLE_ALL', null];
const SRTP_PROTOCOL_ENUM: readonly (string | null)[] = ['DTLS', 'SDES', null];
const PERMISSION_MODE_ENUM: readonly (string | null)[] = [
  'ALLOW_APPROVED_PERMISSION_ONLY',
  'ALLOW_UNLESS_PERMISSION_REVOKED',
  null,
];

function parseEnabledDisabled(value: unknown, field: string): 'ENABLED' | 'DISABLED' {
  const raw = typeof value === 'string' ? value : value;
  const val = typeof raw === 'string' ? raw.toUpperCase() : '';
  if (val !== 'ENABLED' && val !== 'DISABLED') {
    throw callSchemaEnumError(field, ENABLED_DISABLED_ENUM, raw);
  }
  return val;
}

function applyPermissionMode(
  ctx: SimContext,
  phone: GraphObject,
  next: CallingSettings,
  rawMode: unknown,
): boolean {
  const val = typeof rawMode === 'string' ? rawMode.toUpperCase() : '';
  if (val !== 'ALLOW_APPROVED_PERMISSION_ONLY' && val !== 'ALLOW_UNLESS_PERMISSION_REVOKED') {
    throw callSchemaEnumError('calling.call_permission_mode', PERMISSION_MODE_ENUM, rawMode);
  }
  if (val === 'ALLOW_UNLESS_PERMISSION_REVOKED') {
    const restrictedBic = getActiveRestrictions(ctx, next).some((r) => r.type === 'RESTRICTED_BUSINESS_INITIATED_CALLING');
    const country = typeof phone.fields.country_code === 'string' ? phone.fields.country_code.toUpperCase() : '';
    if (restrictedBic || UNSUPPORTED_BIC_COUNTRIES.has(country)) {
      throw callingError(400, 138039, 'Not eligible for quality-based business-initiated calling', restrictedBic ? 'Calling is currently restricted' : 'Country is not eligible');
    }
  }
  const changed = val !== next.call_permission_mode;
  next.call_permission_mode = val;
  return changed;
}

function applyCallingUpdate(
  ctx: SimContext,
  phone: GraphObject,
  current: CallingSettings,
  patch: Record<string, unknown>,
  appId?: string,
): { next: CallingSettings; notify: boolean } {
  const next: CallingSettings = {
    ...current,
    audio: { additional_codecs: [...current.audio.additional_codecs] },
  };
  let notify = false;
  if (patch.status !== undefined) {
    const val = parseEnabledDisabled(patch.status, 'calling.status');
    notify ||= val !== next.status;
    next.status = val;
  }
  if (patch.call_icon_visibility !== undefined) {
    const val = typeof patch.call_icon_visibility === 'string' ? patch.call_icon_visibility.toUpperCase() : '';
    if (val !== 'DEFAULT' && val !== 'DISABLE_ALL') {
      throw callSchemaEnumError('calling.call_icon_visibility', ICON_VISIBILITY_ENUM, patch.call_icon_visibility);
    }
    notify ||= val !== next.call_icon_visibility;
    next.call_icon_visibility = val;
  }
  if (patch.call_icons !== undefined) {
    if (!patch.call_icons || typeof patch.call_icons !== 'object' || Array.isArray(patch.call_icons)) {
      throw callingError(400, 100, '(#100) calling.call_icons must be an object');
    }
    const rawList = (patch.call_icons as Record<string, unknown>).restrict_to_user_countries;
    if (!Array.isArray(rawList) || rawList.some((c) => typeof c !== 'string' || !/^[A-Z]{2}$/i.test(c))) {
      throw callingError(400, 100, '(#100) call_icons.restrict_to_user_countries must be an array of ISO 2-letter country codes');
    }
    next.call_icons = { restrict_to_user_countries: rawList.map((c) => String(c).toUpperCase()) };
  }
  if (patch.callback_permission_status !== undefined) {
    const val = parseEnabledDisabled(patch.callback_permission_status, 'calling.callback_permission_status');
    notify ||= val !== next.callback_permission_status;
    next.callback_permission_status = val;
  }
  if (patch.call_hours !== undefined) next.call_hours = parseCallHours(patch.call_hours, ctx.clock.nowMs());
  if (patch.sip !== undefined) {
    const parsedSip = parseSipSettings(patch.sip, next.sip, ctx, appId);
    notify ||= parsedSip.status !== next.sip.status;
    next.sip = parsedSip;
  }
  if (patch.audio !== undefined) next.audio = { additional_codecs: parseAdditionalCodecs(patch.audio) };
  if (patch.voicemail !== undefined) {
    next.voicemail = parseVoicemailSettings(patch.voicemail, next.voicemail);
    notify = true;
  }
  if (patch.srtp_key_exchange_protocol !== undefined) {
    const val = typeof patch.srtp_key_exchange_protocol === 'string' ? patch.srtp_key_exchange_protocol.toUpperCase() : '';
    if (val !== 'DTLS' && val !== 'SDES') {
      throw callSchemaEnumError('calling.srtp_key_exchange_protocol', SRTP_PROTOCOL_ENUM, patch.srtp_key_exchange_protocol);
    }
    notify ||= val !== next.srtp_key_exchange_protocol;
    next.srtp_key_exchange_protocol = val;
  }
  if (patch.call_permission_mode !== undefined) {
    notify ||= applyPermissionMode(ctx, phone, next, patch.call_permission_mode);
  }
  if (next.status === 'ENABLED' && current.status !== 'ENABLED') {
    const isSandbox = phone.fields.account_mode === 'SANDBOX';
    if (!isSandbox && getNumericMessagingLimit(phone) < 2000) {
      throw callingError(400, 138015, 'Calling cannot be enabled', 'Messaging limit must be 2000 or more');
    }
    if (next.sip.status !== 'ENABLED' && !hasCallsWebhookApp(ctx, phone.id)) {
      throw callingError(400, 138018, 'WhatsApp Business calling cannot be enabled because technical pre-requisites are not met', 'Subscribe an app to the calls webhook field or enable SIP');
    }
  }
  return { next, notify };
}

export async function handleUpdateSettings(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): Promise<OutgoingResponse> {
  const phoneId = pathParams.phoneId ?? '';
  const phone = getPhoneObject(ctx, phoneId);
  if (!phone) throw unknownObject(phoneId);

  const envelope = readPhoneSettingsEnvelope(phone);
  const body = ctx.req.params;
  validateSettingsRequestBody(body);
  const knownNonCallingKeys = ['storage_configuration', 'payload_encryption', 'user_identity_change'];
  let updatedCalling: CallingSettings | null = null;
  let shouldNotify = false;

  if (body.calling !== undefined) {
    if (!body.calling || typeof body.calling !== 'object' || Array.isArray(body.calling)) {
      throw callingError(400, 100, '(#100) calling must be an object');
    }
    const patch = body.calling as Record<string, unknown>;
    const existingRaw = envelope.calling && typeof envelope.calling === 'object' && !Array.isArray(envelope.calling)
      ? (envelope.calling as Record<string, unknown>)
      : {};
    const result = applyCallingUpdate(ctx, phone, getCallingSettings(phone), patch, ctx.app?.id);
    const storedCalling: Record<string, unknown> = {
      ...existingRaw,
      status: result.next.status,
      call_icon_visibility: result.next.call_icon_visibility,
      callback_permission_status: result.next.callback_permission_status,
      call_permission_mode: result.next.call_permission_mode,
    };
    for (const optKey of ['call_icons', 'call_hours', 'sip', 'audio', 'voicemail', 'srtp_key_exchange_protocol', 'restrictions'] as const) {
      if (patch[optKey] !== undefined) storedCalling[optKey] = result.next[optKey];
    }
    envelope.calling = storedCalling;
    updatedCalling = result.next;
    shouldNotify = result.notify;
  } else {
    let sawKnown = false;
    for (const key of knownNonCallingKeys) {
      if (body[key] !== undefined) { envelope[key] = body[key]; sawKnown = true; }
    }
    if (!sawKnown) throw callingError(400, 100, '(#100) One feature setting must be specified');
  }

  savePhoneSettingsEnvelope(ctx, phone, envelope);
  ctx.events.emit('calling.settings_updated', { phoneId: phone.id });
  if (updatedCalling && shouldNotify) await sendSettingsUpdateWebhook(ctx, phone, updatedCalling);
  return { status: 200, body: { success: true } };
}
