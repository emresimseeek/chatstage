// Control API handlers for WhatsApp Business app message echoes (smb_message_echoes).
// docs: business-messaging/whatsapp/webhooks/reference/smb_message_echoes
// docs: docs/control-api.md
import type { GraphObject, OutgoingResponse, RequestContext } from '../../core/types.ts';
import { controlError } from './errors.ts';
import { issueMediaDownloadUrl, storeMediaAsset } from './media.ts';
import { toContractMessage } from './messages.ts';
import {
  ensureContact,
  getChat,
  getMessage,
  makeWamid,
  saveChat,
  saveMessage,
  TYPE_PHONE,
} from './state.ts';
import type { WaMessageRecord, WaMessageType } from './types.ts';
import { dispatchMessageEchoWebhook } from './webhooks.ts';

type EchoMediaType = 'image' | 'video' | 'document';
const ECHO_MEDIA_TYPES = new Set<string>(['image', 'video', 'document']);

function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

function readTextParam(val: unknown): string {
  if (typeof val === 'string') return val;
  const rec = asRecord(val);
  return typeof rec?.body === 'string' ? rec.body : '';
}

function buildEchoMediaPayload(
  ctx: RequestContext,
  phone: GraphObject,
  type: EchoMediaType,
  base: Record<string, unknown>,
  mediaIn: Record<string, unknown>,
): { webhookEcho: Record<string, unknown>; msgPatch: Partial<WaMessageRecord> } {
  const defaultMime = type === 'image' ? 'image/jpeg' : type === 'video' ? 'video/mp4' : 'application/pdf';
  const dataB64 = typeof mediaIn.data_base64 === 'string' ? mediaIn.data_base64 : '';
  const mimeType = typeof mediaIn.mime_type === 'string' ? mediaIn.mime_type : defaultMime;
  const filename = typeof mediaIn.filename === 'string' ? mediaIn.filename : undefined;
  const caption = typeof mediaIn.caption === 'string' ? mediaIn.caption : undefined;
  const buf = dataB64 ? Buffer.from(dataB64, 'base64') : Buffer.from('sample');
  const meta = storeMediaAsset(ctx, { ownerId: phone.id, mimeType, data: buf, filename, source: 'upload' });
  const mediaUrl = issueMediaDownloadUrl(ctx, meta, false);
  const webhookMedia: Record<string, unknown> = {
    mime_type: meta.mime_type,
    sha256: meta.sha256,
    id: meta.id,
    url: mediaUrl,
    ...(caption ? { caption } : {}),
    ...(filename && type === 'document' ? { filename } : {}),
  };
  return {
    webhookEcho: { ...base, type, [type]: webhookMedia },
    msgPatch: {
      media: {
        id: meta.id,
        url: `/_sim/media/${encodeURIComponent(meta.id)}`,
        mime_type: meta.mime_type,
        size: meta.file_size,
        ...(filename ? { filename } : {}),
        ...(caption ? { caption } : {}),
      },
      ...(caption ? { text: caption } : {}),
    },
  };
}

export async function handleBusinessEcho(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contactId = pathParams.contact ?? '';
  const phone = ctx.store.getObject(business);
  if (!phone || phone.type !== TYPE_PHONE) return controlError(404, 'not_found', `Business phone '${business}' not found`);
  const rawType = String(ctx.req.params.type ?? 'text');
  if (rawType !== 'text' && !ECHO_MEDIA_TYPES.has(rawType)) {
    return controlError(400, 'invalid_params', 'type must be text, image, video or document');
  }
  const type = rawType as WaMessageType;
  const contact = ensureContact(ctx, contactId);
  const now = ctx.clock.nowMs();
  const wamid = makeWamid(ctx, contact.wa_id);
  const base: Record<string, unknown> = { id: wamid, timestamp: String(Math.floor(now / 1000)) };
  let webhookEcho: Record<string, unknown>;
  let msgPatch: Partial<WaMessageRecord>;
  if (type === 'text') {
    const body = readTextParam(ctx.req.params.text);
    if (!body) return controlError(400, 'invalid_params', 'text is required');
    webhookEcho = { ...base, type: 'text', text: { body } };
    msgPatch = { text: body };
  } else {
    const built = buildEchoMediaPayload(ctx, phone, type as EchoMediaType, base, asRecord(ctx.req.params.media) ?? {});
    webhookEcho = built.webhookEcho;
    msgPatch = built.msgPatch;
  }
  const msg: WaMessageRecord = {
    id: wamid,
    channel: 'whatsapp',
    business,
    contact: contact.id,
    direction: 'out',
    type,
    at: now,
    reactions: [],
    status: 'sent',
    edited: false,
    unsent: false,
    ...msgPatch,
  };
  saveMessage(ctx, msg);
  const chat = getChat(ctx, business, contact.id);
  // Business app echoes never open or extend the 24-hour customer service window.
  chat.last_message_id = wamid;
  saveChat(ctx, chat);
  await dispatchMessageEchoWebhook(ctx, phone, contact, webhookEcho);
  const contractMsg = toContractMessage(msg, ctx);
  ctx.events.emit('chat.message', contractMsg);
  return { status: 201, body: contractMsg };
}

export async function handleBusinessEchoEditOrDelete(
  ctx: RequestContext,
  pathParams: Record<string, string>,
  action: 'edit' | 'delete',
): Promise<OutgoingResponse> {
  const business = pathParams.business ?? '';
  const contactId = pathParams.contact ?? '';
  const messageId = pathParams.id ?? '';
  const phone = ctx.store.getObject(business);
  if (!phone || phone.type !== TYPE_PHONE) return controlError(404, 'not_found', `Business phone '${business}' not found`);
  const target = getMessage(ctx, messageId);
  const contact = ensureContact(ctx, contactId);
  if (!target || target.business !== business || target.contact !== contact.id || target.direction !== 'out') {
    return controlError(404, 'not_found', `Message '${messageId}' not found`);
  }
  const now = ctx.clock.nowMs();
  const base: Record<string, unknown> = {
    id: makeWamid(ctx, contact.wa_id),
    timestamp: String(Math.floor(now / 1000)),
  };
  if (action === 'edit') {
    const newText = readTextParam(ctx.req.params.text);
    if (!newText) return controlError(400, 'invalid_params', 'text is required');
    // The edited content keeps its type: the text of a media message is its caption.
    const isMedia = ECHO_MEDIA_TYPES.has(target.type);
    const updated: WaMessageRecord = {
      ...target,
      text: newText,
      edited: true,
      ...(isMedia && target.media ? { media: { ...target.media, caption: newText } } : {}),
    };
    const content = isMedia
      ? { type: target.type, [target.type]: { caption: newText, mime_type: target.media?.mime_type, id: target.media?.id } }
      : { type: 'text', text: { body: newText } };
    saveMessage(ctx, updated);
    await dispatchMessageEchoWebhook(ctx, phone, contact, {
      ...base,
      type: 'edit',
      edit: { original_message_id: messageId, message: content },
    });
    const contractMsg = toContractMessage(updated, ctx);
    ctx.events.emit('chat.message', contractMsg);
    return { status: 200, body: contractMsg };
  }
  const updated: WaMessageRecord = { ...target, unsent: true };
  saveMessage(ctx, updated);
  await dispatchMessageEchoWebhook(ctx, phone, contact, {
    ...base,
    type: 'revoke',
    revoke: { original_message_id: messageId },
  });
  const contractMsg = toContractMessage(updated, ctx);
  ctx.events.emit('chat.message', contractMsg);
  return { status: 200, body: contractMsg };
}
