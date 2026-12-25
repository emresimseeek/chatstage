// State management helpers over SimStore (no SQL) for Messenger Platform.
// docs: business-messaging/messenger-platform/send-messages.md
// docs: business-messaging/messenger-platform/conversations.md
import { unknownObject } from '../../core/errors.ts';
import type { GraphObject, RequestContext, SimContext } from '../../core/types.ts';
import { toAbsoluteUrl } from '../../core/url.ts';
import { messengerPermissionDenied, pageAccessTokenRequired } from './errors.ts';
import {
  MESSENGER_LIMITS,
  type MessengerMessageRecord,
  type MessengerProfileData,
  type MessengerSettings,
  type MessengerThreadRecord,
  type ReusableAttachmentRecord,
} from './types.ts';

export const DEFAULT_SETTINGS: MessengerSettings = {
  delivery: 'auto',
  delivered_after_ms: 0,
  read: 'manual',
  sticker_transition_dual_attachment: true,
  enforce_window: true,
};

export function settingsObjectId(pageId: string): string {
  return `msgr_settings_${pageId}`;
}

export function profileObjectId(pageId: string): string {
  return `msgr_profile_${pageId}`;
}

export function userSettingsObjectId(pageId: string, psid: string): string {
  return `msgr_userset_${pageId}_${psid}`;
}

export function appRolesObjectId(pageId: string): string {
  return `msgr_roles_${pageId}`;
}

export function formatGraphTime(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+0000');
}

export function resolvePage(ctx: RequestContext, idOrMe: string): GraphObject {
  const targetId = idOrMe === 'me'
    ? (ctx.token?.type === 'page' && ctx.token.pageId ? ctx.token.pageId : '')
    : idOrMe;
  if (!targetId) {
    throw pageAccessTokenRequired();
  }
  const obj = ctx.store.getObject(targetId);
  if (!obj) {
    throw unknownObject(targetId);
  }
  if (obj.type === 'IGUser') {
    const pages = ctx.store.listObjects('Page', 200);
    const linked = pages.find((p) => p.fields.instagram_business_account === obj.id);
    if (linked) return linked;
  }
  return obj;
}

export function assertMessagingAccess(ctx: RequestContext, page: GraphObject): void {
  const token = ctx.token;
  // Observed on the real API, December 2026: Page messaging edges require a Page Access Token.
  if (!token || token.type !== 'page') {
    throw pageAccessTokenRequired();
  }
  if (token.pageId && token.pageId !== page.id) {
    throw messengerPermissionDenied('pages_messaging');
  }
  if (!token.scopes.includes('*') && !token.scopes.includes('pages_messaging')) {
    throw messengerPermissionDenied('pages_messaging');
  }
}

export function getSettings(ctx: SimContext, pageId: string): MessengerSettings {
  const obj = ctx.store.getObject(settingsObjectId(pageId));
  if (!obj) return { ...DEFAULT_SETTINGS };
  return {
    delivery: obj.fields.delivery === 'manual' ? 'manual' : 'auto',
    delivered_after_ms: typeof obj.fields.delivered_after_ms === 'number' ? obj.fields.delivered_after_ms : 0,
    read: obj.fields.read === 'auto' ? 'auto' : 'manual',
    sticker_transition_dual_attachment: obj.fields.sticker_transition_dual_attachment !== false,
    enforce_window: obj.fields.enforce_window !== false,
  };
}

export function saveSettings(ctx: SimContext, pageId: string, patch: Partial<MessengerSettings>): MessengerSettings {
  const current = getSettings(ctx, pageId);
  const next: MessengerSettings = {
    delivery: patch.delivery === 'manual' || patch.delivery === 'auto' ? patch.delivery : current.delivery,
    delivered_after_ms: typeof patch.delivered_after_ms === 'number' && patch.delivered_after_ms >= 0
      ? Math.min(patch.delivered_after_ms, 60_000)
      : current.delivered_after_ms,
    read: patch.read === 'auto' || patch.read === 'manual' ? patch.read : current.read,
    sticker_transition_dual_attachment: typeof patch.sticker_transition_dual_attachment === 'boolean'
      ? patch.sticker_transition_dual_attachment
      : current.sticker_transition_dual_attachment,
    enforce_window: typeof patch.enforce_window === 'boolean' ? patch.enforce_window : current.enforce_window,
  };
  const now = ctx.clock.nowMs();
  const id = settingsObjectId(pageId);
  const existing = ctx.store.getObject(id);
  ctx.store.putObject({
    id,
    type: 'MessengerSettings',
    fields: { ...next, id, page_id: pageId },
    created: existing?.created ?? now,
    updated: now,
    deleted: false,
  });
  return next;
}

export function getMessengerProfile(ctx: SimContext, pageId: string): MessengerProfileData {
  const obj = ctx.store.getObject(profileObjectId(pageId));
  if (!obj) return { subject_to_new_eu_privacy_rules: false };
  const out: MessengerProfileData = { subject_to_new_eu_privacy_rules: Boolean(obj.fields.subject_to_new_eu_privacy_rules) };
  if (obj.fields.get_started && typeof obj.fields.get_started === 'object') {
    out.get_started = obj.fields.get_started as { payload: string };
  }
  if (Array.isArray(obj.fields.greeting)) out.greeting = obj.fields.greeting as Array<{ locale: string; text: string }>;
  if (Array.isArray(obj.fields.ice_breakers)) out.ice_breakers = obj.fields.ice_breakers;
  if (Array.isArray(obj.fields.persistent_menu)) out.persistent_menu = obj.fields.persistent_menu as Array<Record<string, unknown>>;
  if (Array.isArray(obj.fields.whitelisted_domains)) out.whitelisted_domains = obj.fields.whitelisted_domains as string[];
  if (typeof obj.fields.account_linking_url === 'string') out.account_linking_url = obj.fields.account_linking_url;
  if (Array.isArray(obj.fields.commands)) out.commands = obj.fields.commands as Array<Record<string, unknown>>;
  return out;
}

export function saveMessengerProfile(ctx: SimContext, pageId: string, patch: Record<string, unknown>): void {
  const now = ctx.clock.nowMs();
  const id = profileObjectId(pageId);
  const existing = ctx.store.getObject(id);
  const merged = { ...(existing?.fields ?? {}), ...patch, id, page_id: pageId };
  ctx.store.putObject({
    id,
    type: 'MessengerProfile',
    fields: merged,
    created: existing?.created ?? now,
    updated: now,
    deleted: false,
  });
}

export function getOrCreateContact(
  ctx: SimContext,
  psid: string,
  initial?: { name?: string; first_name?: string; last_name?: string; profile_pic?: string; locale?: string; timezone?: number; gender?: string; phone_account?: boolean },
): GraphObject {
  const existing = ctx.store.getObject(psid);
  if (existing) {
    if (existing.fields.messenger_opted_in !== true && initial) {
      const updated: GraphObject = {
        ...existing,
        fields: { ...existing.fields, ...initial, messenger_opted_in: true },
        updated: ctx.clock.nowMs(),
      };
      ctx.store.putObject(updated);
      return updated;
    }
    return existing;
  }
  const now = ctx.clock.nowMs();
  const fullName = initial?.name ?? [initial?.first_name, initial?.last_name].filter(Boolean).join(' ').trim();
  const parts = fullName.split(/\s+/).filter(Boolean);
  const firstName = initial?.first_name ?? parts[0] ?? 'Customer';
  const lastName = initial?.last_name ?? (parts.length > 1 ? parts.slice(1).join(' ') : 'Example');
  const displayName = fullName || `${firstName} ${lastName}`;
  const obj: GraphObject = {
    id: psid,
    type: 'User',
    fields: {
      id: psid,
      name: displayName,
      first_name: firstName,
      last_name: lastName,
      profile_pic: initial?.profile_pic ?? '',
      locale: initial?.locale ?? 'en_US',
      timezone: initial?.timezone ?? 0,
      gender: initial?.gender ?? 'unknown',
      messenger_opted_in: true,
      messenger_contact: true,
      phone_account: initial?.phone_account === true,
    },
    created: now,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(obj);
  return obj;
}

export function listMessengerContacts(ctx: SimContext): GraphObject[] {
  return ctx.store.listObjects('User', 500);
}

export function getThreadId(pageId: string, contactId: string, platform: 'messenger' | 'instagram' = 'messenger'): string {
  return platform === 'instagram' ? `t_ig_${pageId}_${contactId}` : `t_${pageId}_${contactId}`;
}

export function getThread(ctx: SimContext, pageId: string, contactId: string, platform: 'messenger' | 'instagram' = 'messenger'): MessengerThreadRecord | null {
  const obj = ctx.store.getObject(getThreadId(pageId, contactId, platform));
  if (!obj) return null;
  return objToThread(obj);
}

export function getOrCreateThread(
  ctx: SimContext,
  pageId: string,
  contactId: string,
  platform: 'messenger' | 'instagram' = 'messenger',
): MessengerThreadRecord {
  const id = getThreadId(pageId, contactId, platform);
  const existing = ctx.store.getObject(id);
  if (existing) return objToThread(existing);
  const now = ctx.clock.nowMs();
  const thread: MessengerThreadRecord = {
    id,
    page_id: pageId,
    contact_id: contactId,
    platform,
    updated_at: now,
    unread: 0,
    last_customer_message_at: null,
    window_open_until: null,
    last_ad_referral_at: null,
    delivery_watermark: 0,
    read_watermark: 0,
    owner_app_id: null,
    owner_expiration: null,
    folder: 'inbox',
  };
  saveThread(ctx, thread);
  ctx.store.connect(pageId, 'conversations', id);
  return thread;
}

export function saveThread(ctx: SimContext, thread: MessengerThreadRecord): void {
  const existing = ctx.store.getObject(thread.id);
  ctx.store.putObject({
    id: thread.id,
    type: 'UnifiedThread',
    fields: {
      ...thread,
      updated_time: formatGraphTime(thread.updated_at),
    },
    created: existing?.created ?? thread.updated_at,
    updated: thread.updated_at,
    deleted: false,
  });
}

export function listThreadsForPage(ctx: SimContext, pageId: string, platform?: string, userId?: string): MessengerThreadRecord[] {
  const items = ctx.store.listConnected(pageId, 'conversations')
    .filter((o) => o.type === 'UnifiedThread')
    .map(objToThread)
    .filter((t) => (!platform || t.platform === platform) && (!userId || t.contact_id === userId));
  items.sort((a, b) => b.updated_at - a.updated_at);
  return items;
}

function objToThread(obj: GraphObject): MessengerThreadRecord {
  const f = obj.fields;
  return {
    id: obj.id,
    page_id: String(f.page_id ?? ''),
    contact_id: String(f.contact_id ?? ''),
    platform: f.platform === 'instagram' ? 'instagram' : 'messenger',
    updated_at: typeof f.updated_at === 'number' ? f.updated_at : obj.updated,
    unread: typeof f.unread === 'number' ? f.unread : 0,
    last_customer_message_at: typeof f.last_customer_message_at === 'number' ? f.last_customer_message_at : null,
    window_open_until: typeof f.window_open_until === 'number' ? f.window_open_until : null,
    last_ad_referral_at: typeof f.last_ad_referral_at === 'number' ? f.last_ad_referral_at : null,
    delivery_watermark: typeof f.delivery_watermark === 'number' ? f.delivery_watermark : 0,
    read_watermark: typeof f.read_watermark === 'number' ? f.read_watermark : 0,
    owner_app_id: typeof f.owner_app_id === 'string' ? f.owner_app_id : null,
    owner_expiration: typeof f.owner_expiration === 'number' ? f.owner_expiration : null,
    folder: typeof f.folder === 'string' ? f.folder : 'inbox',
  };
}

export function saveMessage(ctx: SimContext, msg: MessengerMessageRecord): void {
  const existing = ctx.store.getObject(msg.id);
  ctx.store.putObject({
    id: msg.id,
    type: 'MessengerMessage',
    fields: {
      ...msg,
      id: msg.id,
      created_time: formatGraphTime(msg.at),
      message: msg.text ?? '',
    },
    created: existing?.created ?? msg.at,
    updated: ctx.clock.nowMs(),
    deleted: false,
  });
  if (!existing) {
    ctx.store.connect(msg.thread_id, 'messages', msg.id);
  }
}

export function getMessage(ctx: SimContext, id: string): MessengerMessageRecord | null {
  const obj = ctx.store.getObject(id);
  if (!obj || obj.type !== 'MessengerMessage') return null;
  return objToMessage(obj);
}

export function listMessagesForThread(ctx: SimContext, threadId: string, limit = 100): MessengerMessageRecord[] {
  const capped = Math.max(1, Math.min(limit, MESSENGER_LIMITS.maxListLimit));
  const items = ctx.store.listConnected(threadId, 'messages')
    .filter((o) => o.type === 'MessengerMessage')
    .map(objToMessage);
  items.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
  return items.slice(0, capped);
}

function objToMessage(obj: GraphObject): MessengerMessageRecord {
  const f = obj.fields;
  const msg: MessengerMessageRecord = {
    id: obj.id,
    thread_id: String(f.thread_id ?? ''),
    page_id: String(f.page_id ?? ''),
    contact_id: String(f.contact_id ?? ''),
    platform: f.platform === 'instagram' ? 'instagram' : 'messenger',
    direction: f.direction === 'in' ? 'in' : 'out',
    type: String(f.type ?? 'text'),
    at: typeof f.at === 'number' ? f.at : obj.created,
    reactions: Array.isArray(f.reactions) ? (f.reactions as MessengerMessageRecord['reactions']) : [],
    edited: f.edited === true,
    edit_count: typeof f.edit_count === 'number' ? f.edit_count : 0,
    unsent: f.unsent === true,
  };
  if (typeof f.text === 'string') msg.text = f.text;
  if (Array.isArray(f.attachments)) msg.attachments = f.attachments as MessengerMessageRecord['attachments'];
  if (f.media && typeof f.media === 'object') msg.media = f.media as MessengerMessageRecord['media'];
  if (f.location && typeof f.location === 'object') msg.location = f.location as MessengerMessageRecord['location'];
  if (f.call && typeof f.call === 'object' && !Array.isArray(f.call)) msg.call = f.call as Record<string, unknown>;
  if (f.interactive && typeof f.interactive === 'object') msg.interactive = f.interactive as Record<string, unknown>;
  if (f.template && typeof f.template === 'object') msg.template = f.template as Record<string, unknown>;
  if (Array.isArray(f.quick_replies)) msg.quick_replies = f.quick_replies as Array<Record<string, unknown>>;
  if (typeof f.quick_reply_payload === 'string') msg.quick_reply_payload = f.quick_reply_payload;
  if (f.postback && typeof f.postback === 'object') msg.postback = f.postback as MessengerMessageRecord['postback'];
  if (f.referral && typeof f.referral === 'object') msg.referral = f.referral as Record<string, unknown>;
  if (Array.isArray(f.commands)) msg.commands = f.commands as Array<{ name: string }>;
  if (typeof f.reply_to === 'string') msg.reply_to = f.reply_to;
  if (typeof f.is_self_reply === 'boolean') msg.is_self_reply = f.is_self_reply;
  if (typeof f.metadata === 'string') msg.metadata = f.metadata;
  if (typeof f.app_id === 'string') msg.app_id = f.app_id;
  if (typeof f.persona_id === 'string') msg.persona_id = f.persona_id;
  if (typeof f.messaging_type === 'string') msg.messaging_type = f.messaging_type;
  if (typeof f.tag === 'string') msg.tag = f.tag;
  if (typeof f.notification_type === 'string') msg.notification_type = f.notification_type;
  if (typeof f.private_reply_target === 'string') msg.private_reply_target = f.private_reply_target;
  if (f.status === 'accepted' || f.status === 'sent' || f.status === 'delivered' || f.status === 'read' || f.status === 'failed') {
    msg.status = f.status;
  }
  if (f.error && typeof f.error === 'object') msg.error = f.error as MessengerMessageRecord['error'];
  return msg;
}

export function toContractMessage(msg: MessengerMessageRecord, ctx?: SimContext): Record<string, unknown> {
  const abs = (u: string): string => (ctx ? toAbsoluteUrl(ctx, u) : u);
  const out: Record<string, unknown> = {
    id: msg.id,
    channel: 'messenger',
    business: msg.page_id,
    contact: msg.contact_id,
    direction: msg.direction,
    type: msg.type,
    at: msg.at,
    reactions: msg.reactions.map((r) => ({ by: r.by, emoji: r.emoji })),
    edited: msg.edited,
    unsent: msg.unsent,
  };
  if (msg.text !== undefined) out.text = msg.text;
  if (msg.media !== undefined) out.media = { ...msg.media, url: abs(msg.media.url) };
  if (msg.attachments && msg.attachments.length > 0) {
    out.attachments = msg.attachments.map((att) => {
      const payload = { ...att.payload };
      if (typeof payload.url === 'string' && payload.url.length > 0) payload.url = abs(payload.url);
      return { type: att.type, payload };
    });
  }
  if (msg.location !== undefined) out.location = msg.location;
  if (msg.call !== undefined) out.call = msg.call;
  if (msg.interactive !== undefined) out.interactive = msg.interactive;
  if (msg.template !== undefined) out.template = msg.template;
  if (msg.quick_replies && msg.quick_replies.length > 0) out.quick_replies = msg.quick_replies;
  if (msg.quick_reply_payload !== undefined) out.quick_reply_payload = msg.quick_reply_payload;
  if (msg.postback !== undefined) out.postback = msg.postback;
  if (msg.reply_to !== undefined) out.reply_to = msg.reply_to;
  if (msg.direction === 'out' && msg.status !== undefined) out.status = msg.status;
  if (msg.error !== undefined) out.error = msg.error;
  return out;
}

export function storeReusableAttachment(ctx: SimContext, rec: ReusableAttachmentRecord): void {
  ctx.store.putObject({
    id: rec.id,
    type: 'MessengerAttachment',
    fields: { ...rec },
    created: rec.created_at,
    updated: rec.created_at,
    deleted: false,
  });
  ctx.store.connect(rec.page_id, 'message_attachments', rec.id);
}

export function getReusableAttachment(ctx: SimContext, attachmentId: string): ReusableAttachmentRecord | null {
  const obj = ctx.store.getObject(attachmentId);
  if (!obj || obj.type !== 'MessengerAttachment') return null;
  const f = obj.fields;
  const rawType = String(f.type ?? '');
  if (rawType !== 'image' && rawType !== 'video' && rawType !== 'audio' && rawType !== 'file') return null;
  return {
    id: obj.id,
    page_id: String(f.page_id ?? ''),
    type: rawType,
    ...(typeof f.url === 'string' ? { url: f.url } : {}),
    ...(typeof f.media_id === 'string' ? { media_id: f.media_id } : {}),
    mime_type: String(f.mime_type ?? 'application/octet-stream'),
    file_size: typeof f.file_size === 'number' ? f.file_size : 0,
    created_at: typeof f.created_at === 'number' ? f.created_at : obj.created,
    expires_at: typeof f.expires_at === 'number' ? f.expires_at : obj.created + MESSENGER_LIMITS.attachmentTtlMs,
  };
}

export function getAppRolesMap(ctx: SimContext, pageId: string): Record<string, string[]> {
  const obj = ctx.store.getObject(appRolesObjectId(pageId));
  if (!obj) return {};
  const raw = obj.fields.roles;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return raw as Record<string, string[]>;
}

export function saveAppRolesMap(ctx: SimContext, pageId: string, roles: Record<string, string[]>): void {
  const id = appRolesObjectId(pageId);
  const now = ctx.clock.nowMs();
  const existing = ctx.store.getObject(id);
  ctx.store.putObject({
    id,
    type: 'MessengerAppRoles',
    fields: { id, page_id: pageId, roles },
    created: existing?.created ?? now,
    updated: now,
    deleted: false,
  });
}

export function hasOpenWindow(ctx: SimContext, thread: MessengerThreadRecord | null, tag?: string, templateType?: string): boolean {
  if (!thread || thread.last_customer_message_at === null) return false;
  const now = ctx.clock.nowMs();
  let changed = false;
  if (thread.last_customer_message_at > now) { thread.last_customer_message_at = now; changed = true; }
  const maxWin = thread.last_ad_referral_at !== null ? MESSENGER_LIMITS.adWindowMs : MESSENGER_LIMITS.standardWindowMs;
  if (thread.window_open_until !== null && thread.window_open_until > now + maxWin) { thread.window_open_until = now + maxWin; changed = true; }
  if (changed) saveThread(ctx, thread);
  if (tag === 'HUMAN_AGENT') return now <= thread.last_customer_message_at + MESSENGER_LIMITS.humanAgentWindowMs;
  if (tag === 'CUSTOMER_FEEDBACK' && templateType === 'customer_feedback') return now <= thread.last_customer_message_at + MESSENGER_LIMITS.customerFeedbackWindowMs;
  return now <= (thread.window_open_until ?? (thread.last_customer_message_at + MESSENGER_LIMITS.standardWindowMs));
}

/** Clamps future thread windows and attachment expiries after a clock rewind; sent messages keep their time. */
export function clampMessengerClockRewind(ctx: SimContext, nowMs: number): void {
  const nowSec = Math.floor(nowMs / 1000);
  for (const obj of ctx.store.listObjects('UnifiedThread', 500)) {
    const t = objToThread(obj);
    let changed = false;
    if (t.last_customer_message_at !== null && t.last_customer_message_at > nowMs) { t.last_customer_message_at = nowMs; changed = true; }
    if (t.last_ad_referral_at !== null && t.last_ad_referral_at > nowMs) { t.last_ad_referral_at = nowMs; changed = true; }
    const maxWin = t.last_ad_referral_at !== null ? MESSENGER_LIMITS.adWindowMs : MESSENGER_LIMITS.standardWindowMs;
    if (t.window_open_until !== null && t.window_open_until > nowMs + maxWin) { t.window_open_until = nowMs + maxWin; changed = true; }
    if (t.updated_at > nowMs) {
      t.updated_at = nowMs;
      if (t.owner_expiration !== null && t.owner_expiration > nowSec + MESSENGER_LIMITS.threadControlDefaultDurationSec) t.owner_expiration = nowSec + MESSENGER_LIMITS.threadControlDefaultDurationSec;
      changed = true;
    }
    if (changed) saveThread(ctx, t);
  }
  for (const obj of ctx.store.listObjects('MessengerAttachment', 500)) {
    const att = getReusableAttachment(ctx, obj.id);
    if (!att) continue;
    const nextCreated = att.created_at > nowMs ? nowMs : att.created_at;
    const nextExp = att.expires_at > nowMs + MESSENGER_LIMITS.attachmentTtlMs ? nowMs + MESSENGER_LIMITS.attachmentTtlMs : att.expires_at;
    if (nextCreated !== att.created_at || nextExp !== att.expires_at) storeReusableAttachment(ctx, { ...att, created_at: nextCreated, expires_at: nextExp });
  }
}
