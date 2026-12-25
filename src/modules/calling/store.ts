// Persistence helpers for the calling module backed solely by ctx.store objects (no SQL).
import type { GraphObject, SimContext } from '../../core/types.ts';
import {
  MAX_STORED_CALLS,
  defaultCallingSettings,
  normalizeDigits,
  type CallingSettings,
  type StoredCall,
  type StoredPermission,
} from './types.ts';

const CALL_TYPE = 'SimCall';
const PERMISSION_TYPE = 'SimCallPermission';

function permissionObjectId(business: string, contact: string): string {
  return `sim-callperm:${business}:${normalizeDigits(contact) || contact}`;
}

export function getPhoneObject(ctx: SimContext, phoneId: string): GraphObject | null {
  const obj = ctx.store.getObject(phoneId);
  if (!obj || obj.type !== 'WhatsAppBusinessPhoneNumber') return null;
  return obj;
}

export function findWabaIdForPhone(ctx: SimContext, phoneId: string): string {
  const wabas = ctx.store.listObjects('WhatsAppBusinessAccount', 200);
  for (const waba of wabas) {
    const phones = ctx.store.listConnected(waba.id, 'phone_numbers');
    if (phones.some((p) => p.id === phoneId)) {
      return waba.id;
    }
  }
  return phoneId;
}

export function findCustomerByWaId(ctx: SimContext, waIdOrBsuid: string): GraphObject | null {
  const normalized = normalizeDigits(waIdOrBsuid);
  const users = ctx.store.listObjects('User', 500);
  for (const user of users) {
    if (user.id === waIdOrBsuid) return user;
    const userWaId = typeof user.fields.wa_id === 'string' ? normalizeDigits(user.fields.wa_id) : '';
    if (normalized && userWaId === normalized) return user;
    if (typeof user.fields.bsuid === 'string' && user.fields.bsuid === waIdOrBsuid) return user;
    if (typeof user.fields.user_id === 'string' && user.fields.user_id === waIdOrBsuid) return user;
  }
  return null;
}

export function getCallingSettings(phone: GraphObject): CallingSettings {
  const allSettings = readPhoneSettingsEnvelope(phone);
  const raw = allSettings.calling;
  const base = defaultCallingSettings();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  const rec = raw as Partial<CallingSettings>;
  return {
    ...base,
    ...rec,
    call_hours: rec.call_hours ?? base.call_hours,
    sip: rec.sip ?? base.sip,
    audio: rec.audio ?? base.audio,
    voicemail: rec.voicemail ?? base.voicemail,
  };
}

export function readPhoneSettingsEnvelope(phone: GraphObject): Record<string, unknown> {
  const raw = phone.fields.settings;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return { ...(raw as Record<string, unknown>) };
  }
  return {};
}

export function savePhoneSettingsEnvelope(
  ctx: SimContext,
  phone: GraphObject,
  settings: Record<string, unknown>,
): GraphObject {
  const updated: GraphObject = {
    ...phone,
    fields: { ...phone.fields, settings, id: phone.id },
    updated: ctx.clock.nowMs(),
  };
  return ctx.store.putObject(updated);
}

export function saveCall(ctx: SimContext, call: StoredCall): StoredCall {
  const now = ctx.clock.nowMs();
  const existing = ctx.store.getObject(call.id);
  const fields: Record<string, unknown> = { ...call, id: call.id };
  const obj: GraphObject = {
    id: call.id,
    type: CALL_TYPE,
    fields,
    created: existing?.created ?? call.started_at,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(obj);
  return call;
}

export function getCall(ctx: SimContext, callId: string): StoredCall | null {
  const obj = ctx.store.getObject(callId);
  if (!obj || obj.type !== CALL_TYPE) return null;
  return obj.fields as unknown as StoredCall;
}

export function listCalls(ctx: SimContext): StoredCall[] {
  const objects = ctx.store.listObjects(CALL_TYPE, MAX_STORED_CALLS);
  const calls = objects.map((o) => o.fields as unknown as StoredCall);
  calls.sort((a, b) => b.started_at - a.started_at || b.id.localeCompare(a.id));
  return calls;
}

export function getPermission(ctx: SimContext, business: string, contact: string): StoredPermission {
  const key = normalizeDigits(contact) || contact;
  const id = permissionObjectId(business, key);
  const obj = ctx.store.getObject(id);
  if (!obj || obj.type !== PERMISSION_TYPE) {
    return {
      business,
      contact: key,
      state: 'none',
      until: null,
      declined: false,
      unanswered_count: 0,
      warning_sent: false,
      request_timestamps: [],
      connected_call_timestamps: [],
      quality_call_timestamps: [],
      updated_at: ctx.clock.nowMs(),
    };
  }
  return obj.fields as unknown as StoredPermission;
}

export function savePermission(ctx: SimContext, perm: StoredPermission): StoredPermission {
  const key = normalizeDigits(perm.contact) || perm.contact;
  const id = permissionObjectId(perm.business, key);
  const now = ctx.clock.nowMs();
  const normalized: StoredPermission = { ...perm, contact: key, updated_at: now };
  const existing = ctx.store.getObject(id);
  ctx.store.putObject({
    id,
    type: PERMISSION_TYPE,
    fields: { ...normalized, id },
    created: existing?.created ?? now,
    updated: now,
    deleted: false,
  });
  return normalized;
}
