// Store-backed persistence helpers for WhatsApp state (no SQL outside src/core/store.ts).
// docs: business-messaging/whatsapp/business-scoped-user-ids.md
// docs: business-messaging/whatsapp/messages/send-messages.md
import { createHash } from 'node:crypto';
import type { GraphObject, SimContext } from '../../core/types.ts';
import type {
  WaBlockedUserEntry,
  WaChatRecord,
  WaContactRecord,
  WaFlowRecord,
  WaMediaMeta,
  WaMessageRecord,
  WaQrCodeRecord,
  WaSettings,
  WaTemplateRecord,
  WaUploadSession,
} from './types.ts';

export const SETTINGS_ID = 'wa_settings';
export const TYPE_CONTACT = 'WhatsAppContact';
export const TYPE_CHAT = 'WhatsAppChat';
export const TYPE_MESSAGE = 'WhatsAppMessage';
export const TYPE_MEDIA = 'WhatsAppMedia';
export const TYPE_UPLOAD_SESSION = 'WhatsAppUploadSession';
export const TYPE_TEMPLATE = 'WhatsAppBusinessHSM';
export const TYPE_QR = 'WhatsAppQRCode';
export const TYPE_FLOW = 'WhatsAppExtension';
export const TYPE_PHONE = 'WhatsAppBusinessPhoneNumber';
export const TYPE_WABA = 'WhatsAppBusinessAccount';

export const CUSTOMER_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
export const FIVE_MINUTES_MS = 5 * 60 * 1000;

export const DEFAULT_SETTINGS: WaSettings = {
  delivery: 'auto',
  delivered_after_ms: 0,
  read: 'manual',
  unlucky_order: false,
  status_version: 'v24',
  parent_bsuid_enabled: false,
  identity_check_enabled: false,
  free_tier_remaining: 1000,
  rate_limit_per_min: 0,
  pair_limit_per_6s: 0,
  business_health_state: 'ok',
  auto_approve_templates: false,
};

export function normalizeDigits(raw: string): string {
  return raw.replace(/[^\d]/g, '');
}

export function isBsuid(value: string): boolean {
  return /^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/.test(value);
}

export function isParentBsuid(value: string): boolean {
  return /^[A-Z]{2}\.ENT\.[A-Za-z0-9]{1,128}$/.test(value);
}

export function makeBsuid(waId: string, countryCode = 'US'): string {
  const hash = createHash('sha256').update(`bsuid:${waId}`).digest('hex').slice(0, 18);
  const digits = BigInt(`0x${hash}`).toString().slice(0, 20);
  return `${countryCode}.${digits}`;
}

export function makeParentBsuid(waId: string, countryCode = 'US'): string {
  const hash = createHash('sha256').update(`parent:${waId}`).digest('hex').slice(0, 18);
  const digits = BigInt(`0x${hash}`).toString().slice(0, 20);
  return `${countryCode}.ENT.${digits}`;
}

export function makeIdentityHash(waId: string): string {
  return createHash('sha256').update(`identity:${waId}`).digest('base64').slice(0, 12);
}

export function makeWamid(ctx: SimContext, waId: string): string {
  const seed = `${waId}:${ctx.ids.nextId()}`;
  return `wamid.${Buffer.from(seed, 'utf8').toString('base64url')}`;
}

function putMetaObject(ctx: SimContext, id: string, type: string, data: Record<string, unknown>): void {
  const now = ctx.clock.nowMs();
  const existing = ctx.store.getObject(id, true);
  ctx.store.putObject({
    id,
    type,
    fields: { ...data, id },
    created: existing?.created ?? now,
    updated: now,
    deleted: false,
  });
}

export function getSettings(ctx: SimContext): WaSettings {
  const obj = ctx.store.getObject(SETTINGS_ID);
  if (!obj) return { ...DEFAULT_SETTINGS };
  return { ...DEFAULT_SETTINGS, ...(obj.fields as Partial<WaSettings>) };
}

export function saveSettings(ctx: SimContext, patch: Partial<WaSettings>): WaSettings {
  const next: WaSettings = { ...getSettings(ctx), ...patch };
  putMetaObject(ctx, SETTINGS_ID, 'WhatsAppSettings', next as unknown as Record<string, unknown>);
  return next;
}

export function findWabaForPhone(ctx: SimContext, phoneId: string): GraphObject | null {
  const wabas = ctx.store.listObjects(TYPE_WABA, 100);
  for (const waba of wabas) {
    const phones = ctx.store.listConnected(waba.id, 'phone_numbers');
    if (phones.some((p) => p.id === phoneId)) {
      return waba;
    }
  }
  return wabas[0] ?? null;
}

export function findBusinessForWaba(ctx: SimContext, wabaId: string): GraphObject | null {
  const businesses = ctx.store.listObjects('Business', 100);
  for (const biz of businesses) {
    const wabas = ctx.store.listConnected(biz.id, 'owned_whatsapp_business_accounts');
    if (wabas.some((w) => w.id === wabaId)) {
      return biz;
    }
  }
  return businesses[0] ?? null;
}

export function listContacts(ctx: SimContext): WaContactRecord[] {
  return ctx.store.listObjects(TYPE_CONTACT, 500).map((o) => o.fields as unknown as WaContactRecord);
}

export function saveContact(ctx: SimContext, contact: WaContactRecord): WaContactRecord {
  putMetaObject(ctx, contact.id, TYPE_CONTACT, contact as unknown as Record<string, unknown>);
  return contact;
}

export function resolveContact(ctx: SimContext, identifier: string): WaContactRecord | null {
  const contacts = listContacts(ctx);
  if (isBsuid(identifier)) {
    return contacts.find((c) => c.user_id === identifier || c.parent_user_id === identifier) ?? null;
  }
  const digits = normalizeDigits(identifier);
  return (
    contacts.find((c) => c.id === identifier || c.wa_id === digits || normalizeDigits(c.phone) === digits) ?? null
  );
}

export function ensureContact(ctx: SimContext, identifier: string, name?: string): WaContactRecord {
  const existing = resolveContact(ctx, identifier);
  if (existing) return existing;
  if (isBsuid(identifier)) {
    const fakeWa = normalizeDigits(identifier).slice(0, 12) || '15550199999';
    const created: WaContactRecord = {
      id: identifier,
      wa_id: fakeWa,
      phone: `+${fakeWa}`,
      name: name ?? `Customer ${identifier.slice(-4)}`,
      handle: identifier,
      picture: '',
      user_id: isParentBsuid(identifier) ? makeBsuid(fakeWa) : identifier,
      parent_user_id: isParentBsuid(identifier) ? identifier : makeParentBsuid(fakeWa),
      identity_key_hash: makeIdentityHash(fakeWa),
    };
    return saveContact(ctx, created);
  }
  const waId = normalizeDigits(identifier);
  const created: WaContactRecord = {
    id: waId,
    wa_id: waId,
    phone: identifier.startsWith('+') ? identifier : `+${waId}`,
    name: name ?? `Customer ${waId.slice(-4)}`,
    handle: `+${waId}`,
    picture: '',
    user_id: makeBsuid(waId),
    parent_user_id: makeParentBsuid(waId),
    identity_key_hash: makeIdentityHash(waId),
  };
  return saveContact(ctx, created);
}

export function chatObjectId(businessId: string, contactId: string): string {
  return `wa_chat:${businessId}:${contactId}`;
}

export function getChat(ctx: SimContext, businessId: string, contactId: string): WaChatRecord {
  const id = chatObjectId(businessId, contactId);
  const obj = ctx.store.getObject(id);
  if (obj) return obj.fields as unknown as WaChatRecord;
  return {
    id,
    business: businessId,
    contact: contactId,
    last_inbound_at: null,
    unread: 0,
    free_entry_point_until: null,
    pair_send_timestamps: [],
    customer_typing: false,
    business_typing: false,
  };
}

export function saveChat(ctx: SimContext, chat: WaChatRecord): WaChatRecord {
  putMetaObject(ctx, chat.id, TYPE_CHAT, chat as unknown as Record<string, unknown>);
  return chat;
}

export function listChatsForBusiness(ctx: SimContext, businessId: string): WaChatRecord[] {
  return ctx.store
    .listObjects(TYPE_CHAT, 500)
    .map((o) => o.fields as unknown as WaChatRecord)
    .filter((c) => c.business === businessId);
}

export function saveMessage(ctx: SimContext, msg: WaMessageRecord): WaMessageRecord {
  putMetaObject(ctx, msg.id, TYPE_MESSAGE, msg as unknown as Record<string, unknown>);
  return msg;
}

export function getMessage(ctx: SimContext, messageId: string): WaMessageRecord | null {
  const obj = ctx.store.getObject(messageId);
  if (!obj || obj.type !== TYPE_MESSAGE) return null;
  return obj.fields as unknown as WaMessageRecord;
}

export function listMessagesForChat(ctx: SimContext, businessId: string, contactId: string): WaMessageRecord[] {
  return ctx.store
    .listObjects(TYPE_MESSAGE, 2000)
    .map((o) => o.fields as unknown as WaMessageRecord)
    .filter((m) => m.business === businessId && m.contact === contactId)
    .sort((a, b) => a.at - b.at);
}

export function listAllOutboundSince(ctx: SimContext, businessId: string, sinceMs: number, nowMs = ctx.clock.nowMs()): number {
  return ctx.store
    .listObjects(TYPE_MESSAGE, 2000)
    .map((o) => o.fields as unknown as WaMessageRecord)
    .filter((m) => m.business === businessId && m.direction === 'out' && m.at >= sinceMs && m.at <= nowMs).length;
}

export function saveMediaMeta(ctx: SimContext, meta: WaMediaMeta): WaMediaMeta {
  putMetaObject(ctx, meta.id, TYPE_MEDIA, meta as unknown as Record<string, unknown>);
  return meta;
}

export function getMediaMeta(ctx: SimContext, mediaId: string): WaMediaMeta | null {
  const obj = ctx.store.getObject(mediaId);
  if (!obj || obj.type !== TYPE_MEDIA) return null;
  return obj.fields as unknown as WaMediaMeta;
}

export function deleteMediaMeta(ctx: SimContext, mediaId: string): boolean {
  return ctx.store.deleteObject(mediaId, ctx.clock.nowMs());
}

export function saveUploadSession(ctx: SimContext, session: WaUploadSession): WaUploadSession {
  putMetaObject(ctx, session.id, TYPE_UPLOAD_SESSION, session as unknown as Record<string, unknown>);
  return session;
}

export function getUploadSession(ctx: SimContext, sessionId: string): WaUploadSession | null {
  const obj = ctx.store.getObject(sessionId);
  if (!obj || obj.type !== TYPE_UPLOAD_SESSION) return null;
  return obj.fields as unknown as WaUploadSession;
}

export function listTemplates(ctx: SimContext, wabaId: string): WaTemplateRecord[] {
  return ctx.store
    .listConnected(wabaId, 'message_templates')
    .filter((o) => o.type === TYPE_TEMPLATE && !o.deleted)
    .map((o) => o.fields as unknown as WaTemplateRecord);
}

export function getTemplate(ctx: SimContext, templateId: string): WaTemplateRecord | null {
  const obj = ctx.store.getObject(templateId);
  if (!obj || obj.type !== TYPE_TEMPLATE) return null;
  return obj.fields as unknown as WaTemplateRecord;
}

export function saveTemplate(ctx: SimContext, tpl: WaTemplateRecord): WaTemplateRecord {
  putMetaObject(ctx, tpl.id, TYPE_TEMPLATE, tpl as unknown as Record<string, unknown>);
  ctx.store.connect(tpl.waba_id, 'message_templates', tpl.id);
  return tpl;
}

export function getBlockedUsers(phone: GraphObject): WaBlockedUserEntry[] {
  const raw = phone.fields.blocked_users;
  return Array.isArray(raw) ? (raw as WaBlockedUserEntry[]) : [];
}

export function setBlockedUsers(ctx: SimContext, phone: GraphObject, list: WaBlockedUserEntry[]): void {
  ctx.store.putObject({
    ...phone,
    fields: { ...phone.fields, blocked_users: list, id: phone.id },
    updated: ctx.clock.nowMs(),
  });
}

export function isContactBlocked(phone: GraphObject, contact: WaContactRecord): boolean {
  return getBlockedUsers(phone).some(
    (u) =>
      (u.wa_id !== undefined && u.wa_id === contact.wa_id) ||
      (u.user_id !== undefined && (u.user_id === contact.user_id || u.user_id === contact.parent_user_id)),
  );
}

/** Per-number allowed-recipients check for test/sandbox numbers (off by default). */
export function isRecipientAllowed(phone: GraphObject, recipient: string, waId?: string): boolean {
  if (phone.fields.allowed_recipients_enabled !== true) {
    return true;
  }
  const rawList = Array.isArray(phone.fields.allowed_recipients) ? phone.fields.allowed_recipients : [];
  const allowedDigits = new Set(rawList.map((entry) => normalizeDigits(String(entry))).filter(Boolean));
  const allowedExact = new Set(rawList.map((entry) => String(entry).trim()).filter(Boolean));
  if (allowedExact.has(recipient.trim())) return true;
  const digits = normalizeDigits(recipient);
  if (digits && allowedDigits.has(digits)) return true;
  if (waId && allowedDigits.has(normalizeDigits(waId))) return true;
  return false;
}

export function listQrCodes(ctx: SimContext, phoneId: string): WaQrCodeRecord[] {
  return ctx.store
    .listConnected(phoneId, 'message_qrdls')
    .filter((o) => o.type === TYPE_QR && !o.deleted)
    .map((o) => o.fields as unknown as WaQrCodeRecord);
}

export function saveQrCode(ctx: SimContext, qr: WaQrCodeRecord): WaQrCodeRecord {
  putMetaObject(ctx, `wa_qr:${qr.code}`, TYPE_QR, qr as unknown as Record<string, unknown>);
  ctx.store.connect(qr.phone_id, 'message_qrdls', `wa_qr:${qr.code}`);
  return qr;
}

export function deleteQrCode(ctx: SimContext, phoneId: string, code: string): boolean {
  const id = `wa_qr:${code}`;
  ctx.store.disconnect(phoneId, 'message_qrdls', id);
  return ctx.store.deleteObject(id, ctx.clock.nowMs());
}

/** Clamps future windows and removes future rolling-window timestamps after a clock rewind; sent messages keep their time. */
export function clampWhatsappClockRewind(ctx: SimContext, nowMs: number): void {
  const fepMax = nowMs + 72 * 60 * 60 * 1000;
  for (const obj of ctx.store.listObjects(TYPE_CHAT, 500)) {
    const chat = obj.fields as unknown as WaChatRecord;
    let changed = false;
    if (chat.last_inbound_at !== null && chat.last_inbound_at > nowMs) { chat.last_inbound_at = nowMs; changed = true; }
    if (typeof chat.free_entry_point_until === 'number' && chat.free_entry_point_until > fepMax) { chat.free_entry_point_until = fepMax; changed = true; }
    const pair = Array.isArray(chat.pair_send_timestamps) ? chat.pair_send_timestamps.filter((t) => Number.isFinite(t) && t > nowMs - 6000 && t <= nowMs) : [];
    if (Array.isArray(chat.pair_send_timestamps) && pair.length !== chat.pair_send_timestamps.length) { chat.pair_send_timestamps = pair; changed = true; }
    if (changed) saveChat(ctx, chat);
  }
  for (const obj of ctx.store.listObjects(TYPE_TEMPLATE, 500)) {
    const tpl = obj.fields as unknown as WaTemplateRecord;
    const edits = Array.isArray(tpl.edit_timestamps) ? tpl.edit_timestamps.filter((t) => Number.isFinite(t) && t > nowMs - THIRTY_DAYS_MS && t <= nowMs) : [];
    if (Array.isArray(tpl.edit_timestamps) && edits.length !== tpl.edit_timestamps.length) saveTemplate(ctx, { ...tpl, edit_timestamps: edits });
  }
  for (const obj of ctx.store.listObjects('WhatsAppPortfolioUsage', 500)) {
    const f = obj.fields as { entries?: Array<{ contactId: string; phoneId: string; at: number }>; eligible_since_ms?: number | null };
    const entries = Array.isArray(f.entries) ? f.entries.filter((e) => Number.isFinite(e.at) && e.at > nowMs - THIRTY_DAYS_MS && e.at <= nowMs) : [];
    const eligible = typeof f.eligible_since_ms === 'number' && f.eligible_since_ms > nowMs ? nowMs : (f.eligible_since_ms ?? null);
    if ((Array.isArray(f.entries) && entries.length !== f.entries.length) || eligible !== (f.eligible_since_ms ?? null)) {
      ctx.store.putObject({ ...obj, fields: { ...obj.fields, entries, eligible_since_ms: eligible }, updated: nowMs });
    }
  }
  for (const obj of ctx.store.listObjects(TYPE_MEDIA, 1000)) {
    const meta = obj.fields as unknown as WaMediaMeta;
    const maxExp = nowMs + (meta.source === 'inbound' ? SEVEN_DAYS_MS : THIRTY_DAYS_MS);
    let changed = false;
    const nextExp = meta.expires_at > maxExp ? maxExp : meta.expires_at;
    if (nextExp !== meta.expires_at) changed = true;
    const nextTokens: Record<string, number> = {};
    for (const [k, exp] of Object.entries(meta.download_tokens ?? {})) {
      const clamped = Math.min(exp, nowMs + FIVE_MINUTES_MS);
      if (clamped !== exp) changed = true;
      if (clamped > nowMs) nextTokens[k] = clamped;
    }
    if (changed) saveMediaMeta(ctx, { ...meta, expires_at: nextExp, download_tokens: nextTokens });
  }
  for (const obj of ctx.store.listObjects(TYPE_UPLOAD_SESSION, 500)) {
    const session = obj.fields as unknown as WaUploadSession;
    if (session.created_at > nowMs) saveUploadSession(ctx, { ...session, created_at: nowMs });
  }
}

export function listFlows(ctx: SimContext, wabaId: string): WaFlowRecord[] {
  return ctx.store
    .listConnected(wabaId, 'flows')
    .filter((o) => o.type === TYPE_FLOW && !o.deleted)
    .map((o) => o.fields as unknown as WaFlowRecord);
}

export function getFlow(ctx: SimContext, flowId: string): WaFlowRecord | null {
  const obj = ctx.store.getObject(flowId);
  if (!obj || obj.type !== TYPE_FLOW) return null;
  return obj.fields as unknown as WaFlowRecord;
}

export function saveFlow(ctx: SimContext, flow: WaFlowRecord): WaFlowRecord {
  putMetaObject(ctx, flow.id, TYPE_FLOW, flow as unknown as Record<string, unknown>);
  ctx.store.connect(flow.waba_id, 'flows', flow.id);
  return flow;
}
