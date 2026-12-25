export const DTMF_KEYS: readonly string[];
export const DTMF_DURATION_MS: number;
export const DTMF_GAP_MS: number;

export interface HeaderCallStateResult {
  visible: boolean;
  enabled: boolean;
  reasonKey: string;
}

export function messengerHeaderCallState(
  callState: { icon_enabled?: boolean; can_call?: boolean; reason?: string | null } | null | undefined,
  hasContact: boolean,
): HeaderCallStateResult;

export function messengerEndReasonKey(
  call: { end_reason?: string | null; media?: boolean; answered_at?: number | null } | null | undefined,
): string;

export function isCallLineDeclined(
  callInfo: { end_reason?: string | null } | null | undefined,
): boolean;

export function callLineLabelKey(
  callInfo: { video?: boolean; missed?: boolean; end_reason?: string | null } | null | undefined,
): string;

export function isCallPromptExpired(
  tpl: { ttl_days?: number | string } | null | undefined,
  msgAtMs: number,
  nowMs: number,
): boolean;

export function isAudioCallButtonExpired(
  button: { type?: string; expires_in_days?: number | string } | null | undefined,
  msgAtMs: number,
  nowMs: number,
): boolean;

export function isValidDtmfTone(tone: string): boolean;

export function sdpHasVideoSection(sdp: string): boolean;

export interface TabClaimEntry {
  tab: string;
  at: number;
}

export function pruneTabClaims(
  claims: Record<string, TabClaimEntry> | null | undefined,
  nowMs: number,
  ttlMs?: number,
): Record<string, TabClaimEntry>;

export function canClaimSdpRequest(
  claims: Record<string, TabClaimEntry> | null | undefined,
  requestId: string,
  tabId: string,
  nowMs: number,
  ttlMs?: number,
): boolean;

export function deriveRemoteAnswerFromOffer(
  localOfferSdp: string,
  lastRemoteSdp: string,
): string;
