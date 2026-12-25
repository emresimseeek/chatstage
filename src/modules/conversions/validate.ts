// Validation rules for Conversions API server events.
// docs: ads-commerce/conversions-api/using-the-api.md
// docs: ads-commerce/conversions-api/parameters/server-event.md
// docs: ads-commerce/conversions-api/parameters/customer-information-parameters.md
// docs: ads-commerce/conversions-api/parameters/custom-data.md
// docs: ads-commerce/conversions-api/business-messaging.md
// docs: ads-commerce/conversions-api/deduplicate-pixel-and-server-events.md
import { isIP } from 'node:net';

export const MAX_EVENTS_PER_BATCH = 1000;
export const STANDARD_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
export const OFFLINE_MAX_AGE_SECONDS = 62 * 24 * 60 * 60;
export const DEDUP_WINDOW_SECONDS = 48 * 60 * 60;
export const FUTURE_TOLERANCE_SECONDS = 5 * 60;

export const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
// facebook-nodejs-business-sdk v27.0 (capi-param-builder-nodejs) appends a base64 metadata tag after `.` to SHA-256 hashes.
export const SHA256_CAPI_RE = /^[a-f0-9]{64}(?:\.[A-Za-z0-9+/=_-]{4,32})?$/;
export const ISO_CURRENCY_RE = /^[A-Za-z]{3}$/;

export const ACTION_SOURCES = new Set([
  'email',
  'website',
  'app',
  'phone_call',
  'chat',
  'physical_store',
  'system_generated',
  'business_messaging',
  'other',
]);

export const HASHED_USER_DATA_KEYS = new Set([
  'em',
  'ph',
  'fn',
  'ln',
  'db',
  'ge',
  'ct',
  'st',
  'zp',
  'country',
]);

export const MESSAGING_CHANNELS = new Set(['whatsapp', 'messenger', 'instagram']);

export interface StoredConversionEvent {
  id: string;
  pixel_id: string;
  event_name: string;
  event_time: number;
  event_id?: string;
  action_source: string;
  messaging_channel?: string;
  event_source_url?: string;
  currency?: string;
  value?: number;
  test_event_code?: string;
  is_test: boolean;
  verdict: 'accepted' | 'duplicate' | 'rejected';
  reason?: string;
  match_keys: string[];
  had_pii: boolean;
  fbp?: string;
  external_id?: string;
  received_at: number;
}

export interface EventValidationResult {
  ok: boolean;
  tooOld: boolean;
  reason?: string;
  eventName: string;
  eventTime: number;
  eventId?: string;
  actionSource: string;
  messagingChannel?: string;
  eventSourceUrl?: string;
  currency?: string;
  value?: number;
  matchKeys: string[];
  hadPii: boolean;
  fbp?: string;
  externalId?: string;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function toStringValues(raw: unknown): string[] {
  if (typeof raw === 'string') return [raw];
  if (Array.isArray(raw)) return raw.map((item) => String(item));
  return [];
}

function validateUserData(
  userData: Record<string, unknown>,
  actionSource: string,
  messagingChannel: string | undefined,
): { error?: string; matchKeys: string[]; hadPii: boolean; fbp?: string; externalId?: string } {
  const matchKeys: string[] = [];
  let hadPii = false;
  let hasHashedMatchKey = false;

  for (const [key, raw] of Object.entries(userData)) {
    if (raw === null || raw === undefined || raw === '') continue;
    if (HASHED_USER_DATA_KEYS.has(key)) {
      const vals = toStringValues(raw);
      if (vals.length === 0) continue;
      for (const v of vals) {
        if (!SHA256_CAPI_RE.test(v)) {
          hadPii = true;
          return {
            error: `user_data.${key} must be SHA-256 hashed (64 lowercase hex characters)`,
            matchKeys,
            hadPii,
          };
        }
      }
      matchKeys.push(key);
      hasHashedMatchKey = true;
      continue;
    }
    if (key === 'client_ip_address') {
      const ip = String(raw);
      if (isIP(ip) === 0) {
        return { error: 'user_data.client_ip_address must be a valid IPv4 or IPv6 address', matchKeys, hadPii };
      }
      matchKeys.push(key);
      continue;
    }
    matchKeys.push(key);
  }

  if (matchKeys.length === 0) {
    return { error: 'user_data must contain at least one customer information parameter', matchKeys, hadPii };
  }

  if (actionSource === 'website' && !userData.client_user_agent) {
    return { error: 'user_data.client_user_agent is required for website events', matchKeys, hadPii };
  }

  if (actionSource === 'business_messaging') {
    const channelErr = validateBusinessMessagingUserData(userData, messagingChannel, hasHashedMatchKey);
    if (channelErr) return { error: channelErr, matchKeys, hadPii };
  }

  const fbp = typeof userData.fbp === 'string' && userData.fbp.length > 0 ? userData.fbp : undefined;
  const extRaw = userData.external_id;
  const extVals = toStringValues(extRaw);
  const externalId = extVals[0] && extVals[0].length > 0 ? extVals[0] : undefined;
  return { matchKeys, hadPii, ...(fbp ? { fbp } : {}), ...(externalId ? { externalId } : {}) };
}

function validateBusinessMessagingUserData(
  userData: Record<string, unknown>,
  channel: string | undefined,
  hasHashedMatchKey: boolean,
): string | undefined {
  if (!channel || !MESSAGING_CHANNELS.has(channel)) {
    return 'messaging_channel must be whatsapp, messenger, or instagram when action_source is business_messaging';
  }
  if (channel === 'whatsapp') {
    const hasCtwa = typeof userData.ctwa_clid === 'string' && userData.ctwa_clid.trim().length > 0;
    const hasWaba = userData.whatsapp_business_account_id !== undefined && String(userData.whatsapp_business_account_id).trim().length > 0;
    if (hasCtwa) {
      if (!hasWaba) return 'user_data.whatsapp_business_account_id is required with ctwa_clid';
      return undefined;
    }
    // Without ctwa_clid, page_id + at least one hashed PII key (external_id alone is insufficient).
    // docs: ads-commerce/conversions-api/business-messaging.md
    if (!userData.page_id) {
      return 'user_data.ctwa_clid or user_data.page_id is required for whatsapp business_messaging events';
    }
    if (!hasHashedMatchKey) {
      return 'At least one hashed customer information parameter (em, ph, fn, ln, ct, st, zp, country, ge, db) is required without ctwa_clid';
    }
    return undefined;
  }
  if (channel === 'messenger') {
    if (!userData.page_id || !userData.page_scoped_user_id) {
      return 'user_data.page_id and user_data.page_scoped_user_id are required for messenger business_messaging events';
    }
    return undefined;
  }
  if (channel === 'instagram') {
    if (!userData.ig_account_id || !userData.ig_sid) {
      return 'user_data.ig_account_id and user_data.ig_sid are required for instagram business_messaging events';
    }
    return undefined;
  }
  return undefined;
}

function validateCustomData(
  eventName: string,
  rawCustom: unknown,
): { error?: string; currency?: string; value?: number } {
  if (rawCustom === undefined || rawCustom === null) {
    if (eventName === 'Purchase') {
      return { error: 'custom_data with currency and value is required for Purchase events' };
    }
    return {};
  }
  if (!isPlainObject(rawCustom)) {
    return { error: 'custom_data must be an object' };
  }
  let currency: string | undefined;
  let value: number | undefined;
  if (rawCustom.currency !== undefined && rawCustom.currency !== null && rawCustom.currency !== '') {
    const c = String(rawCustom.currency).trim();
    if (!ISO_CURRENCY_RE.test(c)) {
      return { error: `custom_data.currency must be a 3-letter ISO 4217 code (got ${c})` };
    }
    currency = c.toUpperCase();
  }
  if (rawCustom.value !== undefined && rawCustom.value !== null && rawCustom.value !== '') {
    const n = typeof rawCustom.value === 'number' ? rawCustom.value : Number(String(rawCustom.value));
    if (!Number.isFinite(n)) {
      return { error: 'custom_data.value must be a finite number' };
    }
    value = n;
  }
  if (eventName === 'Purchase') {
    if (!currency) return { error: 'custom_data.currency is required for Purchase events' };
    if (value === undefined) return { error: 'custom_data.value is required for Purchase events' };
  }
  return {
    ...(currency ? { currency } : {}),
    ...(value !== undefined ? { value } : {}),
  };
}

function validateDataProcessingOptions(ev: Record<string, unknown>, userData: Record<string, unknown>): string | undefined {
  const dpo = ev.data_processing_options;
  if (!Array.isArray(dpo)) return undefined;
  const hasLdu = dpo.some((item) => String(item) === 'LDU');
  if (!hasLdu) return undefined;
  const country = ev.data_processing_options_country;
  const state = ev.data_processing_options_state;
  if (country === undefined || country === null) {
    return 'data_processing_options_country is required when LDU is set';
  }
  if (Number(country) !== 0 && Number(country) !== 1) {
    return 'data_processing_options_country must be 0 or 1';
  }
  if ((Number(country) !== 0 || !userData.client_ip_address) && (state === undefined || state === null)) {
    return 'data_processing_options_state is required when LDU country is set or client_ip_address is absent';
  }
  return undefined;
}

export function validateServerEvent(raw: unknown, nowSec: number): EventValidationResult {
  if (!isPlainObject(raw)) {
    return { ok: false, tooOld: false, reason: 'Each event in data must be an object', eventName: '', eventTime: 0, actionSource: '', matchKeys: [], hadPii: false };
  }
  const eventName = typeof raw.event_name === 'string' ? raw.event_name.trim() : '';
  const eventTime = typeof raw.event_time === 'number' ? raw.event_time : Number(String(raw.event_time ?? NaN));
  const actionSource = typeof raw.action_source === 'string' ? raw.action_source.trim() : '';
  const eventId = typeof raw.event_id === 'string' && raw.event_id.trim().length > 0 ? raw.event_id.trim() : undefined;
  const messagingChannel = typeof raw.messaging_channel === 'string' ? raw.messaging_channel.trim() : undefined;
  const eventSourceUrl = typeof raw.event_source_url === 'string' && raw.event_source_url.trim().length > 0 ? raw.event_source_url.trim() : undefined;

  const base = {
    eventName,
    eventTime: Number.isFinite(eventTime) ? eventTime : 0,
    ...(eventId ? { eventId } : {}),
    actionSource,
    ...(messagingChannel ? { messagingChannel } : {}),
    ...(eventSourceUrl ? { eventSourceUrl } : {}),
  };

  if (!eventName) return { ...base, ok: false, tooOld: false, reason: 'event_name is required', matchKeys: [], hadPii: false };
  if (!Number.isInteger(eventTime) || eventTime <= 0) {
    return { ...base, ok: false, tooOld: false, reason: 'event_time must be a positive Unix timestamp in seconds', matchKeys: [], hadPii: false };
  }
  if (!actionSource || !ACTION_SOURCES.has(actionSource)) {
    return { ...base, ok: false, tooOld: false, reason: `Invalid or missing action_source: ${actionSource || '(empty)'}`, matchKeys: [], hadPii: false };
  }

  const maxAge = actionSource === 'physical_store' ? OFFLINE_MAX_AGE_SECONDS : STANDARD_MAX_AGE_SECONDS;
  if (nowSec - eventTime > maxAge) {
    const days = actionSource === 'physical_store' ? 62 : 7;
    return {
      ...base,
      ok: false,
      tooOld: true,
      reason: `event_time is older than ${days} days; no events in this batch were processed`,
      matchKeys: [],
      hadPii: false,
    };
  }
  if (eventTime - nowSec > FUTURE_TOLERANCE_SECONDS) {
    return { ...base, ok: false, tooOld: false, reason: 'event_time cannot be in the future', matchKeys: [], hadPii: false };
  }

  if (actionSource === 'website' && !eventSourceUrl) {
    return { ...base, ok: false, tooOld: false, reason: 'event_source_url is required for website events', matchKeys: [], hadPii: false };
  }
  if (actionSource === 'app') {
    const appData = isPlainObject(raw.app_data) ? raw.app_data : undefined;
    const extinfo = appData && Array.isArray(appData.extinfo) ? appData.extinfo : undefined;
    if (!extinfo || extinfo.length < 16 || (extinfo[0] !== 'a2' && extinfo[0] !== 'i2')) {
      return { ...base, ok: false, tooOld: false, reason: 'app_data.extinfo (16 elements starting with a2 or i2) is required for app events', matchKeys: [], hadPii: false };
    }
  }

  if (!isPlainObject(raw.user_data)) {
    return { ...base, ok: false, tooOld: false, reason: 'user_data is required', matchKeys: [], hadPii: false };
  }
  const ud = validateUserData(raw.user_data, actionSource, messagingChannel);
  if (ud.error) {
    return { ...base, ok: false, tooOld: false, reason: ud.error, matchKeys: ud.matchKeys, hadPii: ud.hadPii };
  }

  const dpoErr = validateDataProcessingOptions(raw, raw.user_data);
  if (dpoErr) {
    return { ...base, ok: false, tooOld: false, reason: dpoErr, matchKeys: ud.matchKeys, hadPii: ud.hadPii };
  }

  const cd = validateCustomData(eventName, raw.custom_data);
  if (cd.error) {
    return { ...base, ok: false, tooOld: false, reason: cd.error, matchKeys: ud.matchKeys, hadPii: ud.hadPii };
  }

  return {
    ...base,
    ok: true,
    tooOld: false,
    ...(cd.currency ? { currency: cd.currency } : {}),
    ...(cd.value !== undefined ? { value: cd.value } : {}),
    matchKeys: ud.matchKeys,
    hadPii: ud.hadPii,
    ...(ud.fbp ? { fbp: ud.fbp } : {}),
    ...(ud.externalId ? { externalId: ud.externalId } : {}),
  };
}
