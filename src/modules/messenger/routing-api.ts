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
      if (sel.name === 'id') row.id = t.id;
      else if (sel.name === 'updated_time') row.updated_time = formatGraphTime(t.updated_at);
      else if (sel.name === 'is_owner') row.is_owner = t.owner_app_id === null || t.owner_app_id === callerAppId;
      else if (sel.name === 'messages') {
        const msgs = listMessagesForThread(ctx, t.id, MESSENGER_LIMITS.maxListLimit);
        row.messages = {
          data: msgs.map((m) => ({ id: m.id, created_time: formatGraphTime(m.at) })),
        };
      } else if (sel.name === 'participants') {
        row.participants = { data: [{ id: page.id }, { id: t.contact_id }] };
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
