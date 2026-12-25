// Messenger Platform attachment upload, reusable asset saving and single-attachment builder.
// docs: business-messaging/messenger-platform/send-messages/saving-assets.md
// docs: business-messaging/messenger-platform/send-messages.md
import { createHash } from 'node:crypto';
import { missingParameter, resolveLocale } from '../../core/errors.ts';
import type { OutgoingResponse, RequestContext } from '../../core/types.ts';
import { toRelativeSimMediaUrl } from '../../core/url.ts';
import { attachmentUploadFailed, messengerInvalidParam, wrongAttachmentFileCountError } from './errors.ts';
import {
  assertMessagingAccess,
  getReusableAttachment,
  resolvePage,
  storeReusableAttachment,
} from './state.ts';
import {
  LIKE_STICKER_ID,
  MESSENGER_LIMITS,
  type MessengerMessageRecord,
  type StoredAttachment,
  type StoredMediaInfo,
} from './types.ts';
import {
  parseJsonObject,
  validateMediaAttachmentPayload,
  validateTemplateAttachment,
} from './validate-message.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function expectedMimePrefix(attType: string): string | null {
  if (attType === 'image') return 'image/';
  if (attType === 'audio') return 'audio/';
  if (attType === 'video') return 'video/';
  return null;
}

export function saveUploadedMedia(
  ctx: RequestContext,
  pageId: string,
  attType: 'image' | 'video' | 'audio' | 'file',
  isReusable: boolean,
): { media: StoredMediaInfo; attachmentId?: string } {
  const file = ctx.req.files.find((f) => f.fieldName === 'filedata') ?? ctx.req.files[0];
  if (!file) {
    throw messengerInvalidParam('filedata is required for multipart upload', undefined, 'filedata');
  }
  const maxBytes = attType === 'image' ? MESSENGER_LIMITS.maxImageBytes : MESSENGER_LIMITS.maxMediaBytes;
  if (file.data.length > maxBytes) {
    throw attachmentUploadFailed(`Uploaded file exceeds ${maxBytes} bytes limit`);
  }
  const prefix = expectedMimePrefix(attType);
  if (prefix && file.contentType && !file.contentType.toLowerCase().startsWith(prefix)) {
    throw attachmentUploadFailed(`Media type ${attType} does not match Content-Type ${file.contentType}`);
  }
  const mediaId = ctx.ids.nextId();
  const sha256 = createHash('sha256').update(file.data).digest('hex');
  const now = ctx.clock.nowMs();
  ctx.store.putMedia({
    id: mediaId,
    ownerId: pageId,
    mimeType: file.contentType || 'application/octet-stream',
    sha256,
    fileSize: file.data.length,
    data: file.data,
    createdAt: now,
  });
  const media: StoredMediaInfo = {
    id: mediaId,
    url: `/_sim/media/${mediaId}`,
    mime_type: file.contentType || 'application/octet-stream',
    filename: file.filename,
    size: file.data.length,
  };
  if (!isReusable) {
    return { media };
  }
  const attachmentId = ctx.ids.nextId();
  storeReusableAttachment(ctx, {
    id: attachmentId,
    page_id: pageId,
    type: attType,
    media_id: mediaId,
    url: media.url,
    mime_type: media.mime_type,
    file_size: media.size,
    created_at: now,
    expires_at: now + MESSENGER_LIMITS.attachmentTtlMs,
  });
  return { media, attachmentId };
}

function handleMediaAttachment(
  ctx: RequestContext,
  pageId: string,
  attType: 'image' | 'video' | 'audio' | 'file',
  payload: Record<string, unknown>,
): { stored: StoredAttachment; messageType: string; media: StoredMediaInfo; attachmentId?: string } {
  const file = ctx.req.files.find((f) => f.fieldName === 'filedata') ?? ctx.req.files[0];
  const validated = validateMediaAttachmentPayload(ctx, pageId, attType, payload, Boolean(file));
  const messageType = attType === 'file' ? 'document' : attType;
  if (file && !validated.attachmentId && !validated.url) {
    const saved = saveUploadedMedia(ctx, pageId, attType, validated.isReusable);
    return {
      stored: { type: attType, payload: { url: saved.media.url } },
      messageType,
      media: saved.media,
      ...(saved.attachmentId ? { attachmentId: saved.attachmentId } : {}),
    };
  }
  if (validated.attachmentId) {
    const saved = getReusableAttachment(ctx, validated.attachmentId)!;
    const url = saved.url ? toRelativeSimMediaUrl(saved.url) : '';
    return {
      stored: { type: attType, payload: { attachment_id: saved.id, ...(url ? { url } : {}) } },
      messageType,
      media: { id: saved.media_id ?? saved.id, url, mime_type: saved.mime_type, size: saved.file_size },
    };
  }
  const now = ctx.clock.nowMs();
  const storedUrl = validated.url ? toRelativeSimMediaUrl(validated.url) : undefined;
  const mime = attType === 'image' ? 'image/jpeg' : attType === 'audio' ? 'audio/mpeg' : attType === 'video' ? 'video/mp4' : 'application/octet-stream';
  let attachmentId: string | undefined;
  if (validated.isReusable) {
    attachmentId = ctx.ids.nextId();
    storeReusableAttachment(ctx, {
      id: attachmentId, page_id: pageId, type: attType, url: storedUrl, mime_type: mime,
      file_size: 0, created_at: now, expires_at: now + MESSENGER_LIMITS.attachmentTtlMs,
    });
  }
  return {
    stored: { type: attType, payload: { url: storedUrl } },
    messageType,
    media: { id: attachmentId ?? ctx.ids.nextId(), url: storedUrl ?? '', mime_type: mime, size: 0 },
    ...(attachmentId ? { attachmentId } : {}),
  };
}

export function handleSingleAttachment(
  ctx: RequestContext,
  pageId: string,
  att: Record<string, unknown>,
): {
  stored: StoredAttachment;
  messageType: string;
  media?: StoredMediaInfo;
  template?: Record<string, unknown>;
  location?: MessengerMessageRecord['location'];
  attachmentId?: string;
  templateType?: string;
} {
  const attType = asNonEmptyString(att.type);
  if (!attType) {
    throw messengerInvalidParam('attachment.type is required', undefined, 'message');
  }
  const payload = isRecord(att.payload) ? att.payload : {};
  if (attType === 'image' || attType === 'video' || attType === 'audio' || attType === 'file') {
    return handleMediaAttachment(ctx, pageId, attType, payload);
  }
  if (attType === 'template') {
    const templateType = validateTemplateAttachment(ctx, pageId, ctx.req.version, payload);
    return {
      stored: { type: 'template', payload },
      messageType: 'template',
      template: payload,
      templateType,
    };
  }
  if (attType === 'location') {
    const coords = isRecord(payload.coordinates) ? payload.coordinates : payload;
    const lat = Number(coords.lat);
    const lng = Number(coords.long);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw messengerInvalidParam('location attachment requires numeric lat and long', undefined, 'message');
    }
    return {
      stored: { type: 'location', payload: { coordinates: { lat, long: lng } } },
      messageType: 'location',
      location: { latitude: lat, longitude: lng },
    };
  }
  if (attType === 'sticker') {
    const stickerId = payload.sticker_id ?? payload.messenger_sticker_id ?? payload.id ?? LIKE_STICKER_ID;
    return {
      stored: { type: 'sticker', payload: { sticker_id: stickerId } },
      messageType: 'sticker',
    };
  }
  return { stored: { type: attType, payload }, messageType: 'interactive' };
}

export function handleUploadAttachment(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const page = resolvePage(ctx, pathParams.id ?? 'me');
  assertMessagingAccess(ctx, page);
  if (ctx.req.params.message === undefined || ctx.req.params.message === null || ctx.req.params.message === '') {
    throw missingParameter('message', { period: false });
  }
  const rawMessage = parseJsonObject(ctx.req.params.message, 'message');
  const att = rawMessage && isRecord(rawMessage.attachment) ? rawMessage.attachment : undefined;
  if (!att) {
    throw messengerInvalidParam('message.attachment is required', undefined, 'message');
  }
  const attType = asNonEmptyString(att.type);
  if (attType !== 'image' && attType !== 'video' && attType !== 'audio' && attType !== 'file') {
    throw messengerInvalidParam('attachment.type must be image, video, audio, or file', undefined, 'message');
  }
  const payload = isRecord(att.payload) ? att.payload : {};
  const file = ctx.req.files.find((f) => f.fieldName === 'filedata') ?? ctx.req.files[0];
  if (file) {
    const saved = saveUploadedMedia(ctx, page.id, attType, true);
    return { status: 200, body: { attachment_id: saved.attachmentId } };
  }
  const url = asNonEmptyString(payload.url);
  if (!url) {
    throw wrongAttachmentFileCountError(resolveLocale(ctx.req));
  }
  const attachmentId = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  storeReusableAttachment(ctx, {
    id: attachmentId,
    page_id: page.id,
    type: attType,
    url: toRelativeSimMediaUrl(url),
    mime_type: attType === 'image' ? 'image/jpeg' : attType === 'audio' ? 'audio/mpeg' : attType === 'video' ? 'video/mp4' : 'application/octet-stream',
    file_size: 0,
    created_at: now,
    expires_at: now + MESSENGER_LIMITS.attachmentTtlMs,
  });
  return { status: 200, body: { attachment_id: attachmentId } };
}
