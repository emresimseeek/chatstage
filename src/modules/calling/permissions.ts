// Call permission state, limits, automatic callback grants and GET /{phone-number-id}/call_permissions.
// docs: business-messaging/whatsapp/calling/user-call-permissions.md
// docs: business-messaging/whatsapp/calling/reference.md#get-current-call-permission-state
// docs: business-messaging/whatsapp/calling.md#limits--per-business---whatsapp-user-pair-
import { missingParameter, resolveLocale, unknownObject } from '../../core/errors.ts';
import type { GraphObject, OutgoingResponse, RequestContext, SimContext } from '../../core/types.ts';
import { getActiveRestrictions } from './settings.ts';
import {
  findCustomerByWaId,
  getCallingSettings,
  getPermission,
  getPhoneObject,
  savePermission,
} from './store.ts';
import {
  CALL_PERM_CHECK_RATE_LIMIT,
  CALL_PERM_CHECK_RATE_WINDOW_MS,
  CONNECTED_CALLS_LIMIT_24H,
  DAY_MS,
  DAY_SEC,
  MAX_HISTORY_ENTRIES,
  PERM_REQ_LIMIT_PROD_24H,
  PERM_REQ_LIMIT_PROD_7D,
  PERM_REQ_LIMIT_SANDBOX_24H,
  PERM_REQ_LIMIT_SANDBOX_7D,
  PERM_TEMP_DURATION_SEC,
  UNANSWERED_REVOKE_PROD,
  UNANSWERED_REVOKE_SANDBOX,
  UNANSWERED_WARN_PROD,
  UNANSWERED_WARN_SANDBOX,
  WEEK_MS,
  callingError,
  callingNotEnabledError,
  isNonEmptyString,
  normalizeDigits,
  type CallPermissionState,
  type StoredPermission,
} from './types.ts';
import { sendCallPermissionReplyWebhook } from './webhooks.ts';

const checkRateBuckets = new Map<string, number[]>();

function isSandboxPhone(phone: GraphObject): boolean {
  return phone.fields.account_mode === 'SANDBOX';
}

function pruneTimestamps(list: readonly number[], cutoffMs: number, nowMs: number): number[] {
  return list.filter((ts) => Number.isFinite(ts) && ts >= cutoffMs && ts <= nowMs).slice(-MAX_HISTORY_ENTRIES);
}

/** Removes future rate/permission timestamps and caps temporary permission expiry after a clock rewind. */
export function clampCallingPermissionsOnRewind(ctx: SimContext, nowMs: number): void {
  const nowSec = Math.floor(nowMs / 1000);
  for (const [phoneId, list] of checkRateBuckets) {
    const kept = pruneTimestamps(list, nowMs - CALL_PERM_CHECK_RATE_WINDOW_MS, nowMs);
    if (kept.length > 0) checkRateBuckets.set(phoneId, kept);
    else checkRateBuckets.delete(phoneId);
  }
  for (const obj of ctx.store.listObjects('SimCallPermission', 500)) {
    const perm = obj.fields as unknown as StoredPermission;
    const req = pruneTimestamps(Array.isArray(perm.request_timestamps) ? perm.request_timestamps : [], nowMs - WEEK_MS, nowMs);
    const conn = pruneTimestamps(Array.isArray(perm.connected_call_timestamps) ? perm.connected_call_timestamps : [], nowMs - DAY_MS, nowMs);
    let changed = req.length !== (perm.request_timestamps?.length ?? 0) || conn.length !== (perm.connected_call_timestamps?.length ?? 0);
    perm.request_timestamps = req;
    perm.connected_call_timestamps = conn;
    if (perm.state === 'temporary' && perm.until !== null && perm.until > nowSec + PERM_TEMP_DURATION_SEC) {
      perm.until = nowSec + PERM_TEMP_DURATION_SEC;
      changed = true;
    }
    if (changed) savePermission(ctx, perm);
  }
}

function effectivePermission(ctx: SimContext, perm: StoredPermission): {
  state: CallPermissionState;
  until: number | null;
  changed: boolean;
} {
  if (perm.state === 'temporary' && perm.until !== null && perm.until <= ctx.clock.nowSeconds()) {
    return { state: 'none', until: null, changed: true };
  }
  return { state: perm.state, until: perm.until, changed: false };
}

function enforceCheckRateLimit(ctx: SimContext, phoneId: string): void {
  const nowMs = ctx.clock.nowMs();
  const bucket = pruneTimestamps(checkRateBuckets.get(phoneId) ?? [], nowMs - CALL_PERM_CHECK_RATE_WINDOW_MS, nowMs);
  if (bucket.length >= CALL_PERM_CHECK_RATE_LIMIT) {
    throw callingError(429, 613, 'Fetch Call Permission For Consumer Phone Number API Limit Hit');
  }
  bucket.push(nowMs);
  checkRateBuckets.set(phoneId, bucket);
}

export function resolveContactKey(ctx: SimContext, toOrId?: string, recipient?: string): string {
  const raw = isNonEmptyString(toOrId) ? toOrId.trim() : (isNonEmptyString(recipient) ? recipient.trim() : '');
  if (!raw) throw missingParameter('user_wa_id');
  const customer = findCustomerByWaId(ctx, raw);
  if (customer && typeof customer.fields.wa_id === 'string') {
    return normalizeDigits(customer.fields.wa_id) || raw;
  }
  return normalizeDigits(raw) || raw;
}

export function getRequestLimits(phone: GraphObject): { limit24h: number; limit7d: number } {
  if (isSandboxPhone(phone)) {
    return { limit24h: PERM_REQ_LIMIT_SANDBOX_24H, limit7d: PERM_REQ_LIMIT_SANDBOX_7D };
  }
  return { limit24h: PERM_REQ_LIMIT_PROD_24H, limit7d: PERM_REQ_LIMIT_PROD_7D };
}

function getUnansweredThresholds(phone: GraphObject): { warn: number; revoke: number } {
  if (isSandboxPhone(phone)) {
    return { warn: UNANSWERED_WARN_SANDBOX, revoke: UNANSWERED_REVOKE_SANDBOX };
  }
  return { warn: UNANSWERED_WARN_PROD, revoke: UNANSWERED_REVOKE_PROD };
}

function oldestExpirySec(timestamps: readonly number[], windowMs: number): number | undefined {
  if (timestamps.length === 0) return undefined;
  const sorted = [...timestamps].sort((a, b) => a - b);
  const oldest = sorted[0];
  return oldest !== undefined ? Math.ceil((oldest + windowMs) / 1000) : undefined;
}

export function handleGetCallPermissions(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const phoneId = pathParams.phoneId ?? '';
  const phone = getPhoneObject(ctx, phoneId);
  if (!phone) throw unknownObject(phoneId);

  const settings = getCallingSettings(phone);
  if (settings.status !== 'ENABLED') {
    throw callingNotEnabledError(resolveLocale(ctx.req));
  }
  enforceCheckRateLimit(ctx, phoneId);

  const userWaId = ctx.req.query.get('user_wa_id') ?? (typeof ctx.req.params.user_wa_id === 'string' ? ctx.req.params.user_wa_id : undefined);
  const recipient = ctx.req.query.get('recipient') ?? (typeof ctx.req.params.recipient === 'string' ? ctx.req.params.recipient : undefined);
  const contact = resolveContactKey(ctx, userWaId, recipient);

  const nowMs = ctx.clock.nowMs();
  const perm = getPermission(ctx, phoneId, contact);
  const eff = effectivePermission(ctx, perm);
  if (eff.changed) {
    perm.state = 'none';
    perm.until = null;
    savePermission(ctx, perm);
  }

  const req24h = pruneTimestamps(perm.request_timestamps, nowMs - DAY_MS, nowMs);
  const req7d = pruneTimestamps(perm.request_timestamps, nowMs - WEEK_MS, nowMs);
  const conn24h = pruneTimestamps(perm.connected_call_timestamps, nowMs - DAY_MS, nowMs);
  const { limit24h, limit7d } = getRequestLimits(phone);
  const restrictedBic = getActiveRestrictions(ctx, settings).some((r) => r.type === 'RESTRICTED_BUSINESS_INITIATED_CALLING');

  const isQualityMode = settings.call_permission_mode === 'ALLOW_UNLESS_PERMISSION_REVOKED';
  const apiStatus = isQualityMode && eff.state === 'none' && !perm.declined
    ? 'permanent'
    : (eff.state === 'none' ? 'no_permission' : eff.state);

  const canRequest = !restrictedBic && eff.state !== 'permanent' && req24h.length < limit24h && req7d.length < limit7d;
  const canStartCall = !restrictedBic
    && (eff.state === 'temporary' || eff.state === 'permanent' || (isQualityMode && !perm.declined))
    && conn24h.length < CONNECTED_CALLS_LIMIT_24H;

  const limit24Obj: Record<string, unknown> = { time_period: 'PT24H', max_allowed: limit24h, current_usage: req24h.length };
  if (req24h.length >= limit24h) limit24Obj.limit_expiration_time = oldestExpirySec(req24h, DAY_MS);
  const limit7Obj: Record<string, unknown> = { time_period: 'P7D', max_allowed: limit7d, current_usage: req7d.length };
  if (req7d.length >= limit7d) limit7Obj.limit_expiration_time = oldestExpirySec(req7d, WEEK_MS);
  const callLimitObj: Record<string, unknown> = { time_period: 'PT24H', max_allowed: CONNECTED_CALLS_LIMIT_24H, current_usage: conn24h.length };
  if (conn24h.length >= CONNECTED_CALLS_LIMIT_24H) callLimitObj.limit_expiration_time = oldestExpirySec(conn24h, DAY_MS);

  return {
    status: 200,
    body: {
      messaging_product: 'whatsapp',
      permission: {
        status: apiStatus,
        ...(apiStatus === 'temporary' && eff.until !== null ? { expiration_time: eff.until } : {}),
      },
      actions: [
        { action_name: 'send_call_permission_request', can_perform_action: canRequest, limits: [limit24Obj, limit7Obj] },
        { action_name: 'start_call', can_perform_action: canStartCall, limits: [callLimitObj] },
      ],
    },
  };
}

export function checkBusinessCallPermission(ctx: SimContext, phone: GraphObject, contact: string): void {
  const settings = getCallingSettings(phone);
  const nowMs = ctx.clock.nowMs();
  const perm = getPermission(ctx, phone.id, contact);
  const eff = effectivePermission(ctx, perm);
  if (eff.changed) {
    perm.state = 'none';
    perm.until = null;
    savePermission(ctx, perm);
  }
  const isQualityMode = settings.call_permission_mode === 'ALLOW_UNLESS_PERMISSION_REVOKED';
  const hasPermission = eff.state === 'temporary' || eff.state === 'permanent';
  if (isQualityMode) {
    if (perm.declined) {
      throw callingError(400, 138006, 'No approved call permission found', 'User declined or revoked call permission.');
    }
  } else if (!hasPermission) {
    throw callingError(400, 138006, 'No approved call permission found', 'Obtain temporary or permanent call permission before placing a business-initiated call.');
  }
  const conn24h = pruneTimestamps(perm.connected_call_timestamps, nowMs - DAY_MS, nowMs);
  if (conn24h.length >= CONNECTED_CALLS_LIMIT_24H) {
    const nextAt = oldestExpirySec(conn24h, DAY_MS) ?? ctx.clock.nowSeconds() + DAY_SEC;
    throw callingError(400, 138012, 'Business Initiated Calls Limit Hit', `Maximum ${CONNECTED_CALLS_LIMIT_24H} connected calls per 24h reached. Next call allowed at ${nextAt}.`);
  }
}

export function recordPermissionRequest(ctx: SimContext, phone: GraphObject, contact: string): StoredPermission {
  const settings = getCallingSettings(phone);
  if (settings.status !== 'ENABLED') {
    throw callingNotEnabledError();
  }
  if (getActiveRestrictions(ctx, settings).some((r) => r.type === 'RESTRICTED_BUSINESS_INITIATED_CALLING')) {
    throw callingError(400, 138014, 'Calling is temporarily disabled');
  }
  const nowMs = ctx.clock.nowMs();
  const perm = getPermission(ctx, phone.id, contact);
  const eff = effectivePermission(ctx, perm);
  if (eff.state === 'permanent') {
    throw callingError(400, 138017, "Call permission request can't be sent because a permanent permission already exists.");
  }
  const req24h = pruneTimestamps(perm.request_timestamps, nowMs - DAY_MS, nowMs);
  const req7d = pruneTimestamps(perm.request_timestamps, nowMs - WEEK_MS, nowMs);
  const { limit24h, limit7d } = getRequestLimits(phone);
  if (req24h.length >= limit24h || req7d.length >= limit7d) {
    throw callingError(400, 138009, 'Call Permission Request Limit Hit', `Limits: ${limit24h}/24h, ${limit7d}/7d.`);
  }
  perm.request_timestamps = [...req7d, nowMs];
  return savePermission(ctx, perm);
}

export function recordConnectedCall(ctx: SimContext, phone: GraphObject, contact: string, isBusinessInitiated: boolean): void {
  const nowMs = ctx.clock.nowMs();
  const perm = getPermission(ctx, phone.id, contact);
  // docs: calling/user-call-permissions.md ("These limits reset when any connected call is made")
  perm.request_timestamps = [];
  perm.unanswered_count = 0;
  perm.warning_sent = false;
  if (isBusinessInitiated) {
    const conn24h = pruneTimestamps(perm.connected_call_timestamps, nowMs - DAY_MS, nowMs);
    perm.connected_call_timestamps = [...conn24h, nowMs];
  }
  savePermission(ctx, perm);
}

export async function recordUnansweredBusinessCall(ctx: SimContext, phone: GraphObject, contact: string): Promise<void> {
  const perm = getPermission(ctx, phone.id, contact);
  perm.unanswered_count += 1;
  const { warn, revoke } = getUnansweredThresholds(phone);
  if (perm.unanswered_count >= warn && !perm.warning_sent) {
    perm.warning_sent = true;
    ctx.events.emit('calling.permission_warning', {
      business: phone.id,
      contact: perm.contact,
      unanswered_count: perm.unanswered_count,
    });
  }
  let revoked = false;
  if (perm.unanswered_count >= revoke && perm.state !== 'none') {
    perm.state = 'none';
    perm.until = null;
    perm.declined = true;
    revoked = true;
  }
  savePermission(ctx, perm);
  if (revoked) {
    await sendCallPermissionReplyWebhook(ctx, phone, {
      contact: perm.contact,
      response: 'reject',
      responseSource: 'automatic',
    });
  }
}

export async function grantAutomaticCallbackPermission(
  ctx: SimContext,
  phone: GraphObject,
  contact: string,
  callId: string,
): Promise<void> {
  const settings = getCallingSettings(phone);
  if (settings.callback_permission_status !== 'ENABLED') return;
  if (settings.call_permission_mode === 'ALLOW_UNLESS_PERMISSION_REVOKED') return;
  const perm = getPermission(ctx, phone.id, contact);
  if (perm.state === 'permanent') return;
  const untilSec = ctx.clock.nowSeconds() + PERM_TEMP_DURATION_SEC;
  perm.state = 'temporary';
  perm.until = untilSec;
  perm.declined = false;
  savePermission(ctx, perm);
  await sendCallPermissionReplyWebhook(ctx, phone, {
    contact: perm.contact,
    response: 'accept',
    isPermanent: false,
    expirationTimestampSec: untilSec,
    responseSource: 'automatic',
    contextId: callId,
  });
}

export async function setPermissionStateFromControl(
  ctx: SimContext,
  phone: GraphObject,
  contact: string,
  state: CallPermissionState,
  untilSec?: number | null,
  contextId?: string,
): Promise<StoredPermission> {
  const perm = getPermission(ctx, phone.id, contact);
  perm.state = state;
  perm.unanswered_count = 0;
  perm.warning_sent = false;
  if (state === 'permanent') {
    perm.until = null;
    perm.declined = false;
  } else if (state === 'temporary') {
    perm.until = typeof untilSec === 'number' && Number.isFinite(untilSec)
      ? Math.floor(untilSec)
      : ctx.clock.nowSeconds() + PERM_TEMP_DURATION_SEC;
    perm.declined = false;
  } else {
    perm.until = null;
    perm.declined = true;
  }
  const saved = savePermission(ctx, perm);
  await sendCallPermissionReplyWebhook(ctx, phone, {
    contact: saved.contact,
    response: state === 'none' ? 'reject' : 'accept',
    ...(state !== 'none' ? { isPermanent: state === 'permanent' } : {}),
    ...(state === 'temporary' && saved.until !== null ? { expirationTimestampSec: saved.until } : {}),
    responseSource: 'user_action',
    ...(contextId ? { contextId } : {}),
  });
  return saved;
}
