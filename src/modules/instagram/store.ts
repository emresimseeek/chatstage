// Object-store helpers for the Instagram simulator module (no SQL; uses SimStore only).
import type { GraphObject, SimContext } from '../../core/types.ts';
import { toAbsoluteUrl } from '../../core/url.ts';
import {
  DEFAULT_IG_SETTINGS,
  MS_24_HOURS,
  MS_7_DAYS,
  type IgAttachmentRecord,
  type IgContactRecord,
  type IgConversationRecord,
  type IgHashtagSearchEntry,
  type IgMessageRecord,
  type IgSettings,
  type IgWelcomeFlowRecord,
} from './types.ts';

const TYPE_SETTINGS = 'InstagramSimSettings';
const TYPE_CONTACT = 'InstagramSimContact';
const TYPE_CONVERSATION = 'InstagramSimConversation';
const TYPE_MESSAGE = 'InstagramSimMessage';
const TYPE_ATTACHMENT = 'InstagramSimAttachment';
const TYPE_PROFILE = 'InstagramSimProfile';
const TYPE_FLOW = 'InstagramSimFlow';
const TYPE_HASHTAG_SEARCH = 'InstagramSimHashtagSearch';
const TYPE_PUBLISH_LOG = 'InstagramSimPublishLog';
const TYPE_CONTAINER_LOG = 'InstagramSimContainerLog';

const SETTINGS_ID = 'ig_sim_settings';

function readRecord<T>(obj: GraphObject | null): T | null {
  if (!obj) return null;
  return obj.fields as unknown as T;
}

function putRecord(ctx: SimContext, id: string, type: string, data: object): GraphObject {
  const now = ctx.clock.nowMs();
  const existing = ctx.store.getObject(id);
  const obj: GraphObject = {
    id,
    type,
    fields: { ...(data as Record<string, unknown>), id },
    created: existing?.created ?? now,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(obj);
  return obj;
}

export function getIgSettings(ctx: SimContext): IgSettings {
  const existing = readRecord<Partial<IgSettings>>(ctx.store.getObject(SETTINGS_ID));
  return { ...DEFAULT_IG_SETTINGS, ...(existing ?? {}) };
}

export function saveIgSettings(ctx: SimContext, patch: Partial<IgSettings>): IgSettings {
  const next: IgSettings = { ...getIgSettings(ctx), ...patch };
  putRecord(ctx, SETTINGS_ID, TYPE_SETTINGS, next);
  return next;
}

function readContact(obj: GraphObject | null): IgContactRecord | null {
  const rec = readRecord<IgContactRecord>(obj);
  if (!rec) return null;
  // Preserve unprefixed contact.id even though the store key uses `igc_`.
  return { ...rec, id: String(rec.id).replace(/^igc_/, '') };
}

export function getIgContact(ctx: SimContext, id: string): IgContactRecord | null {
  return readContact(ctx.store.getObject(`igc_${id}`));
}

export function listIgContacts(ctx: SimContext): IgContactRecord[] {
  return ctx.store
    .listObjects(TYPE_CONTACT, 500)
    .map((o) => readContact(o))
    .filter((c): c is IgContactRecord => c !== null);
}

export function saveIgContact(ctx: SimContext, contact: IgContactRecord): IgContactRecord {
  const unprefixed = contact.id.replace(/^igc_/, '');
  const stored: IgContactRecord = { ...contact, id: unprefixed };
  putRecord(ctx, `igc_${unprefixed}`, TYPE_CONTACT, stored);
  // Mirror as a Graph IGUser-compatible lookup node under contact.id only if absent.
  if (!ctx.store.getObject(unprefixed)) {
    putRecord(ctx, unprefixed, 'User', {
      name: stored.name,
      username: stored.handle,
      profile_pic: stored.picture,
    });
  }
  return stored;
}

export function makeConversationId(business: string, contact: string): string {
  return `ig_conv_${business}_${contact}`;
}

export function getOrCreateConversation(
  ctx: SimContext,
  business: string,
  contact: string,
): IgConversationRecord {
  const id = makeConversationId(business, contact);
  const existing = readRecord<IgConversationRecord>(ctx.store.getObject(id));
  if (existing) return existing;
  const created: IgConversationRecord = {
    id,
    business,
    contact,
    updated_at: ctx.clock.nowMs(),
    last_customer_message_at: null,
    last_customer_action_source: null,
    unread: 0,
    last_read_by_customer: null,
    last_read_by_business: null,
  };
  putRecord(ctx, id, TYPE_CONVERSATION, created);
  return created;
}

export function getConversationById(ctx: SimContext, id: string): IgConversationRecord | null {
  return readRecord<IgConversationRecord>(ctx.store.getObject(id));
}

export function saveConversation(ctx: SimContext, conv: IgConversationRecord): void {
  putRecord(ctx, conv.id, TYPE_CONVERSATION, conv);
}

export function listConversationsForBusiness(ctx: SimContext, business: string): IgConversationRecord[] {
  return ctx.store
    .listObjects(TYPE_CONVERSATION, 500)
    .map((o) => readRecord<IgConversationRecord>(o))
    .filter((c): c is IgConversationRecord => c !== null && c.business === business)
    .sort((a, b) => b.updated_at - a.updated_at);
}

export function getWindowOpenUntil(conv: IgConversationRecord, withHumanAgentTag = false, nowMs?: number): number | null {
  if (conv.last_customer_message_at === null) return null;
  const duration = withHumanAgentTag || conv.last_customer_action_source === 'ctd_ad' ? MS_7_DAYS : MS_24_HOURS;
  const base = nowMs !== undefined ? Math.min(conv.last_customer_message_at, nowMs) : conv.last_customer_message_at;
  return base + duration;
}

export function saveIgMessage(ctx: SimContext, msg: IgMessageRecord): IgMessageRecord {
  putRecord(ctx, msg.id, TYPE_MESSAGE, msg);
  return msg;
}

export function getIgMessage(ctx: SimContext, id: string): IgMessageRecord | null {
  const obj = ctx.store.getObject(id);
  if (!obj || obj.type !== TYPE_MESSAGE) return null;
  return readRecord<IgMessageRecord>(obj);
}

export function listMessagesForChat(
  ctx: SimContext,
  business: string,
  contact: string,
  limit = 100,
): IgMessageRecord[] {
  const capped = Math.max(1, Math.min(limit, 200));
  const all = ctx.store
    .listObjects(TYPE_MESSAGE, 2000)
    .map((o) => readRecord<IgMessageRecord>(o))
    .filter((m): m is IgMessageRecord => m !== null && m.business === business && m.contact === contact);
  all.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
  return all.slice(0, capped);
}

export function saveIgAttachment(ctx: SimContext, rec: IgAttachmentRecord): void {
  putRecord(ctx, rec.id, TYPE_ATTACHMENT, rec);
}

export function getIgAttachment(ctx: SimContext, id: string): IgAttachmentRecord | null {
  const obj = ctx.store.getObject(id);
  if (!obj || obj.type !== TYPE_ATTACHMENT) return null;
  return readRecord<IgAttachmentRecord>(obj);
}

export function getMessengerProfileData(ctx: SimContext, igUserId: string): Record<string, unknown> {
  const obj = ctx.store.getObject(`ig_profile_${igUserId}`);
  return obj ? { ...obj.fields } : {};
}

export function saveMessengerProfileData(
  ctx: SimContext,
  igUserId: string,
  data: Record<string, unknown>,
): void {
  putRecord(ctx, `ig_profile_${igUserId}`, TYPE_PROFILE, data);
}

export function saveWelcomeFlow(ctx: SimContext, flow: IgWelcomeFlowRecord): void {
  putRecord(ctx, flow.id, TYPE_FLOW, flow);
}

export function getWelcomeFlow(ctx: SimContext, id: string): IgWelcomeFlowRecord | null {
  const obj = ctx.store.getObject(id);
  if (!obj || obj.type !== TYPE_FLOW) return null;
  return readRecord<IgWelcomeFlowRecord>(obj);
}

export function listWelcomeFlows(ctx: SimContext, ownerId: string): IgWelcomeFlowRecord[] {
  return ctx.store
    .listObjects(TYPE_FLOW, 200)
    .map((o) => readRecord<IgWelcomeFlowRecord>(o))
    .filter((f): f is IgWelcomeFlowRecord => f !== null && f.owner_id === ownerId);
}

export function deleteWelcomeFlow(ctx: SimContext, id: string): boolean {
  return ctx.store.deleteObject(id, ctx.clock.nowMs());
}

export function recordPublishEvent(ctx: SimContext, igUserId: string, mediaId: string): void {
  const id = `ig_pub_${ctx.ids.nextId()}`;
  putRecord(ctx, id, TYPE_PUBLISH_LOG, { owner_id: igUserId, media_id: mediaId, at: ctx.clock.nowMs() });
}

export function countPublishEventsSince(ctx: SimContext, igUserId: string, sinceMs: number, nowMs = ctx.clock.nowMs()): number {
  return ctx.store
    .listObjects(TYPE_PUBLISH_LOG, 1000)
    .filter((o) => o.fields.owner_id === igUserId && Number(o.fields.at) >= sinceMs && Number(o.fields.at) <= nowMs)
    .length;
}

export function recordContainerEvent(ctx: SimContext, igUserId: string, containerId: string): void {
  const id = `ig_cnt_${ctx.ids.nextId()}`;
  putRecord(ctx, id, TYPE_CONTAINER_LOG, { owner_id: igUserId, container_id: containerId, at: ctx.clock.nowMs() });
}

export function countContainerEventsSince(ctx: SimContext, igUserId: string, sinceMs: number, nowMs = ctx.clock.nowMs()): number {
  return ctx.store
    .listObjects(TYPE_CONTAINER_LOG, 1000)
    .filter((o) => o.fields.owner_id === igUserId && Number(o.fields.at) >= sinceMs && Number(o.fields.at) <= nowMs)
    .length;
}

export function listRecentHashtagSearches(
  ctx: SimContext,
  igUserId: string,
  sinceMs: number,
  nowMs = ctx.clock.nowMs(),
): IgHashtagSearchEntry[] {
  return ctx.store
    .listObjects(TYPE_HASHTAG_SEARCH, 500)
    .filter((o) => o.fields.owner_id === igUserId && Number(o.fields.searched_at) >= sinceMs && Number(o.fields.searched_at) <= nowMs)
    .map((o) => ({
      hashtag_id: String(o.fields.hashtag_id ?? ''),
      name: String(o.fields.name ?? ''),
      searched_at: Number(o.fields.searched_at ?? 0),
    }));
}

/** Clamps future conversation windows/containers and removes future rolling quota logs on clock rewind. */
export function clampInstagramClockRewind(ctx: SimContext, nowMs: number): void {
  for (const obj of ctx.store.listObjects(TYPE_CONVERSATION, 500)) {
    const conv = obj.fields as unknown as IgConversationRecord;
    if (conv.last_customer_message_at !== null && conv.last_customer_message_at > nowMs) {
      conv.last_customer_message_at = nowMs;
      saveConversation(ctx, conv);
    }
  }
  for (const obj of ctx.store.listObjects('IGContainer', 500)) {
    const start = typeof obj.fields._sim_window_start_ms === 'number' ? obj.fields._sim_window_start_ms : obj.created;
    if (start > nowMs) ctx.store.putObject({ ...obj, fields: { ...obj.fields, _sim_window_start_ms: nowMs }, updated: nowMs });
  }
  for (const t of [TYPE_PUBLISH_LOG, TYPE_CONTAINER_LOG]) {
    for (const obj of ctx.store.listObjects(t, 1000)) {
      if (Number(obj.fields.at) > nowMs) ctx.store.deleteObject(obj.id, nowMs);
    }
  }
  for (const obj of ctx.store.listObjects(TYPE_HASHTAG_SEARCH, 500)) {
    if (Number(obj.fields.searched_at) > nowMs) ctx.store.deleteObject(obj.id, nowMs);
  }
}

export function recordHashtagSearch(
  ctx: SimContext,
  igUserId: string,
  hashtagId: string,
  name: string,
): void {
  const sinceMs = ctx.clock.nowMs() - MS_7_DAYS;
  const existing = listRecentHashtagSearches(ctx, igUserId, sinceMs);
  if (existing.some((e) => e.hashtag_id === hashtagId)) {
    return;
  }
  const id = `ig_hs_${igUserId}_${hashtagId}`;
  putRecord(ctx, id, TYPE_HASHTAG_SEARCH, {
    owner_id: igUserId,
    hashtag_id: hashtagId,
    name,
    searched_at: ctx.clock.nowMs(),
  });
}

export function toPublicMessage(msg: IgMessageRecord, ctx?: SimContext): Record<string, unknown> {
  const abs = (u: string): string => (ctx ? toAbsoluteUrl(ctx, u) : u);
  const out: Record<string, unknown> = {
    id: msg.id,
    channel: 'instagram',
    business: msg.business,
    contact: msg.contact,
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
  if (msg.interactive !== undefined) out.interactive = msg.interactive;
  if (msg.type === 'template' && msg.interactive && out.template === undefined) {
    out.template = msg.interactive;
  }
  if (Array.isArray(msg.interactive?.quick_replies) && msg.interactive.quick_replies.length > 0) {
    out.quick_replies = msg.interactive.quick_replies;
  }
  if (msg.quick_reply_payload !== undefined) out.quick_reply_payload = msg.quick_reply_payload;
  if (msg.postback_title !== undefined || msg.postback_payload !== undefined) {
    out.postback = {
      ...(msg.postback_title !== undefined ? { title: msg.postback_title } : {}),
      ...(msg.postback_payload !== undefined ? { payload: msg.postback_payload } : {}),
    };
  }
  if (msg.reply_to !== undefined) out.reply_to = msg.reply_to;
  if (msg.story !== undefined) out.story = { ...msg.story, url: abs(msg.story.url) };
  if (msg.share !== undefined) out.share = msg.share.url ? { ...msg.share, url: abs(msg.share.url) } : msg.share;
  if (msg.referral !== undefined) out.referral = msg.referral;
  if (msg.direction === 'out' && msg.status !== undefined) out.status = msg.status;
  if (msg.error !== undefined) out.error = msg.error;
  return out;
}
