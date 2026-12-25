// Conversations read API and Conversation Routing / Handover Protocol endpoints.
// docs: business-messaging/messenger-platform/conversations.md
// docs: business-messaging/messenger-platform/reference/page-thread-owner.md
// docs: business-messaging/messenger-platform/reference/conversation-routing-pass-thread-control-api.md
// docs: business-messaging/messenger-platform/reference/conversation-routing-take-thread-control-api.md
// docs: business-messaging/messenger-platform/reference/conversation-routing-request-thread-control-api.md
// docs: business-messaging/messenger-platform/reference/conversation-routing-release-thread-control-api.md
// docs: business-messaging/messenger-platform/reference/conversation-routing-extend-thread-control-api.md
import { resolveLocale } from '../../core/errors.ts';
import { parseFields } from '../../core/fields.ts';
import { paginate, parsePagingParams } from '../../core/paging.ts';
import type { GraphObject, OutgoingResponse, RequestContext } from '../../core/types.ts';
import { validateEndpointParams } from '../../core/validate.ts';
import {
  isWellFormedPsid,
  messengerCannotSendToId,
  messengerInvalidParam,
  messengerInvalidRecipientId,
  messengerServiceUnavailable,
  messengerUnexpectedInternalError,
} from './errors.ts';
import {
  assertMessagingAccess,
  formatGraphTime,
  getOrCreateThread,
  getThread,
  listMessagesForThread,
  listThreadsForPage,
  resolvePage,
  saveThread,
} from './state.ts';
import { MESSENGER_LIMITS } from './types.ts';
import { parseJsonObject } from './validate-message.ts';
import { emitHandoverWebhook } from './webhooks.ts';

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function extractRecipientId(raw: unknown): string {
  const rec = parseJsonObject(raw, 'recipient');
  const id = rec?.id !== undefined ? String(rec.id).trim() : '';
  if (!id) {
    throw messengerInvalidParam('recipient.id is required', undefined, 'recipient');
  }
  return id;
}

function buildParticipantList(ctx: RequestContext, ids: readonly string[]): { data: Array<Record<string, unknown>> } {
  return {
    data: ids.map((id) => {
      const node = ctx.store.getObject(id);
      return {
        id,
        ...(typeof node?.fields.name === 'string' ? { name: node.fields.name } : {}),
        ...(typeof node?.fields.email === 'string' ? { email: node.fields.email } : {}),
      };
    }),
  };
}

function readThreadField(
  ctx: RequestContext,
  page: GraphObject,
  t: ReturnType<typeof listThreadsForPage>[number],
  field: string,
  callerAppId: string,
): { found: boolean; value: unknown } {
  const msgs = () => listMessagesForThread(ctx, t.id, MESSENGER_LIMITS.maxListLimit);
  switch (field) {
    case 'id':
      return { found: true, value: t.id };
    case 'updated_time':
      return { found: true, value: formatGraphTime(t.updated_at) };
    case 'unread_count':
      return { found: true, value: t.unread };
    case 'message_count':
      return { found: true, value: msgs().length };
    case 'can_reply': {
      const now = ctx.clock.nowMs();
      const open = t.last_customer_message_at === null
        ? false
        : now <= (t.window_open_until ?? (t.last_customer_message_at + MESSENGER_LIMITS.standardWindowMs));
      return { found: true, value: open };
    }
    case 'is_owner':
      return { found: true, value: t.owner_app_id === null || t.owner_app_id === callerAppId };
    case 'is_subscribed':
      return { found: true, value: true };
    case 'folder':
      return { found: true, value: t.folder };
    case 'link':
      return { found: true, value: `/${page.id}/inbox/${t.id}/` };
    case 'linked_group':
      return { found: true, value: null };
    case 'name': {
      const contact = ctx.store.getObject(t.contact_id);
      return { found: true, value: typeof contact?.fields.name === 'string' ? contact.fields.name : '' };
    }
    case 'participants':
      return { found: true, value: buildParticipantList(ctx, [t.contact_id, page.id]) };
    case 'former_participants':
      return { found: true, value: { data: [] } };
    case 'senders': {
      const senderIds = new Set<string>([t.contact_id, page.id]);
      for (const m of msgs()) {
        senderIds.add(m.direction === 'in' ? m.contact_id : m.page_id);
      }
      return { found: true, value: buildParticipantList(ctx, [...senderIds]) };
    }
    case 'scoped_thread_key':
      return { found: true, value: t.id };
    case 'snippet': {
      const latest = msgs()[0];
      return { found: true, value: latest?.text ?? '' };
    }
    case 'wallpaper':
      return { found: true, value: '' };
    case 'messages':
      return {
        found: true,
        value: {
          data: msgs().map((m) => ({ id: m.id, created_time: formatGraphTime(m.at) })),
        },
      };
    default:
      return { found: false, value: undefined };
  }
}

export function handleGetConversations(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const page = resolvePage(ctx, pathParams.id ?? 'me');
  assertMessagingAccess(ctx, page);
  validateEndpointParams(ctx.spec, 'Page', 'conversations', 'GET', ctx.req.params);
  const platformRaw = asNonEmptyString(ctx.req.query.get('platform') ?? ctx.req.params.platform);
  const platform = platformRaw ? platformRaw.toLowerCase() : undefined;
  const userId = asNonEmptyString(ctx.req.query.get('user_id') ?? ctx.req.params.user_id);
  if (userId) {
    const userObj = ctx.store.getObject(userId);
    if (!userObj || userObj.type !== 'User') {
      throw messengerServiceUnavailable();
    }
  }
  const convLimit = ctx.usage.checkNamedLimit('msgr_conversations', `msgr_conversations:${page.id}`);
  if (!convLimit.allowed) throw ctx.usage.limits.toGraphError(convLimit);
  const threads = listThreadsForPage(ctx, page.id, platform, userId);
  const rawFields = ctx.req.query.get('fields') ?? asNonEmptyString(ctx.req.params.fields);
  const selections = parseFields(rawFields);
  const callerAppId = ctx.app?.id ?? ctx.token?.appId ?? '';

  const data = threads.map((t) => {
    if (selections.length === 0) {
      return userId ? { id: t.id } : { id: t.id, updated_time: formatGraphTime(t.updated_at) };
    }
    const row: Record<string, unknown> = { id: t.id };
    for (const sel of selections) {
      const res = readThreadField(ctx, page, t, sel.name, callerAppId);
      if (res.found) {
        row[sel.name] = res.value;
      } else {
        throw messengerInvalidParam(`Tried accessing nonexisting field (${sel.name}) on node type (UnifiedThread)`, undefined, 'fields');
      }
    }
    return row;
  });

  const paging = parsePagingParams(ctx.req.query, ctx.req.params);
  const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
  return { status: 200, body: paginate(data, paging, baseUrl, ctx.req.query) };
}

export function handleGetThreadOwner(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const page = resolvePage(ctx, pathParams.id ?? 'me');
  assertMessagingAccess(ctx, page);
  const recipientId = asNonEmptyString(ctx.req.query.get('recipient') ?? ctx.req.params.recipient);
  if (!recipientId) {
    throw messengerInvalidParam('The parameter recipient is required');
  }
  // Observed on the real API, December 2026: unknown or non-User recipient returns #100.
  const contact = ctx.store.getObject(recipientId);
  if (!contact || contact.type !== 'User') {
    throw messengerInvalidRecipientId();
  }
  const thread = getThread(ctx, page.id, recipientId, 'messenger');
  if (!thread || !thread.owner_app_id) {
    return { status: 200, body: { data: [] } };
  }
  const details: Record<string, unknown> = { app_id: thread.owner_app_id };
  if (thread.owner_expiration !== null) {
    details.expiration = thread.owner_expiration;
  }
  return { status: 200, body: { data: [{ thread_owner: details }] } };
}

function requireValidPsid(ctx: RequestContext, psid: string): void {
  const contact = ctx.store.getObject(psid);
  if (contact && contact.type === 'User') return;
  if (!contact && isWellFormedPsid(psid)) {
    throw messengerUnexpectedInternalError(resolveLocale(ctx.req));
  }
  throw messengerCannotSendToId();
}

export async function handlePassThreadControl(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): Promise<OutgoingResponse> {
  const page = resolvePage(ctx, pathParams.id ?? 'me');
  assertMessagingAccess(ctx, page);
  const psid = extractRecipientId(ctx.req.params.recipient);
  requireValidPsid(ctx, psid);
  const targetAppId = ctx.req.params.target_app_id !== undefined
    ? String(ctx.req.params.target_app_id).trim()
    : '';
  const metadata = typeof ctx.req.params.metadata === 'string' ? ctx.req.params.metadata : undefined;
  const thread = getOrCreateThread(ctx, page.id, psid, 'messenger');
  const prevOwner = thread.owner_app_id;
  const nowSec = ctx.clock.nowSeconds();
  thread.owner_app_id = targetAppId || null;
  thread.owner_expiration = targetAppId ? nowSec + MESSENGER_LIMITS.threadControlDefaultDurationSec : null;
  thread.updated_at = ctx.clock.nowMs();
  saveThread(ctx, thread);

  const eventBody: Record<string, unknown> = {
    previous_owner_app_id: prevOwner,
    new_owner_app_id: thread.owner_app_id,
    ...(metadata !== undefined ? { metadata } : {}),
  };
  await emitHandoverWebhook(ctx, page.id, psid, 'pass_thread_control', eventBody, targetAppId || undefined);
  return { status: 200, body: { success: true } };
}

export async function handleTakeThreadControl(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): Promise<OutgoingResponse> {
  const page = resolvePage(ctx, pathParams.id ?? 'me');
  assertMessagingAccess(ctx, page);
  const psid = extractRecipientId(ctx.req.params.recipient);
  requireValidPsid(ctx, psid);
  const metadata = typeof ctx.req.params.metadata === 'string' ? ctx.req.params.metadata : undefined;
  const callerAppId = ctx.app?.id ?? ctx.token?.appId ?? '';
  const thread = getOrCreateThread(ctx, page.id, psid, 'messenger');
  const prevOwner = thread.owner_app_id;
  thread.owner_app_id = callerAppId || null;
  thread.owner_expiration = callerAppId ? ctx.clock.nowSeconds() + MESSENGER_LIMITS.threadControlDefaultDurationSec : null;
  thread.updated_at = ctx.clock.nowMs();
  saveThread(ctx, thread);

  const eventBody: Record<string, unknown> = {
    previous_owner_app_id: prevOwner,
    new_owner_app_id: thread.owner_app_id,
    ...(metadata !== undefined ? { metadata } : {}),
  };
  if (prevOwner && prevOwner !== callerAppId) {
    await emitHandoverWebhook(ctx, page.id, psid, 'take_thread_control', eventBody, prevOwner);
  }
  return { status: 200, body: { success: true } };
}

export async function handleRequestThreadControl(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): Promise<OutgoingResponse> {
  const page = resolvePage(ctx, pathParams.id ?? 'me');
  assertMessagingAccess(ctx, page);
  const psid = extractRecipientId(ctx.req.params.recipient);
  requireValidPsid(ctx, psid);
  const metadata = typeof ctx.req.params.metadata === 'string' ? ctx.req.params.metadata : undefined;
  const callerAppId = ctx.app?.id ?? ctx.token?.appId ?? '';
  const thread = getOrCreateThread(ctx, page.id, psid, 'messenger');
  const eventBody: Record<string, unknown> = {
    requested_owner_app_id: callerAppId,
    ...(metadata !== undefined ? { metadata } : {}),
  };
  if (thread.owner_app_id) {
    await emitHandoverWebhook(ctx, page.id, psid, 'request_thread_control', eventBody, thread.owner_app_id);
  }
  return { status: 200, body: { success: true } };
}

export function handleReleaseThreadControl(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const page = resolvePage(ctx, pathParams.id ?? 'me');
  assertMessagingAccess(ctx, page);
  const psid = extractRecipientId(ctx.req.params.recipient);
  requireValidPsid(ctx, psid);
  const thread = getOrCreateThread(ctx, page.id, psid, 'messenger');
  thread.owner_app_id = null;
  thread.owner_expiration = null;
  thread.updated_at = ctx.clock.nowMs();
  saveThread(ctx, thread);
  return { status: 200, body: { success: true } };
}

export function handleExtendThreadControl(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const page = resolvePage(ctx, pathParams.id ?? 'me');
  assertMessagingAccess(ctx, page);
  const psid = extractRecipientId(ctx.req.params.recipient);
  requireValidPsid(ctx, psid);
  const duration = ctx.req.params.duration !== undefined
    ? Number(ctx.req.params.duration)
    : MESSENGER_LIMITS.threadControlDefaultDurationSec;
  if (!Number.isFinite(duration) || duration <= 0) {
    throw messengerInvalidParam('duration must be a positive integer', undefined, 'duration');
  }
  const thread = getOrCreateThread(ctx, page.id, psid, 'messenger');
  const base = Math.max(thread.owner_expiration ?? 0, ctx.clock.nowSeconds());
  thread.owner_expiration = base + Math.floor(duration);
  thread.updated_at = ctx.clock.nowMs();
  saveThread(ctx, thread);
  return { status: 200, body: { success: true } };
}

export function readThreadIsOwner(ctx: RequestContext, obj: GraphObject): boolean {
  const callerAppId = ctx.app?.id ?? ctx.token?.appId ?? '';
  const owner = typeof obj.fields.owner_app_id === 'string' ? obj.fields.owner_app_id : null;
  return owner === null || owner === callerAppId;
}

export function readThreadComputedField(ctx: RequestContext, obj: GraphObject, field: string): unknown {
  const pageId = String(obj.fields.page_id ?? '');
  const page = ctx.store.getObject(pageId);
  if (!page) return undefined;
  const t = listThreadsForPage(ctx, pageId).find((item) => item.id === obj.id);
  if (!t) return undefined;
  const callerAppId = ctx.app?.id ?? ctx.token?.appId ?? '';
  return readThreadField(ctx, page, t, field, callerAppId).value;
}

export function readMessageFrom(ctx: RequestContext, obj: GraphObject): Record<string, unknown> {
  const isInbound = obj.fields.direction === 'in';
  const id = String(isInbound ? obj.fields.contact_id ?? '' : obj.fields.page_id ?? '');
  const node = ctx.store.getObject(id);
  return {
    id,
    ...(typeof node?.fields.name === 'string' ? { name: node.fields.name } : {}),
  };
}

export function readMessageTo(ctx: RequestContext, obj: GraphObject): { data: Array<Record<string, unknown>> } {
  const isInbound = obj.fields.direction === 'in';
  const id = String(isInbound ? obj.fields.page_id ?? '' : obj.fields.contact_id ?? '');
  const node = ctx.store.getObject(id);
  return {
    data: [{ id, ...(typeof node?.fields.name === 'string' ? { name: node.fields.name } : {}) }],
  };
}
