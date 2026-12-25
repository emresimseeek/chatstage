// Downloads outbound media referenced by `link` through src/core/outbound.ts after HTTP 200.
// Stores the downloaded copy locally so the phone screen never fetches from a foreign address.
// docs: business-messaging/whatsapp/business-phone-numbers/media.md
// docs: business-messaging/whatsapp/webhooks/reference/messages/status.md
import { GraphError } from '../../core/errors.ts';
import { outboundRequest } from '../../core/outbound.ts';
import type { GraphObject, SimContext } from '../../core/types.ts';
import { baseMimeType, SUPPORTED_MEDIA_TYPES, storeMediaAsset } from './media.ts';
import { saveMessage } from './state.ts';
import type { WaContactRecord, WaMessageRecord } from './types.ts';

const STICKER_MAX_BYTES = 500 * 1024;
const DEFAULT_MAX_BYTES_BY_KIND: Record<string, number> = {
  image: 5 * 1024 * 1024,
  sticker: STICKER_MAX_BYTES,
  audio: 16 * 1024 * 1024,
  video: 16 * 1024 * 1024,
  document: 100 * 1024 * 1024,
};

export interface LinkedMediaFetchJob {
  kind: 'image' | 'video' | 'audio' | 'document' | 'sticker';
  link: string;
  filename?: string;
  isTemplateHeader?: boolean;
}

export type DeliverStatusFn = (
  ctx: SimContext,
  phone: GraphObject,
  contact: WaContactRecord,
  msg: WaMessageRecord,
  failure?: { code: number; details: string },
) => Promise<void>;

export type SerializeMsgFn = (msg: WaMessageRecord) => Record<string, unknown>;

function filenameFromUrl(rawUrl: string): string {
  try {
    const pathname = new URL(rawUrl).pathname;
    const seg = pathname.split('/').pop() ?? '';
    return decodeURIComponent(seg);
  } catch {
    return '';
  }
}

function inferMimeFromExtension(filename: string): string | null {
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return null;
  const ext = filename.slice(dot).toLowerCase();
  for (const [mime, rule] of Object.entries(SUPPORTED_MEDIA_TYPES)) {
    if (rule.extensions.includes(ext)) return mime;
  }
  return null;
}

function validateDownloadedMedia(
  kind: LinkedMediaFetchJob['kind'],
  rawContentType: string | undefined,
  filename: string,
  data: Buffer,
): { mimeType: string } | { error: string } {
  if (data.length <= 0) {
    return { error: 'Media file is empty.' };
  }
  let mime = baseMimeType(rawContentType ?? '');
  if (!mime || mime === 'application/octet-stream') {
    const inferred = inferMimeFromExtension(filename);
    if (inferred) mime = inferred;
  }
  const rule = SUPPORTED_MEDIA_TYPES[mime];
  if (!rule) {
    return { error: `Media file MIME type '${rawContentType || mime || 'unknown'}' is not supported.` };
  }
  if (kind === 'sticker') {
    if (mime !== 'image/webp') {
      return { error: `Sticker media must be image/webp, got '${mime}'.` };
    }
    if (data.length > STICKER_MAX_BYTES) {
      return { error: `Sticker file size (${data.length} bytes) exceeds maximum allowed (${STICKER_MAX_BYTES} bytes).` };
    }
    return { mimeType: mime };
  }
  if (rule.kind !== kind) {
    return { error: `Media MIME type '${mime}' does not match message type '${kind}'.` };
  }
  if (data.length > rule.maxBytes) {
    return { error: `Media file size (${data.length} bytes) exceeds maximum allowed (${rule.maxBytes} bytes) for ${mime}.` };
  }
  const dot = filename.lastIndexOf('.');
  if (dot >= 0) {
    const ext = filename.slice(dot).toLowerCase();
    if (ext && !rule.extensions.includes(ext)) {
      return { error: `File extension '${ext}' does not match MIME type '${mime}'.` };
    }
  }
  return { mimeType: mime };
}

function applyStoredMediaToMessage(
  msg: WaMessageRecord,
  mediaId: string,
  mimeType: string,
  size: number,
  filename: string | undefined,
  isTemplateHeader: boolean,
): WaMessageRecord {
  const localUrl = `/_sim/media/${encodeURIComponent(mediaId)}`;
  const nextMedia = {
    ...(msg.media ?? { id: mediaId, url: localUrl, mime_type: mimeType, size }),
    id: mediaId,
    url: localUrl,
    mime_type: mimeType,
    size,
    ...(filename && !msg.media?.filename ? { filename } : {}),
  };
  delete nextMedia.source_link;
  const next: WaMessageRecord = { ...msg, media: nextMedia };
  if (isTemplateHeader && next.template?.header) {
    const header = { ...next.template.header };
    header.media_id = mediaId;
    header.url = localUrl;
    header.mime_type = mimeType;
    next.template = { ...next.template, header };
  }
  return next;
}

export async function fetchLinkedMediaAndDeliver(
  ctx: SimContext,
  phone: GraphObject,
  contact: WaContactRecord,
  msg: WaMessageRecord,
  job: LinkedMediaFetchJob,
  onComplete: DeliverStatusFn,
  toContract: SerializeMsgFn,
): Promise<void> {
  const kindMax = DEFAULT_MAX_BYTES_BY_KIND[job.kind] ?? 16 * 1024 * 1024;
  const maxBytes = Math.min(kindMax, ctx.config.outboundMaxBytes > 0 ? ctx.config.outboundMaxBytes : kindMax);
  try {
    const res = await outboundRequest({
      mode: ctx.config.mode,
      allowHosts: ctx.config.outboundHosts,
      method: 'GET',
      url: job.link,
      timeoutMs: ctx.config.outboundTimeoutMs,
      maxBytes,
    });
    if (res.error !== null) {
      const details = res.error.includes('exceeds')
        ? `Media file size exceeds maximum allowed (${maxBytes} bytes).`
        : 'Media download from link failed.';
      await onComplete(ctx, phone, contact, msg, { code: 131053, details });
      return;
    }
    if (res.status === null || res.status < 200 || res.status >= 300) {
      await onComplete(ctx, phone, contact, msg, {
        code: 131053,
        details: `Media download from link returned HTTP ${res.status ?? 'error'}.`,
      });
      return;
    }
    const effectiveFilename = job.filename || filenameFromUrl(res.url);
    const checked = validateDownloadedMedia(job.kind, res.headers['content-type'], effectiveFilename, res.body);
    if ('error' in checked) {
      await onComplete(ctx, phone, contact, msg, { code: 131053, details: checked.error });
      return;
    }
    const meta = storeMediaAsset(ctx, {
      ownerId: phone.id,
      mimeType: checked.mimeType,
      data: res.body,
      ...(effectiveFilename ? { filename: effectiveFilename } : {}),
      source: 'upload',
    });
    const updated = applyStoredMediaToMessage(msg, meta.id, meta.mime_type, meta.file_size, meta.filename, Boolean(job.isTemplateHeader));
    saveMessage(ctx, updated);
    ctx.events.emit('media.uploaded', { id: meta.id, ownerId: phone.id, mimeType: meta.mime_type, size: meta.file_size });
    ctx.events.emit('chat.message', toContract(updated));
    await onComplete(ctx, phone, contact, updated);
  } catch (err) {
    if (err instanceof GraphError && err.code === 131053) {
      await onComplete(ctx, phone, contact, msg, { code: 131053, details: err.message });
      return;
    }
    // Store may have closed during shutdown; avoid unhandled rejections.
    try {
      await onComplete(ctx, phone, contact, msg, { code: 131053, details: 'Media download from link failed.' });
    } catch {
      // Shutdown in progress.
    }
  }
}

export function scheduleLinkedMediaFetch(
  ctx: SimContext,
  phone: GraphObject,
  contact: WaContactRecord,
  msg: WaMessageRecord,
  job: LinkedMediaFetchJob,
  onComplete: DeliverStatusFn,
  toContract: SerializeMsgFn,
): void {
  setImmediate(() => {
    void fetchLinkedMediaAndDeliver(ctx, phone, contact, msg, job, onComplete, toContract);
  });
}
