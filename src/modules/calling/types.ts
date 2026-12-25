// Shared types, documented constants and error helpers for the WhatsApp Business Calling module.
// docs: business-messaging/whatsapp/calling.md
// docs: business-messaging/whatsapp/calling/reference.md
// docs: business-messaging/whatsapp/calling/troubleshooting.md
// docs: business-messaging/whatsapp/calling/user-call-permissions.md
// docs: business-messaging/whatsapp/calling/call-settings.md
import { GraphError, localizedErrorText, type ErrorLocale } from '../../core/errors.ts';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const WEEK_MS = 7 * DAY_MS;
export const DAY_SEC = 24 * 60 * 60;
export const PERM_TEMP_DURATION_SEC = 7 * DAY_SEC;

// docs: calling/user-initiated-calls.md ("about 30 to 60 seconds after the Call Connect webhook")
export const CALL_RING_TIMEOUT_MS = 45_000;
// docs: calling/troubleshooting.md (error 138002)
export const MAX_CONCURRENT_CALLS = 1000;
// docs: calling/reference.md (biz_opaque_callback_data, recording/transcription purpose)
export const MAX_BIZ_OPAQUE_LENGTH = 512;
export const MAX_PURPOSE_LENGTH = 250;
// docs: calling/user-call-permissions.md (production limits)
export const PERM_REQ_LIMIT_PROD_24H = 1;
export const PERM_REQ_LIMIT_PROD_7D = 2;
export const UNANSWERED_WARN_PROD = 2;
export const UNANSWERED_REVOKE_PROD = 4;
// docs: calling.md (sandbox / public test number limits)
export const PERM_REQ_LIMIT_SANDBOX_24H = 25;
export const PERM_REQ_LIMIT_SANDBOX_7D = 100;
export const UNANSWERED_WARN_SANDBOX = 5;
export const UNANSWERED_REVOKE_SANDBOX = 10;
// docs: calling.md changelog (Dec 19, 2025) and calling/user-call-permissions.md
export const CONNECTED_CALLS_LIMIT_24H = 100;
// docs: calling/user-call-permissions.md (100 req/s)
export const CALL_PERM_CHECK_RATE_WINDOW_MS = 1000;
export const CALL_PERM_CHECK_RATE_LIMIT = 100;
// docs: calling/call-settings.md
export const MAX_HOLIDAY_OVERRIDES = 20;
export const MAX_WEEKLY_ENTRIES_PER_DAY = 2;
export const MAX_VOICEMAIL_TIMEOUT_SEC = 30;
// Bounded lists and SDP size
export const MAX_LIST_LIMIT = 100;
export const MAX_STORED_CALLS = 1000;
export const MAX_SDP_BYTES = 64 * 1024;
export const MAX_HISTORY_ENTRIES = 500;
// docs: calling.md Availability (business phone number country codes excluded from BIC)
export const UNSUPPORTED_BIC_COUNTRIES = new Set(['US', 'CA', 'EG', 'VN', 'NG']);
// docs: calling/call-settings.md (additional codecs)
export const ALLOWED_ADDITIONAL_CODECS = new Set(['PCMA', 'PCMU']);
export const ALLOWED_DAYS = new Set(['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY']);
export const ALLOWED_VOICEMAIL_TRIGGERS = new Set(['REJECT', 'TIMEOUT']);
export const ALLOWED_VOICEMAIL_PRESETS = new Set(['STANDARD', 'REGRET', 'BUSY']);

export type CallState = 'ringing' | 'connecting' | 'active' | 'ended';
export type CallDirection = 'in' | 'out';
export type CallPermissionState = 'none' | 'temporary' | 'permanent';

export interface WeeklyOperatingHour {
  day_of_week: string;
  open_time: string;
  close_time: string;
}

export interface HolidayScheduleEntry {
  date: string;
  start_time: string;
  end_time: string;
}

export interface CallHoursSettings {
  status: 'ENABLED' | 'DISABLED';
  timezone_id?: string;
  weekly_operating_hours?: WeeklyOperatingHour[];
  holiday_schedule?: HolidayScheduleEntry[];
}

export interface SipServerConfig {
  app_id?: string;
  hostname: string;
  port?: number;
  request_uri_user_params?: Record<string, string>;
  sip_user_password?: string;
}

export interface SipSettings {
  status: 'ENABLED' | 'DISABLED';
  webhook_delivery?: 'ENABLED' | 'DISABLED';
  servers: SipServerConfig[];
}

export interface VoicemailDefaultAudio {
  announcement_source?: 'media' | 'preset';
  announcement_media_id?: string | number | null;
  announcement_preset?: 'STANDARD' | 'REGRET' | 'BUSY' | null;
  announcement_language?: string;
  timeout_seconds?: number;
}

export interface VoicemailSettings {
  status: 'ENABLED' | 'DISABLED';
  triggers?: Array<'REJECT' | 'TIMEOUT'>;
  audio?: { default?: VoicemailDefaultAudio };
}

export interface CallingRestriction {
  type: 'RESTRICTED_BUSINESS_INITIATED_CALLING' | 'RESTRICTED_USER_INITIATED_CALLING' | 'RESTRICTED_USER_INITIATED_CALLING_CALL_BUTTON_HIDDEN';
  reason: string;
  expiration?: number;
}

export interface CallingSettings {
  status: 'ENABLED' | 'DISABLED';
  call_icon_visibility: 'DEFAULT' | 'DISABLE_ALL';
  call_icons?: { restrict_to_user_countries: string[] };
  callback_permission_status: 'ENABLED' | 'DISABLED';
  call_permission_mode: 'ALLOW_APPROVED_PERMISSION_ONLY' | 'ALLOW_UNLESS_PERMISSION_REVOKED';
  call_hours: CallHoursSettings;
  sip: SipSettings;
  audio: { additional_codecs: string[] };
  voicemail: VoicemailSettings;
  srtp_key_exchange_protocol?: 'DTLS' | 'SDES';
  restrictions?: { restrictions_list: CallingRestriction[] };
}

export interface CallMediaFeature {
  status: 'ENABLED' | 'DISABLED';
  purpose?: string;
  announcement_language?: string;
}

export interface StoredCall {
  id: string;
  business: string;
  contact: string;
  direction: CallDirection;
  state: CallState;
  signaling?: 'GRAPH_API' | 'SIP';
  key_exchange?: 'DTLS' | 'SDES';
  media_ws?: string;
  sdp_offer: string;
  sdp_answer: string | null;
  pre_accept_sdp: string | null;
  started_at: number;
  answered_at: number | null;
  ended_at: number | null;
  end_reason: string | null;
  duration_s: number | null;
  biz_opaque_callback_data?: string;
  deeplink_payload?: string;
  cta_payload?: string;
  recording?: CallMediaFeature;
  transcription?: CallMediaFeature;
  webhook_accepted?: boolean;
  webhook_status?: string;
  last_error_code?: number;
  last_error_message?: string;
  ring_timeout_ms: number;
}

export interface PublicCall {
  id: string;
  business: string;
  contact: string;
  direction: CallDirection;
  state: CallState;
  signaling?: 'GRAPH_API' | 'SIP';
  key_exchange?: 'DTLS' | 'SDES';
  media_ws?: string;
  sdp_offer: string;
  sdp_answer: string | null;
  started_at: number;
  answered_at: number | null;
  ended_at: number | null;
  end_reason: string | null;
  duration_s: number | null;
  ring_timeout_ms?: number;
  webhook_accepted?: boolean;
  webhook_status?: string;
}

export interface StoredPermission {
  business: string;
  contact: string;
  state: CallPermissionState;
  until: number | null;
  declined: boolean;
  unanswered_count: number;
  warning_sent: boolean;
  request_timestamps: number[];
  connected_call_timestamps: number[];
  quality_call_timestamps: number[];
  updated_at: number;
}

export function toPublicCall(call: StoredCall): PublicCall {
  return {
    id: call.id,
    business: call.business,
    contact: call.contact,
    direction: call.direction,
    state: call.state,
    ...(call.signaling ? { signaling: call.signaling } : {}),
    ...(call.key_exchange ? { key_exchange: call.key_exchange } : {}),
    ...(call.media_ws ? { media_ws: call.media_ws } : {}),
    sdp_offer: call.sdp_offer,
    sdp_answer: call.sdp_answer,
    started_at: call.started_at,
    answered_at: call.answered_at,
    ended_at: call.ended_at,
    end_reason: call.end_reason,
    duration_s: call.duration_s,
    ring_timeout_ms: call.ring_timeout_ms,
    ...(call.webhook_accepted !== undefined ? { webhook_accepted: call.webhook_accepted } : {}),
    ...(call.webhook_status !== undefined ? { webhook_status: call.webhook_status } : {}),
  };
}

export function callingNotEnabledError(locale: ErrorLocale = 'en'): GraphError {
  return new GraphError({
    status: 400,
    code: 138000,
    subcode: 2593051,
    type: 'OAuthException',
    message:
      'Calling API not enabled. Enable calling for this phone number in WhatsApp Manager, or via the settings API: POST /{phone_number_id}/settings with calling configuration. Learn more: https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/call-settings',
    errorData: {
      messaging_product: 'whatsapp',
      details: 'WhatsApp Cloud API Calling not enabled for this phone number.',
    },
    userTitle: localizedErrorText('calling_not_enabled_title', locale) ?? 'Calling Not Enabled',
    userMessage: localizedErrorText('calling_not_enabled_msg', locale) ?? 'WhatsApp Cloud API Calling is not enabled for this phone number.',
    isTransient: false,
  });
}

export function callingError(
  status: number,
  code: number,
  message: string,
  details?: string,
): GraphError {
  return new GraphError({
    status,
    code,
    type: 'OAuthException',
    message,
    ...(details ? { errorData: { details } } : {}),
    ...(status === 429 || status >= 500 ? { isTransient: true } : {}),
  });
}

export function normalizeDigits(value: string): string {
  return value.replace(/[^\d]/g, '');
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function defaultCallingSettings(): CallingSettings {
  return {
    status: 'DISABLED',
    call_icon_visibility: 'DEFAULT',
    callback_permission_status: 'DISABLED',
    call_permission_mode: 'ALLOW_APPROVED_PERMISSION_ONLY',
    call_hours: { status: 'DISABLED' },
    sip: { status: 'DISABLED', servers: [] },
    audio: { additional_codecs: [] },
    voicemail: { status: 'DISABLED' },
  };
}

export function controlError(status: number, code: string, message: string): { status: number; body: Record<string, unknown> } {
  return { status, body: { error: { code, message } } };
}
