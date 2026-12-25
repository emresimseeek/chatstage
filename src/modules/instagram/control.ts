// Control API for Instagram under /_sim/instagram/* matching docs/control-api.md
// plus story mention, story reply, comments, mentions and container status controls.
import { putSeedScene } from '../../../seed/assets.ts';
import { controlError as err, storeBase64Media } from '../../core/chat/index.ts';
import type { OutgoingResponse, RequestContext, Route } from '../../core/types.ts';
import { toRelativeSimMediaUrl } from '../../core/url.ts';
import {
  getIgContact,
  getIgMessage,
  getIgSettings,
  getOrCreateConversation,
  getWindowOpenUntil,
  listConversationsForBusiness,
  listIgContacts,
  listMessagesForChat,
  saveConversation,
  saveIgContact,
  saveIgMessage,
  saveIgSettings,
  toPublicMessage,
} from './store.ts';
import type { IgMessageRecord, IgMessageType, IgSettings } from './types.ts';
import {
  emitCommentWebhook,
  emitMentionWebhook,
  emitMessageEditWebhook,
  emitMessageWebhook,
  emitPostbackWebhook,
  emitReactionWebhook,
  emitReferralWebhook,
  emitSeenWebhook,
} from './webhooks.ts';

function asStr(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function parseMediaUpload(ctx: RequestContext, ownerId: string, raw: unknown): IgMessageRecord['media'] | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.data_base64 === 'string' && obj.data_base64.length > 0) {
    const stored = storeBase64Media(ctx, {
      ownerId,
      dataBase64: obj.data_base64,
      mimeType: asStr(obj.mime_type) ?? 'application/octet-stream',
      filename: asStr(obj.filename) ?? 'upload.bin',
      caption: asStr(obj.caption),
      voice: typeof obj.voice === 'boolean' ? obj.voice : undefined,
      sha256Encoding: 'hex',
    });
    return stored;
  }
  const url = asStr(obj.url);
  if (url) return { url: toRelativeSimMediaUrl(url), ...(asStr(obj.mime_type) ? { mime_type: asStr(obj.mime_type) } : {}) };
  return undefined;
}

function defaultStoryMediaUrl(ctx: RequestContext, ownerId: string): string {
  const igUserId = ownerId || ctx.store.listObjects('IGUser', 1)[0]?.id || 'story';
  return putSeedScene(ctx, 'seed_ig_story_1', igUserId, 'ig_story');
}

function listBusinesses(ctx: RequestContext): OutgoingResponse {
  const accounts = ctx.store.listObjects('IGUser', 100);
  return {
    status: 200,
    body: {
      data: accounts.map((acc) => ({
        id: acc.id,
        name: String(acc.fields.name ?? acc.fields.username ?? acc.id),
        handle: String(acc.fields.username ?? acc.id),
        picture: String(acc.fields.profile_picture_url ?? ''),
      })),
      next: null,
    },
  };
}

function handleContacts(ctx: RequestContext): OutgoingResponse {
  if (ctx.req.method === 'GET') {
    const data = listIgContacts(ctx).map((c) => ({
      id: c.id,
      name: c.name,
      handle: c.handle,
      picture: c.picture,
    }));
    return { status: 200, body: { data, next: null } };
  }
  const name = asStr(ctx.req.params.name);
  if (!name) return err(400, 'missing_name', 'Contact name is required');
  const id = asStr(ctx.req.params.id) ?? ctx.ids.nextId();
  const handle = asStr(ctx.req.params.handle) ?? name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const contact = saveIgContact(ctx, {
    id,
    name,
    handle,
    picture: asStr(ctx.req.params.picture) ?? '',
    follower_count: typeof ctx.req.params.follower_count === 'number' ? ctx.req.params.follower_count : 120,
    is_verified_user: ctx.req.params.is_verified_user === true,
    is_user_follow_business: ctx.req.params.is_user_follow_business === true,
    is_business_follow_user: ctx.req.params.is_business_follow_user === true,
    has_consented: ctx.req.params.has_consented === true,
    blocked_business: ctx.req.params.blocked_business === true,
    created_at: ctx.clock.nowMs(),
  });
  return { status: 201, body: { id: contact.id, name: contact.name, handle: contact.handle, picture: contact.picture } };
}

function handleListChats(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const business = pathParams.business ?? '';
  if (!ctx.store.getObject(business)) return err(404, 'not_found', `Business '${business}' not found`);
  const convs = listConversationsForBusiness(ctx, business);
  return {
    status: 200,
    body: {
      data: convs.map((c) => {
        const last = listMessagesForChat(ctx, business, c.contact, 1)[0] ?? null;
        return {
          contact: c.contact,
          last_message: last ? toPublicMessage(last, ctx) : null,
          unread: c.unread,
          window_open_until: getWindowOpenUntil(c, false, ctx.clock.nowMs()),
        };
      }),
      next: null,
    },
  };
}

function handleChatMessages(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> | OutgoingResponse {
  const business = pathParams.business ?? '';
  const contactId = pathParams.contact ?? '';
  if (!ctx.store.getObject(business)) return err(404, 'not_found', `Business '${business}' not found`);

  if (ctx.req.method === 'GET') {
    const limit = Number.parseInt(ctx.req.query.get('limit') ?? '100', 10);
    const msgs = listMessagesForChat(ctx, business, contactId, Number.isFinite(limit) ? limit : 100);
    return { status: 200, body: { data: msgs.map((m) => toPublicMessage(m, ctx)), next: null } };
  }
  return createCustomerMessage(ctx, business, contactId, ctx.req.params);
}

async function createCustomerMessage(
  ctx: RequestContext,
  business: string,
  contactId: string,
  params: Record<string, unknown>,
): Promise<OutgoingResponse> {
  if (!getIgContact(ctx, contactId)) {
    saveIgContact(ctx, {
      id: contactId,
      name: `IG User ${contactId}`,
      handle: `ig_${contactId}`,
      picture: '',
      follower_count: 42,
      is_verified_user: false,
      is_user_follow_business: false,
      is_business_follow_user: false,
      has_consented: true,
      blocked_business: false,
      created_at: ctx.clock.nowMs(),
    });
  } else {
    const existing = getIgContact(ctx, contactId)!;
    if (!existing.has_consented) saveIgContact(ctx, { ...existing, has_consented: true });
  }

  const now = ctx.clock.nowMs();
  const rawType = asStr(params.type) ?? 'text';
  // docs: business-messaging/instagram-messaging/webhooks.md — Instagram has no location or contact card message types.
  if (rawType === 'location' || rawType === 'contacts') {
    return err(400, 'unsupported_type', `Instagram does not support customer '${rawType}' messages.`);
  }
  const mid = ctx.ids.nextOpaque('ig_mid');
  const media = parseMediaUpload(ctx, business, params.media);
  const referral = params.referral && typeof params.referral === 'object'
    ? (params.referral as IgMessageRecord['referral'])
    : undefined;
  const rawStory = params.story && typeof params.story === 'object'
    ? (params.story as IgMessageRecord['story'])
    : undefined;
  const story = rawStory ? { ...rawStory, url: toRelativeSimMediaUrl(rawStory.url) } : undefined;
  const rawShare = params.share && typeof params.share === 'object'
    ? (params.share as IgMessageRecord['share'])
    : undefined;
  const share = rawShare
    ? { ...rawShare, ...(rawShare.url ? { url: toRelativeSimMediaUrl(rawShare.url) } : {}) }
    : undefined;

  const isPostback = rawType === 'postback';
  const isReferralOnly = rawType === 'referral';
  const msgType: IgMessageType = rawType === 'image' || rawType === 'video' || rawType === 'audio' || rawType === 'document' || rawType === 'sticker' || rawType === 'unsupported'
    ? rawType
    : rawType === 'button_reply' || rawType === 'list_reply' || rawType === 'interactive'
      ? rawType
      : 'text';

  const msg: IgMessageRecord = {
    id: mid,
    channel: 'instagram',
    business,
    contact: contactId,
    direction: 'in',
    type: msgType,
    at: now,
    ...(typeof params.text === 'string' ? { text: params.text } : {}),
    ...(media ? { media } : {}),
    ...(asStr(params.reply_to) ? { reply_to: asStr(params.reply_to) } : {}),
    ...(story ? { story } : {}),
    ...(share ? { share } : {}),
    ...(referral ? { referral } : {}),
    ...(asStr(params.quick_reply_payload) ? { quick_reply_payload: asStr(params.quick_reply_payload) } : {}),
    ...(asStr(params.postback_title) ? { postback_title: asStr(params.postback_title) } : {}),
    ...(asStr(params.postback_payload) ? { postback_payload: asStr(params.postback_payload) } : {}),
    ...(asStr(params.admin_text) ? { admin_text: asStr(params.admin_text) } : {}),
    ...(asStr(params.handoff_reason) ? { handoff_reason: asStr(params.handoff_reason) } : {}),
    reactions: [],
    edited: false,
    edit_count: 0,
    unsent: false,
  };
  saveIgMessage(ctx, msg);

  const conv = getOrCreateConversation(ctx, business, contactId);
  conv.updated_at = now;
  conv.last_customer_message_at = now;
  conv.last_customer_action_source = referral?.source === 'ADS' ? 'ctd_ad' : 'standard';
  conv.unread += 1;
  saveConversation(ctx, conv);

  const pub = toPublicMessage(msg, ctx);
  ctx.events.emit('chat.message', pub);

  if (isPostback) {
    await emitPostbackWebhook(ctx, business, contactId, mid, msg.postback_title ?? msg.text ?? '', msg.postback_payload ?? '');
  } else if (isReferralOnly && referral) {
    await emitReferralWebhook(ctx, business, contactId, referral.ref ?? '', referral.source ?? 'IGME', referral.type ?? 'OPEN_THREAD');
  } else {
    await emitMessageWebhook(ctx, msg);
  }
  return { status: 201, body: pub };
}

async function markIgMessagesReadUpTo(
  ctx: RequestContext,
  business: string,
  contactId: string,
  targetMessageId?: string,
): Promise<string | null> {
  const msgs = listMessagesForChat(ctx, business, contactId, 200);
  let targetId = targetMessageId;
  let targetIdx = targetId ? msgs.findIndex((m) => m.id === targetId) : -1;
  let upToMsg = targetIdx >= 0 ? msgs[targetIdx]! : (targetId ? getIgMessage(ctx, targetId) : null);
  if (!targetId) {
    const latestOutIdx = msgs.findIndex((m) => m.direction === 'out');
    if (latestOutIdx >= 0) {
      targetIdx = latestOutIdx;
      upToMsg = msgs[latestOutIdx]!;
      targetId = upToMsg.id;
    }
  }
  const conv = getOrCreateConversation(ctx, business, contactId);
  const prevLastRead = conv.last_read_by_customer;
  conv.unread = 0;
  if (targetId) conv.last_read_by_customer = targetId;
  saveConversation(ctx, conv);
  if (!targetId) return null;

  let markedCount = 0;
  for (let i = 0; i < msgs.length; i += 1) {
    const m = msgs[i]!;
    if (m.direction !== 'out' || m.status === 'read') continue;
    const isCovered = targetIdx >= 0 ? (i >= targetIdx || (upToMsg !== null && m.at < upToMsg.at)) : (upToMsg === null || m.at <= upToMsg.at);
    if (!isCovered) continue;
    m.status = 'read'; saveIgMessage(ctx, m);
    ctx.events.emit('chat.status', { channel: 'instagram', id: m.id, status: 'read' });
    markedCount += 1;
  }
  if (markedCount === 0 && targetId === prevLastRead) return targetId;
  // docs: business-messaging/instagram-messaging/webhooks.md — messaging_seen webhook carries read.mid.
  await emitSeenWebhook(ctx, business, contactId, targetId);
  return targetId;
}

async function handleCustomerRead(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contactId = pathParams.contact ?? '';
  const messageId = asStr(ctx.req.params.message_id);
  const upTo = await markIgMessagesReadUpTo(ctx, business, contactId, messageId);
  ctx.events.emit('chat.read', { channel: 'instagram', business, contact: contactId, by: 'customer', up_to: upTo });
  return { status: 200, body: { ok: true } };
}

function handleCustomerTyping(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const business = pathParams.business ?? '';
  const contactId = pathParams.contact ?? '';
  const on = ctx.req.params.on !== false;
  ctx.events.emit('chat.typing', { channel: 'instagram', business, contact: contactId, by: 'customer', on });
  return { status: 200, body: { ok: true } };
}

async function handleCustomerReaction(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contactId = pathParams.contact ?? '';
  const messageId = asStr(ctx.req.params.message_id);
  const emoji = typeof ctx.req.params.emoji === 'string' ? ctx.req.params.emoji : '';
  if (!messageId) return err(400, 'missing_message_id', 'message_id is required');
  const msg = getIgMessage(ctx, messageId);
  if (!msg) return err(404, 'not_found', `Message '${messageId}' not found`);
  msg.reactions = msg.reactions.filter((r) => r.by !== 'customer');
  const action = emoji.length > 0 ? 'react' : 'unreact';
  if (action === 'react') {
    msg.reactions.push({ by: 'customer', emoji, reaction: asStr(ctx.req.params.reaction) ?? 'love' });
  }
  saveIgMessage(ctx, msg);
  ctx.events.emit('chat.message', toPublicMessage(msg, ctx));
  await emitReactionWebhook(ctx, business, contactId, messageId, action, emoji || undefined, asStr(ctx.req.params.reaction));
  return { status: 200, body: toPublicMessage(msg, ctx) };
}

async function handleEditMessage(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contactId = pathParams.contact ?? '';
  const id = pathParams.id ?? '';
  const text = asStr(ctx.req.params.text);
  if (!text) return err(400, 'missing_text', 'text is required');
  const msg = getIgMessage(ctx, id);
  if (!msg) return err(404, 'not_found', `Message '${id}' not found`);
  msg.text = text;
  msg.edited = true;
  msg.edit_count += 1;
  saveIgMessage(ctx, msg);
  ctx.events.emit('chat.message', toPublicMessage(msg, ctx));
  await emitMessageEditWebhook(ctx, business, contactId, id, text, msg.edit_count);
  return { status: 200, body: toPublicMessage(msg, ctx) };
}

async function handleUnsendMessage(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const id = pathParams.id ?? '';
  const msg = getIgMessage(ctx, id);
  if (!msg) return err(404, 'not_found', `Message '${id}' not found`);
  msg.unsent = true;
  delete msg.text;
  saveIgMessage(ctx, msg);
  ctx.events.emit('chat.message', toPublicMessage(msg, ctx));
  await emitMessageWebhook(ctx, msg);
  return { status: 200, body: toPublicMessage(msg, ctx) };
}

async function handleMessageStatus(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const id = pathParams.id ?? '';
  const msg = getIgMessage(ctx, id);
  if (!msg) return err(404, 'not_found', `Message '${id}' not found`);
  const status = asStr(ctx.req.params.status);
  // docs: business-messaging/instagram-messaging/webhooks.md — only messaging_seen (read) exists; no delivered/failed webhook.
  if (status !== 'read') {
    return err(400, 'invalid_status', 'Instagram Messaging only documents the messaging_seen (read) webhook');
  }
  await markIgMessagesReadUpTo(ctx, msg.business, msg.contact, msg.id);
  ctx.events.emit('chat.read', { channel: 'instagram', business: msg.business, contact: msg.contact, by: 'customer', up_to: msg.id });
  const updated = getIgMessage(ctx, id) ?? msg;
  return { status: 200, body: toPublicMessage(updated, ctx) };
}

function handleSettings(ctx: RequestContext): OutgoingResponse {
  if (ctx.req.method === 'GET') return { status: 200, body: getIgSettings(ctx) };
  const patch: Partial<IgSettings> = {};
  const p = ctx.req.params;
  if (p.delivery === 'auto' || p.delivery === 'manual') patch.delivery = p.delivery;
  if (typeof p.delivered_after_ms === 'number') patch.delivered_after_ms = p.delivered_after_ms;
  if (p.read === 'auto' || p.read === 'manual') patch.read = p.read;
  if (p.webhook_mode === 'auto' || p.webhook_mode === 'facebook' || p.webhook_mode === 'instagram') patch.webhook_mode = p.webhook_mode;
  if (typeof p.carousel_max === 'number' && p.carousel_max >= 2 && p.carousel_max <= 20) patch.carousel_max = p.carousel_max;
  if (typeof p.publishing_quota_total === 'number' && p.publishing_quota_total >= 1) patch.publishing_quota_total = p.publishing_quota_total;
  if (p.container_initial_status === 'IN_PROGRESS' || p.container_initial_status === 'FINISHED') {
    patch.container_initial_status = p.container_initial_status;
  }
  return { status: 200, body: saveIgSettings(ctx, patch) };
}

async function handleCustomerComment(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const mediaId = pathParams.mediaId ?? '';
  const media = ctx.store.getObject(mediaId);
  if (!media || media.type !== 'IGMedia') return err(404, 'not_found', `Media '${mediaId}' not found`);
  const text = asStr(ctx.req.params.text);
  if (!text) return err(400, 'missing_text', 'Comment text is required');
  const contactId = asStr(ctx.req.params.contact) ?? '100000000091';
  const contact = getIgContact(ctx, contactId);
  const username = contact?.handle ?? asStr(ctx.req.params.username) ?? `ig_${contactId}`;
  const igUserId = String(media.fields.owner_id ?? '');
  const commentId = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const field = media.fields.media_product_type === 'LIVE' ? 'live_comments' : 'comments';
  ctx.store.putObject({
    id: commentId,
    type: 'IGComment',
    fields: {
      id: commentId,
      media_id: mediaId,
      parent_id: asStr(ctx.req.params.parent_id),
      media: { id: mediaId, media_product_type: media.fields.media_product_type ?? 'FEED' },
      from: { id: contactId, username },
      username,
      text,
      timestamp: new Date(now).toISOString().replace(/\.\d{3}Z$/, '+0000'),
      hidden: false,
      like_count: 0,
    },
    created: now,
    updated: now,
    deleted: false,
  });
  ctx.store.connect(mediaId, 'comments', commentId);
  media.fields.comments_count = Number(media.fields.comments_count ?? 0) + 1;
  ctx.store.putObject({ ...media, updated: now });
  await emitCommentWebhook(ctx, {
    igUserId,
    field,
    commentId,
    parentId: asStr(ctx.req.params.parent_id),
    fromId: contactId,
    fromUsername: username,
    text,
    mediaId,
    mediaProductType: String(media.fields.media_product_type ?? 'FEED'),
  });
  return { status: 201, body: { id: commentId, media_id: mediaId, text } };
}

async function handleCustomerMention(ctx: RequestContext): Promise<OutgoingResponse> {
  const igUserId = asStr(ctx.req.params.business);
  if (!igUserId) return err(400, 'missing_business', 'business is required');
  const mediaId = asStr(ctx.req.params.media_id) ?? ctx.ids.nextId();
  const contactId = asStr(ctx.req.params.contact) ?? '100000000091';
  const contact = getIgContact(ctx, contactId);
  await emitMentionWebhook(ctx, {
    igUserId,
    mediaId,
    commentId: asStr(ctx.req.params.comment_id),
    fromId: contactId,
    fromUsername: contact?.handle ?? `ig_${contactId}`,
    text: asStr(ctx.req.params.text) ?? '@example_retail',
  });
  return { status: 201, body: { ok: true, media_id: mediaId } };
}

function handleSetContainerStatus(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const id = pathParams.id ?? '';
  const container = ctx.store.getObject(id);
  if (!container || container.type !== 'IGContainer') return err(404, 'not_found', `Container '${id}' not found`);
  const statusCode = asStr(ctx.req.params.status_code);
  if (statusCode !== 'IN_PROGRESS' && statusCode !== 'FINISHED' && statusCode !== 'ERROR' && statusCode !== 'EXPIRED') {
    return err(400, 'invalid_status_code', 'status_code must be IN_PROGRESS, FINISHED, ERROR or EXPIRED');
  }
  container.fields.status_code = statusCode;
  container.fields.status = statusCode === 'ERROR' ? (asStr(ctx.req.params.error_subcode) ?? '2207053') : statusCode;
  ctx.store.putObject({ ...container, updated: ctx.clock.nowMs() });
  return { status: 200, body: { id, status_code: statusCode } };
}

function storyRoute(kind: 'mention' | 'reply'): Route['handler'] {
  return (ctx) => {
    const business = asStr(ctx.req.params.business) ?? '';
    const rawUrl = asStr(ctx.req.params.url);
    return createCustomerMessage(ctx, business, asStr(ctx.req.params.contact) ?? '', {
      type: kind === 'mention' ? 'image' : 'text',
      ...(kind === 'reply' ? { text: asStr(ctx.req.params.text) ?? '' } : {}),
      story: {
        kind,
        story_id: asStr(ctx.req.params.story_id) ?? ctx.ids.nextId(),
        url: toRelativeSimMediaUrl(rawUrl ?? defaultStoryMediaUrl(ctx, business)),
      },
    });
  };
}

export const instagramControlRoutes: Route[] = [
  { method: 'GET', pattern: '/businesses', public: true, handler: listBusinesses },
  { method: 'GET', pattern: '/contacts', public: true, handler: handleContacts },
  { method: 'POST', pattern: '/contacts', public: true, handler: handleContacts },
  { method: 'GET', pattern: '/chats/:business', public: true, handler: handleListChats },
  { method: 'GET', pattern: '/chats/:business/:contact/messages', public: true, handler: handleChatMessages },
  { method: 'POST', pattern: '/chats/:business/:contact/messages', public: true, handler: handleChatMessages },
  { method: 'POST', pattern: '/chats/:business/:contact/read', public: true, handler: handleCustomerRead },
  { method: 'POST', pattern: '/chats/:business/:contact/typing', public: true, handler: handleCustomerTyping },
  { method: 'POST', pattern: '/chats/:business/:contact/reactions', public: true, handler: handleCustomerReaction },
  { method: 'POST', pattern: '/chats/:business/:contact/messages/:id/edit', public: true, handler: handleEditMessage },
  { method: 'POST', pattern: '/chats/:business/:contact/messages/:id/unsend', public: true, handler: handleUnsendMessage },
  { method: 'POST', pattern: '/messages/:id/status', public: true, handler: handleMessageStatus },
  { method: 'GET', pattern: '/settings', public: true, handler: handleSettings },
  { method: 'POST', pattern: '/settings', public: true, handler: handleSettings },
  { method: 'POST', pattern: '/story-mention', public: true, handler: storyRoute('mention') },
  { method: 'POST', pattern: '/story-reply', public: true, handler: storyRoute('reply') },
  { method: 'POST', pattern: '/media/:mediaId/comments', public: true, handler: handleCustomerComment },
  { method: 'POST', pattern: '/mentions', public: true, handler: handleCustomerMention },
  { method: 'POST', pattern: '/containers/:id/status', public: true, handler: handleSetContainerStatus },
];
