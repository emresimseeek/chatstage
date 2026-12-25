// HTTP/HTTPS request parsing, multipart decoding, safe request logging and loopback checks.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { GraphError, invalidParameter } from './errors.ts';
import type { IncomingRequest, OutgoingResponse, Params, UploadedFile } from './types.ts';

export const RECOGNIZED_META_HOSTS = new Set([
  'graph.facebook.com',
  'graph.instagram.com',
  'graph-video.facebook.com',
  'lookaside.fbsbx.com',
]);

export function readBodyWithLimit(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new GraphError({ status: 413, code: 100, type: 'OAuthException', message: 'Request body exceeds limit' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function normalizeHeaders(raw: IncomingMessage['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') {
      out[k.toLowerCase()] = v;
    } else if (Array.isArray(v)) {
      out[k.toLowerCase()] = v.join(', ');
    }
  }
  return out;
}

function parseMultipart(body: Buffer, contentType: string): { fields: Params; files: UploadedFile[] } {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2];
  if (!boundary) {
    throw invalidParameter('Missing multipart boundary');
  }
  const fields: Params = {};
  const files: UploadedFile[] = [];
  const delim = Buffer.from(`--${boundary}`);
  const headerSep = Buffer.from('\r\n\r\n');
  let offset = body.indexOf(delim);
  while (offset >= 0) {
    const partStart = offset + delim.length;
    if (body.subarray(partStart, partStart + 2).toString('ascii') === '--') {
      break;
    }
    const next = body.indexOf(delim, partStart);
    if (next < 0) break;
    let part = body.subarray(partStart, next);
    if (part.subarray(0, 2).toString('ascii') === '\r\n') part = part.subarray(2);
    if (part.subarray(part.length - 2).toString('ascii') === '\r\n') part = part.subarray(0, part.length - 2);
    const sepIdx = part.indexOf(headerSep);
    if (sepIdx >= 0) {
      const headerText = part.subarray(0, sepIdx).toString('utf8');
      const content = part.subarray(sepIdx + 4);
      const disp = /content-disposition:[^\r\n]*/i.exec(headerText)?.[0] ?? '';
      const nameMatch = /name="([^"]+)"/i.exec(disp);
      const fileMatch = /filename="([^"]*)"/i.exec(disp);
      const typeMatch = /content-type:\s*([^\r\n]+)/i.exec(headerText);
      const fieldName = nameMatch?.[1] ?? '';
      if (fileMatch) {
        files.push({
          fieldName,
          filename: fileMatch[1] ?? 'upload.bin',
          contentType: (typeMatch?.[1] ?? 'application/octet-stream').trim(),
          data: Buffer.from(content),
        });
        fields[fieldName] = fileMatch[1] ?? 'upload.bin';
      } else if (fieldName) {
        fields[fieldName] = content.toString('utf8');
      }
    }
    offset = next;
  }
  return { fields, files };
}

export function parseBodyParams(
  rawBody: Buffer,
  contentType: string,
): { params: Params; files: UploadedFile[] } {
  if (rawBody.length === 0) {
    return { params: {}, files: [] };
  }
  const lower = contentType.toLowerCase();
  if (lower.includes('multipart/form-data')) {
    const parsed = parseMultipart(rawBody, contentType);
    return { params: parsed.fields, files: parsed.files };
  }
  if (lower.includes('application/x-www-form-urlencoded')) {
    const sp = new URLSearchParams(rawBody.toString('utf8'));
    const params: Params = {};
    for (const [k, v] of sp.entries()) {
      params[k] = v;
    }
    return { params, files: [] };
  }
  if (lower.includes('application/json') || rawBody[0] === 0x7b || rawBody[0] === 0x5b) {
    try {
      const parsed = JSON.parse(rawBody.toString('utf8')) as unknown;
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { params: parsed as Params, files: [] };
      }
    } catch {
      throw invalidParameter('Malformed JSON request body');
    }
  }
  return { params: {}, files: [] };
}

export function parseVersionedPath(
  pathname: string,
  latestVersion: string,
): { version: string; explicitVersion: boolean; segments: string[]; invalidVersion?: string } {
  const parts = pathname.split('/').filter((s) => s.length > 0);
  const first = parts[0];
  if (first && /^v\d+\.\d+$/.test(first)) {
    return {
      version: first,
      explicitVersion: true,
      segments: parts.slice(1).map((s) => decodeURIComponent(s)),
    };
  }
  return {
    version: latestVersion,
    explicitVersion: false,
    segments: parts.map((s) => decodeURIComponent(s)),
  };
}

export async function buildIncomingRequest(
  req: IncomingMessage,
  isHttps: boolean,
  maxBodyBytes: number,
  latestVersion: string,
): Promise<IncomingRequest> {
  const rawMethod = (req.method ?? 'GET').toUpperCase();
  const headers = normalizeHeaders(req.headers);
  const hostHeader = headers.host ?? '127.0.0.1';
  const url = new URL(req.url ?? '/', `${isHttps ? 'https' : 'http'}://${hostHeader}`);
  const rawBody = rawMethod === 'GET' || rawMethod === 'HEAD' ? Buffer.alloc(0) : await readBodyWithLimit(req, maxBodyBytes);
  const { params: bodyParams, files } = parseBodyParams(rawBody, headers['content-type'] ?? '');
  const mergedParams: Params = {};
  for (const [k, v] of url.searchParams.entries()) {
    mergedParams[k] = v;
  }
  Object.assign(mergedParams, bodyParams);

  const override = mergedParams.method;
  const method =
    typeof override === 'string' && ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(override.toUpperCase())
      ? override.toUpperCase()
      : rawMethod;
  const versioned = parseVersionedPath(url.pathname, latestVersion);
  const hostOnly = hostHeader.split(':')[0]?.toLowerCase() ?? '127.0.0.1';

  return {
    method,
    rawMethod,
    host: hostOnly,
    path: url.pathname,
    version: versioned.version,
    explicitVersion: versioned.explicitVersion,
    segments: versioned.segments,
    query: url.searchParams,
    headers,
    params: mergedParams,
    files,
    rawBody,
    remoteAddress: req.socket.remoteAddress ?? '',
    isHttps,
  };
}

export function isAllowedControlAddress(remoteAddress: string, allowList: readonly string[]): boolean {
  if (allowList.includes('*')) return true;
  if (allowList.includes(remoteAddress)) return true;
  if (remoteAddress.startsWith('::ffff:')) {
    return allowList.includes(remoteAddress.slice(7));
  }
  return false;
}

export function sendOutgoingResponse(res: ServerResponse, out: OutgoingResponse): void {
  const headers: Record<string, string> = { ...(out.headers ?? {}) };
  if (out.raw) {
    headers['Content-Type'] = out.contentType ?? headers['Content-Type'] ?? 'application/octet-stream';
    headers['Content-Length'] = String(out.raw.length);
    res.writeHead(out.status, headers);
    res.end(out.raw);
    return;
  }
  const json = JSON.stringify(out.body);
  headers['Content-Type'] = out.contentType ?? 'application/json; charset=utf-8';
  headers['Content-Length'] = String(Buffer.byteLength(json, 'utf8'));
  res.writeHead(out.status, headers);
  res.end(json);
}

/** Logs only method, path, status and duration. Never logs tokens, secrets or bodies. */
export function logRequest(method: string, path: string, status: number, durationMs: number): void {
  console.log(`${method} ${path} -> ${status} (${durationMs.toFixed(1)}ms)`);
}
