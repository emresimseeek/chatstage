// Shared helpers used identically by chat modules (whatsapp, messenger, instagram).
import { createHash } from 'node:crypto';
import type { OutgoingResponse, RequestContext, SimContext } from '../types.ts';

export const WINDOW_24H_MS = 24 * 60 * 60 * 1000;
export const MAX_CONTROL_LIMIT = 100;

export function windowOpenUntil(lastInboundAt: number | null, nowMs?: number): number | null {
  if (lastInboundAt === null) return null;
  const base = nowMs !== undefined ? Math.min(lastInboundAt, nowMs) : lastInboundAt;
  return base + WINDOW_24H_MS;
}

export function isWindowOpen(lastInboundAt: number | null, nowMs: number): boolean {
  return lastInboundAt !== null && nowMs - Math.min(lastInboundAt, nowMs) <= WINDOW_24H_MS;
}

export function controlError(status: number, code: string, message: string): OutgoingResponse {
  return { status, body: { error: { code, message } } };
}

export function parseControlLimit(raw: string | null, defaultLimit = 50, maxLimit = MAX_CONTROL_LIMIT): number {
  const n = Number.parseInt(raw ?? String(defaultLimit), 10);
  if (!Number.isFinite(n) || n <= 0) return defaultLimit;
  return Math.min(n, maxLimit);
}

export function paginateControl<T>(
  items: readonly T[],
  query: URLSearchParams,
  maxLimit = MAX_CONTROL_LIMIT,
): { data: T[]; next: string | null } {
  const limit = parseControlLimit(query.get('limit'), 50, maxLimit);
  const cursorRaw = Number.parseInt(query.get('cursor') ?? '0', 10);
  const offset = Number.isFinite(cursorRaw) && cursorRaw >= 0 ? cursorRaw : 0;
  const slice = items.slice(offset, offset + limit);
  const next = offset + limit < items.length ? String(offset + limit) : null;
  return { data: slice, next };
}

export interface StoredChatMedia {
  id: string;
  url: string;
  mime_type: string;
  size: number;
  filename?: string;
  caption?: string;
  voice?: boolean;
}

export function storeBase64Media(
  ctx: SimContext | RequestContext,
  input: {
    ownerId: string;
    dataBase64: string;
    mimeType: string;
    filename?: string;
    caption?: string;
    voice?: boolean;
    sha256Encoding?: 'hex' | 'base64';
  },
): StoredChatMedia {
  const buf = Buffer.from(input.dataBase64, 'base64');
  const id = ctx.ids.nextId();
  const sha256 = createHash('sha256').update(buf).digest(input.sha256Encoding ?? 'hex');
  ctx.store.putMedia({
    id,
    ownerId: input.ownerId,
    mimeType: input.mimeType,
    sha256,
    fileSize: buf.length,
    data: buf,
    createdAt: ctx.clock.nowMs(),
  });
  return {
    id,
    url: `/_sim/media/${id}`,
    mime_type: input.mimeType,
    ...(input.filename ? { filename: input.filename } : {}),
    size: buf.length,
    ...(input.caption !== undefined ? { caption: input.caption } : {}),
    ...(typeof input.voice === 'boolean' ? { voice: input.voice } : {}),
  };
}
