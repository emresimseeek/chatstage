// Control API handlers under /_sim/whatsapp/* matching docs/control-api.md.
// docs: docs/control-api.md
// docs: business-messaging/whatsapp/webhooks/reference/messages/*.md
import { paginateControl, windowOpenUntil } from '../../core/chat/index.ts';
import type { GraphObject, OutgoingResponse, RequestContext, SimContext } from '../../core/types.ts';
import { handleAccountStateControl, handlePhoneStateControl, handleTemplateControl } from './control-state.ts';
import { handleBusinessEcho, handleBusinessEchoEditOrDelete } from './control-echo.ts';
import { handleFlowExchangeControl, handleGetFlowControl, handleRecordClickControl } from './control-flows.ts';
import { controlError } from './errors.ts';
import { issueMediaDownloadUrl, storeMediaAsset } from './media.ts';
import { computeHealthStatus } from './health.ts';
import { applyMessageStatus, claimMessageStatus, toContractMessage } from './messages.ts';
import {
  ensureContact,
  findWabaForPhone,
  getChat,
  getMessage,
  getSettings,
  listChatsForBusiness,
  listContacts,
  listMessagesForChat,
  makeBsuid,
  makeIdentityHash,
  makeParentBsuid,
  makeWamid,
  normalizeDigits,
  saveChat,
  saveContact,
  saveMessage,
  saveSettings,
  TYPE_PHONE,
} from './state.ts';
import type { WaContactRecord, WaMessageRecord, WaMessageStatus, WaMessageType, WaSettings } from './types.ts';
import { dispatchAccountWebhook, dispatchInboundWebhook, dispatchStatusWebhook, dispatchValueErrorWebhook } from './webhooks.ts';

function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

function handleGetBusinesses(ctx: RequestContext): OutgoingResponse {
  const phones = ctx.store.listObjects(TYPE_PHONE, 100);
  const data = phones.map((p) => {
    const waba = findWabaForPhone(ctx, p.id);
    const healthStatus = computeHealthStatus(ctx, p, 'PHONE_NUMBER');
    return {
      id: p.id,
      name: String(p.fields.verified_name ?? p.fields.display_phone_number ?? p.id),
      handle: String(p.fields.display_phone_number ?? p.id),
      picture: String(p.fields.picture ?? ''),
      ...(waba ? { waba_id: waba.id } : {}),
      health_state: typeof p.fields.health_state === 'string' ? p.fields.health_state : 'ok',
      account_health_state: typeof waba?.fields.health_state === 'string' ? waba.fields.health_state : 'ok',
      health_status: healthStatus,
    };
  });
  return { status: 200, body: { data, next: null } };
}

function handleContacts(ctx: RequestContext): OutgoingResponse {
  if (ctx.req.method === 'GET') {
    const items = listContacts(ctx).map((c) => ({
      id: c.id,
      name: c.name,
      handle: c.handle,
      picture: c.picture,
      wa_id: c.wa_id,
      user_id: c.user_id,
      ...(c.username ? { username: c.username } : {}),
    }));
    return { status: 200, body: paginateControl(items, ctx.req.query) };
  }
  const name = typeof ctx.req.params.name === 'string' ? ctx.req.params.name.trim() : '';
  if (!name) return controlError(400, 'invalid_params', 'name is required');
  const rawHandle = typeof ctx.req.params.handle === 'string' ? ctx.req.params.handle.trim() : '';
  const waId = rawHandle ? normalizeDigits(rawHandle) : `155501${ctx.ids.nextId().slice(-5)}`;
  const contact: WaContactRecord = {
    id: waId,
    wa_id: waId,
    phone: rawHandle || `+${waId}`,
    name,
    handle: rawHandle || `+${waId}`,
    picture: typeof ctx.req.params.picture === 'string' ? ctx.req.params.picture : '',
    user_id: typeof ctx.req.params.user_id === 'string' ? ctx.req.params.user_id : makeBsuid(waId),
    parent_user_id: makeParentBsuid(waId),
    identity_key_hash: makeIdentityHash(waId),
    ...(typeof ctx.req.params.username === 'string' ? { username: ctx.req.params.username } : {}),
    ...(ctx.req.params.phone_hidden === true ? { phone_hidden: true } : {}),
  };
  saveContact(ctx, contact);
  return { status: 201, body: { id: contact.id, name: contact.name, handle: contact.handle, picture: contact.picture, wa_id: contact.wa_id, user_id: contact.user_id } };
}

function latestVisibleMessage(ctx: SimContext, business: string, contact: string, hintId?: string): WaMessageRecord | null {
  if (hintId) {
    const hinted = getMessage(ctx, hintId);
    if (hinted && hinted.type !== 'reaction') return hinted;
  }
  const msgs = listMessagesForChat(ctx, business, contact);
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i]!.type !== 'reaction') return msgs[i]!;
  }
  return null;
}

function handleGetChats(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const business = pathParams.business ?? '';
  const entries = listChatsForBusiness(ctx, business).map((c) => ({
    chat: c,
    lastMsg: latestVisibleMessage(ctx, business, c.contact, c.last_message_id),
  }));
  entries.sort((a, b) => (b.lastMsg?.at ?? 0) - (a.lastMsg?.at ?? 0));
  const items = entries.map(({ chat: c, lastMsg }) => ({
    contact: c.contact,
    last_message: lastMsg ? toContractMessage(lastMsg, ctx) : null,
    unread: c.unread,
    window_open_until: windowOpenUntil(c.last_inbound_at, ctx.clock.nowMs()),
  }));
  return { status: 200, body: paginateControl(items, ctx.req.query) };
}

function handleGetChatMessages(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const business = pathParams.business ?? '';
  const contact = pathParams.contact ?? '';
  const msgs = listMessagesForChat(ctx, business, contact)
    .filter((m) => m.type !== 'reaction' || m.status === 'failed')
    .reverse()
    .map((m) => toContractMessage(m, ctx));
  return { status: 200, body: paginateControl(msgs, ctx.req.query) };
}

function buildInboundMediaPayload(
  ctx: RequestContext,
  phone: GraphObject,
  type: WaMessageType,
  base: Record<string, unknown>,
  mediaIn: Record<string, unknown>,
): { webhookMsg: Record<string, unknown>; msgPatch: Partial<WaMessageRecord>; type: WaMessageType } {
  const defaultMime = type === 'image' ? 'image/jpeg' : type === 'video' ? 'video/mp4' : type === 'audio' ? 'audio/ogg; codecs=opus' : type === 'sticker' ? 'image/webp' : 'application/pdf';
  const dataB64 = typeof mediaIn.data_base64 === 'string' ? mediaIn.data_base64 : '';
  const mimeType = typeof mediaIn.mime_type === 'string' ? mediaIn.mime_type : defaultMime;
  const filename = typeof mediaIn.filename === 'string' ? mediaIn.filename : undefined;
  const caption = typeof mediaIn.caption === 'string' ? mediaIn.caption : undefined;
  const buf = dataB64 ? Buffer.from(dataB64, 'base64') : Buffer.from('sample');
  const meta = storeMediaAsset(ctx, { ownerId: phone.id, mimeType, data: buf, filename, source: 'inbound' });
  const mediaUrl = issueMediaDownloadUrl(ctx, meta, false);
  const webhookMedia: Record<string, unknown> = {
    mime_type: meta.mime_type,
    sha256: meta.sha256,
    id: meta.id,
    url: mediaUrl,
    ...(caption ? { caption } : {}),
    ...(filename && type === 'document' ? { filename } : {}),
    ...(type === 'audio' ? { voice: Boolean(mediaIn.voice) } : {}),
    ...(type === 'sticker' ? { animated: Boolean(mediaIn.animated) } : {}),
  };
  return {
    type,
    webhookMsg: { ...base, type, [type]: webhookMedia },
    msgPatch: {
      media: {
        id: meta.id,
        url: `/_sim/media/${encodeURIComponent(meta.id)}`,
        mime_type: meta.mime_type,
        size: meta.file_size,
        ...(filename ? { filename } : {}),
        ...(caption ? { caption } : {}),
        ...(type === 'audio' ? { voice: Boolean(mediaIn.voice) } : {}),
      },
      ...(caption ? { text: caption } : {}),
    },
  };
}

function buildInboundPayload(
  ctx: RequestContext,
  phone: GraphObject,
  contact: WaContactRecord,
  wamid: string,
  nowMs: number,
): { webhookMsg: Record<string, unknown>; msgPatch: Partial<WaMessageRecord>; type: WaMessageType } {
  const params = ctx.req.params;
  const type = String(params.type ?? 'text') as WaMessageType;
  const base: Record<string, unknown> = { id: wamid, timestamp: String(Math.floor(nowMs / 1000)) };
  if (params.referral) base.referral = params.referral;
  if (params.context) base.context = params.context;
  else if (typeof params.reply_to === 'string' && params.reply_to) {
    base.context = { from: normalizeDigits(String(phone.fields.display_phone_number ?? '')), id: params.reply_to };
  }
  if (type === 'text') {
    const body = typeof params.text === 'string' ? params.text : String(asRecord(params.text)?.body ?? '');
    return { type, webhookMsg: { ...base, type: 'text', text: { body } }, msgPatch: { text: body } };
  }
  if (type === 'image' || type === 'video' || type === 'audio' || type === 'document' || type === 'sticker') {
    return buildInboundMediaPayload(ctx, phone, type, base, asRecord(params.media) ?? {});
  }
  if (type === 'location') {
    const loc = asRecord(params.location) ?? {};
    const location = {
      latitude: Number(loc.latitude ?? 0),
      longitude: Number(loc.longitude ?? 0),
      ...(typeof loc.name === 'string' ? { name: loc.name } : {}),
      ...(typeof loc.address === 'string' ? { address: loc.address } : {}),
      ...(typeof loc.url === 'string' ? { url: loc.url } : {}),
    };
    return { type, webhookMsg: { ...base, type: 'location', location }, msgPatch: { location } };
  }
  if (type === 'contacts') {
    const contacts = Array.isArray(params.contacts) ? (params.contacts as Array<Record<string, unknown>>) : [];
    return { type, webhookMsg: { ...base, type: 'contacts', contacts }, msgPatch: { contacts } };
  }
  if (type === 'button_reply') {
    const br = asRecord(params.button_reply) ?? asRecord(params.interactive)?.button_reply ?? { id: 'btn', title: 'Button' };
    return { type, webhookMsg: { ...base, type: 'interactive', interactive: { type: 'button_reply', button_reply: br } }, msgPatch: { interactive: { type: 'button_reply', button_reply: br }, text: String(asRecord(br)?.title ?? '') } };
  }
  if (type === 'list_reply') {
    const lr = asRecord(params.list_reply) ?? asRecord(params.interactive)?.list_reply ?? { id: 'row', title: 'Row' };
    return { type, webhookMsg: { ...base, type: 'interactive', interactive: { type: 'list_reply', list_reply: lr } }, msgPatch: { interactive: { type: 'list_reply', list_reply: lr }, text: String(asRecord(lr)?.title ?? '') } };
  }
  if (type === 'button') {
    const btn = asRecord(params.button) ?? { payload: String(params.text ?? 'OK'), text: String(params.text ?? 'OK') };
    return { type, webhookMsg: { ...base, type: 'button', button: btn }, msgPatch: { text: String(btn.text ?? '') } };
  }
  if (type === 'interactive') {
    const inter = asRecord(params.interactive) ?? {};
    const nfm = asRecord(inter.nfm_reply);
    const displayText = typeof nfm?.body === 'string' && nfm.body ? nfm.body : undefined;
    return {
      type,
      webhookMsg: { ...base, type: 'interactive', interactive: inter },
      msgPatch: { interactive: inter, ...(displayText ? { text: displayText } : {}) },
    };
  }
  if (type === 'order') {
    const order = asRecord(params.order) ?? { catalog_id: '', product_items: [] };
    return { type, webhookMsg: { ...base, type: 'order', order }, msgPatch: { order } };
  }
  if (type === 'system') {
    const sys = asRecord(params.system) ?? { body: `User ${contact.name} changed number`, type: 'user_changed_number', user_id: contact.user_id };
    return { type, webhookMsg: { ...base, type: 'system', system: sys }, msgPatch: { system: sys, text: String(sys.body ?? '') } };
  }
  const unsupported = asRecord(params.unsupported) ?? { type: 'poll_update' };
  const errCode = Number(params.error_code ?? 131051);
  const title = errCode === 131060 ? 'This message is currently unavailable.' : 'Message type unknown';
  return {
    type: 'unsupported',
    webhookMsg: { ...base, type: 'unsupported', unsupported, errors: [{ code: errCode, title, message: title, error_data: { details: 'Message type is currently not supported.' } }] },
    msgPatch: { unsupported },
  };
}

async function handleCustomerMessage(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contactId = pathParams.contact ?? '';
  const phone = ctx.store.getObject(business);
  if (!phone || phone.type !== TYPE_PHONE) return controlError(404, 'not_found', `Business phone '${business}' not found`);
  const contact = ensureContact(ctx, contactId);
  const now = ctx.clock.nowMs();
  const wamid = makeWamid(ctx, contact.wa_id);
  const { webhookMsg, msgPatch, type } = buildInboundPayload(ctx, phone, contact, wamid, now);
  const msg: WaMessageRecord = {
    id: wamid,
    channel: 'whatsapp',
    business,
    contact: contact.id,
    direction: 'in',
    type,
    at: now,
    reactions: [],
    edited: false,
    unsent: false,
    ...msgPatch,
    ...(typeof ctx.req.params.reply_to === 'string' ? { reply_to: ctx.req.params.reply_to } : {}),
  };
  saveMessage(ctx, msg);
  const chat = getChat(ctx, business, contact.id);
  chat.last_message_id = wamid;
  chat.last_inbound_at = now;
  chat.unread += 1;
  chat.customer_typing = false;
  if (ctx.req.params.referral) {
    chat.free_entry_point_until = now + 72 * 60 * 60 * 1000;
  }
  saveChat(ctx, chat);
  await dispatchInboundWebhook(ctx, phone, contact, webhookMsg);
  const contractMsg = toContractMessage(msg, ctx);
  ctx.events.emit('chat.message', contractMsg);
  return { status: 201, body: contractMsg };
}

async function handleCustomerReaction(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contactId = pathParams.contact ?? '';
  const phone = ctx.store.getObject(business);
  if (!phone || phone.type !== TYPE_PHONE) return controlError(404, 'not_found', 'Phone not found');
  const targetId = typeof ctx.req.params.message_id === 'string' ? ctx.req.params.message_id : '';
  const emoji = typeof ctx.req.params.emoji === 'string' ? ctx.req.params.emoji : '';
  const target = getMessage(ctx, targetId);
  if (!target) return controlError(404, 'not_found', `Message '${targetId}' not found`);
  const contact = ensureContact(ctx, contactId);
  const others = target.reactions.filter((r) => r.by !== 'customer');
  const updated = { ...target, reactions: emoji ? [...others, { by: 'customer' as const, emoji }] : others };
  saveMessage(ctx, updated);
  await dispatchInboundWebhook(ctx, phone, contact, {
    id: makeWamid(ctx, contact.wa_id),
    timestamp: String(ctx.clock.nowSeconds()),
    type: 'reaction',
    reaction: { message_id: targetId, ...(emoji ? { emoji } : {}) },
  });
  ctx.events.emit('chat.message', toContractMessage(updated, ctx));
  return { status: 200, body: { ok: true } };
}

async function handleCustomerEditOrUnsend(ctx: RequestContext, pathParams: Record<string, string>, action: 'edit' | 'unsend'): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contactId = pathParams.contact ?? '';
  const messageId = pathParams.id ?? '';
  const phone = ctx.store.getObject(business);
  if (!phone || phone.type !== TYPE_PHONE) return controlError(404, 'not_found', 'Phone not found');
  const target = getMessage(ctx, messageId);
  if (!target) return controlError(404, 'not_found', `Message '${messageId}' not found`);
  const contact = ensureContact(ctx, contactId);
  if (action === 'edit') {
    const newText = typeof ctx.req.params.text === 'string' ? ctx.req.params.text : '';
    const updated = { ...target, text: newText, edited: true };
    saveMessage(ctx, updated);
    await dispatchInboundWebhook(ctx, phone, contact, {
      id: makeWamid(ctx, contact.wa_id),
      timestamp: String(ctx.clock.nowSeconds()),
      type: 'edit',
      edit: { original_message_id: messageId, message: { type: 'text', text: { body: newText } } },
    });
    ctx.events.emit('chat.message', toContractMessage(updated, ctx));
    return { status: 200, body: toContractMessage(updated, ctx) };
  }
  const updated = { ...target, unsent: true };
  saveMessage(ctx, updated);
  await dispatchInboundWebhook(ctx, phone, contact, {
    id: makeWamid(ctx, contact.wa_id),
    timestamp: String(ctx.clock.nowSeconds()),
    type: 'revoke',
    revoke: { original_message_id: messageId },
  });
  ctx.events.emit('chat.message', toContractMessage(updated, ctx));
  return { status: 200, body: toContractMessage(updated, ctx) };
}

async function handleCustomerRead(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contactId = pathParams.contact ?? '';
  const phone = ctx.store.getObject(business);
  if (!phone || phone.type !== TYPE_PHONE) return controlError(404, 'not_found', 'Phone not found');
  const upTo = typeof ctx.req.params.message_id === 'string' ? ctx.req.params.message_id : '';
  const contact = ensureContact(ctx, contactId);
  const chat = getChat(ctx, business, contact.id);
  if (chat.unread !== 0) {
    chat.unread = 0;
    saveChat(ctx, chat);
  }
  // docs: business-messaging/whatsapp/messages/reaction-messages.md — reactions only trigger sent (not delivered/read).
  const msgs = listMessagesForChat(ctx, business, contact.id).filter(
    (m) => m.direction === 'out' && m.type !== 'reaction' && m.status !== 'read' && m.status !== 'played' && m.status !== 'failed',
  );
  const upToMsg = upTo ? getMessage(ctx, upTo) : null;
  const claimedBatch = msgs
    .filter((m) => !upToMsg || m.at <= upToMsg.at)
    .map((m) => claimMessageStatus(ctx, m, 'read'));
  for (const { previous } of claimedBatch) {
    await dispatchStatusWebhook(ctx, phone, contact, previous, 'read');
  }
  ctx.events.emit('chat.read', { channel: 'whatsapp', business, contact: contact.id, by: 'customer', up_to: upTo });
  return { status: 200, body: { ok: true } };
}

function handleCustomerTyping(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const business = pathParams.business ?? '';
  const contactId = pathParams.contact ?? '';
  const on = ctx.req.params.on !== false;
  const chat = getChat(ctx, business, contactId);
  chat.customer_typing = on;
  saveChat(ctx, chat);
  ctx.events.emit('chat.typing', { channel: 'whatsapp', business, contact: contactId, by: 'customer', on });
  return { status: 200, body: { ok: true } };
}

async function handleManualStatus(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const msg = getMessage(ctx, pathParams.id ?? '');
  if (!msg) return controlError(404, 'not_found', 'Message not found');
  const status = String(ctx.req.params.status ?? '') as WaMessageStatus;
  if (!['sent', 'delivered', 'read', 'played', 'failed'].includes(status)) {
    return controlError(400, 'invalid_status', 'status must be sent, delivered, read, played or failed');
  }
  // docs: business-messaging/whatsapp/messages/reaction-messages.md — reactions trigger only sent (or failed).
  if (msg.type === 'reaction' && (status === 'delivered' || status === 'read' || status === 'played')) {
    return controlError(400, 'invalid_status', 'Reaction messages only support sent or failed statuses');
  }
  const phone = ctx.store.getObject(msg.business);
  if (!phone) return controlError(404, 'not_found', 'Business phone not found');
  const contact = ensureContact(ctx, msg.contact);
  const errorCode = typeof ctx.req.params.error_code === 'number' ? ctx.req.params.error_code : undefined;
  const updated = await applyMessageStatus(ctx, phone, contact, msg, status, errorCode);
  return { status: 200, body: toContractMessage(updated, ctx) };
}

function handleControlSettings(ctx: RequestContext): OutgoingResponse {
  if (ctx.req.method === 'GET') {
    return { status: 200, body: getSettings(ctx) };
  }
  return { status: 200, body: saveSettings(ctx, ctx.req.params as Partial<WaSettings>) };
}

export function buildWhatsappControlRoutes(): Array<{
  method: 'GET' | 'POST';
  pattern: string;
  handler: (ctx: RequestContext, pathParams: Record<string, string>) => Promise<OutgoingResponse> | OutgoingResponse;
}> {
  return [
    { method: 'GET', pattern: '/businesses', handler: handleGetBusinesses },
    { method: 'GET', pattern: '/contacts', handler: handleContacts },
    { method: 'POST', pattern: '/contacts', handler: handleContacts },
    { method: 'GET', pattern: '/chats/:business', handler: handleGetChats },
    { method: 'GET', pattern: '/chats/:business/:contact/messages', handler: handleGetChatMessages },
    { method: 'POST', pattern: '/chats/:business/:contact/messages', handler: handleCustomerMessage },
    { method: 'POST', pattern: '/chats/:business/:contact/read', handler: handleCustomerRead },
    { method: 'POST', pattern: '/chats/:business/:contact/typing', handler: handleCustomerTyping },
    { method: 'POST', pattern: '/chats/:business/:contact/reactions', handler: handleCustomerReaction },
    { method: 'POST', pattern: '/chats/:business/:contact/messages/:id/edit', handler: (ctx, p) => handleCustomerEditOrUnsend(ctx, p, 'edit') },
    { method: 'POST', pattern: '/chats/:business/:contact/messages/:id/unsend', handler: (ctx, p) => handleCustomerEditOrUnsend(ctx, p, 'unsend') },
    { method: 'POST', pattern: '/chats/:business/:contact/echoes', handler: handleBusinessEcho },
    { method: 'POST', pattern: '/chats/:business/:contact/echoes/:id/edit', handler: (ctx, p) => handleBusinessEchoEditOrDelete(ctx, p, 'edit') },
    { method: 'POST', pattern: '/chats/:business/:contact/echoes/:id/delete', handler: (ctx, p) => handleBusinessEchoEditOrDelete(ctx, p, 'delete') },
    { method: 'POST', pattern: '/chats/:business/:contact/messages/:id/click', handler: handleRecordClickControl },
    { method: 'GET', pattern: '/flows/:id', handler: handleGetFlowControl },
    { method: 'POST', pattern: '/flows/:id/exchange', handler: handleFlowExchangeControl },
    { method: 'POST', pattern: '/messages/:id/status', handler: handleManualStatus },
    { method: 'GET', pattern: '/settings', handler: handleControlSettings },
    { method: 'POST', pattern: '/settings', handler: handleControlSettings },
    { method: 'POST', pattern: '/templates/:id/review', handler: (ctx, p) => handleTemplateControl(ctx, p, 'review') },
    { method: 'POST', pattern: '/templates/:id/quality', handler: (ctx, p) => handleTemplateControl(ctx, p, 'quality') },
    { method: 'POST', pattern: '/templates/:id/category', handler: (ctx, p) => handleTemplateControl(ctx, p, 'category') },
    { method: 'GET', pattern: '/phones/:id/state', handler: handlePhoneStateControl },
    { method: 'POST', pattern: '/phones/:id/state', handler: handlePhoneStateControl },
    { method: 'GET', pattern: '/accounts/:id/state', handler: handleAccountStateControl },
    { method: 'POST', pattern: '/accounts/:id/state', handler: handleAccountStateControl },
    {
      method: 'POST',
      pattern: '/errors',
      handler: async (ctx) => {
        const phoneId = String(ctx.req.params.phone_id ?? '');
        const phone = ctx.store.getObject(phoneId) ?? ctx.store.listObjects(TYPE_PHONE, 1)[0];
        if (!phone) return controlError(404, 'not_found', 'Phone not found');
        await dispatchValueErrorWebhook(ctx, phone, Number(ctx.req.params.code ?? 130429), typeof ctx.req.params.details === 'string' ? ctx.req.params.details : undefined);
        return { status: 200, body: { ok: true } };
      },
    },
    {
      method: 'POST',
      pattern: '/account_update',
      handler: async (ctx) => {
        const wabaId = String(ctx.req.params.waba_id ?? '');
        const value = asRecord(ctx.req.params.value) ?? { event: 'ACCOUNT_VIOLATION' };
        await dispatchAccountWebhook(ctx, wabaId, 'account_update', value);
        return { status: 200, body: { ok: true } };
      },
    },
  ];
}

export function seedWhatsappData(ctx: SimContext): void {
  const users = ctx.store.listObjects('User', 100);
  for (const user of users) {
    if (typeof user.fields.wa_id === 'string' && user.fields.wa_id.length > 0) {
      const waId = normalizeDigits(user.fields.wa_id);
      saveContact(ctx, {
        id: waId,
        wa_id: waId,
        phone: typeof user.fields.phone === 'string' ? user.fields.phone : `+${waId}`,
        name: typeof user.fields.name === 'string' ? user.fields.name : waId,
        handle: typeof user.fields.phone === 'string' ? user.fields.phone : `+${waId}`,
        picture: '',
        user_id: makeBsuid(waId),
        parent_user_id: makeParentBsuid(waId),
        identity_key_hash: makeIdentityHash(waId),
      });
    }
  }
}
