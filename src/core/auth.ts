// Token extraction, validation, scope enforcement, appsecret_proof and debug_token payload builder.
// docs: business-messaging/whatsapp/access-tokens.md
// docs: facebook-login/access-tokens/security.md
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Clock } from './clock.ts';
import {
  incorrectSignature,
  invalidToken,
  missingAccessToken,
  missingPermission,
  unparsableToken,
} from './errors.ts';
import type { SimStore } from './store.ts';
import type { AppRecord, IncomingRequest, TokenRecord } from './types.ts';

function extractAccessTokenWithSource(req: IncomingRequest): { token: string; source: 'header' | 'query' | 'body' } | null {
  const authHeader = req.headers.authorization;
  if (authHeader) {
    const m = /^(?:Bearer|OAuth)\s+(.+)$/i.exec(authHeader.trim());
    if (m?.[1]) {
      return { token: m[1].trim(), source: 'header' };
    }
  }
  const fromQuery = req.query.get('access_token');
  if (fromQuery && fromQuery.trim().length > 0) {
    return { token: fromQuery.trim(), source: 'query' };
  }
  const fromBody = req.params.access_token;
  if (typeof fromBody === 'string' && fromBody.trim().length > 0) {
    return { token: fromBody.trim(), source: 'body' };
  }
  return null;
}

export function extractAccessToken(req: IncomingRequest): string | null {
  return extractAccessTokenWithSource(req)?.token ?? null;
}

export function extractAppSecretProof(req: IncomingRequest): string | null {
  const fromQuery = req.query.get('appsecret_proof');
  if (fromQuery && fromQuery.trim().length > 0) {
    return fromQuery.trim();
  }
  const fromBody = req.params.appsecret_proof;
  if (typeof fromBody === 'string' && fromBody.trim().length > 0) {
    return fromBody.trim();
  }
  return null;
}

export function computeAppSecretProof(token: string, appSecret: string): string {
  return createHmac('sha256', appSecret).update(token, 'utf8').digest('hex');
}

function safeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a.toLowerCase(), 'utf8');
  const bufB = Buffer.from(b.toLowerCase(), 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function resolveAuth(
  req: IncomingRequest,
  store: SimStore,
  clock: Clock,
  requireToken: boolean,
): { token: TokenRecord | null; app: AppRecord | null } {
  const extracted = extractAccessTokenWithSource(req);
  if (!extracted) {
    if (requireToken) {
      throw missingAccessToken();
    }
    return { token: null, app: null };
  }
  const rawToken = extracted.token;

  // Meta accepts `{app_id}|{app_secret}` directly as an app access token.
  const record = store.getToken(rawToken) ?? resolveCompositeAppToken(rawToken, store, clock);
  if (!record) {
    // Observed on the real API, December 2026: bad token in Authorization header returns 401; in query/body returns 400.
    throw unparsableToken(extracted.source === 'header' ? 401 : 400);
  }
  if (!record.isValid) {
    throw invalidToken('Invalid OAuth access token.', 467);
  }
  if (record.expiresAt !== null && record.expiresAt <= clock.nowSeconds()) {
    throw invalidToken('Error validating access token: Session has expired.', 463);
  }

  const app = store.getApp(record.appId);
  const proof = extractAppSecretProof(req);
  if (proof !== null) {
    if (!app) {
      throw incorrectSignature('Cannot verify appsecret_proof without an associated app');
    }
    const expected = computeAppSecretProof(rawToken, app.secret);
    if (!safeHexEqual(proof, expected)) {
      throw incorrectSignature();
    }
  }

  return { token: record, app };
}

function resolveCompositeAppToken(raw: string, store: SimStore, clock: Clock): TokenRecord | null {
  const pipe = raw.indexOf('|');
  if (pipe <= 0) return null;
  const appId = raw.slice(0, pipe);
  const secret = raw.slice(pipe + 1);
  const app = store.getApp(appId);
  if (!app || !safeHexEqual(app.secret, secret)) {
    return null;
  }
  return {
    token: raw,
    appId: app.id,
    type: 'app',
    scopes: ['app'],
    expiresAt: null,
    isValid: true,
    issuedAt: clock.nowSeconds(),
  };
}

export function assertScopes(token: TokenRecord | null, required: readonly string[] | undefined): void {
  if (!required || required.length === 0) return;
  if (!token) {
    throw invalidToken('An active access token is required.');
  }
  if (token.type === 'app' || token.scopes.includes('*')) {
    return;
  }
  for (const scope of required) {
    if (!token.scopes.includes(scope)) {
      throw missingPermission(scope);
    }
  }
}

export function buildDebugTokenData(
  inputToken: string,
  store: SimStore,
  clock: Clock,
): Record<string, unknown> {
  const record = store.getToken(inputToken) ?? resolveCompositeAppToken(inputToken, store, clock);
  if (!record) {
    return {
      error: {
        code: 190,
        message: 'Invalid OAuth access token - Cannot parse access token',
      },
      is_valid: false,
      scopes: [],
    };
  }
  const app = store.getApp(record.appId);
  const expired = record.expiresAt !== null && record.expiresAt <= clock.nowSeconds();
  return {
    app_id: record.appId,
    type: record.type.toUpperCase(),
    application: app?.name ?? record.appId,
    data_access_expires_at: record.dataAccessExpiresAt !== undefined ? (record.dataAccessExpiresAt ?? 0) : (record.expiresAt ?? 0),
    expires_at: record.expiresAt ?? 0,
    is_valid: record.isValid && !expired,
    issued_at: record.issuedAt,
    scopes: [...record.scopes],
    ...(record.granularScopes ? { granular_scopes: record.granularScopes } : {}),
    ...(record.metadata ? { metadata: record.metadata } : {}),
    ...(record.userId ? { user_id: record.userId } : {}),
    ...(record.pageId ? { profile_id: record.pageId } : {}),
  };
}
