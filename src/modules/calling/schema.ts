// JSON schema body validators for WhatsApp Calling API POST /{phone}/calls and POST /{phone}/settings.
// Matches real API schema constraint wording (observed on the real API, December 2026).
// docs: business-messaging/whatsapp/calling/reference.md
// docs: business-messaging/whatsapp/calling/call-settings.md
import { GraphError } from '../../core/errors.ts';

export const CALL_ACTIONS: readonly (string | null)[] = [
  'accept', 'connect', 'media_update', 'pre_accept', 'reject', 'terminate', null,
];
const SDP_TYPES: readonly string[] = ['answer', 'offer'];
const ENABLED_DISABLED_BARE: readonly string[] = ['ENABLED', 'DISABLED'];
const ENABLED_DISABLED_NULL: readonly (string | null)[] = ['ENABLED', 'DISABLED', null];
const ICON_VISIBILITY_NULL: readonly (string | null)[] = ['DEFAULT', 'DISABLE_ALL', null];
const SRTP_PROTOCOL_NULL: readonly (string | null)[] = ['DTLS', 'SDES', null];
const PERMISSION_MODE_NULL: readonly (string | null)[] = [
  'ALLOW_APPROVED_PERMISSION_ONLY', 'ALLOW_UNLESS_PERMISSION_REVOKED', null,
];

const CALL_NESTED_ALLOWED_KEYS: Record<string, ReadonlySet<string>> = {
  session: new Set(['sdp_type', 'sdp']),
  recording: new Set(['status', 'purpose', 'announcement_language']),
  transcription: new Set(['status', 'purpose', 'announcement_language']),
  connection: new Set(['webrtc']),
};

const CALLING_ALLOWED_KEYS = new Set([
  'status', 'call_icon_visibility', 'call_icons', 'callback_permission_status',
  'call_permission_mode', 'call_hours', 'sip', 'audio', 'voicemail',
  'srtp_key_exchange_protocol', 'restrictions',
]);
const CALL_HOURS_ALLOWED_KEYS = new Set(['status', 'timezone_id', 'weekly_operating_hours', 'holiday_schedule']);
const WEEKLY_HOUR_ALLOWED_KEYS = new Set(['day_of_week', 'open_time', 'close_time']);
const HOLIDAY_ALLOWED_KEYS = new Set(['date', 'start_time', 'end_time', 'open_time', 'close_time']);
const SIP_ALLOWED_KEYS = new Set(['status', 'webhook_delivery', 'servers']);
const SIP_SERVER_ALLOWED_KEYS = new Set(['app_id', 'hostname', 'port', 'request_uri_user_params', 'sip_user_password']);
const AUDIO_ALLOWED_KEYS = new Set(['additional_codecs']);
const CALL_ICONS_ALLOWED_KEYS = new Set(['restrict_to_user_countries']);
const VOICEMAIL_ALLOWED_KEYS = new Set(['status', 'triggers', 'audio']);

function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

export function callSchemaError(message: string): GraphError {
  return new GraphError({ status: 400, code: 100, type: 'OAuthException', message });
}

function formatConstraint(constraint: string, target: string, detail: string): string {
  return `Your request has violated JSON schema constraint '${constraint}' for the ${target}, please check the JSON schema for the ${target} and make sure your request is valid for ${detail}`;
}

function formatRequired(target: string, missingKey: string): string {
  return formatConstraint('required', target, `missing : '${missingKey}'`);
}

function formatEnum(field: string, expectedDisplay: string, got: unknown): string {
  return formatConstraint('enum', `JSON field '${field}'`, `expected : '${expectedDisplay}' but got '${String(got)}'`);
}

function formatType(field: string, expectedType: string): string {
  return formatConstraint('type', `JSON field '${field}'`, `expected : '${expectedType}'`);
}

function checkAllowedKeys(obj: Record<string, unknown>, paramName: string, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw callSchemaError(`Unexpected key "${key}" on param "${paramName}".`);
    }
  }
}

export function formatCallSchemaEnum(field: string, expectedValues: readonly (string | null)[], got: unknown): string {
  return formatEnum(field, JSON.stringify(expectedValues), got);
}

export function callSchemaEnumError(field: string, expectedValues: readonly (string | null)[], got: unknown): GraphError {
  return callSchemaError(formatCallSchemaEnum(field, expectedValues, got));
}

function validateCallSessionAndFeatures(params: Record<string, unknown>): void {
  for (const [paramName, allowed] of Object.entries(CALL_NESTED_ALLOWED_KEYS)) {
    if (params[paramName] === undefined || params[paramName] === null) continue;
    const val = asRecord(params[paramName]);
    if (!val) throw callSchemaError(formatType(paramName, '[object, null]'));
    checkAllowedKeys(val, paramName, allowed);
  }
  const session = asRecord(params.session);
  if (session) {
    if (session.sdp_type !== undefined && session.sdp_type !== null) {
      if (typeof session.sdp_type !== 'string') throw callSchemaError(formatType('session.sdp_type', 'string'));
      if (!SDP_TYPES.includes(session.sdp_type)) {
        throw callSchemaError(formatEnum('session.sdp_type', `[${SDP_TYPES.join(', ')}]`, session.sdp_type));
      }
    }
    if (session.sdp !== undefined && session.sdp !== null && typeof session.sdp !== 'string') {
      throw callSchemaError(formatType('session.sdp', 'string'));
    }
  }
  for (const feat of ['recording', 'transcription'] as const) {
    const obj = asRecord(params[feat]);
    if (!obj) continue;
    if (obj.status !== undefined && obj.status !== null) {
      if (typeof obj.status !== 'string') throw callSchemaError(formatType(`${feat}.status`, 'string'));
      if (!ENABLED_DISABLED_BARE.includes(obj.status.toUpperCase())) {
        throw callSchemaError(formatEnum(`${feat}.status`, `[${ENABLED_DISABLED_BARE.join(', ')}]`, obj.status));
      }
    }
    for (const k of ['purpose', 'announcement_language']) {
      if (obj[k] !== undefined && obj[k] !== null && typeof obj[k] !== 'string') {
        throw callSchemaError(formatType(`${feat}.${k}`, 'string'));
      }
    }
  }
}

export function validateCallRequestBody(params: Record<string, unknown>): string {
  const rootTarget = 'main request body(JSON root)';
  if (!Object.hasOwn(params, 'messaging_product') || params.messaging_product === undefined) {
    throw callSchemaError(formatRequired(rootTarget, 'messaging_product'));
  }
  if (params.messaging_product !== 'whatsapp') {
    throw callSchemaError(formatEnum('messaging_product', '[whatsapp]', params.messaging_product));
  }
  if (!Object.hasOwn(params, 'action') || params.action === undefined) {
    throw callSchemaError(formatRequired(rootTarget, 'action'));
  }
  if (typeof params.action === 'object' && params.action !== null) {
    throw callSchemaError(formatType('action', 'string'));
  }
  if (!CALL_ACTIONS.includes(params.action as string | null)) {
    throw callSchemaError(formatEnum('action', JSON.stringify(CALL_ACTIONS), params.action));
  }
  if (params.action === null) {
    throw callSchemaError(formatRequired(rootTarget, 'action'));
  }
  validateCallSessionAndFeatures(params);
  return String(params.action);
}

function validateCallHoursSchema(raw: unknown): void {
  const hours = asRecord(raw);
  if (!hours) throw callSchemaError(formatType('calling.call_hours', 'object'));
  checkAllowedKeys(hours, 'call_hours', CALL_HOURS_ALLOWED_KEYS);
  const statusStr = typeof hours.status === 'string' ? hours.status : undefined;
  const isDisabled = statusStr?.toUpperCase() === 'DISABLED';
  const violations: string[] = [];
  if (!isDisabled) {
    if (!Object.hasOwn(hours, 'timezone_id') || hours.timezone_id === undefined) {
      violations.push(formatRequired("JSON field 'calling.call_hours'", 'timezone_id'));
    }
    if (!Object.hasOwn(hours, 'weekly_operating_hours') || hours.weekly_operating_hours === undefined) {
      violations.push(formatRequired("JSON field 'calling.call_hours'", 'weekly_operating_hours'));
    }
  }
  if (hours.status !== undefined && hours.status !== null) {
    if (typeof hours.status !== 'string') {
      violations.push(formatType('calling.call_hours.status', 'string'));
    } else if (!ENABLED_DISABLED_BARE.includes(hours.status.toUpperCase())) {
      violations.push(formatEnum('calling.call_hours.status', `[${ENABLED_DISABLED_BARE.join(', ')}]`, hours.status));
    }
  }
  if (violations.length > 0) throw callSchemaError(violations.join(', '));
  if (Array.isArray(hours.weekly_operating_hours)) {
    for (let i = 0; i < hours.weekly_operating_hours.length; i += 1) {
      const item = asRecord(hours.weekly_operating_hours[i]);
      if (!item) throw callSchemaError(formatType(`calling.call_hours.weekly_operating_hours.${i}`, 'object'));
      checkAllowedKeys(item, `calling.call_hours.weekly_operating_hours.${i}`, WEEKLY_HOUR_ALLOWED_KEYS);
    }
  }
  if (Array.isArray(hours.holiday_schedule)) {
    for (let i = 0; i < hours.holiday_schedule.length; i += 1) {
      const item = asRecord(hours.holiday_schedule[i]);
      if (!item) throw callSchemaError(formatType(`calling.call_hours.holiday_schedule.${i}`, 'object'));
      checkAllowedKeys(item, `calling.call_hours.holiday_schedule.${i}`, HOLIDAY_ALLOWED_KEYS);
    }
  }
}

function checkNullableEnum(obj: Record<string, unknown>, key: string, field: string, allowed: readonly (string | null)[]): void {
  if (obj[key] === undefined) return;
  const val = obj[key];
  const upper = typeof val === 'string' ? val.toUpperCase() : val;
  if (!allowed.includes(upper as string | null)) {
    throw callSchemaEnumError(field, allowed, val);
  }
}

export function validateSettingsRequestBody(body: Record<string, unknown>): void {
  if (body.calling === undefined || body.calling === null) return;
  const calling = asRecord(body.calling);
  if (!calling) throw callSchemaError(formatType('calling', 'object'));
  checkAllowedKeys(calling, 'calling', CALLING_ALLOWED_KEYS);
  checkNullableEnum(calling, 'status', 'calling.status', ENABLED_DISABLED_NULL);
  checkNullableEnum(calling, 'call_icon_visibility', 'calling.call_icon_visibility', ICON_VISIBILITY_NULL);
  checkNullableEnum(calling, 'callback_permission_status', 'calling.callback_permission_status', ENABLED_DISABLED_NULL);
  checkNullableEnum(calling, 'srtp_key_exchange_protocol', 'calling.srtp_key_exchange_protocol', SRTP_PROTOCOL_NULL);
  checkNullableEnum(calling, 'call_permission_mode', 'calling.call_permission_mode', PERMISSION_MODE_NULL);
  if (calling.call_hours !== undefined && calling.call_hours !== null) validateCallHoursSchema(calling.call_hours);
  if (calling.sip !== undefined && calling.sip !== null) {
    const sip = asRecord(calling.sip);
    if (!sip) throw callSchemaError(formatType('calling.sip', 'object'));
    checkAllowedKeys(sip, 'sip', SIP_ALLOWED_KEYS);
    if (Array.isArray(sip.servers)) {
      for (let i = 0; i < sip.servers.length; i += 1) {
        const srv = asRecord(sip.servers[i]);
        if (!srv) throw callSchemaError(formatType(`calling.sip.servers.${i}`, 'object'));
        checkAllowedKeys(srv, `calling.sip.servers.${i}`, SIP_SERVER_ALLOWED_KEYS);
      }
    }
  }
  if (calling.audio !== undefined && calling.audio !== null) {
    const audio = asRecord(calling.audio);
    if (!audio) throw callSchemaError(formatType('calling.audio', 'object'));
    checkAllowedKeys(audio, 'audio', AUDIO_ALLOWED_KEYS);
  }
  if (calling.call_icons !== undefined && calling.call_icons !== null) {
    const icons = asRecord(calling.call_icons);
    if (!icons) throw callSchemaError(formatType('calling.call_icons', 'object'));
    checkAllowedKeys(icons, 'call_icons', CALL_ICONS_ALLOWED_KEYS);
  }
  if (calling.voicemail !== undefined && calling.voicemail !== null) {
    const vm = asRecord(calling.voicemail);
    if (!vm) throw callSchemaError(formatType('calling.voicemail', 'object'));
    checkAllowedKeys(vm, 'voicemail', VOICEMAIL_ALLOWED_KEYS);
  }
}
