// Messenger call permissions state, limits, expiry, and GET /{page}/messenger_call_permissions.
// docs: business-messaging/messenger-platform/calling/biz2consumer/check-permissions.md
// docs: business-messaging/messenger-platform/reference/page-messenger-call-permissions.md
import { missingParameter } from '../../core/errors.ts';
import type { OutgoingResponse, RequestContext, SimContext } from '../../core/types.ts';
import { isPageCallingEligible } from './settings.ts';
import {
  assertPageMessagingAccess,
  getCallSettings,
  getStoredPermission,
  listStoredPermissions,
  resolvePage,
  saveStoredPermission,
} from './store.ts';
import {
  DAY_MS,
  MAX_PERMISSION_REQUESTS_PER_DAY,
  PERMISSION_TTL_MS,
  isNonEmptyString,
  msgrCallError,
  type MessengerCallPermission,
  type PermissionControlState,
} from './types.ts';
import { emitPermissionReplyWebhook } from './webhooks.ts';

function pruneRequests(list: readonly number[], nowMs: number): number[] {
  const cutoff = nowMs - DAY_MS;
  return list.filter((ts) => Number.isFinite(ts) && ts >= cutoff && ts <= nowMs).slice(-20);
}

export function getEffectivePermission(ctx: SimContext, pageId: string, psid: string): {
  perm: MessengerCallPermission;
  hasPermission: boolean;
} {
  const nowMs = ctx.clock.nowMs();
  const perm = getStoredPermission(ctx, pageId, psid);
  const pruned = pruneRequests(perm.request_timestamps, nowMs);
  let changed = pruned.length !== perm.request_timestamps.length;
  perm.request_timestamps = pruned;
  if ((perm.state === 'temporary' || perm.state === 'permanent') && perm.until !== null && perm.until <= nowMs) {
    perm.state = 'none';
    perm.until = null;
    changed = true;
  }
  if (changed) saveStoredPermission(ctx, perm);
  const hasPermission = perm.state === 'temporary' || perm.state === 'permanent';
  return { perm, hasPermission };
}

export function grantImplicitPermission(ctx: SimContext, pageId: string, psid: string): void {
  const nowMs = ctx.clock.nowMs();
  const perm = getStoredPermission(ctx, pageId, psid);
  perm.state = 'permanent';
  perm.until = nowMs + PERMISSION_TTL_MS;
  perm.request_timestamps = pruneRequests(perm.request_timestamps, nowMs);
  saveStoredPermission(ctx, perm);
}

export function recordPermissionRequest(ctx: SimContext, pageId: string, psid: string): { allowed: boolean; count: number } {
  const nowMs = ctx.clock.nowMs();
  const perm = getStoredPermission(ctx, pageId, psid);
  const pruned = pruneRequests(perm.request_timestamps, nowMs);
  if (pruned.length >= MAX_PERMISSION_REQUESTS_PER_DAY) {
    perm.request_timestamps = pruned;
    saveStoredPermission(ctx, perm);
    return { allowed: false, count: pruned.length };
  }
  pruned.push(nowMs);
  perm.request_timestamps = pruned;
  saveStoredPermission(ctx, perm);
  return { allowed: true, count: pruned.length };
}

export async function setPermissionFromControl(
  ctx: SimContext,
  pageId: string,
  psid: string,
  state: PermissionControlState,
  untilMs?: number | null,
): Promise<MessengerCallPermission> {
  const nowMs = ctx.clock.nowMs();
  const perm = getStoredPermission(ctx, pageId, psid);
  perm.state = state;
  if (state === 'temporary' || state === 'permanent') {
    perm.until = typeof untilMs === 'number' && Number.isFinite(untilMs)
      ? untilMs
      : nowMs + PERMISSION_TTL_MS;
  } else {
    perm.until = null;
  }
  perm.request_timestamps = pruneRequests(perm.request_timestamps, nowMs);
  saveStoredPermission(ctx, perm);
  if (state === 'temporary' || state === 'permanent') {
    await emitPermissionReplyWebhook(ctx, pageId, psid, true, perm.until);
  } else if (state === 'declined') {
    await emitPermissionReplyWebhook(ctx, pageId, psid, false, null);
  }
  return perm;
}

export function clampPermissionsOnRewind(ctx: SimContext, nowMs: number): void {
  for (const perm of listStoredPermissions(ctx, 500)) {
    const pruned = pruneRequests(perm.request_timestamps, nowMs);
    let changed = pruned.length !== perm.request_timestamps.length;
    perm.request_timestamps = pruned;
    if (perm.until !== null && perm.until > nowMs + PERMISSION_TTL_MS) {
      perm.until = nowMs + PERMISSION_TTL_MS;
      changed = true;
    }
    if (changed) saveStoredPermission(ctx, perm);
  }
}

export function handleGetCallPermissions(
  ctx: RequestContext,
  params: Record<string, string>,
): OutgoingResponse {
  const page = resolvePage(ctx, params.pageId ?? 'me');
  assertPageMessagingAccess(ctx, page);
  const elig = isPageCallingEligible(ctx, page.id);
  if (!elig.eligible) {
    throw msgrCallError(400, 100, `(#100) Page is not eligible for Messenger Calling (${elig.reason}).`);
  }
  const settings = getCallSettings(ctx, page.id);
  if (!settings.audio_enabled) {
    throw msgrCallError(400, 100, '(#100) Audio calling is not enabled for this Page.');
  }
  const rawPsid = ctx.req.query.get('psid') ?? (isNonEmptyString(ctx.req.params.psid) ? ctx.req.params.psid : undefined);
  if (!rawPsid || !rawPsid.trim()) {
    throw missingParameter('psid');
  }
  const psid = rawPsid.trim();
  const { perm, hasPermission } = getEffectivePermission(ctx, page.id, psid);
  const usedToday = perm.request_timestamps.length;
  const canRequest = usedToday < MAX_PERMISSION_REQUESTS_PER_DAY;
  const permissionObj: Record<string, unknown> = hasPermission
    ? {
      status: 'HAS_PERMISSION',
      ...(perm.until !== null ? { expiration_time: Math.floor(perm.until / 1000) } : {}),
    }
    : { status: 'NO_PERMISSION' };

  return {
    status: 200,
    body: {
      data: [
        {
          permission: permissionObj,
          actions: [
            {
              action_name: 'send_call_permission_request',
              can_perform: canRequest,
              limits: [
                {
                  time_period: 'PT24H',
                  max_allowed: MAX_PERMISSION_REQUESTS_PER_DAY,
                  current_usage: usedToday,
                },
              ],
            },
            {
              action_name: 'start_call',
              can_perform: hasPermission,
            },
          ],
        },
      ],
    },
  };
}
