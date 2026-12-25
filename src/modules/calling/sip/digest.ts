// SIP Digest authentication helper (RFC 2617 / RFC 3261 section 22).
// docs: business-messaging/whatsapp/calling/sip.md#business-initiated-calls
// docs: business-messaging/whatsapp/calling/sip.md#user-initiated-calls-with-digest-auth--with-sdes-media-
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export interface DigestParams {
  username?: string;
  realm?: string;
  nonce?: string;
  uri?: string;
  response?: string;
  algorithm?: string;
  cnonce?: string;
  opaque?: string;
  qop?: string;
  nc?: string;
}

export interface IssuedChallenge {
  realm: string;
  nonce: string;
  opaque: string;
  algorithm: string;
  qop: string;
  createdAt: number;
}

const DEFAULT_NONCE_TTL_MS = 60_000;
const MAX_ACTIVE_NONCES = 2048;

function md5Hex(input: string): string {
  return createHash('md5').update(input, 'utf8').digest('hex');
}

export function parseDigestHeader(rawHeader: string): DigestParams | null {
  const trimmed = rawHeader.trim();
  if (!/^Digest\s+/i.test(trimmed)) return null;
  const rest = trimmed.replace(/^Digest\s+/i, '');
  const out: DigestParams = {};
  const pairRe = /([A-Za-z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]+))/g;
  for (const m of rest.matchAll(pairRe)) {
    const key = m[1]?.toLowerCase();
    const val = (m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : m[3] ?? '');
    if (key) out[key as keyof DigestParams] = val;
  }
  return out;
}

export function formatChallengeHeader(ch: IssuedChallenge): string {
  return `Digest realm="${ch.realm}",nonce="${ch.nonce}",opaque="${ch.opaque}",algorithm=${ch.algorithm},qop="${ch.qop}"`;
}

export function computeDigestResponse(
  params: {
    username: string;
    realm: string;
    nonce: string;
    uri: string;
    method: string;
    qop?: string;
    nc?: string;
    cnonce?: string;
    algorithm?: string;
  },
  password: string,
): string {
  const ha1Base = md5Hex(`${params.username}:${params.realm}:${password}`);
  const alg = (params.algorithm ?? 'MD5').toUpperCase();
  const ha1 = alg === 'MD5-SESS' && params.cnonce
    ? md5Hex(`${ha1Base}:${params.nonce}:${params.cnonce}`)
    : ha1Base;
  const ha2 = md5Hex(`${params.method.toUpperCase()}:${params.uri}`);
  if (params.qop?.toLowerCase() === 'auth') {
    const nc = params.nc ?? '00000001';
    const cnonce = params.cnonce ?? '';
    return md5Hex(`${ha1}:${params.nonce}:${nc}:${cnonce}:auth:${ha2}`);
  }
  return md5Hex(`${ha1}:${params.nonce}:${ha2}`);
}

export function createDigestAnswer(
  challengeHeader: string,
  creds: { username: string; password: string; method: string; uri: string; cnonce?: string; nc?: string },
): string | null {
  const ch = parseDigestHeader(challengeHeader);
  if (!ch?.realm || !ch.nonce) return null;
  const algorithm = (ch.algorithm ?? 'MD5').toUpperCase();
  if (algorithm !== 'MD5' && algorithm !== 'MD5-SESS') return null;
  const qopTokens = ch.qop ? ch.qop.split(',').map((s) => s.trim().toLowerCase()) : [];
  const useAuthQop = qopTokens.includes('auth');
  const cnonce = creds.cnonce ?? randomBytes(12).toString('base64url');
  const nc = creds.nc ?? '00000001';
  const response = computeDigestResponse(
    {
      username: creds.username,
      realm: ch.realm,
      nonce: ch.nonce,
      uri: creds.uri,
      method: creds.method,
      algorithm,
      ...(useAuthQop ? { qop: 'auth', nc, cnonce } : {}),
    },
    creds.password,
  );
  const parts = [
    `username="${creds.username}"`,
    `realm="${ch.realm}"`,
    `nonce="${ch.nonce}"`,
    `uri="${creds.uri}"`,
    `response="${response}"`,
    `algorithm=${algorithm}`,
  ];
  if (ch.opaque) parts.push(`opaque="${ch.opaque}"`);
  if (useAuthQop) {
    parts.push(`cnonce="${cnonce}"`);
    parts.push('qop=auth');
    parts.push(`nc=${nc}`);
  }
  return `Digest ${parts.join(', ')}`;
}

export function constantTimeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a.toLowerCase(), 'utf8');
  const bufB = Buffer.from(b.toLowerCase(), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export class DigestNonceStore {
  readonly #entries = new Map<string, IssuedChallenge>();
  readonly #lastNc = new Map<string, number>();
  readonly #usedNoQop = new Set<string>();
  readonly #ttlMs: number;

  constructor(ttlMs = DEFAULT_NONCE_TTL_MS) {
    this.#ttlMs = ttlMs;
  }

  issue(realm: string, nowMs: number): IssuedChallenge {
    this.prune(nowMs);
    if (this.#entries.size >= MAX_ACTIVE_NONCES) {
      const oldest = this.#entries.keys().next().value;
      if (oldest) this.#entries.delete(oldest);
    }
    const ch: IssuedChallenge = {
      realm,
      nonce: randomBytes(12).toString('hex'),
      opaque: randomBytes(12).toString('hex'),
      algorithm: 'MD5',
      qop: 'auth',
      createdAt: nowMs,
    };
    this.#entries.set(ch.nonce, ch);
    return ch;
  }

  verify(
    rawAuthHeader: string,
    expected: { realm: string; username: string; password: string; method: string; requestUri?: string; nowMs: number },
  ): { ok: boolean; reason?: string } {
    this.prune(expected.nowMs);
    const parsed = parseDigestHeader(rawAuthHeader);
    if (!parsed) return { ok: false, reason: 'Malformed digest authorization header' };
    if (!parsed.nonce || !parsed.response || !parsed.uri || !parsed.username || !parsed.realm) {
      return { ok: false, reason: 'Missing required digest authorization fields' };
    }
    const issued = this.#entries.get(parsed.nonce);
    if (!issued) return { ok: false, reason: 'Unknown or expired digest nonce' };
    if (expected.requestUri !== undefined && parsed.uri !== expected.requestUri) {
      return { ok: false, reason: 'Digest uri does not match request URI' };
    }
    if (parsed.realm !== expected.realm || issued.realm !== expected.realm) {
      return { ok: false, reason: 'Digest realm mismatch' };
    }
    if (parsed.username !== expected.username) {
      return { ok: false, reason: 'Digest username does not match business phone number' };
    }
    if (parsed.opaque !== undefined && parsed.opaque !== issued.opaque) {
      return { ok: false, reason: 'Digest opaque mismatch' };
    }
    const qop = parsed.qop?.toLowerCase();
    if (qop && qop !== 'auth') {
      return { ok: false, reason: `Unsupported digest qop '${qop}'` };
    }
    let ncVal = 0;
    if (qop === 'auth') {
      const ncStr = parsed.nc ?? '';
      if (!/^[0-9a-fA-F]{8}$/.test(ncStr)) {
        return { ok: false, reason: 'Invalid digest nonce count' };
      }
      ncVal = Number.parseInt(ncStr, 16);
      const prevNc = this.#lastNc.get(parsed.nonce) ?? 0;
      if (ncVal <= prevNc) {
        return { ok: false, reason: 'Replayed digest nonce count' };
      }
    } else if (this.#usedNoQop.has(parsed.nonce)) {
      return { ok: false, reason: 'Digest nonce already used' };
    }
    const expectedHash = computeDigestResponse(
      {
        username: parsed.username,
        realm: parsed.realm,
        nonce: parsed.nonce,
        uri: parsed.uri,
        method: expected.method,
        algorithm: parsed.algorithm ?? issued.algorithm,
        ...(qop === 'auth' ? { qop: 'auth', nc: parsed.nc ?? '00000001', cnonce: parsed.cnonce ?? '' } : {}),
      },
      expected.password,
    );
    if (!constantTimeHexEqual(parsed.response, expectedHash)) {
      return { ok: false, reason: 'Invalid digest auth response' };
    }
    if (qop === 'auth') {
      this.#lastNc.set(parsed.nonce, ncVal);
    } else {
      this.#usedNoQop.add(parsed.nonce);
    }
    return { ok: true };
  }

  prune(nowMs: number): void {
    for (const [nonce, ch] of this.#entries) {
      if (nowMs - ch.createdAt > this.#ttlMs || ch.createdAt > nowMs + 1000) {
        this.#entries.delete(nonce);
        this.#lastNc.delete(nonce);
        this.#usedNoQop.delete(nonce);
      }
    }
  }
}
