// Instagram conversations, message details, messenger profile (ice breakers, persistent menu),
// welcome message flows and user profile API.
// docs: instagram-platform/instagram-api-with-instagram-login/conversations-api.md
// docs: business-messaging/instagram-messaging/features/ice-breakers.md
// docs: business-messaging/instagram-messaging/features/persistent-menu.md
// docs: instagram-platform/instagram-api-with-instagram-login/welcome-message-ads.md
// docs: business-messaging/instagram-messaging/features/user-profile.md
import { GraphError, invalidParameter, missingParameter, resolveLocale, unknownObject } from '../../core/errors.ts';
import { runParamChecks } from '../../core/param-check.ts';
import type { OutgoingResponse, RequestContext } from '../../core/types.ts';
import { toAbsoluteUrl } from '../../core/url.ts';
import { assertBasicScope, assertMessagesScope, findLinkedIgUser, resolveIgTarget } from './auth.ts';
import { igPageNotLinked, igUserConsentRequired } from './errors.ts';
import { IG_PERSISTENT_MENU_RULES } from './schemas.ts';
import {
  deleteWelcomeFlow,
  getConversationById,
  getIgContact,
  getIgMessage,
  getMessengerProfileData,
  getWelcomeFlow,
  getWindowOpenUntil,
  listConversationsForBusiness,
  listMessagesForChat,
  listWelcomeFlows,
  saveMessengerProfileData,
  saveWelcomeFlow,
} from './store.ts';
import {
  MAX_CONVERSATION_MESSAGE_DETAILS,
  MAX_ICE_BREAKERS,
  type IgWelcomeFlowRecord,
} from './types.ts';

function asNonEmptyString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return null;
}

function isoTime(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+0000');
}

function igIceBreakerSchemaError(locale: 'en' | 'tr'): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    subcode: 2534058,
    type: 'OAuthException',
    message: 'Invalid parameter',
    userTitle: locale === 'tr' ? 'Geçersiz Sohbet Başlatma Sorusu Şeması' : 'Invalid Icebreaker Schema',
    userMessage: 'Icebreaker params keysets must be of the form (question, payload) or (call_to_actions, locale).  All icebreaker param keysets in a single request must be of the same form.',
    isTransient: false,
    errorData: { blame_field_specs: [['ice_breakers']] },
  });
}

function readIgConversationFields(
  ctx: RequestContext,
  conv: ReturnType<typeof listConversationsForBusiness>[number],
  rawFields: string | null,
): Record<string, unknown> {
  if (!rawFields) {
    return { id: conv.id, updated_time: isoTime(conv.updated_at) };
  }
  const requested = rawFields.split(',').map((s) => s.trim()).filter(Boolean);
  const messages = listMessagesForChat(ctx, conv.business, conv.contact, 100);
  const contact = getIgContact(ctx, conv.contact);
  const out: Record<string, unknown> = { id: conv.id };
  for (const field of requested) {
    switch (field) {
      case 'id': out.id = conv.id; break;
      case 'updated_time': out.updated_time = isoTime(conv.updated_at); break;
      case 'unread_count': out.unread_count = conv.unread; break;
      case 'message_count': out.message_count = messages.length; break;
      case 'can_reply': {
        const until = getWindowOpenUntil(conv, false, ctx.clock.nowMs());
        out.can_reply = until !== null && ctx.clock.nowMs() <= until;
        break;
      }
      case 'is_owner': out.is_owner = true; break;
      case 'is_subscribed': out.is_subscribed = true; break;
      case 'folder': out.folder = 'inbox'; break;
      case 'link': out.link = `/${conv.business}/inbox/${conv.id}/`; break;
      case 'name': out.name = contact?.name ?? ''; break;
      case 'snippet': out.snippet = messages[0]?.text ?? ''; break;
      case 'participants': out.participants = { data: [{ id: conv.contact, username: contact?.handle ?? conv.contact }, { id: conv.business }] }; break;
      case 'former_participants': out.former_participants = { data: [] }; break;
      case 'senders': out.senders = { data: [{ id: conv.contact, username: contact?.handle ?? conv.contact }, { id: conv.business }] }; break;
      case 'messages': out.messages = { data: messages.map((m) => ({ id: m.id, created_time: isoTime(m.at) })) }; break;
      default:
        throw invalidParameter(`Tried accessing nonexisting field (${field}) on node type (UnifiedThread)`, 'fields');
    }
  }
  return out;
}

export function handleGetConversations(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const rawId = pathParams.id ?? 'me';
  if (rawId !== 'me') {
    const obj = ctx.store.getObject(rawId);
    if (obj?.type === 'Page' && (!findLinkedIgUser(ctx, obj) || obj.fields.instagram_professional === false)) {
      throw igPageNotLinked(resolveLocale(ctx.req));
    }
  }
  const target = resolveIgTarget(ctx, rawId);
  assertMessagesScope(ctx, target.loginMode);
  const convLimit = ctx.usage.checkNamedLimit('ig_conversations', `ig_conversations:${target.igUser.id}`);
  if (!convLimit.allowed) throw ctx.usage.limits.toGraphError(convLimit);
  const userIdFilter = asNonEmptyString(ctx.req.query.get('user_id') ?? ctx.req.params.user_id);
  let convs = listConversationsForBusiness(ctx, target.igUser.id);
  if (userIdFilter) {
    convs = convs.filter((c) => c.contact === userIdFilter);
  }
  const rawFields = ctx.req.query.get('fields') ?? asNonEmptyString(ctx.req.params.fields) ?? null;
  return {
    status: 200,
    body: {
      data: convs.map((c) => readIgConversationFields(ctx, c, rawFields)),
    },
  };
}

export function handleGetConversation(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const convId = pathParams.conversationId ?? '';
  const conv = getConversationById(ctx, convId);
  if (!conv) throw unknownObject(convId);
  const messages = listMessagesForChat(ctx, conv.business, conv.contact, 100);
  return {
    status: 200,
    body: {
      id: conv.id,
      updated_time: isoTime(conv.updated_at),
      messages: {
        data: messages.map((m) => ({
          id: m.id,
          created_time: isoTime(m.at),
        })),
      },
    },
  };
}

export function handleGetMessage(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const mid = pathParams.messageId ?? '';
  const msg = getIgMessage(ctx, mid);
  if (!msg) throw unknownObject(mid);
  // docs: conversations-api.md — only details for the 20 most recent messages are returned.
  const recent = listMessagesForChat(ctx, msg.business, msg.contact, MAX_CONVERSATION_MESSAGE_DETAILS);
  if (!recent.some((r) => r.id === msg.id)) {
    throw invalidParameter('This message has been deleted or is older than the 20 most recent messages');
  }
  const fieldsParam = ctx.req.query.get('fields') ?? 'id,created_time';
  const requested = new Set(fieldsParam.split(',').map((s) => s.trim()).filter(Boolean));
  const out: Record<string, unknown> = { id: msg.id };
  if (requested.has('created_time')) out.created_time = isoTime(msg.at);
  if (requested.has('from')) {
    const id = msg.direction === 'in' ? msg.contact : msg.business;
    const contact = getIgContact(ctx, id);
    out.from = { id, username: contact?.handle ?? id };
  }
  if (requested.has('to')) {
    const id = msg.direction === 'in' ? msg.business : msg.contact;
    const contact = getIgContact(ctx, id);
    out.to = { data: [{ id, username: contact?.handle ?? id }] };
  }
  if (requested.has('message')) out.message = msg.unsent ? '' : (msg.text ?? '');
  if (requested.has('story') && msg.story) {
    const storyLink = toAbsoluteUrl(ctx, msg.story.url, { req: ctx.req });
    out.story = msg.story.kind === 'mention'
      ? { mention: { link: storyLink, id: msg.story.story_id } }
      : { reply_to: { link: storyLink, id: msg.story.story_id } };
  }
  if (requested.has('attachments') && msg.attachments) {
    out.attachments = {
      data: msg.attachments.map((att) => {
        const payload = { ...att.payload };
        if (typeof payload.url === 'string' && payload.url.length > 0) {
          payload.url = toAbsoluteUrl(ctx, payload.url, { req: ctx.req });
        }
        return { ...att, payload };
      }),
    };
  }
  if (requested.has('reactions') && msg.reactions.length > 0) {
    out.reactions = { data: msg.reactions };
  }
  if (requested.has('shares')) {
    out.shares = { data: [] };
  }
  if (requested.has('tags')) {
    out.tags = { data: [] };
  }
  if (requested.has('reply_to') && msg.reply_to) {
    out.reply_to = { mid: msg.reply_to };
  }
  return { status: 200, body: out };
}

export function handleGetUserProfile(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const igsid = pathParams.igsid ?? '';
  const contact = getIgContact(ctx, igsid);
  if (!contact) throw unknownObject(igsid);
  const target = resolveIgTarget(ctx, 'me');
  assertBasicScope(ctx, target.loginMode);
  assertMessagesScope(ctx, target.loginMode);
  if (contact.blocked_business) {
    throw invalidParameter('User profile is unavailable because the user has blocked this business');
  }
  if (!contact.has_consented) {
    throw igUserConsentRequired();
  }
  const fieldsParam = ctx.req.query.get('fields') ?? 'name,username,profile_pic';
  const requested = fieldsParam.split(',').map((s) => s.trim()).filter(Boolean);
  const all: Record<string, unknown> = {
    id: contact.id,
    name: contact.name,
    username: contact.handle,
    profile_pic: contact.picture ? toAbsoluteUrl(ctx, contact.picture, { req: ctx.req }) : '',
    is_verified_user: contact.is_verified_user,
    follower_count: contact.follower_count,
    is_user_follow_business: contact.is_user_follow_business,
    is_business_follow_user: contact.is_business_follow_user,
  };
  const out: Record<string, unknown> = {};
  for (const field of requested) {
    if (!Object.hasOwn(all, field)) {
      throw invalidParameter(`Tried accessing nonexisting field (${field}) on node type (User)`, 'fields');
    }
    out[field] = all[field];
  }
  return { status: 200, body: out };
}

export function handleMessengerProfile(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const target = resolveIgTarget(ctx, pathParams.id ?? 'me');
  assertMessagesScope(ctx, target.loginMode);
  const current = getMessengerProfileData(ctx, target.igUser.id);

  if (ctx.req.method === 'GET') {
    const rawFields = ctx.req.query.get('fields') ?? 'ice_breakers,persistent_menu';
    const fields = rawFields.split(',').map((f) => f.trim()).filter(Boolean);
    const data: Array<Record<string, unknown>> = [];
    for (const field of fields) {
      if (field === 'ice_breakers' && Array.isArray(current.ice_breakers)) {
        for (const item of current.ice_breakers) {
          if (item && typeof item === 'object') data.push(item as Record<string, unknown>);
        }
      } else if (field === 'persistent_menu' && current.persistent_menu !== undefined) {
        data.push({ persistent_menu: current.persistent_menu });
      }
    }
    return { status: 200, body: { data } };
  }

  if (ctx.req.method === 'POST') {
    const locale = resolveLocale(ctx.req);
    if (ctx.req.params.ice_breakers !== undefined) {
      const ib = ctx.req.params.ice_breakers;
      if (!Array.isArray(ib) || ib.length === 0) throw igIceBreakerSchemaError(locale);
      for (const entry of ib) {
        const obj = parseJsonObject(entry);
        const ctas = obj?.call_to_actions;
        if (!Array.isArray(ctas)) throw igIceBreakerSchemaError(locale);
        if (ctas.length > MAX_ICE_BREAKERS) {
          throw invalidParameter(`Maximum of ${String(MAX_ICE_BREAKERS)} ice breakers are supported`, 'ice_breakers');
        }
        for (const cta of ctas) {
          const ctaObj = parseJsonObject(cta);
          if (!ctaObj || typeof ctaObj.question !== 'string' || typeof ctaObj.payload !== 'string') {
            throw igIceBreakerSchemaError(locale);
          }
        }
      }
      current.ice_breakers = ib;
    }
    if (ctx.req.params.persistent_menu !== undefined) {
      runParamChecks({ persistent_menu: ctx.req.params.persistent_menu }, IG_PERSISTENT_MENU_RULES);
      current.persistent_menu = ctx.req.params.persistent_menu;
    }
    saveMessengerProfileData(ctx, target.igUser.id, current);
    return { status: 200, body: { result: 'success' } };
  }

  if (ctx.req.method === 'DELETE') {
    const rawFields = ctx.req.params.fields;
    const fields = Array.isArray(rawFields) ? rawFields.map(String) : [];
    for (const f of fields) delete current[f];
    saveMessengerProfileData(ctx, target.igUser.id, current);
    return { status: 200, body: { result: 'success' } };
  }

  throw invalidParameter(`Unsupported method ${ctx.req.method}`);
}

export function handleWelcomeMessageFlows(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const target = resolveIgTarget(ctx, pathParams.id ?? 'me');
  assertMessagesScope(ctx, target.loginMode);
  const flowId = asNonEmptyString(ctx.req.query.get('flow_id') ?? ctx.req.params.flow_id);

  if (ctx.req.method === 'GET') {
    if (flowId) {
      const flow = getWelcomeFlow(ctx, flowId);
      if (!flow || flow.owner_id !== target.igUser.id) throw unknownObject(flowId);
      return { status: 200, body: flow };
    }
    const flows = listWelcomeFlows(ctx, target.igUser.id);
    const limit = Number.parseInt(ctx.req.query.get('limit') ?? '50', 10);
    return { status: 200, body: { data: flows.slice(0, Number.isFinite(limit) ? limit : 50) } };
  }

  if (ctx.req.method === 'POST') {
    if (flowId) {
      const existing = getWelcomeFlow(ctx, flowId);
      if (!existing || existing.owner_id !== target.igUser.id) throw unknownObject(flowId);
      if (existing.is_used_in_ad) {
        throw invalidParameter('A welcome message flow connected to an ad cannot be updated');
      }
      const nextName = asNonEmptyString(ctx.req.params.name);
      const next: IgWelcomeFlowRecord = {
        ...existing,
        ...(nextName ? { name: nextName } : {}),
        ...(Array.isArray(ctx.req.params.welcome_message_flow)
          ? { welcome_message_flow: ctx.req.params.welcome_message_flow }
          : {}),
        last_update_time: isoTime(ctx.clock.nowMs()),
      };
      saveWelcomeFlow(ctx, next);
      return { status: 200, body: { success: true } };
    }
    const name = asNonEmptyString(ctx.req.params.name);
    if (!name) throw missingParameter('name');
    const eligible = ctx.req.params.eligible_platforms;
    if (!Array.isArray(eligible) || !eligible.includes('instagram')) {
      throw invalidParameter("eligible_platforms must include 'instagram'", 'eligible_platforms');
    }
    const flowMessages = ctx.req.params.welcome_message_flow;
    if (!Array.isArray(flowMessages) || flowMessages.length === 0) {
      throw missingParameter('welcome_message_flow');
    }
    const id = ctx.ids.nextId();
    const record: IgWelcomeFlowRecord = {
      id,
      owner_id: target.igUser.id,
      name,
      eligible_platforms: eligible.map(String),
      welcome_message_flow: flowMessages,
      is_used_in_ad: false,
      last_update_time: isoTime(ctx.clock.nowMs()),
    };
    saveWelcomeFlow(ctx, record);
    return { status: 200, body: { flow_id: id } };
  }

  if (ctx.req.method === 'DELETE') {
    if (!flowId) throw missingParameter('flow_id');
    const existing = getWelcomeFlow(ctx, flowId);
    if (!existing || existing.owner_id !== target.igUser.id) throw unknownObject(flowId);
    if (existing.is_used_in_ad) {
      throw invalidParameter('A welcome message flow connected to an ad cannot be deleted');
    }
    deleteWelcomeFlow(ctx, flowId);
    return { status: 200, body: { success: true } };
  }

  throw invalidParameter(`Unsupported method ${ctx.req.method}`);
}
