// Instagram webhook envelope builder and subscription-aware dispatcher.
// docs: business-messaging/instagram-messaging/webhooks.md
// docs: instagram-platform/webhooks/fields.md
// docs: instagram-platform/webhooks/examples.md
import { coversInstagramField } from '../../core/instagram-fields.ts';
import type { SimContext, SubscribedAppRecord } from '../../core/types.ts';
import { toAbsoluteUrl } from '../../core/url.ts';
import { findLinkedPage } from './auth.ts';
import { getIgSettings } from './store.ts';
import type { IgLoginMode, IgMessageRecord } from './types.ts';

interface SubscriptionTarget {
  appId: string;
  objectId: string;
  entry: SubscribedAppRecord;
}

function findSubscribedTargets(ctx: SimContext, igUserId: string, field: string): SubscriptionTarget[] {
  const candidates: SubscribedAppRecord[] = [...ctx.store.getSubscribedApps(igUserId)];
  const page = findLinkedPage({ ...ctx, req: stubReq(), token: null, app: null, traceId: '', responseHeaders: {} }, igUserId);
  if (page) {
    for (const row of ctx.store.getSubscribedApps(page.id)) {
      if (!candidates.some((c) => c.appId === row.appId)) {
        candidates.push(row);
      }
    }
  }
  const out: SubscriptionTarget[] = [];
  for (const entry of candidates) {
    if (entry.subscribedFields.length > 0 && !coversInstagramField(entry.subscribedFields, field, entry.objectId !== igUserId)) {
      continue;
    }
    if (!entry.overrideCallbackUri) {
      const appSub = ctx.store.getSubscriptions(entry.appId, 'instagram')[0]
        ?? ctx.store.getSubscriptions(entry.appId, 'page')[0];
      if (!appSub || !appSub.active) continue;
      if (appSub.fields.length > 0 && !appSub.fields.includes(field)) continue;
    }
    out.push({ appId: entry.appId, objectId: entry.objectId, entry });
  }
  return out;
}

function stubReq() {
  return {
    method: 'GET',
    rawMethod: 'GET',
    host: 'graph.facebook.com',
    path: '/',
    version: 'v27.0',
    explicitVersion: false,
    segments: [],
    query: new URLSearchParams(),
    headers: {},
    params: {},
    files: [],
    rawBody: Buffer.alloc(0),
    remoteAddress: '127.0.0.1',
    isHttps: false,
  };
}

function resolveWebhookModes(ctx: SimContext, explicit?: IgLoginMode): IgLoginMode[] {
  if (explicit) return [explicit];
  const settings = getIgSettings(ctx);
  if (settings.webhook_mode === 'facebook') return ['facebook'];
  if (settings.webhook_mode === 'instagram') return ['instagram'];
  return ['facebook'];
}

export function buildMessagingEnvelope(
  igUserId: string,
  senderId: string,
  recipientId: string,
  timestampMs: number,
  body: Record<string, unknown>,
): Record<string, unknown> {
  return {
    object: 'instagram',
    entry: [
      {
        id: igUserId,
        time: timestampMs,
        messaging: [
          {
            sender: { id: senderId },
            recipient: { id: recipientId },
            timestamp: timestampMs,
            ...body,
          },
        ],
      },
    ],
  };
}

export async function dispatchIgField(
  ctx: SimContext,
  igUserId: string,
  field: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const targets = findSubscribedTargets(ctx, igUserId, field);
  if (targets.length === 0) {
    ctx.webhooks.recordSkipped({ object: 'instagram', objectId: igUserId, field });
    return;
  }
  for (const target of targets) {
    await ctx.webhooks.dispatch({
      object: 'instagram',
      objectId: target.objectId,
      field,
      payload,
      appId: target.appId,
    });
  }
}

export function buildMessageWebhookObject(ctx: SimContext, msg: IgMessageRecord): Record<string, unknown> {
  const out: Record<string, unknown> = { mid: msg.id };
  if (msg.text !== undefined) out.text = msg.text;
  if (msg.direction === 'out') out.is_echo = true;
  if (msg.is_self) out.is_self = true;
  if (msg.unsent) {
    out.is_deleted = true;
    delete out.text;
  }
  if (msg.type === 'unsupported') out.is_unsupported = true;
  if (msg.quick_reply_payload !== undefined) {
    out.quick_reply = { payload: msg.quick_reply_payload };
  }
  if (msg.admin_text !== undefined) out.admin_text = msg.admin_text;
  if (msg.handoff_reason !== undefined) out.handoff_reason = msg.handoff_reason;
  if (msg.referral) out.referral = msg.referral;
  if (msg.story?.kind === 'reply') {
    out.reply_to = { story: { url: toAbsoluteUrl(ctx, msg.story.url), id: msg.story.story_id } };
  } else if (msg.reply_to) {
    out.reply_to = { mid: msg.reply_to };
  }
  const attachments = buildWebhookAttachments(ctx, msg);
  if (attachments.length > 0) out.attachments = attachments;
  return out;
}

function buildWebhookAttachments(ctx: SimContext, msg: IgMessageRecord): Array<{ type: string; payload: Record<string, unknown> }> {
  if (msg.unsent) return [];
  if (msg.attachments && msg.attachments.length > 0) {
    return msg.attachments.map((att) => {
      const payload = { ...att.payload };
      if (typeof payload.url === 'string' && payload.url.length > 0) {
        payload.url = toAbsoluteUrl(ctx, payload.url);
      }
      return { type: att.type, payload };
    });
  }
  if (msg.story?.kind === 'mention') {
    return [{ type: 'story_mention', payload: { url: toAbsoluteUrl(ctx, msg.story.url) } }];
  }
  if (msg.share) {
    const payload: Record<string, unknown> = {};
    if (msg.share.url) payload.url = toAbsoluteUrl(ctx, msg.share.url);
    if (msg.share.media_id) payload.id = msg.share.media_id;
    return [{ type: msg.share.kind, payload }];
  }
  if (msg.media) {
    const type = msg.type === 'document' ? 'file' : msg.type === 'sticker' ? 'image' : msg.type;
    return [{ type, payload: { url: toAbsoluteUrl(ctx, msg.media.url) } }];
  }
  return [];
}

export async function emitMessageWebhook(
  ctx: SimContext,
  msg: IgMessageRecord,
  mode?: IgLoginMode,
): Promise<void> {
  const senderId = msg.direction === 'in' ? msg.contact : msg.business;
  const recipientId = msg.direction === 'in' ? msg.business : msg.contact;
  const payload = buildMessagingEnvelope(msg.business, senderId, recipientId, msg.at, {
    message: buildMessageWebhookObject(ctx, msg),
  });
  const modes = resolveWebhookModes(ctx, mode);
  if (msg.direction === 'out') {
    const field = modes.includes('instagram') ? 'message_echoes' : 'messages';
    await dispatchIgField(ctx, msg.business, field, payload);
    return;
  }
  await dispatchIgField(ctx, msg.business, 'messages', payload);
}

export async function emitReactionWebhook(
  ctx: SimContext,
  igUserId: string,
  igsid: string,
  mid: string,
  action: 'react' | 'unreact',
  emoji?: string,
  reactionName?: string,
): Promise<void> {
  const now = ctx.clock.nowMs();
  const reaction: Record<string, unknown> = { mid, action };
  if (action === 'react') {
    reaction.reaction = reactionName ?? 'love';
    if (emoji) reaction.emoji = emoji;
  }
  const payload = buildMessagingEnvelope(igUserId, igsid, igUserId, now, { reaction });
  await dispatchIgField(ctx, igUserId, 'message_reactions', payload);
}

export async function emitSeenWebhook(
  ctx: SimContext,
  igUserId: string,
  igsid: string,
  mid: string,
): Promise<void> {
  const now = ctx.clock.nowMs();
  const payload = buildMessagingEnvelope(igUserId, igsid, igUserId, now, { read: { mid } });
  await dispatchIgField(ctx, igUserId, 'messaging_seen', payload);
}

export async function emitPostbackWebhook(
  ctx: SimContext,
  igUserId: string,
  igsid: string,
  mid: string,
  title: string,
  payloadStr: string,
): Promise<void> {
  const now = ctx.clock.nowMs();
  const payload = buildMessagingEnvelope(igUserId, igsid, igUserId, now, {
    postback: { mid, title, payload: payloadStr },
  });
  await dispatchIgField(ctx, igUserId, 'messaging_postbacks', payload);
}

export async function emitReferralWebhook(
  ctx: SimContext,
  igUserId: string,
  igsid: string,
  ref: string,
  source: string,
  type = 'OPEN_THREAD',
): Promise<void> {
  const now = ctx.clock.nowMs();
  const payload = buildMessagingEnvelope(igUserId, igsid, igUserId, now, {
    referral: { ref, source, type },
  });
  await dispatchIgField(ctx, igUserId, 'messaging_referral', payload);
}

export async function emitMessageEditWebhook(
  ctx: SimContext,
  igUserId: string,
  igsid: string,
  mid: string,
  text: string,
  numEdit: number,
): Promise<void> {
  const now = ctx.clock.nowMs();
  const payload = buildMessagingEnvelope(igUserId, igsid, igUserId, now, {
    message_edit: { mid, text, num_edit: numEdit },
  });
  await dispatchIgField(ctx, igUserId, 'message_edit', payload);
}

export async function emitCommentWebhook(
  ctx: SimContext,
  input: {
    igUserId: string;
    field: 'comments' | 'live_comments';
    commentId: string;
    parentId?: string;
    fromId: string;
    fromUsername: string;
    text: string;
    mediaId: string;
    mediaProductType: string;
    mode?: IgLoginMode;
  },
): Promise<void> {
  const now = ctx.clock.nowMs();
  const activeMode = resolveWebhookModes(ctx, input.mode)[0] ?? 'facebook';
  if (activeMode === 'instagram') {
    const payload = {
      object: 'instagram',
      entry: [
        {
          id: input.igUserId,
          time: Math.floor(now / 1000),
          field: input.field,
          value: {
            id: input.commentId,
            ...(input.parentId ? { parent_id: input.parentId } : {}),
            from: { id: input.fromId, username: input.fromUsername },
            text: input.text,
            media: { id: input.mediaId, media_product_type: input.mediaProductType },
          },
        },
      ],
    };
    await dispatchIgField(ctx, input.igUserId, input.field, payload);
    return;
  }
  const payload = {
    object: 'instagram',
    entry: [
      {
        id: input.igUserId,
        time: Math.floor(now / 1000),
        changes: [
          {
            field: input.field,
            value: {
              from: { id: input.fromId, username: input.fromUsername },
              comment_id: input.commentId,
              ...(input.parentId ? { parent_id: input.parentId } : {}),
              text: input.text,
              media: { id: input.mediaId, media_product_type: input.mediaProductType },
            },
          },
        ],
      },
    ],
  };
  await dispatchIgField(ctx, input.igUserId, input.field, payload);
}

export async function emitMentionWebhook(
  ctx: SimContext,
  input: {
    igUserId: string;
    mediaId: string;
    commentId?: string;
    fromId: string;
    fromUsername: string;
    text: string;
    mode?: IgLoginMode;
  },
): Promise<void> {
  const now = ctx.clock.nowMs();
  const activeMode = resolveWebhookModes(ctx, input.mode)[0] ?? 'facebook';
  if (activeMode === 'instagram') {
    // docs: instagram-platform/webhooks/fields.md — mentions are included in comments on IG Login.
    await emitCommentWebhook(ctx, {
      igUserId: input.igUserId,
      field: 'comments',
      commentId: input.commentId ?? input.mediaId,
      fromId: input.fromId,
      fromUsername: input.fromUsername,
      text: input.text,
      mediaId: input.mediaId,
      mediaProductType: 'FEED',
      mode: 'instagram',
    });
    return;
  }
  const value: Record<string, unknown> = { media_id: input.mediaId };
  if (input.commentId) value.comment_id = input.commentId;
  const payload = {
    object: 'instagram',
    entry: [
      {
        id: input.igUserId,
        time: Math.floor(now / 1000),
        changes: [{ field: 'mentions', value }],
      },
    ],
  };
  await dispatchIgField(ctx, input.igUserId, 'mentions', payload);
}
