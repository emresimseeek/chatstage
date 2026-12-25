// Shared types, constants, and error helpers for Messenger Calling API.
// docs: business-messaging/messenger-platform/calling.md
// docs: business-messaging/messenger-platform/calling/metrics.md
// docs: business-messaging/messenger-platform/reference/page-calls.md
// docs: business-messaging/messenger-platform/reference/page-messenger-call-permissions.md
// docs: business-messaging/messenger-platform/reference/page-messenger-call-settings.md
import { GraphError } from '../../core/errors.ts';
import type { OutgoingResponse } from '../../core/types.ts';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const PERMISSION_TTL_MS = 7 * DAY_MS;
export const DEFAULT_RING_TIMEOUT_MS = 60_000;
export const SDP_WAIT_TIMEOUT_MS = 5_000;
export const MAX_PENDING_SDP_WAITERS = 64;
export const MAX_SDP_BYTES = 64 * 1024;
export const MAX_PERMISSION_REQUESTS_PER_DAY = 2;
export const MAX_LIST_LIMIT = 100;
export const MAX_TRACKS = 4;
export const METRICS_WINDOW_MS = 24 * 60 * 60 * 1000;

export const AVAILABLE_COUNTRIES = new Set([
  'Angola', 'Argentina', 'Armenia', 'Australia', 'Bosnia and Herzegovina',
  'Congo (DRC)', 'Dominican Republic', 'Ecuador', 'Honduras', 'Hong Kong',
  'Indonesia', 'Israel', 'Ivory Coast', 'Jordan', 'Kenya', 'Laos', 'Macau',
  'Malaysia', 'Moldova', 'Mongolia', 'Morocco', 'Mozambique', 'Nepal',
  'Nicaragua', 'Nigeria', 'Oman', 'Pakistan', 'Panama', 'Philippines',
  'Qatar', 'Russia', 'Saudi Arabia', 'Serbia', 'South Africa', 'Taiwan',
  'Turkey', 'Ukraine', 'Uruguay', 'Uzbekistan', 'Vietnam', 'Zambia',
]);

export const WEEK_DAYS = [
  'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY',
] as const;

export const VALID_TRACK_LABELS = new Set([
  'default_audio', 'default_video', 'screen_audio', 'screen_video',
]);

export const VALID_TRACK_STATUSES = new Set(['enabled', 'disabled']);

export const VALID_RING_TARGETS = new Set(['META', 'PARTNERS']);

export const END_CALL_REASONS = new Set([
  'Call_End_Accept_After_Hang_Up',
  'Caller_Not_Visible',
  'Camera_Permission_Denied',
  'Client_Error',
  'Client_Interrupted',
  'Connection_Dropped',
  'Hangup_Call',
  'Ignore_Call',
  'In_Another_Call',
  'Inactive_Timeout',
  'Incoming_Timeout',
  'Max_Allowed_Participants_Reached',
  'Microphone_Permission_Denied',
  'No_Answer_Timeout',
  'No_Permission',
  'Removed_By_Participant',
  'Ring_Muted',
  'Signaling_Message_Failed',
  'Unexpected_End_Of_Call',
  'Unknown',
  'Version_Unsupported',
  'WebRTC_Error',
]);

export type MessengerCallDirection = 'in' | 'out';
export type MessengerCallState = 'ringing' | 'connecting' | 'active' | 'ended';
export type PendingSdpKind = 'connect' | 'accept' | 'media_update';
export type PermissionControlState = 'none' | 'temporary' | 'permanent' | 'declined';

export interface PendingSdpInfo {
  request_id: string;
  kind: PendingSdpKind;
  sdp_offer: string;
}

export interface WeeklyOperatingHour {
  day_of_week: string;
  open_time: string;
  close_time: string;
}

export interface MessengerCallHours {
  timezone_id: string;
  weekly_operating_hours: WeeklyOperatingHour[];
}

export interface MessengerCallRouting {
  ring_target: 'META' | 'PARTNERS';
}

export interface MessengerCallSettings {
  audio_enabled: boolean;
  icon_enabled: boolean;
  video_enabled: boolean;
  call_routing: MessengerCallRouting;
  call_hours: MessengerCallHours | null;
}

export interface MessengerCallSimSettings {
  feature_enabled: boolean;
  country: string;
  ring_timeout_ms: number;
}

export interface MessengerCallPermission {
  page_id: string;
  psid: string;
  state: PermissionControlState;
  until: number | null;
  request_timestamps: number[];
}

export interface StoredMessengerCall {
  id: string;
  business: string;
  contact: string;
  direction: MessengerCallDirection;
  state: MessengerCallState;
  owner_app_id: string | null;
  video: boolean;
  muted: boolean;
  media: boolean;
  version: number;
  pending: PendingSdpInfo | null;
  sdp_offer: string | null;
  sdp_answer: string | null;
  sdp_renegotiation: string | null;
  started_at: number;
  answered_at: number | null;
  ended_at: number | null;
  end_reason: string | null;
  terminate_status: 'Completed' | 'Failed' | null;
  duration_s: number;
  ring_timeout_ms: number;
  metrics_submitted: boolean;
  webhook_accepted?: boolean;
  webhook_status?: number;
}

export interface PublicMessengerCall {
  id: string;
  business: string;
  contact: string;
  direction: MessengerCallDirection;
  state: MessengerCallState;
  video: boolean;
  media: boolean;
  version: number;
  pending: PendingSdpInfo | null;
  started_at: number;
  answered_at: number | null;
  ended_at: number | null;
  end_reason: string | null;
  duration_s: number;
  ring_timeout_ms: number;
  webhook_accepted?: boolean;
  webhook_status?: number;
}

export function toPublicCall(call: StoredMessengerCall): PublicMessengerCall {
  return {
    id: call.id,
    business: call.business,
    contact: call.contact,
    direction: call.direction,
    state: call.state,
    video: call.video,
    media: call.media,
    version: call.version,
    pending: call.pending ? { ...call.pending } : null,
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

export function msgrCallError(
  status: number,
  code: number,
  message: string,
  subcode?: number,
  details?: string,
): GraphError {
  return new GraphError({
    status,
    code,
    ...(subcode !== undefined ? { subcode } : {}),
    type: 'OAuthException',
    message,
    ...(details ? { errorData: { details } } : {}),
  });
}

export function controlError(status: number, code: string, message: string): OutgoingResponse {
  return { status, body: { error: { code, message } } };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function parseJsonParam(value: unknown, fieldName: string): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    throw msgrCallError(400, 100, `(#100) Invalid JSON in parameter ${fieldName}`);
  }
}
