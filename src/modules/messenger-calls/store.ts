// Store persistence helpers for Messenger Calling objects.
import { authError, missingPermission, unknownObject } from '../../core/errors.ts';
import type { GraphObject, RequestContext, SimContext } from '../../core/types.ts';
import {
  DEFAULT_RING_TIMEOUT_MS,
  type MessengerCallPermission,
  type MessengerCallSettings,
  type MessengerCallSimSettings,
  type StoredMessengerCall,
} from './types.ts';

const CALL_OBJ_TYPE = 'MessengerCall';
const SETTINGS_OBJ_TYPE = 'MessengerCallSettings';
const SIM_SETTINGS_OBJ_TYPE = 'MessengerCallSimSettings';
const PERMISSION_OBJ_TYPE = 'MessengerCallPermission';

export const DEFAULT_CALL_SETTINGS: MessengerCallSettings = {
  audio_enabled: true,
  icon_enabled: true,
  video_enabled: true,
  call_routing: { ring_target: 'META' },
  call_hours: null,
};

export const DEFAULT_SIM_SETTINGS: MessengerCallSimSettings = {
  feature_enabled: true,
  country: 'Turkey',
  ring_timeout_ms: DEFAULT_RING_TIMEOUT_MS,
};

export function resolvePage(ctx: RequestContext, rawId: string): GraphObject {
  const token = ctx.token;
  if (!token) throw authError();
  const id = rawId === 'me' ? (token.pageId ?? token.userId ?? '') : rawId;
  const obj = id ? ctx.store.getObject(id) : null;
  if (!obj || obj.type !== 'Page') {
    throw unknownObject(rawId);
  }
  return obj;
}

export function assertPageMessagingAccess(ctx: RequestContext, page: GraphObject): void {
  const token = ctx.token;
  if (!token) throw authError();
  if (token.type === 'app') return;
  if (token.type === 'page' && token.pageId && token.pageId !== page.id) {
    throw missingPermission('pages_messaging');
  }
  const hasScope = token.scopes.includes('*') || token.scopes.includes('pages_messaging');
  if (!hasScope) {
    throw missingPermission('pages_messaging');
  }
}

export function getCall(ctx: SimContext, callId: string): StoredMessengerCall | null {
  const obj = ctx.store.getObject(callId);
  if (!obj || obj.type !== CALL_OBJ_TYPE) return null;
  return obj.fields as unknown as StoredMessengerCall;
}

export function saveCall(ctx: SimContext, call: StoredMessengerCall): void {
  const now = ctx.clock.nowMs();
  const existing = ctx.store.getObject(call.id);
  ctx.store.putObject({
    id: call.id,
    type: CALL_OBJ_TYPE,
    fields: call as unknown as Record<string, unknown>,
    created: existing?.created ?? call.started_at,
    updated: now,
    deleted: false,
  });
}

export function listCalls(ctx: SimContext, limit = 500): StoredMessengerCall[] {
  return ctx.store
    .listObjects(CALL_OBJ_TYPE, limit)
    .map((o) => o.fields as unknown as StoredMessengerCall)
    .sort((a, b) => b.started_at - a.started_at);
}

export function getCallSettings(ctx: SimContext, pageId: string): MessengerCallSettings {
  const obj = ctx.store.getObject(`msgr_call_settings_${pageId}`);
  if (!obj || obj.type !== SETTINGS_OBJ_TYPE) {
    return {
      ...DEFAULT_CALL_SETTINGS,
      call_routing: { ...DEFAULT_CALL_SETTINGS.call_routing },
      call_hours: null,
    };
  }
  const f = obj.fields as Partial<MessengerCallSettings>;
  return {
    audio_enabled: typeof f.audio_enabled === 'boolean' ? f.audio_enabled : true,
    icon_enabled: typeof f.icon_enabled === 'boolean' ? f.icon_enabled : true,
    video_enabled: typeof f.video_enabled === 'boolean' ? f.video_enabled : true,
    call_routing: f.call_routing && (f.call_routing.ring_target === 'META' || f.call_routing.ring_target === 'PARTNERS')
      ? { ring_target: f.call_routing.ring_target }
      : { ring_target: 'META' },
    call_hours: f.call_hours ?? null,
  };
}

export function saveCallSettings(ctx: SimContext, pageId: string, settings: MessengerCallSettings): void {
  const now = ctx.clock.nowMs();
  const id = `msgr_call_settings_${pageId}`;
  const existing = ctx.store.getObject(id);
  ctx.store.putObject({
    id,
    type: SETTINGS_OBJ_TYPE,
    fields: { id, page_id: pageId, ...settings },
    created: existing?.created ?? now,
    updated: now,
    deleted: false,
  });
}

export function getSimSettings(ctx: SimContext, pageId: string): MessengerCallSimSettings {
  const obj = ctx.store.getObject(`msgr_call_sim_settings_${pageId}`);
  if (!obj || obj.type !== SIM_SETTINGS_OBJ_TYPE) {
    return { ...DEFAULT_SIM_SETTINGS };
  }
  const f = obj.fields as Partial<MessengerCallSimSettings>;
  return {
    feature_enabled: typeof f.feature_enabled === 'boolean' ? f.feature_enabled : DEFAULT_SIM_SETTINGS.feature_enabled,
    country: typeof f.country === 'string' && f.country.trim() ? f.country.trim() : DEFAULT_SIM_SETTINGS.country,
    ring_timeout_ms: typeof f.ring_timeout_ms === 'number' && Number.isFinite(f.ring_timeout_ms) && f.ring_timeout_ms >= 100
      ? Math.round(f.ring_timeout_ms)
      : DEFAULT_SIM_SETTINGS.ring_timeout_ms,
  };
}

export function saveSimSettings(ctx: SimContext, pageId: string, settings: MessengerCallSimSettings): void {
  const now = ctx.clock.nowMs();
  const id = `msgr_call_sim_settings_${pageId}`;
  const existing = ctx.store.getObject(id);
  ctx.store.putObject({
    id,
    type: SIM_SETTINGS_OBJ_TYPE,
    fields: { id, page_id: pageId, ...settings },
    created: existing?.created ?? now,
    updated: now,
    deleted: false,
  });
}

function permissionId(pageId: string, psid: string): string {
  return `msgr_call_perm_${pageId}_${psid}`;
}

export function getStoredPermission(ctx: SimContext, pageId: string, psid: string): MessengerCallPermission {
  const obj = ctx.store.getObject(permissionId(pageId, psid));
  if (!obj || obj.type !== PERMISSION_OBJ_TYPE) {
    return { page_id: pageId, psid, state: 'none', until: null, request_timestamps: [] };
  }
  const f = obj.fields as Partial<MessengerCallPermission>;
  return {
    page_id: pageId,
    psid,
    state: f.state === 'temporary' || f.state === 'permanent' || f.state === 'declined' ? f.state : 'none',
    until: typeof f.until === 'number' && Number.isFinite(f.until) ? f.until : null,
    request_timestamps: Array.isArray(f.request_timestamps)
      ? f.request_timestamps.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
      : [],
  };
}

export function saveStoredPermission(ctx: SimContext, perm: MessengerCallPermission): void {
  const now = ctx.clock.nowMs();
  const id = permissionId(perm.page_id, perm.psid);
  const existing = ctx.store.getObject(id);
  ctx.store.putObject({
    id,
    type: PERMISSION_OBJ_TYPE,
    fields: { id, ...perm },
    created: existing?.created ?? now,
    updated: now,
    deleted: false,
  });
}

export function listStoredPermissions(ctx: SimContext, limit = 500): MessengerCallPermission[] {
  return ctx.store
    .listObjects(PERMISSION_OBJ_TYPE, limit)
    .map((o) => o.fields as unknown as MessengerCallPermission);
}
