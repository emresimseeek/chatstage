// Instagram Messaging attachment format and size validation.
// docs: business-messaging/instagram-messaging/features/send-message.md
// docs: business-messaging/instagram-messaging/features/attachment-upload.md
import type { RequestContext } from '../../core/types.ts';
import { toRelativeSimMediaUrl } from '../../core/url.ts';
import { igError } from './errors.ts';
import { MAX_IMAGE_BYTES, MAX_MEDIA_BYTES } from './types.ts';

export type IgAttachmentKind = 'audio' | 'image' | 'video' | 'file';

interface IgMediaRule {
  maxBytes: number;
  mimes: readonly string[];
  extensions: readonly string[];
}

// Note: attachment-upload.md also allows image/gif and writes "acc" (typo for aac).
const IG_SEND_MEDIA_RULES: Record<IgAttachmentKind, IgMediaRule> = {
  audio: {
    maxBytes: MAX_MEDIA_BYTES,
    mimes: ['audio/aac', 'audio/x-aac', 'audio/m4a', 'audio/x-m4a', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mp4'],
    extensions: ['.aac', '.m4a', '.wav', '.mp4'],
  },
  image: {
    maxBytes: MAX_IMAGE_BYTES,
    mimes: ['image/png', 'image/jpeg', 'image/jpg'],
    extensions: ['.png', '.jpg', '.jpeg'],
  },
  video: {
    maxBytes: MAX_MEDIA_BYTES,
    mimes: ['video/mp4', 'video/ogg', 'video/avi', 'video/x-msvideo', 'video/quicktime', 'video/webm'],
    extensions: ['.mp4', '.ogg', '.ogv', '.avi', '.mov', '.webm'],
  },
  file: {
    maxBytes: MAX_MEDIA_BYTES,
    mimes: ['application/pdf'],
    extensions: ['.pdf'],
  },
};

const IG_UPLOAD_IMAGE_RULE: IgMediaRule = {
  maxBytes: MAX_IMAGE_BYTES,
  mimes: ['image/png', 'image/jpeg', 'image/jpg', 'image/gif'],
  extensions: ['.png', '.jpg', '.jpeg', '.gif'],
};

function baseMime(raw: string): string {
  return (raw.split(';')[0] ?? '').trim().toLowerCase();
}

function fileExt(name: string): string {
  const clean = name.split('?')[0]?.split('#')[0] ?? name;
  const idx = clean.lastIndexOf('.');
  return idx >= 0 ? clean.slice(idx).toLowerCase() : '';
}

function attachmentUnsupportedError(message: string): ReturnType<typeof igError> {
  // docs: business-messaging/instagram-messaging/features/send-message.md references Messenger Platform error codes (2018047).
  return igError({ status: 400, code: 100, subcode: 2018047, message: `(#100) ${message}` });
}

export function validateIgAttachmentFile(
  attType: IgAttachmentKind,
  mimeRaw: string,
  filename: string,
  byteLength: number,
  allowGifUpload: boolean,
): void {
  const rule = attType === 'image' && allowGifUpload ? IG_UPLOAD_IMAGE_RULE : IG_SEND_MEDIA_RULES[attType];
  if (byteLength > rule.maxBytes) {
    throw attachmentUnsupportedError(`Attachment exceeds maximum size of ${String(rule.maxBytes)} bytes`);
  }
  const mime = baseMime(mimeRaw);
  if (mime && mime !== 'application/octet-stream' && !rule.mimes.includes(mime)) {
    throw attachmentUnsupportedError(
      `Unsupported ${attType} MIME type '${mime}'. Supported formats: ${rule.extensions.join(', ')}`,
    );
  }
  const ext = fileExt(filename);
  if (ext && !rule.extensions.includes(ext)) {
    throw attachmentUnsupportedError(
      `Unsupported ${attType} file extension '${ext}'. Supported formats: ${rule.extensions.join(', ')}`,
    );
  }
}

export function validateIgAttachmentUrl(
  ctx: RequestContext,
  attType: IgAttachmentKind,
  url: string,
  allowGifUpload: boolean,
): void {
  const rel = toRelativeSimMediaUrl(url);
  if (rel.startsWith('/_sim/media/')) {
    const mediaId = decodeURIComponent(rel.slice('/_sim/media/'.length).split('?')[0]?.split('#')[0] ?? '');
    const storedMedia = mediaId ? ctx.store.getMedia(mediaId) : null;
    if (storedMedia) {
      validateIgAttachmentFile(attType, storedMedia.mimeType, '', storedMedia.fileSize, allowGifUpload);
      return;
    }
  }
  const ext = fileExt(url);
  if (ext) {
    const rule = attType === 'image' && allowGifUpload ? IG_UPLOAD_IMAGE_RULE : IG_SEND_MEDIA_RULES[attType];
    if (!rule.extensions.includes(ext)) {
      throw attachmentUnsupportedError(
        `Unsupported ${attType} file extension '${ext}'. Supported formats: ${rule.extensions.join(', ')}`,
      );
    }
  }
}
