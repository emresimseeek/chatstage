// Media upload, metadata, token-gated download, delete and resumable upload API.
// docs: business-messaging/whatsapp/business-phone-numbers/media.md
// docs: business-messaging/whatsapp/reference/media/media-api.md
// docs: business-messaging/whatsapp/reference/media/media-download-api.md
import { createHash } from 'node:crypto';
import { authError, missingParameter, unknownObject } from '../../core/errors.ts';
import type { OutgoingResponse, RequestContext, SimContext } from '../../core/types.ts';
import { resolvePublicBaseUrl } from '../../core/url.ts';
import { waExactError, waGraphError, waParamError } from './errors.ts';
import {
  deleteMediaMeta,
  FIVE_MINUTES_MS,
  getMediaMeta,
  getUploadSession,
  saveMediaMeta,
  saveUploadSession,
  SEVEN_DAYS_MS,
  THIRTY_DAYS_MS,
  TYPE_PHONE,
} from './state.ts';
import type { WaMediaMeta, WaUploadSession } from './types.ts';

interface MediaRule {
  kind: 'audio' | 'document' | 'image' | 'video';
  maxBytes: number;
  extensions: string[];
}

export const SUPPORTED_MEDIA_TYPES: Record<string, MediaRule> = {
  'audio/aac': { kind: 'audio', maxBytes: 16 * 1024 * 1024, extensions: ['.aac'] },
  'audio/amr': { kind: 'audio', maxBytes: 16 * 1024 * 1024, extensions: ['.amr'] },
  'audio/mpeg': { kind: 'audio', maxBytes: 16 * 1024 * 1024, extensions: ['.mp3'] },
  'audio/mp4': { kind: 'audio', maxBytes: 16 * 1024 * 1024, extensions: ['.m4a', '.mp4'] },
  'audio/ogg': { kind: 'audio', maxBytes: 16 * 1024 * 1024, extensions: ['.ogg', '.opus'] },
  'text/plain': { kind: 'document', maxBytes: 100 * 1024 * 1024, extensions: ['.txt'] },
  'application/vnd.ms-excel': { kind: 'document', maxBytes: 100 * 1024 * 1024, extensions: ['.xls'] },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { kind: 'document', maxBytes: 100 * 1024 * 1024, extensions: ['.xlsx'] },
  'application/msword': { kind: 'document', maxBytes: 100 * 1024 * 1024, extensions: ['.doc'] },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { kind: 'document', maxBytes: 100 * 1024 * 1024, extensions: ['.docx'] },
  'application/vnd.ms-powerpoint': { kind: 'document', maxBytes: 100 * 1024 * 1024, extensions: ['.ppt'] },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': { kind: 'document', maxBytes: 100 * 1024 * 1024, extensions: ['.pptx'] },
  'application/pdf': { kind: 'document', maxBytes: 100 * 1024 * 1024, extensions: ['.pdf'] },
  'image/jpeg': { kind: 'image', maxBytes: 5 * 1024 * 1024, extensions: ['.jpg', '.jpeg'] },
  'image/png': { kind: 'image', maxBytes: 5 * 1024 * 1024, extensions: ['.png'] },
  'image/webp': { kind: 'image', maxBytes: 5 * 1024 * 1024, extensions: ['.webp'] },
  'video/3gpp': { kind: 'video', maxBytes: 16 * 1024 * 1024, extensions: ['.3gp'] },
  'video/mp4': { kind: 'video', maxBytes: 16 * 1024 * 1024, extensions: ['.mp4'] },
};

export function baseMimeType(raw: string): string {
  return (raw.split(';')[0] ?? '').trim().toLowerCase();
}

function fileExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx).toLowerCase() : '';
}

export function storeMediaAsset(
  ctx: SimContext,
  input: {
    ownerId: string;
    mimeType: string;
    data: Buffer;
    filename?: string;
    source: 'upload' | 'inbound';
    resumableHandle?: string;
  },
): WaMediaMeta {
  const id = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const sha256 = createHash('sha256').update(input.data).digest('base64');
  const ttl = input.source === 'inbound' ? SEVEN_DAYS_MS : THIRTY_DAYS_MS;
  ctx.store.putMedia({
    id,
    ownerId: input.ownerId,
    mimeType: input.mimeType,
    sha256,
    fileSize: input.data.length,
    data: input.data,
    createdAt: now,
  });
  return saveMediaMeta(ctx, {
    id,
    owner_id: input.ownerId,
    mime_type: input.mimeType,
    sha256,
    file_size: input.data.length,
    ...(input.filename ? { filename: input.filename } : {}),
    source: input.source,
    created_at: now,
    expires_at: now + ttl,
    download_tokens: {},
    ...(input.resumableHandle ? { resumable_handle: input.resumableHandle } : {}),
  } as WaMediaMeta);
}

export function issueMediaDownloadUrl(ctx: RequestContext, meta: WaMediaMeta, useRequestOrigin = true): string {
  const token = ctx.ids.nextOpaque('mt');
  const now = ctx.clock.nowMs();
  const activeTokens: Record<string, number> = {};
  for (const [k, exp] of Object.entries(meta.download_tokens)) {
    if (exp > now) activeTokens[k] = Math.min(exp, now + FIVE_MINUTES_MS);
  }
  activeTokens[token] = now + FIVE_MINUTES_MS;
  saveMediaMeta(ctx, { ...meta, download_tokens: activeTokens });
  const base = resolvePublicBaseUrl(ctx, useRequestOrigin ? { req: ctx.req } : undefined);
  return `${base}/whatsapp_media/download?mid=${encodeURIComponent(meta.id)}&ext=${encodeURIComponent(token)}`;
}

export function buildMediaInfoPayload(ctx: RequestContext, meta: WaMediaMeta): Record<string, unknown> {
  if (meta.expires_at <= ctx.clock.nowMs()) {
    throw unknownObject(meta.id);
  }
  return {
    messaging_product: 'whatsapp',
    url: issueMediaDownloadUrl(ctx, meta),
    mime_type: meta.mime_type,
    sha256: meta.sha256,
    file_size: meta.file_size,
    id: meta.id,
  };
}

export function validateMediaFile(mimeRaw: string, filename: string, byteLength: number): string {
  const base = baseMimeType(mimeRaw);
  const rule = SUPPORTED_MEDIA_TYPES[base];
  if (!rule) {
    throw waGraphError(131053, `Media file MIME type '${mimeRaw}' is not supported.`);
  }
  if (byteLength <= 0) {
    throw waGraphError(131053, 'Media file is empty.');
  }
  if (byteLength > rule.maxBytes) {
    throw waGraphError(131053, `Media file size (${byteLength} bytes) exceeds maximum allowed (${rule.maxBytes} bytes) for ${base}.`);
  }
  const ext = fileExtension(filename);
  if (ext && !rule.extensions.includes(ext)) {
    throw waGraphError(131053, `File extension '${ext}' does not match MIME type '${base}'.`);
  }
  return mimeRaw;
}

export function handleUploadMedia(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  if (!ctx.token || ctx.token.type === 'app') {
    throw authError();
  }
  const phoneId = pathParams.phoneId ?? '';
  const phone = ctx.store.getObject(phoneId);
  if (!phone || phone.type !== TYPE_PHONE) {
    throw unknownObject(phoneId);
  }
  const product = typeof ctx.req.params.messaging_product === 'string' ? ctx.req.params.messaging_product : '';
  if (product !== 'whatsapp') {
    throw waParamError("The parameter messaging_product must be 'whatsapp'.");
  }
  const file = ctx.req.files.find((f) => f.fieldName === 'file') ?? ctx.req.files[0];
  if (!file) {
    throw missingParameter('file');
  }
  const declaredType = typeof ctx.req.params.type === 'string' && ctx.req.params.type.trim().length > 0
    ? ctx.req.params.type.trim()
    : file.contentType;
  const effectiveMime = baseMimeType(file.contentType) !== 'application/octet-stream' && baseMimeType(declaredType) !== baseMimeType(file.contentType)
    ? (() => { throw waGraphError(131053, `Declared type '${declaredType}' does not match file content-type '${file.contentType}'.`); })()
    : declaredType;
  validateMediaFile(effectiveMime, file.filename, file.data.length);
  const meta = storeMediaAsset(ctx, {
    ownerId: phoneId,
    mimeType: effectiveMime,
    data: file.data,
    filename: file.filename,
    source: 'upload',
  });
  ctx.events.emit('media.uploaded', { id: meta.id, ownerId: phoneId, mimeType: meta.mime_type, size: meta.file_size });
  return { status: 200, body: { id: meta.id } };
}

export function handleGetMediaById(ctx: RequestContext, mediaId: string): OutgoingResponse {
  const meta = getMediaMeta(ctx, mediaId);
  if (!meta) throw unknownObject(mediaId);
  const phoneFilter = ctx.req.query.get('phone_number_id');
  if (phoneFilter && meta.owner_id !== phoneFilter) {
    throw unknownObject(mediaId);
  }
  return { status: 200, body: buildMediaInfoPayload(ctx, meta) };
}

export function handleDeleteMediaById(ctx: RequestContext, mediaId: string): OutgoingResponse {
  const meta = getMediaMeta(ctx, mediaId);
  if (!meta) throw unknownObject(mediaId);
  const phoneFilter = ctx.req.query.get('phone_number_id');
  if (phoneFilter && meta.owner_id !== phoneFilter) {
    throw unknownObject(mediaId);
  }
  deleteMediaMeta(ctx, mediaId);
  return { status: 200, body: { success: true } };
}

export function handleDownloadMedia(ctx: RequestContext): OutgoingResponse {
  const mid = ctx.req.query.get('mid') ?? '';
  const ext = ctx.req.query.get('ext') ?? '';
  if (!mid) {
    return { status: 404, body: { error: { message: 'Media not found', type: 'OAuthException', code: 100 } } };
  }
  const meta = getMediaMeta(ctx, mid);
  if (!meta || meta.expires_at <= ctx.clock.nowMs()) {
    return { status: 404, body: { error: { message: 'Media not found or expired', type: 'OAuthException', code: 100 } } };
  }
  if (ext) {
    const exp = meta.download_tokens[ext];
    if (!exp || exp <= ctx.clock.nowMs()) {
      return { status: 404, body: { error: { message: 'Media download URL has expired', type: 'OAuthException', code: 100 } } };
    }
  }
  const bin = ctx.store.getMedia(mid);
  if (!bin) {
    return { status: 404, body: { error: { message: 'Media binary not found', type: 'OAuthException', code: 100 } } };
  }
  return {
    status: 200,
    body: null,
    raw: bin.data,
    contentType: meta.mime_type,
    headers: {
      'Cache-Control': 'private, max-age=300',
    },
  };
}

export function handleStartResumableUpload(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const rawAppId = pathParams.appId ?? '';
  const appId = rawAppId === 'app'
    ? (ctx.app?.id ?? ctx.token?.appId ?? ctx.store.listApps()[0]?.id ?? '')
    : rawAppId;
  if (!appId || !ctx.store.getApp(appId)) throw unknownObject(rawAppId || appId);
  const rawFileLen = ctx.req.params.file_length;
  let fileLength = 0;
  if (rawFileLen !== undefined && rawFileLen !== null && rawFileLen !== '') {
    fileLength = typeof rawFileLen === 'number'
      ? rawFileLen
      : (typeof rawFileLen === 'string' && /^\d+$/.test(rawFileLen.trim()) ? Number.parseInt(rawFileLen.trim(), 10) : Number.NaN);
    if (!Number.isFinite(fileLength)) {
      throw waExactError('(#100) Param file_length must be a number');
    }
    if (!Number.isInteger(fileLength) || fileLength <= 0) {
      throw waParamError('file_length must be a positive integer.');
    }
  }
  const fileType = typeof ctx.req.params.file_type === 'string' && ctx.req.params.file_type.trim()
    ? ctx.req.params.file_type.trim()
    : 'application/octet-stream';
  const fileName = typeof ctx.req.params.file_name === 'string' ? ctx.req.params.file_name.trim() : 'upload.bin';
  const sessionId = `upload:${ctx.ids.nextOpaque('sess')}`;
  saveUploadSession(ctx, {
    id: sessionId,
    app_id: appId,
    file_length: fileLength,
    file_type: fileType,
    file_name: fileName,
    chunks_base64: '',
    file_offset: 0,
    completed: false,
    created_at: ctx.clock.nowMs(),
  });
  return { status: 200, body: { id: sessionId } };
}

export function handleResumableUploadTransfer(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const rawSession = pathParams.session ?? '';
  if (!rawSession.startsWith('upload:')) {
    throw unknownObject(rawSession);
  }
  const session = getUploadSession(ctx, rawSession);
  if (!session) throw unknownObject(rawSession);
  if (ctx.req.method === 'GET') {
    return { status: 200, body: { id: session.id, file_offset: session.file_offset } };
  }
  const offset = Number.parseInt(ctx.req.headers.file_offset ?? '0', 10);
  if (!Number.isInteger(offset) || offset !== session.file_offset) {
    throw waParamError(`file_offset (${offset}) does not match expected offset (${session.file_offset}).`);
  }
  const existing = session.chunks_base64 ? Buffer.from(session.chunks_base64, 'base64') : Buffer.alloc(0);
  const combined = Buffer.concat([existing, ctx.req.rawBody]);
  const nextOffset = combined.length;
  const updated: WaUploadSession = {
    ...session,
    chunks_base64: combined.toString('base64'),
    file_offset: nextOffset,
  };
  if (nextOffset >= session.file_length) {
    const handle = `4::${Buffer.from(`${session.id}:${ctx.ids.nextId()}`, 'utf8').toString('base64url')}`;
    updated.completed = true;
    updated.handle = handle;
    updated.chunks_base64 = '';
    storeMediaAsset(ctx, {
      ownerId: session.app_id,
      mimeType: session.file_type,
      data: combined.subarray(0, session.file_length),
      filename: session.file_name,
      source: 'upload',
      resumableHandle: handle,
    });
    saveUploadSession(ctx, updated);
    return { status: 200, body: { h: handle } };
  }
  saveUploadSession(ctx, updated);
  return { status: 200, body: { h: null, file_offset: nextOffset } };
}
