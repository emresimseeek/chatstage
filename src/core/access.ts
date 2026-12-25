// Server-mode access control: password/key files, hashed sessions, login rate limits,
// same-origin checks, proxy client address resolution, signed media links, server secrets and security headers.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { isIPv4, isIPv6 } from 'node:net';
import type { Clock } from './clock.ts';
import { generateAccessToken, generateAppSecret } from './ids.ts';
import { resolveServerSecret } from './secret-files.ts';
import type { SimStore } from './store.ts';
import type { SimConfig } from './types.ts';
import { resolvePublicBaseUrl } from './url.ts';

export const SESSION_COOKIE_NAME = 'chatstage_session';
export const MIN_SECRET_LENGTH = 16;
const META_SECRETS_KEY = 'server_secrets';
const MAX_RATE_ENTRIES = 4096;
const IP_LOCK_THRESHOLD = 5;
const IP_LOCK_MS = 15 * 60 * 1000;
const GLOBAL_LOCK_THRESHOLD = 20;
const GLOBAL_WINDOW_MS = 15 * 60 * 1000;
const GLOBAL_LOCK_MS = 5 * 60 * 1000;

export interface ServerSecrets {
  appSecret: string;
  userToken: string;
  pageToken: string;
  systemToken: string;
  mediaSigningKey: string;
  rotatedAt: number;
}

export interface AuthResult {
  authenticated: boolean;
  authType: 'none' | 'session' | 'key';
  sessionHash?: string;
  expiresAt?: number;
}

function sha256Buf(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function hashSessionToken(token: string): string {
  return sha256Buf(token).toString('hex');
}

export function safeEqualString(a: string, b: string): boolean {
  return timingSafeEqual(sha256Buf(a), sha256Buf(b));
}

export function readSecretFile(filePath: string | undefined, envName: string, required: boolean): string | null {
  if (!filePath) {
    if (required) {
      throw new Error(`${envName} is required in server mode`);
    }
    return null;
  }
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Cannot read ${envName} (${filePath}): ${reason}`);
  }
  const value = raw.replace(/\r?\n$/, '').trim();
  if (value.length < MIN_SECRET_LENGTH) {
    throw new Error(`${envName} (${filePath}) must be at least ${MIN_SECRET_LENGTH} characters`);
  }
  return value;
}

export function normalizeIp(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.startsWith('::ffff:') && isIPv4(trimmed.slice(7))) {
    return trimmed.slice(7);
  }
  return trimmed;
}

function ipv4ToInt(ip: string): number | null {
  if (!isIPv4(ip)) return null;
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return (((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!) >>> 0;
}

function ipv6ToBigInt(ip: string): bigint | null {
  if (!isIPv6(ip)) return null;
  const zoneIdx = ip.indexOf('%');
  const clean = zoneIdx >= 0 ? ip.slice(0, zoneIdx) : ip;
  const halves = clean.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  let out = 0n;
  for (const g of groups) {
    const val = Number.parseInt(g, 16);
    if (!Number.isFinite(val) || val < 0 || val > 0xffff) return null;
    out = (out << 16n) | BigInt(val);
  }
  return out;
}

export function ipMatchesCidr(ipRaw: string, entryRaw: string): boolean {
  const ip = normalizeIp(ipRaw);
  const entry = entryRaw.trim().toLowerCase();
  if (entry === '*') return true;
  if (!entry.includes('/')) {
    return ip === normalizeIp(entry);
  }
  const [netRaw, bitsRaw] = entry.split('/');
  const net = normalizeIp(netRaw ?? '');
  const bits = Number.parseInt(bitsRaw ?? '', 10);
  if (!Number.isInteger(bits) || bits < 0) return false;
  const v4Ip = ipv4ToInt(ip);
  const v4Net = ipv4ToInt(net);
  if (v4Ip !== null && v4Net !== null) {
    if (bits > 32) return false;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (v4Ip & mask) === (v4Net & mask);
  }
  const v6Ip = ipv6ToBigInt(ip);
  const v6Net = ipv6ToBigInt(net);
  if (v6Ip !== null && v6Net !== null) {
    if (bits > 128) return false;
    if (bits === 0) return true;
    const shift = BigInt(128 - bits);
    return (v6Ip >> shift) === (v6Net >> shift);
  }
  return false;
}

export function isIpInList(ipRaw: string, list: readonly string[]): boolean {
  return list.some((entry) => ipMatchesCidr(ipRaw, entry));
}

export function resolveClientAddress(
  remoteAddress: string,
  xForwardedFor: string | undefined,
  trustedProxies: readonly string[],
): string {
  const peer = normalizeIp(remoteAddress);
  if (!xForwardedFor || trustedProxies.length === 0 || !isIpInList(peer, trustedProxies)) {
    return peer;
  }
  const chain = xForwardedFor
    .split(',')
    .map((part) => normalizeIp(part))
    .filter((part) => part.length > 0 && (isIPv4(part) || isIPv6(part)));
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const candidate = chain[i]!;
    if (!isIpInList(candidate, trustedProxies)) {
      return candidate;
    }
  }
  return chain[0] ?? peer;
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (name) out[name] = val;
  }
  return out;
}

export function buildSessionCookie(token: string, maxAgeSeconds: number, secure = true): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function isLoopbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end > 0 && trimmed.slice(1, end) === '::1';
  }
  const name = trimmed.split(':')[0] ?? '';
  return name === '127.0.0.1' || name === 'localhost' || name === '::1';
}

export function shouldUseSecureCookie(
  req: IncomingMessage,
  isHttps: boolean,
  config: Pick<SimConfig, 'publicUrl' | 'trustedProxies'>,
): boolean {
  if (isHttps) return true;
  const peer = normalizeIp(req.socket?.remoteAddress ?? '');
  if (config.trustedProxies.length > 0 && isIpInList(peer, config.trustedProxies)) {
    const rawProto = req.headers['x-forwarded-proto'];
    const first = (Array.isArray(rawProto) ? rawProto[0] : rawProto)?.split(',')[0]?.trim().toLowerCase();
    if (first === 'https') return true;
    if (first === 'http') return false;
  }
  const host = typeof req.headers.host === 'string' ? req.headers.host : undefined;
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim().toLowerCase() : '';
  if (isLoopbackHost(host) && (!origin || origin.startsWith('http://'))) return false;
  return config.publicUrl.toLowerCase().startsWith('https://');
}

export function isSameOriginRequest(req: IncomingMessage, publicUrl: string): boolean {
  const allowedOrigins = new Set<string>();
  try {
    allowedOrigins.add(new URL(publicUrl).origin);
  } catch { /* ignore invalid */ }
  const host = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
  if (host) {
    allowedOrigins.add(`http://${host}`);
    allowedOrigins.add(`https://${host}`);
  }
  const secFetchSite = typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'].toLowerCase() : '';
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return false;
  }
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (origin) {
    return allowedOrigins.has(origin);
  }
  const referer = typeof req.headers.referer === 'string' ? req.headers.referer.trim() : '';
  if (referer) {
    try {
      return allowedOrigins.has(new URL(referer).origin);
    } catch {
      return false;
    }
  }
  return true;
}

interface RateBucket {
  failures: number;
  windowStart: number;
  nextAllowedAt: number;
}

export class LoginRateLimiter {
  readonly #byIp = new Map<string, RateBucket>();
  #global: RateBucket = { failures: 0, windowStart: 0, nextAllowedAt: 0 };

  check(ipRaw: string, nowMs: number): { allowed: boolean; retryAfterMs: number; reason?: string } {
    const ip = normalizeIp(ipRaw);
    if (this.#global.nextAllowedAt > nowMs) {
      return { allowed: false, retryAfterMs: this.#global.nextAllowedAt - nowMs, reason: 'global_lock' };
    }
    const bucket = this.#byIp.get(ip);
    if (bucket && bucket.nextAllowedAt > nowMs) {
      return { allowed: false, retryAfterMs: bucket.nextAllowedAt - nowMs, reason: 'ip_lock' };
    }
    return { allowed: true, retryAfterMs: 0 };
  }

  recordFailure(ipRaw: string, nowMs: number): void {
    const ip = normalizeIp(ipRaw);
    if (this.#byIp.size >= MAX_RATE_ENTRIES && !this.#byIp.has(ip)) {
      this.#evict(nowMs);
    }
    let bucket = this.#byIp.get(ip);
    if (!bucket || nowMs - bucket.windowStart > IP_LOCK_MS) {
      bucket = { failures: 0, windowStart: nowMs, nextAllowedAt: 0 };
    }
    bucket.failures += 1;
    if (bucket.failures >= IP_LOCK_THRESHOLD) {
      bucket.nextAllowedAt = nowMs + IP_LOCK_MS;
    } else {
      const delay = Math.min(8000, 500 * (2 ** (bucket.failures - 1)));
      bucket.nextAllowedAt = nowMs + delay;
    }
    this.#byIp.set(ip, bucket);

    if (nowMs - this.#global.windowStart > GLOBAL_WINDOW_MS) {
      this.#global = { failures: 0, windowStart: nowMs, nextAllowedAt: 0 };
    }
    this.#global.failures += 1;
    if (this.#global.failures >= GLOBAL_LOCK_THRESHOLD) {
      this.#global.nextAllowedAt = nowMs + GLOBAL_LOCK_MS;
    }
  }

  recordSuccess(ipRaw: string): void {
    this.#byIp.delete(normalizeIp(ipRaw));
  }

  #evict(nowMs: number): void {
    for (const [key, bucket] of this.#byIp) {
      if (nowMs - bucket.windowStart > IP_LOCK_MS && bucket.nextAllowedAt <= nowMs) {
        this.#byIp.delete(key);
      }
    }
    if (this.#byIp.size >= MAX_RATE_ENTRIES) {
      const first = this.#byIp.keys().next().value;
      if (first !== undefined) this.#byIp.delete(first);
    }
  }
}

export function generateServerSecrets(nowMs: number, existingMediaKey?: string): ServerSecrets {
  return {
    appSecret: generateAppSecret(),
    userToken: generateAccessToken(),
    pageToken: generateAccessToken(),
    systemToken: generateAccessToken(),
    mediaSigningKey: existingMediaKey || randomBytes(32).toString('hex'),
    rotatedAt: nowMs,
  };
}

export function loadOrCreateServerSecrets(store: SimStore, nowMs: number): ServerSecrets {
  const raw = store.getMeta(META_SECRETS_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<ServerSecrets>;
      if (
        typeof parsed.appSecret === 'string' &&
        typeof parsed.userToken === 'string' &&
        typeof parsed.pageToken === 'string' &&
        typeof parsed.systemToken === 'string' &&
        typeof parsed.mediaSigningKey === 'string'
      ) {
        return {
          appSecret: parsed.appSecret,
          userToken: parsed.userToken,
          pageToken: parsed.pageToken,
          systemToken: parsed.systemToken,
          mediaSigningKey: parsed.mediaSigningKey,
          rotatedAt: typeof parsed.rotatedAt === 'number' ? parsed.rotatedAt : nowMs,
        };
      }
    } catch { /* fall through and regenerate */ }
  }
  const fresh = generateServerSecrets(nowMs);
  store.setMeta(META_SECRETS_KEY, JSON.stringify(fresh));
  return fresh;
}

export function saveServerSecrets(store: SimStore, secrets: ServerSecrets): void {
  store.setMeta(META_SECRETS_KEY, JSON.stringify(secrets));
}

export const OUTWARD_MEDIA_TTL_SECONDS = 7 * 24 * 60 * 60;

export function signMediaQuery(mediaId: string, ttlSeconds: number, nowMs: number, keyHex: string): { exp: number; sig: string } {
  const exp = Math.floor(nowMs / 1000) + Math.max(1, Math.min(ttlSeconds, OUTWARD_MEDIA_TTL_SECONDS));
  const sig = createHmac('sha256', Buffer.from(keyHex, 'hex')).update(`media:${mediaId}:${exp}`, 'utf8').digest('base64url');
  return { exp, sig };
}

export function verifyMediaSignature(mediaId: string, query: URLSearchParams, nowMs: number, keyHex: string): boolean {
  const expRaw = query.get('exp');
  const sig = query.get('sig');
  if (!expRaw || !sig) return false;
  if (!/^\d+$/.test(expRaw)) return false;
  const exp = Number.parseInt(expRaw, 10);
  if (!Number.isSafeInteger(exp) || exp * 1000 <= nowMs) return false;
  const expected = createHmac('sha256', Buffer.from(keyHex, 'hex')).update(`media:${mediaId}:${exp}`, 'utf8').digest('base64url');
  return safeEqualString(sig, expected);
}

export function uiSecurityHeaders(): Record<string, string> {
  return {
    'Content-Security-Policy': [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "media-src 'self' blob:",
      "connect-src 'self'",
      "font-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; '),
    'Permissions-Policy': 'microphone=(self), camera=(self), geolocation=()',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
  };
}

export class AccessController {
  readonly mode: 'local' | 'server';
  readonly #password: string | null;
  readonly #controlKey: string | null;
  readonly #store: SimStore;
  readonly #clock?: Clock;
  readonly #realNow: () => number;
  readonly #config: SimConfig;
  readonly #limiter = new LoginRateLimiter();
  readonly #localMediaKey: string = randomBytes(32).toString('hex');

  constructor(config: SimConfig, store: SimStore, clock?: Clock, realNow: () => number = () => Date.now()) {
    this.mode = config.mode;
    this.#config = config;
    this.#store = store;
    this.#clock = clock;
    this.#realNow = realNow;
    this.#password = config.mode === 'server'
      ? resolveServerSecret(config.passwordFile, 'CHATSTAGE_PASSWORD_FILE', config.dataDir, 'password')
      : readSecretFile(config.passwordFile, 'CHATSTAGE_PASSWORD_FILE', false);
    this.#controlKey = config.mode === 'server'
      ? resolveServerSecret(config.controlKeyFile, 'CHATSTAGE_CONTROL_KEY_FILE', config.dataDir, 'control-key')
      : readSecretFile(config.controlKeyFile, 'CHATSTAGE_CONTROL_KEY_FILE', false);
  }

  #mediaNow(): number { return this.#clock ? this.#clock.nowMs() : this.#realNow(); }
  mediaSigningKey(): string { return this.mode === 'server' ? loadOrCreateServerSecrets(this.#store, this.#realNow()).mediaSigningKey : this.#localMediaKey; }
  signMediaQuery(mediaId: string, ttlSeconds = OUTWARD_MEDIA_TTL_SECONDS): { exp: number; sig: string } { return signMediaQuery(mediaId, ttlSeconds, this.#mediaNow(), this.mediaSigningKey()); }
  verifySignedMedia(mediaId: string, query: URLSearchParams): boolean { return verifyMediaSignature(mediaId, query, this.#mediaNow(), this.mediaSigningKey()); }
  signMedia(mediaId: string, ttlSeconds = 300, lastAppOrigin?: string): { url: string; exp: number; sig: string } {
    const { exp, sig } = this.signMediaQuery(mediaId, ttlSeconds);
    const base = resolvePublicBaseUrl({ config: this.#config, lastAppOrigin } as Parameters<typeof resolvePublicBaseUrl>[0]);
    return { url: `${base}/_sim/media/${encodeURIComponent(mediaId)}?exp=${exp}&sig=${encodeURIComponent(sig)}`, exp, sig };
  }

  authenticate(req: IncomingMessage): AuthResult {
    if (this.mode === 'local') {
      return { authenticated: true, authType: 'none' };
    }
    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const bearer = /^Bearer\s+(.+)$/i.exec(authHeader)?.[1]?.trim();
    if (bearer && this.#controlKey && safeEqualString(bearer, this.#controlKey)) {
      return { authenticated: true, authType: 'key' };
    }
    const cookies = parseCookieHeader(typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined);
    const rawSession = cookies[SESSION_COOKIE_NAME];
    if (rawSession) {
      const hash = hashSessionToken(rawSession);
      const now = this.#realNow();
      const session = this.#store.getSession(hash);
      if (session && session.expiresAt > now) {
        return { authenticated: true, authType: 'session', sessionHash: hash, expiresAt: session.expiresAt };
      }
      if (session) this.#store.deleteSession(hash);
    }
    return { authenticated: false, authType: 'none' };
  }

  attemptLogin(password: string, clientIp: string, secure = true): { ok: boolean; status: number; token?: string; cookie?: string; expiresAt?: number; retryAfterSec?: number; error?: string } {
    if (this.mode === 'local') {
      return { ok: true, status: 200 };
    }
    const now = this.#realNow();
    const limit = this.#limiter.check(clientIp, now);
    if (!limit.allowed) {
      const retryAfterSec = Math.max(1, Math.ceil(limit.retryAfterMs / 1000));
      return { ok: false, status: 429, retryAfterSec, error: 'Too many failed login attempts. Try again later.' };
    }
    if (!this.#password || typeof password !== 'string' || !safeEqualString(password, this.#password)) {
      this.#limiter.recordFailure(clientIp, now);
      return { ok: false, status: 401, error: 'Invalid password' };
    }
    this.#limiter.recordSuccess(clientIp);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = now + this.#config.sessionTtlMs;
    this.#store.putSession({
      tokenHash: hashSessionToken(token),
      createdAt: now,
      expiresAt,
      lastSeenAt: now,
      remoteAddr: normalizeIp(clientIp),
    });
    const cookie = buildSessionCookie(token, this.#config.sessionTtlMs / 1000, secure);
    return { ok: true, status: 200, token, cookie, expiresAt };
  }

  logout(req: IncomingMessage, secure = true): string {
    const cookies = parseCookieHeader(typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined);
    const rawSession = cookies[SESSION_COOKIE_NAME];
    if (rawSession) {
      this.#store.deleteSession(hashSessionToken(rawSession));
    }
    return buildSessionCookie('', 0, secure);
  }
}
