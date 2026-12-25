// Outbound HTTP/HTTPS client with SSRF protection, DNS pinning, redirect re-validation, size and total wall-clock deadlines.
// In server mode: allows only https:, or http: for hosts explicitly listed in allowHosts.
// Refuses private, loopback, link-local, metadata, unspecified and multicast addresses unless host is listed.
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, isIPv4, isIPv6, type LookupFunction } from 'node:net';
import { ipMatchesCidr, normalizeIp } from './access.ts';

export interface OutboundOptions {
  mode: 'local' | 'server';
  allowHosts: readonly string[];
  method?: 'GET' | 'POST' | 'HEAD';
  url: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs: number;
  maxBytes?: number;
  maxRedirects?: number;
  ca?: Buffer[];
  resolveHost?: (hostname: string) => Promise<Array<{ address: string; family: 4 | 6 }>>;
  nowMs?: () => number;
}

export interface OutboundResult {
  status: number | null;
  headers: Record<string, string>;
  body: Buffer;
  url: string;
  error: string | null;
}

const BLOCKED_IPV4_CIDRS = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.168.0.0/16', '198.18.0.0/15',
  '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
];

const BLOCKED_IPV6_CIDRS = [
  '::/128', '::1/128', '64:ff9b::/96', '100::/64', '2001:db8::/32', 'fc00::/7', 'fe80::/10', 'ff00::/8',
];

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const CROSS_HOST_STRIP_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie']);

export function isHostAllowed(hostnameRaw: string, allowHosts: readonly string[]): boolean {
  const host = hostnameRaw.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return false;
  for (const ruleRaw of allowHosts) {
    const rule = ruleRaw.trim().toLowerCase().replace(/\.$/, '');
    if (!rule) continue;
    if (rule.startsWith('*.')) {
      const suffix = rule.slice(1);
      if (host.endsWith(suffix) && host.length > suffix.length) return true;
    } else if (host === rule) {
      return true;
    }
  }
  return false;
}

export function isBlockedOutboundIp(addrRaw: string): boolean {
  const addr = normalizeIp(addrRaw.replace(/^\[|\]$/g, ''));
  if (isIPv4(addr)) return BLOCKED_IPV4_CIDRS.some((cidr) => ipMatchesCidr(addr, cidr));
  if (isIPv6(addr)) {
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(addr);
    if (mappedHex) {
      const hi = Number.parseInt(mappedHex[1]!, 16);
      const lo = Number.parseInt(mappedHex[2]!, 16);
      const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return BLOCKED_IPV4_CIDRS.some((cidr) => ipMatchesCidr(v4, cidr));
    }
    return BLOCKED_IPV6_CIDRS.some((cidr) => ipMatchesCidr(addr, cidr));
  }
  return true;
}

async function defaultResolveHost(hostname: string): Promise<Array<{ address: string; family: 4 | 6 }>> {
  const clean = hostname.replace(/^\[|\]$/g, '');
  const ipKind = isIP(clean);
  if (ipKind === 4 || ipKind === 6) return [{ address: clean, family: ipKind }];
  const records = await dnsLookup(clean, { all: true, verbatim: true });
  return records.map((rec) => ({ address: rec.address, family: rec.family === 6 ? 6 : 4 }));
}

function withDeadline<T>(promise: Promise<T>, remainingMs: number): Promise<T> {
  if (remainingMs <= 0) return Promise.reject(new Error('Outbound request timed out'));
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Outbound request timed out')), remainingMs);
    timer.unref?.();
    promise.then(
      (val) => { clearTimeout(timer); resolve(val); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

function stripHeaders(headers: Record<string, string>, names: ReadonlySet<string>): void {
  for (const key of Object.keys(headers)) {
    if (names.has(key.toLowerCase())) delete headers[key];
  }
}

export async function validateOutboundTarget(
  rawUrl: string,
  mode: 'local' | 'server',
  allowHosts: readonly string[],
  resolveHost = defaultResolveHost,
): Promise<{ parsed: URL; pinnedAddress?: string; pinnedFamily?: 4 | 6 }> {
  let parsed: URL;
  try { parsed = new URL(rawUrl); } catch { throw new Error(`Invalid outbound URL: ${rawUrl}`); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported outbound protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Outbound URLs with embedded credentials are not allowed');
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) throw new Error('Outbound URL is missing hostname');
  if (mode === 'local') return { parsed };
  const allowedByList = isHostAllowed(hostname, allowHosts);
  if (parsed.protocol === 'http:' && !allowedByList) {
    throw new Error(`Outbound HTTP is blocked for host '${hostname}' (use HTTPS or add to CHATSTAGE_OUTBOUND_HOSTS)`);
  }
  const resolved = await resolveHost(hostname);
  if (resolved.length === 0) throw new Error(`Outbound host '${hostname}' did not resolve to any address`);
  if (!allowedByList) {
    for (const rec of resolved) {
      if (isBlockedOutboundIp(rec.address)) {
        throw new Error(`Outbound host '${hostname}' resolves to blocked address '${rec.address}'`);
      }
    }
  }
  return { parsed, pinnedAddress: resolved[0]!.address, pinnedFamily: resolved[0]!.family };
}

function sendPinnedRequest(input: {
  parsed: URL;
  pinnedAddress?: string;
  pinnedFamily?: 4 | 6;
  method: 'GET' | 'POST' | 'HEAD';
  headers: Record<string, string>;
  body?: string | Buffer;
  remainingMs: number;
  maxBytes: number;
  ca?: Buffer[];
}): Promise<{ status: number | null; headers: Record<string, string>; body: Buffer; error: string | null }> {
  if (input.remainingMs <= 0) {
    return Promise.resolve({ status: null, headers: {}, body: Buffer.alloc(0), error: 'Outbound request timed out' });
  }
  return new Promise((resolve) => {
    const isHttps = input.parsed.protocol === 'https:';
    const sender = isHttps ? httpsRequest : httpRequest;
    const hostname = input.parsed.hostname.replace(/^\[|\]$/g, '');
    const customLookup: LookupFunction | undefined = input.pinnedAddress
      ? (_host, opts, cb) => {
          if (opts.all) cb(null, [{ address: input.pinnedAddress!, family: input.pinnedFamily ?? 4 }]);
          else cb(null, input.pinnedAddress!, input.pinnedFamily ?? 4);
        }
      : undefined;
    let settled = false;
    const finish = (res: { status: number | null; headers: Record<string, string>; body: Buffer; error: string | null }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      resolve(res);
    };
    const req = sender(
      input.parsed,
      {
        method: input.method,
        headers: input.headers,
        timeout: input.remainingMs,
        ...(customLookup ? { lookup: customLookup } : {}),
        ...(isHttps ? { servername: hostname } : {}),
        ...(isHttps && input.ca && input.ca.length > 0 ? { ca: input.ca } : {}),
      },
      (res) => {
        const resHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          if (typeof v === 'string') resHeaders[k.toLowerCase()] = v;
          else if (Array.isArray(v)) resHeaders[k.toLowerCase()] = v.join(', ');
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > input.maxBytes) {
            finish({ status: null, headers: {}, body: Buffer.alloc(0), error: `Outbound response exceeds ${input.maxBytes} bytes limit` });
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => finish({ status: res.statusCode ?? null, headers: resHeaders, body: Buffer.concat(chunks), error: null }));
        res.on('error', (err) => finish({ status: null, headers: {}, body: Buffer.alloc(0), error: err.message }));
      },
    );
    // Single wall-clock deadline covering connection, response headers, and trickle body reads.
    const deadlineTimer = setTimeout(() => {
      req.destroy(new Error('Outbound request timed out'));
    }, input.remainingMs);
    deadlineTimer.unref?.();
    req.on('timeout', () => req.destroy(new Error('Outbound request timed out')));
    req.on('error', (err) => finish({ status: null, headers: {}, body: Buffer.alloc(0), error: err.message }));
    if (input.body !== undefined) req.write(input.body);
    req.end();
  });
}

export async function outboundRequest(options: OutboundOptions): Promise<OutboundResult> {
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
  const maxRedirects = options.maxRedirects ?? 5;
  const resolveHost = options.resolveHost ?? defaultResolveHost;
  const nowMs = options.nowMs ?? (() => Date.now());
  const deadline = nowMs() + Math.max(1, options.timeoutMs);
  let currentUrl = options.url;
  let method: 'GET' | 'POST' | 'HEAD' = options.method ?? 'GET';
  let body = options.body;
  const headers: Record<string, string> = { ...(options.headers ?? {}) };

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    let target: { parsed: URL; pinnedAddress?: string; pinnedFamily?: 4 | 6 };
    try {
      target = await withDeadline(
        validateOutboundTarget(currentUrl, options.mode, options.allowHosts, resolveHost),
        deadline - nowMs(),
      );
    } catch (err) {
      return { status: null, headers: {}, body: Buffer.alloc(0), url: currentUrl, error: err instanceof Error ? err.message : String(err) };
    }
    const res = await sendPinnedRequest({
      parsed: target.parsed,
      pinnedAddress: target.pinnedAddress,
      pinnedFamily: target.pinnedFamily,
      method,
      headers,
      body,
      remainingMs: deadline - nowMs(),
      maxBytes,
      ca: options.ca,
    });
    if (res.error !== null || res.status === null || !REDIRECT_STATUSES.has(res.status)) {
      return { status: res.status, headers: res.headers, body: res.body, url: currentUrl, error: res.error };
    }
    if (maxRedirects === 0) {
      return { status: res.status, headers: res.headers, body: res.body, url: currentUrl, error: 'Redirects are not allowed' };
    }
    const location = res.headers.location;
    if (!location) return { status: res.status, headers: res.headers, body: res.body, url: currentUrl, error: null };
    if (hop === maxRedirects) {
      return { status: null, headers: {}, body: Buffer.alloc(0), url: currentUrl, error: 'Too many outbound redirects' };
    }
    const nextUrl = new URL(location, currentUrl);
    if (nextUrl.host.toLowerCase() !== target.parsed.host.toLowerCase()) {
      stripHeaders(headers, CROSS_HOST_STRIP_HEADERS);
    }
    currentUrl = nextUrl.toString();
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
      method = 'GET';
      body = undefined;
      stripHeaders(headers, new Set(['content-type', 'content-length']));
    }
  }
  return { status: null, headers: {}, body: Buffer.alloc(0), url: currentUrl, error: 'Too many outbound redirects' };
}
