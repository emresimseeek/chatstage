// Messenger Platform webhook payload builders and subscription-gated dispatcher.
// docs: business-messaging/messenger-platform/webhooks.md
// docs: business-messaging/messenger-platform/webhooks/webhook-events/*.md
import type { SimContext, WebhookDelivery } from '../../core/types.ts';
import { toAbsoluteUrl } from '../../core/url.ts';
import { getSettings } from './state.ts';
import type { MessengerMessageRecord, MessengerThreadRecord, StoredAttachment } from './types.ts';

const STANDBY_ELIGIBLE_FIELDS = new Set([
  'messages',
  'message_reads',
  'message_deliveries',
  'messaging_postbacks',
]);

function mapEmojiToReactionName(emoji: string): string {
  switch (emoji) {
    case '😀':
    case '😊':
    case '😄':
    case '🙂':
      return 'smile';
    case '😡':
    case '😠':
      return 'angry';
    case '😢':
    case '😭':
    case '🙁':
      return 'sad';
    case '😮':
    case '😲':
      return 'wow';
    case '❤️':
    case '❤':
    case '😍':
      return 'love';
    case '👍':
      return 'like';
    case '👎':
      return 'dislike';
    default:
      return 'other';
  }
}

export function buildWebhookMessageAttachments(
  ctx: SimContext,
  pageId: string,
  msg: MessengerMessageRecord,
): Array<Record<string, unknown>> {
  const settings = getSettings(ctx, pageId);
  const out: Array<Record<string, unknown>> = [];
  for (const att of msg.attachments ?? []) {
    const payload = { ...att.payload };
    if (typeof payload.url === 'string' && payload.url.length > 0) {
      payload.url = toAbsoluteUrl(ctx, payload.url);
    }
    if (att.type === 'sticker' && settings.sticker_transition_dual_attachment) {
      out.push({ type: 'sticker', payload });
      if (typeof payload.url === 'string') {
        out.push({ type: 'image', payload: { url: payload.url } });
      }
      continue;
    }
    out.push({ type: att.type, payload });
  }
  return out;
}

function getAppsSubscribedToField(ctx: SimContext, pageId: string, field: string): string[] {
  const pageSubs = ctx.store.getSubscribedApps(pageId);
  const matched: string[] = [];
  for (const sub of pageSubs) {
    if (sub.subscribedFields.includes(field)) {
      matched.push(sub.appId);
    }
  }
  return matched;
}

/**
 * Dispatches a Messenger Platform webhook strictly to apps that installed the Page
 * via /{page}/subscribed_apps AND subscribed to the field.
 * Honors Handover Protocol standby routing when thread.owner_app_id is set.
 */
export async function dispatchMessengerWebhook(
  ctx: SimContext,
  pageId: string,
  field: string,
  event: Record<string, unknown>,
  options?: { thread?: MessengerThreadRecord | null; targetAppId?: string },
): Promise<WebhookDelivery[]> {
  const now = ctx.clock.nowMs();
  const thread = options?.thread ?? null;
  const deliveries: WebhookDelivery[] = [];

  if (options?.targetAppId) {
    const subs = ctx.store.getSubscribedApps(pageId);
    const entry = subs.find((s) => s.appId === options.targetAppId);
    if (!entry || !entry.subscribedFields.includes(field)) return deliveries;
    const payload = { object: 'page', entry: [{ id: pageId, time: now, messaging: [event] }] };
    deliveries.push(...(await ctx.webhooks.dispatch({
      object: 'page', objectId: pageId, field, payload, appId: options.targetAppId,
    })));
    return deliveries;
  }

  const ownerAppId = thread?.owner_app_id ?? null;
  const normalAppIds = getAppsSubscribedToField(ctx, pageId, field);
  const standbyAppIds = ownerAppId && STANDBY_ELIGIBLE_FIELDS.has(field)
    ? getAppsSubscribedToField(ctx, pageId, 'standby')
    : [];

  for (const appId of normalAppIds) {
    if (ownerAppId && STANDBY_ELIGIBLE_FIELDS.has(field) && appId !== ownerAppId) {
      continue;
    }
    const payload = { object: 'page', entry: [{ id: pageId, time: now, messaging: [event] }] };
    deliveries.push(...(await ctx.webhooks.dispatch({
      object: 'page', objectId: pageId, field, payload, appId,
    })));
  }

  if (ownerAppId && STANDBY_ELIGIBLE_FIELDS.has(field)) {
    for (const appId of standbyAppIds) {
      if (appId === ownerAppId) continue;
      // docs: webhooks/webhook-events/standby.md — postback payload stripped on standby.
      const standbyEvent = field === 'messaging_postbacks' && event.postback && typeof event.postback === 'object'
        ? {
            ...event,
            postback: stripPostbackPayload(event.postback as Record<string, unknown>),
          }
        : event;
      const payload = { object: 'page', entry: [{ id: pageId, time: now, standby: [standbyEvent] }] };
      deliveries.push(...(await ctx.webhooks.dispatch({
        object: 'page', objectId: pageId, field: 'standby', payload, appId,
      })));
    }
  }

  if (deliveries.length === 0 && field !== 'standby') {
    ctx.webhooks.recordSkipped({ object: 'page', objectId: pageId, field });
  }
  return deliveries;
}

function stripPostbackPayload(postback: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...postback };
  delete copy.payload;
  return copy;
}

export function emitInboundMessageWebhook(
  ctx: SimContext,
  thread: MessengerThreadRecord,
  msg: MessengerMessageRecord,
): Promise<WebhookDelivery[]> {
  const messageObj: Record<string, unknown> = { mid: msg.id };
  if (msg.text !== undefined) messageObj.text = msg.text;
  if (msg.quick_reply_payload !== undefined) {
    messageObj.quick_reply = { payload: msg.quick_reply_payload };
  }
  if (msg.reply_to !== undefined) {
    messageObj.reply_to = { mid: msg.reply_to, is_self_reply: msg.is_self_reply === true };
  }
  if (msg.attachments && msg.attachments.length > 0) {
    messageObj.attachments = buildWebhookMessageAttachments(ctx, msg.page_id, msg);
  }
  if (msg.referral) {
    messageObj.referral = msg.referral;
  }
  if (msg.commands && msg.commands.length > 0) {
    messageObj.commands = msg.commands;
  }
  return dispatchMessengerWebhook(
    ctx,
    msg.page_id,
    'messages',
    {
      sender: { id: msg.contact_id },
      recipient: { id: msg.page_id },
      timestamp: msg.at,
      message: messageObj,
    },
    { thread },
  );
}

export function emitEchoWebhook(
  ctx: SimContext,
  thread: MessengerThreadRecord,
  msg: MessengerMessageRecord,
): Promise<WebhookDelivery[]> {
  const messageObj: Record<string, unknown> = {
    is_echo: true,
    app_id: msg.app_id ?? '',
    mid: msg.id,
  };
  if (msg.metadata !== undefined) messageObj.metadata = msg.metadata;
  if (msg.text !== undefined) messageObj.text = msg.text;
  if (msg.reply_to !== undefined) {
    messageObj.reply_to = { mid: msg.reply_to, is_self_reply: msg.is_self_reply === true };
  }
  if (msg.attachments && msg.attachments.length > 0) {
    messageObj.attachments = msg.attachments.map((att) => normalizeEchoAttachment(ctx, att));
  }
  return dispatchMessengerWebhook(
    ctx,
    msg.page_id,
    'message_echoes',
    {
      sender: { id: msg.page_id },
      recipient: { id: msg.contact_id },
      timestamp: msg.at,
      message: messageObj,
    },
    { thread },
  );
}

function normalizeEchoAttachment(ctx: SimContext, att: StoredAttachment): Record<string, unknown> {
  // docs: webhooks/webhook-events/message-echoes.md — attachment_id in echo template media payload is numeric if possible.
  if (att.type === 'template' && att.payload.template_type === 'media' && Array.isArray(att.payload.elements)) {
    const elements = att.payload.elements.map((el) => {
      if (el && typeof el === 'object' && !Array.isArray(el)) {
        const rec = el as Record<string, unknown>;
        if (typeof rec.attachment_id === 'string' && /^\d+$/.test(rec.attachment_id)) {
          return { ...rec, attachment_id: Number(rec.attachment_id) };
        }
      }
      return el;
    });
    return { type: att.type, payload: { ...att.payload, elements } };
  }
  const payload = { ...att.payload };
  if (typeof payload.url === 'string' && payload.url.length > 0) {
    payload.url = toAbsoluteUrl(ctx, payload.url);
  }
  return { type: att.type, payload };
}

export function emitDeliveryWebhook(
  ctx: SimContext,
  thread: MessengerThreadRecord,
  mids: string[],
  watermark: number,
): Promise<WebhookDelivery[]> {
  return dispatchMessengerWebhook(
    ctx,
    thread.page_id,
    'message_deliveries',
    {
      sender: { id: thread.contact_id },
      recipient: { id: thread.page_id },
      delivery: { mids, watermark },
    },
    { thread },
  );
}

export function emitReadWebhook(
  ctx: SimContext,
  thread: MessengerThreadRecord,
  watermark: number,
): Promise<WebhookDelivery[]> {
  return dispatchMessengerWebhook(
    ctx,
    thread.page_id,
    'message_reads',
    {
      sender: { id: thread.contact_id },
      recipient: { id: thread.page_id },
      timestamp: ctx.clock.nowMs(),
      read: { watermark },
    },
    { thread },
  );
}

export function emitReactionWebhook(
  ctx: SimContext,
  thread: MessengerThreadRecord,
  mid: string,
  emoji: string,
  action: 'react' | 'unreact',
): Promise<WebhookDelivery[]> {
  return dispatchMessengerWebhook(
    ctx,
    thread.page_id,
    'message_reactions',
    {
      sender: { id: thread.contact_id },
      recipient: { id: thread.page_id },
      timestamp: ctx.clock.nowMs(),
      reaction: {
        reaction: mapEmojiToReactionName(emoji),
        emoji,
        action,
        mid,
      },
    },
    { thread },
  );
}

export function emitEditWebhook(
  ctx: SimContext,
  thread: MessengerThreadRecord,
  mid: string,
  text: string,
  numEdit: number,
): Promise<WebhookDelivery[]> {
  return dispatchMessengerWebhook(
    ctx,
    thread.page_id,
    'message_edits',
    {
      sender: { id: thread.contact_id },
      recipient: { id: thread.page_id },
      timestamp: ctx.clock.nowMs(),
      message_edit: { mid, text, num_edit: numEdit },
    },
    { thread },
  );
}

export function emitPostbackWebhook(
  ctx: SimContext,
  thread: MessengerThreadRecord,
  input: { mid: string; title: string; payload: string; referral?: Record<string, unknown> },
): Promise<WebhookDelivery[]> {
  const postback: Record<string, unknown> = {
    mid: input.mid,
    title: input.title,
    payload: input.payload,
  };
  if (input.referral) postback.referral = input.referral;
  return dispatchMessengerWebhook(
    ctx,
    thread.page_id,
    'messaging_postbacks',
    {
      sender: { id: thread.contact_id },
      recipient: { id: thread.page_id },
      timestamp: ctx.clock.nowMs(),
      postback,
    },
    { thread },
  );
}

export function emitReferralWebhook(
  ctx: SimContext,
  thread: MessengerThreadRecord,
  referral: Record<string, unknown>,
): Promise<WebhookDelivery[]> {
  return dispatchMessengerWebhook(
    ctx,
    thread.page_id,
    'messaging_referrals',
    {
      sender: { id: thread.contact_id },
      recipient: { id: thread.page_id },
      timestamp: ctx.clock.nowMs(),
      referral,
    },
    { thread },
  );
}

export function emitOptinWebhook(
  ctx: SimContext,
  thread: MessengerThreadRecord,
  optin: Record<string, unknown>,
): Promise<WebhookDelivery[]> {
  return dispatchMessengerWebhook(
    ctx,
    thread.page_id,
    'messaging_optins',
    {
      sender: { id: thread.contact_id },
      recipient: { id: thread.page_id },
      timestamp: ctx.clock.nowMs(),
      optin,
    },
    { thread },
  );
}

export function emitFeedbackWebhook(
  ctx: SimContext,
  thread: MessengerThreadRecord,
  feedbackScreens: Array<Record<string, unknown>>,
): Promise<WebhookDelivery[]> {
  return dispatchMessengerWebhook(
    ctx,
    thread.page_id,
    'messaging_feedback',
    {
      sender: { id: thread.contact_id },
      recipient: { id: thread.page_id },
      timestamp: ctx.clock.nowMs(),
      messaging_feedback: { feedback_screens: feedbackScreens },
    },
    { thread },
  );
}

export function emitHandoverWebhook(
  ctx: SimContext,
  pageId: string,
  psid: string,
  eventKey: 'pass_thread_control' | 'take_thread_control' | 'request_thread_control' | 'app_roles',
  body: Record<string, unknown>,
  targetAppId?: string,
): Promise<WebhookDelivery[]> {
  return dispatchMessengerWebhook(
    ctx,
    pageId,
    'messaging_handovers',
    {
      sender: { id: psid },
      recipient: { id: pageId },
      timestamp: ctx.clock.nowMs(),
      [eventKey]: body,
    },
    targetAppId ? { targetAppId } : undefined,
  );
}
