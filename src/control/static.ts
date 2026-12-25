// Static file server for the plain ES-module UI under ui/.
// Serves only files within ui/ (no path traversal) and never shadows Graph or /_sim/ routes.
import { existsSync, readFileSync, statSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { uiSecurityHeaders } from '../core/access.ts';
import { sendOutgoingResponse } from '../core/http.ts';

const UI_ROOT = resolve(import.meta.dirname, '..', '..', 'ui');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function resolveUiFile(pathname: string): string | null {
  let rel: string;
  if (pathname === '/' || pathname === '/index.html' || pathname === '/ui' || pathname === '/ui/') {
    rel = 'index.html';
  } else if (pathname.startsWith('/ui/')) {
    rel = pathname.slice('/ui/'.length);
  } else {
    rel = pathname.slice(1);
  }
  if (!rel || rel.includes('\0')) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    return null;
  }
  const full = resolve(join(UI_ROOT, decoded));
  if (!full.startsWith(UI_ROOT + sep) && full !== UI_ROOT) {
    return null;
  }
  if (!existsSync(full)) return null;
  const stat = statSync(full);
  if (!stat.isFile()) return null;
  return full;
}

export function tryServeUiFile(method: string, pathname: string, res: ServerResponse): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (pathname.startsWith('/_sim/') || /^\/v\d+\.\d+(\/|$)/.test(pathname)) return false;
  if (!existsSync(UI_ROOT)) return false;
  const filePath = resolveUiFile(pathname);
  if (!filePath) return false;
  const ext = extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const isImmutableAsset =
    pathname.startsWith('/fonts/') ||
    pathname.startsWith('/ui/fonts/') ||
    pathname.startsWith('/icons/') ||
    pathname.startsWith('/ui/icons/') ||
    ext === '.woff2';
  const cacheControl = isImmutableAsset ? 'public, max-age=31536000, immutable' : 'no-cache';
  const data = method === 'HEAD' ? Buffer.alloc(0) : readFileSync(filePath);
  res.statusCode = 200;
  sendOutgoingResponse(res, {
    status: 200,
    body: null,
    raw: data,
    contentType,
    headers: { 'Cache-Control': cacheControl, ...uiSecurityHeaders() },
  });
  return true;
}
