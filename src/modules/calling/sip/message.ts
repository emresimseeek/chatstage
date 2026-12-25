// SIP/2.0 message parser, serializer, URI helpers, and TLS stream framer (RFC 3261).
// docs: business-messaging/whatsapp/calling/sip.md
import { ChunkBuffer } from './chunk-buffer.ts';

export interface SipHeader {
  name: string;
  value: string;
}

export interface SipMessage {
  kind: 'request' | 'response';
  method?: string;
  uri?: string;
  status?: number;
  reason?: string;
  headers: SipHeader[];
  body: string;
}

export interface ParsedSipUri {
  scheme: 'sip' | 'sips';
  user: string;
  userParams: Record<string, string>;
  host: string;
  port?: number;
  params: Record<string, string>;
  raw: string;
}

export interface ParsedNameAddr {
  displayName?: string;
  uri: ParsedSipUri;
  params: Record<string, string>;
}

const COMPACT_HEADERS: Readonly<Record<string, string>> = {
  a: 'Accept-Contact',
  c: 'Content-Type',
  e: 'Content-Encoding',
  f: 'From',
  i: 'Call-ID',
  k: 'Supported',
  l: 'Content-Length',
  m: 'Contact',
  o: 'Event',
  r: 'Refer-To',
  s: 'Subject',
  t: 'To',
  u: 'Allow-Events',
  v: 'Via',
};

const CANONICAL_NAMES: Readonly<Record<string, string>> = {
  'accept-contact': 'Accept-Contact',
  allow: 'Allow',
  'allow-events': 'Allow-Events',
  authorization: 'Authorization',
  'call-id': 'Call-ID',
  contact: 'Contact',
  'content-disposition': 'Content-Disposition',
  'content-encoding': 'Content-Encoding',
  'content-length': 'Content-Length',
  'content-type': 'Content-Type',
  cseq: 'CSeq',
  date: 'Date',
  event: 'Event',
  expires: 'Expires',
  from: 'From',
  'max-forwards': 'Max-Forwards',
  'min-se': 'Min-SE',
  'proxy-authenticate': 'Proxy-Authenticate',
  'proxy-authorization': 'Proxy-Authorization',
  reason: 'Reason',
  'record-route': 'Record-Route',
  route: 'Route',
  server: 'Server',
  'session-expires': 'Session-Expires',
  supported: 'Supported',
  to: 'To',
  'user-agent': 'User-Agent',
  via: 'Via',
  warning: 'Warning',
  'www-authenticate': 'WWW-Authenticate',
  'x-fb-external-domain': 'X-FB-External-Domain',
  'x-wa-meta-call-duration': 'x-wa-meta-call-duration',
  'x-wa-meta-cta-payload': 'x-wa-meta-cta-payload',
  'x-wa-meta-deeplink-payload': 'x-wa-meta-deeplink-payload',
  'x-wa-meta-messaging-account-id': 'x-wa-meta-messaging-account-id',
  'x-wa-meta-parent-user-id': 'x-wa-meta-parent-user-id',
  'x-wa-meta-phone-number-id': 'x-wa-meta-phone-number-id',
  'x-wa-meta-user-id': 'x-wa-meta-user-id',
  'x-wa-meta-username': 'x-wa-meta-username',
  'x-wa-meta-wacid': 'x-wa-meta-wacid',
};

const REDACTED_HEADERS = new Set(['authorization', 'proxy-authorization']);

function normalizeHeaderName(raw: string): string {
  const lower = raw.trim().toLowerCase();
  const expanded = COMPACT_HEADERS[lower] ?? raw.trim();
  return CANONICAL_NAMES[expanded.toLowerCase()] ?? expanded;
}

export function getHeader(msg: SipMessage, name: string): string | undefined {
  const target = name.toLowerCase();
  return msg.headers.find((h) => h.name.toLowerCase() === target)?.value;
}

export function getHeaders(msg: SipMessage, name: string): string[] {
  const target = name.toLowerCase();
  return msg.headers.filter((h) => h.name.toLowerCase() === target).map((h) => h.value);
}

export function setHeader(msg: SipMessage, name: string, value: string): void {
  const target = name.toLowerCase();
  const canonical = normalizeHeaderName(name);
  msg.headers = msg.headers.filter((h) => h.name.toLowerCase() !== target);
  msg.headers.push({ name: canonical, value });
}

export function getCseq(msg: SipMessage): { seq: number; method: string } | null {
  const raw = getHeader(msg, 'CSeq');
  if (!raw) return null;
  const match = /^(\d+)\s+([A-Za-z0-9!#$%&'*+\-.^_`|~]+)$/.exec(raw.trim());
  if (!match?.[1] || !match[2]) return null;
  return { seq: Number.parseInt(match[1], 10), method: match[2].toUpperCase() };
}

export function getViaBranch(msg: SipMessage): string | undefined {
  const via = getHeader(msg, 'Via');
  if (!via) return undefined;
  const match = /;branch=([^;\s,]+)/i.exec(via);
  return match?.[1];
}

function parseSemicolonParams(input: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of input.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) {
      out[trimmed.toLowerCase()] = '';
    } else {
      const k = trimmed.slice(0, eq).trim().toLowerCase();
      const v = trimmed.slice(eq + 1).trim();
      out[k] = v;
    }
  }
  return out;
}

export function parseSipUri(rawInput: string): ParsedSipUri | null {
  const raw = rawInput.trim().replace(/^<|>$/g, '');
  const schemeMatch = /^(sips?):(.*)$/i.exec(raw);
  if (!schemeMatch?.[1] || !schemeMatch[2]) return null;
  const scheme = schemeMatch[1].toLowerCase() as 'sip' | 'sips';
  let rest = schemeMatch[2];
  const qIdx = rest.indexOf('?');
  if (qIdx !== -1) rest = rest.slice(0, qIdx);

  let userPart = '';
  let hostParamsPart = rest;
  const atIdx = rest.indexOf('@');
  if (atIdx !== -1) {
    userPart = rest.slice(0, atIdx);
    hostParamsPart = rest.slice(atIdx + 1);
  }

  let user = userPart;
  let userParams: Record<string, string> = {};
  const userSemi = userPart.indexOf(';');
  if (userSemi !== -1) {
    user = userPart.slice(0, userSemi);
    userParams = parseSemicolonParams(userPart.slice(userSemi + 1));
  }

  const hostSemi = hostParamsPart.indexOf(';');
  const hostPort = hostSemi === -1 ? hostParamsPart : hostParamsPart.slice(0, hostSemi);
  const params = hostSemi === -1 ? {} : parseSemicolonParams(hostParamsPart.slice(hostSemi + 1));

  let host = hostPort;
  let port: number | undefined;
  if (hostPort.startsWith('[')) {
    const close = hostPort.indexOf(']');
    if (close === -1) return null;
    host = hostPort.slice(1, close);
    const tail = hostPort.slice(close + 1);
    if (tail.startsWith(':')) {
      const p = Number.parseInt(tail.slice(1), 10);
      if (!Number.isInteger(p) || p < 1 || p > 65535) return null;
      port = p;
    }
  } else {
    const colon = hostPort.lastIndexOf(':');
    if (colon !== -1) {
      const pStr = hostPort.slice(colon + 1);
      if (/^\d+$/.test(pStr)) {
        const p = Number.parseInt(pStr, 10);
        if (p < 1 || p > 65535) return null;
        host = hostPort.slice(0, colon);
        port = p;
      }
    }
  }
  if (!host) return null;
  return {
    scheme,
    user: decodeURIComponentSafe(user),
    userParams,
    host: host.toLowerCase(),
    ...(port !== undefined ? { port } : {}),
    params,
    raw,
  };
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseNameAddr(rawInput: string): ParsedNameAddr | null {
  const raw = rawInput.trim();
  const lt = raw.indexOf('<');
  const gt = lt === -1 ? -1 : raw.indexOf('>', lt);
  if (lt !== -1 && gt !== -1) {
    const displayRaw = raw.slice(0, lt).trim();
    const displayName = displayRaw.length > 0 ? displayRaw.replace(/^"|"$/g, '').replace(/\\"/g, '"') : undefined;
    const uri = parseSipUri(raw.slice(lt + 1, gt));
    if (!uri) return null;
    const tail = raw.slice(gt + 1).trim();
    const params = tail.startsWith(';') ? parseSemicolonParams(tail.slice(1)) : {};
    return { ...(displayName ? { displayName } : {}), uri, params };
  }
  // RFC 3261 §20: without angle brackets, ';' belongs to the URI (e.g. user params or transport=tls).
  const uri = parseSipUri(raw);
  if (!uri) return null;
  return { uri, params: {} };
}

const MAX_SIP_HEADERS = 100;

export function parseSipHeaders(headerBlock: string): SipMessage | null {
  const rawLines = headerBlock.split('\r\n');
  const startLine = rawLines[0]?.trim();
  if (!startLine) return null;

  let kind: 'request' | 'response';
  let method: string | undefined;
  let uri: string | undefined;
  let status: number | undefined;
  let reason: string | undefined;

  if (startLine.startsWith('SIP/2.0 ')) {
    const m = /^SIP\/2\.0\s+(\d{3})(?:\s+(.*))?$/.exec(startLine);
    if (!m?.[1]) return null;
    kind = 'response';
    status = Number.parseInt(m[1], 10);
    reason = m[2] ?? '';
  } else {
    const m = /^([A-Za-z0-9!#$%&'*+\-.^_`|~]+)\s+(\S+)\s+SIP\/2\.0$/i.exec(startLine);
    if (!m?.[1] || !m[2]) return null;
    kind = 'request';
    method = m[1].toUpperCase();
    uri = m[2];
  }

  const headers: SipHeader[] = [];
  for (let i = 1; i < rawLines.length; i += 1) {
    const line = rawLines[i] ?? '';
    if (!line) continue;
    if ((line.startsWith(' ') || line.startsWith('\t')) && headers.length > 0) {
      headers[headers.length - 1]!.value += ` ${line.trim()}`;
      continue;
    }
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    if (headers.length >= MAX_SIP_HEADERS) return null;
    headers.push({
      name: normalizeHeaderName(line.slice(0, colon)),
      value: line.slice(colon + 1).trim(),
    });
  }

  return {
    kind,
    ...(method ? { method } : {}),
    ...(uri ? { uri } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(reason !== undefined ? { reason } : {}),
    headers,
    body: '',
  };
}

function sanitizeHeaderComponent(value: string): string {
  return value.replace(/[\r\n]+/g, ' ');
}

export function serializeSipMessage(msg: SipMessage): Buffer {
  const bodyBuf = Buffer.from(msg.body, 'utf8');
  const startLine = msg.kind === 'request'
    ? `${sanitizeHeaderComponent(msg.method ?? 'INVITE')} ${sanitizeHeaderComponent(msg.uri ?? '')} SIP/2.0`
    : `SIP/2.0 ${msg.status ?? 200} ${sanitizeHeaderComponent(msg.reason ?? '')}`.trimEnd();

  const lines: string[] = [startLine];
  for (const h of msg.headers) {
    if (h.name.toLowerCase() === 'content-length') continue;
    lines.push(`${sanitizeHeaderComponent(h.name)}: ${sanitizeHeaderComponent(h.value)}`);
  }
  lines.push(`Content-Length: ${bodyBuf.length}`);
  const head = Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'utf8');
  return Buffer.concat([head, bodyBuf]);
}

export function redactSipForLog(msg: SipMessage): string {
  const startLine = msg.kind === 'request'
    ? `${msg.method ?? ''} ${msg.uri ?? ''} SIP/2.0`
    : `SIP/2.0 ${msg.status ?? 0} ${msg.reason ?? ''}`.trimEnd();
  const safeHeaders = msg.headers.map((h) => (
    REDACTED_HEADERS.has(h.name.toLowerCase()) ? `${h.name}: [redacted]` : `${h.name}: ${h.value}`
  ));
  const hasBody = msg.body.length > 0;
  return `${startLine}\n${safeHeaders.join('\n')}${hasBody ? `\n[body ${Buffer.byteLength(msg.body, 'utf8')} bytes omitted]` : ''}`;
}

export function createSipStreamParser(
  maxMessageBytes: number,
  onMessage: (msg: SipMessage) => void,
  onError: (reason: string) => void,
): (chunk: Buffer) => void {
  const buf = new ChunkBuffer();
  const sep = Buffer.from('\r\n\r\n', 'ascii');
  let failed = false;

  return (chunk: Buffer): void => {
    if (failed) return;
    buf.push(chunk);
    while (buf.length > 0) {
      // RFC 3261 §7.5: allow CRLF keep-alive pings between messages
      if (buf.length >= 2 && buf.peekByte(0) === 0x0d && buf.peekByte(1) === 0x0a) {
        buf.discard(2);
        continue;
      }
      const headerEnd = buf.indexOf(sep);
      if (headerEnd === -1) {
        if (buf.length > maxMessageBytes) {
          failed = true;
          onError(`SIP message headers exceed ${maxMessageBytes} bytes`);
        }
        return;
      }
      if (headerEnd > maxMessageBytes) {
        failed = true;
        onError(`SIP message headers exceed ${maxMessageBytes} bytes`);
        return;
      }
      const headerText = buf.read(headerEnd).toString('utf8');
      buf.discard(4);
      if (/(?<!\r)\n|\r(?!\n)/.test(headerText)) {
        failed = true;
        onError('Malformed SIP line ending in headers');
        return;
      }
      const msg = parseSipHeaders(headerText);
      if (!msg) {
        failed = true;
        onError('Malformed SIP start line or headers');
        return;
      }
      const lenHeaders = getHeaders(msg, 'Content-Length').map((v) => v.trim());
      // RFC 3261 §18.3: Content-Length is mandatory on stream transports (TLS/TCP).
      if (lenHeaders.length === 0) {
        failed = true;
        onError('Missing Content-Length header');
        return;
      }
      if (lenHeaders.some((v) => !/^\d+$/.test(v))) {
        failed = true;
        onError('Invalid Content-Length header');
        return;
      }
      if (lenHeaders.length > 1 && new Set(lenHeaders).size > 1) {
        failed = true;
        onError('Conflicting Content-Length headers');
        return;
      }
      const bodyLen = Number.parseInt(lenHeaders[0]!, 10);
      if (!Number.isSafeInteger(bodyLen) || bodyLen < 0) {
        failed = true;
        onError('Invalid Content-Length header');
        return;
      }
      if (headerEnd + 4 + bodyLen > maxMessageBytes) {
        failed = true;
        onError(`SIP message exceeds ${maxMessageBytes} bytes`);
        return;
      }
      if (buf.length < bodyLen) {
        // Put header separator and bytes back is avoided by checking before consuming; restore via pending state:
        failed = false;
        const headerRewind = Buffer.from(`${headerText}\r\n\r\n`, 'utf8');
        const rest = buf.read(buf.length);
        buf.push(headerRewind);
        buf.push(rest);
        return;
      }
      msg.body = bodyLen > 0 ? buf.read(bodyLen).toString('utf8') : '';
      onMessage(msg);
    }
  };
}
