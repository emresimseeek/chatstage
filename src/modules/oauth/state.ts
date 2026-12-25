// Persistent OAuth state stored as GraphObjects inside SimStore (no SQL, resets cleanly).
// docs: facebook-login/guides/advanced/manual-flow.md
// docs: facebook-login/facebook-login-for-business.md
// docs: development/create-an-app/app-dashboard/data-deletion-callback.md
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { generateAccessToken } from '../../core/ids.ts';
import type { SimStore } from '../../core/store.ts';
import type { SimContext, TokenRecord } from '../../core/types.ts';

export function issueOAuthAccessToken(ctx: SimContext, label: string): string {
  return ctx.config.mode === 'server' ? generateAccessToken() : ctx.ids.nextOpaque(label);
}

export function issueOAuthCode(ctx: SimContext, label: string): string {
  return ctx.config.mode === 'server' ? randomBytes(24).toString('base64url') : ctx.ids.nextOpaque(label);
}

export function issueConfirmationCode(ctx: SimContext, label: string): string {
  return ctx.config.mode === 'server' ? randomBytes(16).toString('hex') : ctx.ids.nextOpaque(label);
}

export interface GranularScope {
  scope: string;
  target_ids?: string[];
}

export interface OAuthSettings {
  strict_redirect_uri: boolean;
  default_redirect_uris: string[];
  short_lived_ttl_s: number;
  long_lived_ttl_s: number;
  code_ttl_s: number;
  embedded_code_ttl_s: number;
}

export interface OAuthConfig {
  id: string;
  app_id: string;
  name: string;
  login_variation: 'standard' | 'whatsapp_embedded_signup' | 'instagram';
  token_type: 'user' | 'system_user';
  expiration_days: number;
  scopes: string[];
  assets: string[];
  redirect_uris: string[];
  created_at: number;
}

export interface OAuthCodeRecord {
  code: string;
  app_id: string;
  user_id: string;
  redirect_uri: string;
  scopes: string[];
  declined_scopes: string[];
  granular_scopes: GranularScope[];
  page_ids: string[];
  ad_account_ids: string[];
  waba_id?: string;
  phone_number_id?: string;
  ig_account_ids: string[];
  business_id?: string;
  config_id?: string;
  token_type: 'user' | 'system_user';
  expires_at_s: number;
  expires_in_s: number;
  used: boolean;
  issued_at_s: number;
  is_client_code?: boolean;
  source_token?: string;
}

export interface TokenMeta {
  granular_scopes: GranularScope[];
  data_access_expires_at: number;
  metadata?: Record<string, unknown>;
  business_id?: string;
  config_id?: string;
  is_session_info?: boolean;
  invalidated_reason?: string;
  asset_ids?: string[];
}

export interface DataDeletionRecord {
  confirmation_code: string;
  app_id: string;
  user_id: string;
  url: string;
  status: 'pending' | 'complete';
  issued_at: number;
  callback_url?: string;
  callback_status?: number | null;
}

export const DEFAULT_OAUTH_SETTINGS: OAuthSettings = {
  strict_redirect_uri: false,
  default_redirect_uris: [
    'https://www.facebook.com/connect/login_success.html',
  ],
  short_lived_ttl_s: 3600,
  long_lived_ttl_s: 5184000,
  code_ttl_s: 600,
  embedded_code_ttl_s: 300,
};

const SETTINGS_ID = 'sim_oauth_settings';
const CODE_PREFIX = 'sim_oauth_code:';
const TOKEN_META_PREFIX = 'sim_oauth_tokmeta:';
const CONFIG_PREFIX = 'sim_oauth_config:';
const PERM_PREFIX = 'sim_oauth_perms:';
const DELETION_PREFIX = 'sim_oauth_deletion:';

function hashKey(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 32);
}

function putInternal<T extends object>(store: SimStore, id: string, type: string, data: T, now: number): void {
  const fields: Record<string, unknown> = { ...data, id };
  store.putObject({ id, type, fields, created: now, updated: now, deleted: false });
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
}

export function getOAuthSettings(store: SimStore): OAuthSettings {
  const obj = store.getObject(SETTINGS_ID);
  if (!obj) return { ...DEFAULT_OAUTH_SETTINGS };
  const f = obj.fields;
  return {
    strict_redirect_uri: typeof f.strict_redirect_uri === 'boolean' ? f.strict_redirect_uri : DEFAULT_OAUTH_SETTINGS.strict_redirect_uri,
    default_redirect_uris: Array.isArray(f.default_redirect_uris) ? readStringArray(f.default_redirect_uris) : [...DEFAULT_OAUTH_SETTINGS.default_redirect_uris],
    short_lived_ttl_s: typeof f.short_lived_ttl_s === 'number' && f.short_lived_ttl_s > 0 ? f.short_lived_ttl_s : DEFAULT_OAUTH_SETTINGS.short_lived_ttl_s,
    long_lived_ttl_s: typeof f.long_lived_ttl_s === 'number' && f.long_lived_ttl_s > 0 ? f.long_lived_ttl_s : DEFAULT_OAUTH_SETTINGS.long_lived_ttl_s,
    code_ttl_s: typeof f.code_ttl_s === 'number' && f.code_ttl_s > 0 ? f.code_ttl_s : DEFAULT_OAUTH_SETTINGS.code_ttl_s,
    embedded_code_ttl_s: typeof f.embedded_code_ttl_s === 'number' && f.embedded_code_ttl_s > 0 ? f.embedded_code_ttl_s : DEFAULT_OAUTH_SETTINGS.embedded_code_ttl_s,
  };
}

export function saveOAuthSettings(ctx: SimContext, patch: Partial<OAuthSettings>): OAuthSettings {
  const next: OAuthSettings = { ...getOAuthSettings(ctx.store), ...patch };
  putInternal(ctx.store, SETTINGS_ID, 'SimOAuthSettings', next, ctx.clock.nowMs());
  return next;
}

export function isLoopbackUri(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
    );
  } catch {
    return false;
  }
}

export function isRedirectUriAllowed(
  store: SimStore,
  appId: string,
  redirectUri: string,
  config?: OAuthConfig | null,
  serverMode = false,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(redirectUri);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const normalized = parsed.origin + parsed.pathname;
  const settings = getOAuthSettings(store);
  const appObj = store.getObject(appId);
  const appUris = readStringArray(appObj?.fields.valid_oauth_redirect_uris);
  const registered = [
    ...settings.default_redirect_uris,
    ...appUris,
    ...(config?.redirect_uris ?? []),
  ];
  for (const entry of registered) {
    if (entry === redirectUri) return true;
    try {
      const a = new URL(entry);
      if (a.origin + a.pathname === normalized && !settings.strict_redirect_uri) return true;
    } catch {
      // Ignore malformed entry in allowlist.
    }
  }
  if (serverMode) return false;
  if (!settings.strict_redirect_uri && isLoopbackUri(redirectUri)) return true;
  if (appUris.length === 0 && (config?.redirect_uris.length ?? 0) === 0 && isLoopbackUri(redirectUri)) return true;
  return false;
}

export function saveOAuthCode(ctx: SimContext, rec: OAuthCodeRecord): void {
  putInternal(ctx.store, `${CODE_PREFIX}${hashKey(rec.code)}`, 'SimOAuthCode', rec, ctx.clock.nowMs());
}

/** Caps future OAuth authorization code expiry back to its original TTL when the clock rewinds. */
export function clampOAuthClockRewind(ctx: SimContext, nowMs: number): void {
  const nowSec = Math.floor(nowMs / 1000);
  for (const obj of ctx.store.listObjects('SimOAuthCode', 500)) {
    const f = obj.fields;
    const issued = Number(f.issued_at_s ?? 0);
    const expires = Number(f.expires_at_s ?? 0);
    if (issued > nowSec) {
      const nextExpires = expires > issued ? nowSec + (expires - issued) : Math.min(expires, nowSec);
      ctx.store.putObject({ ...obj, fields: { ...f, issued_at_s: nowSec, expires_at_s: nextExpires }, updated: nowMs });
    }
  }
}

export function getOAuthCode(store: SimStore, code: string): OAuthCodeRecord | null {
  const obj = store.getObject(`${CODE_PREFIX}${hashKey(code)}`);
  if (!obj) return null;
  const f = obj.fields;
  return {
    code: typeof f.code === 'string' ? f.code : code,
    app_id: String(f.app_id ?? ''),
    user_id: String(f.user_id ?? ''),
    redirect_uri: String(f.redirect_uri ?? ''),
    scopes: readStringArray(f.scopes),
    declined_scopes: readStringArray(f.declined_scopes),
    granular_scopes: Array.isArray(f.granular_scopes) ? (f.granular_scopes as GranularScope[]) : [],
    page_ids: readStringArray(f.page_ids),
    ad_account_ids: readStringArray(f.ad_account_ids),
    waba_id: typeof f.waba_id === 'string' ? f.waba_id : undefined,
    phone_number_id: typeof f.phone_number_id === 'string' ? f.phone_number_id : undefined,
    ig_account_ids: readStringArray(f.ig_account_ids),
    business_id: typeof f.business_id === 'string' ? f.business_id : undefined,
    config_id: typeof f.config_id === 'string' ? f.config_id : undefined,
    token_type: f.token_type === 'system_user' ? 'system_user' : 'user',
    expires_at_s: Number(f.expires_at_s ?? 0),
    expires_in_s: Number(f.expires_in_s ?? 3600),
    used: Boolean(f.used),
    issued_at_s: Number(f.issued_at_s ?? 0),
    is_client_code: Boolean(f.is_client_code),
    source_token: typeof f.source_token === 'string' ? f.source_token : undefined,
  };
}

export function saveTokenMeta(ctx: SimContext, token: string, meta: TokenMeta): void {
  putInternal(ctx.store, `${TOKEN_META_PREFIX}${hashKey(token)}`, 'SimOAuthTokenMeta', meta, ctx.clock.nowMs());
}

export function getTokenMeta(store: SimStore, token: string): TokenMeta | null {
  const obj = store.getObject(`${TOKEN_META_PREFIX}${hashKey(token)}`);
  if (!obj) return null;
  const f = obj.fields;
  return {
    granular_scopes: Array.isArray(f.granular_scopes) ? (f.granular_scopes as GranularScope[]) : [],
    data_access_expires_at: Number(f.data_access_expires_at ?? 0),
    metadata: f.metadata && typeof f.metadata === 'object' && !Array.isArray(f.metadata)
      ? (f.metadata as Record<string, unknown>)
      : undefined,
    business_id: typeof f.business_id === 'string' ? f.business_id : undefined,
    config_id: typeof f.config_id === 'string' ? f.config_id : undefined,
    is_session_info: Boolean(f.is_session_info),
    invalidated_reason: typeof f.invalidated_reason === 'string' ? f.invalidated_reason : undefined,
    asset_ids: Array.isArray(f.asset_ids) ? readStringArray(f.asset_ids) : undefined,
  };
}

export function saveOAuthConfig(ctx: SimContext, config: OAuthConfig): OAuthConfig {
  putInternal(ctx.store, `${CONFIG_PREFIX}${config.id}`, 'SimOAuthConfig', config, ctx.clock.nowMs());
  return config;
}

export function getOAuthConfig(store: SimStore, configId: string): OAuthConfig | null {
  const obj = store.getObject(`${CONFIG_PREFIX}${configId}`);
  if (!obj) return null;
  return fieldsToConfig(obj.fields);
}

export function listOAuthConfigs(store: SimStore, appId?: string): OAuthConfig[] {
  const rows = store.listObjects('SimOAuthConfig', 200);
  const all = rows.map((r) => fieldsToConfig(r.fields));
  return appId ? all.filter((c) => c.app_id === appId) : all;
}

export function deleteOAuthConfig(ctx: SimContext, configId: string): boolean {
  return ctx.store.deleteObject(`${CONFIG_PREFIX}${configId}`, ctx.clock.nowMs());
}

function fieldsToConfig(f: Record<string, unknown>): OAuthConfig {
  const variation = f.login_variation;
  return {
    id: String(f.id ?? '').replace(CONFIG_PREFIX, ''),
    app_id: String(f.app_id ?? ''),
    name: String(f.name ?? ''),
    login_variation: variation === 'whatsapp_embedded_signup' || variation === 'instagram' ? variation : 'standard',
    token_type: f.token_type === 'system_user' ? 'system_user' : 'user',
    expiration_days: typeof f.expiration_days === 'number' ? f.expiration_days : 60,
    scopes: readStringArray(f.scopes),
    assets: readStringArray(f.assets),
    redirect_uris: readStringArray(f.redirect_uris),
    created_at: Number(f.created_at ?? 0),
  };
}

export function getUserPermissions(store: SimStore, appId: string, userId: string): Record<string, 'granted' | 'declined'> {
  const obj = store.getObject(`${PERM_PREFIX}${appId}:${userId}`);
  if (!obj) return {};
  const map = obj.fields.permissions;
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
  const out: Record<string, 'granted' | 'declined'> = {};
  for (const [k, v] of Object.entries(map as Record<string, unknown>)) {
    if (v === 'granted' || v === 'declined') out[k] = v;
  }
  return out;
}

export function setUserPermissions(
  ctx: SimContext,
  appId: string,
  userId: string,
  granted: readonly string[],
  declined: readonly string[],
): Record<string, 'granted' | 'declined'> {
  const current = getUserPermissions(ctx.store, appId, userId);
  for (const perm of granted) current[perm] = 'granted';
  for (const perm of declined) current[perm] = 'declined';
  putInternal(ctx.store, `${PERM_PREFIX}${appId}:${userId}`, 'SimOAuthPermissionState', {
    app_id: appId,
    user_id: userId,
    permissions: current,
  }, ctx.clock.nowMs());
  return current;
}

export function clearUserPermissions(ctx: SimContext, appId: string, userId: string): void {
  putInternal(ctx.store, `${PERM_PREFIX}${appId}:${userId}`, 'SimOAuthPermissionState', {
    app_id: appId,
    user_id: userId,
    permissions: {},
  }, ctx.clock.nowMs());
}

export function invalidateUserTokens(ctx: SimContext, appId: string, userId: string, reason: string): number {
  let count = 0;
  for (const tok of ctx.store.listTokens()) {
    if (tok.appId === appId && tok.userId === userId && tok.isValid && tok.type !== 'system_user') {
      ctx.store.putToken({ ...tok, isValid: false });
      const prev = getTokenMeta(ctx.store, tok.token);
      saveTokenMeta(ctx, tok.token, {
        granular_scopes: prev?.granular_scopes ?? [],
        data_access_expires_at: prev?.data_access_expires_at ?? 0,
        metadata: prev?.metadata,
        business_id: prev?.business_id,
        config_id: prev?.config_id,
        invalidated_reason: reason,
      });
      count += 1;
    }
  }
  return count;
}

export function syncTokenScopes(ctx: SimContext, appId: string, userId: string, removedPerm?: string): void {
  for (const tok of ctx.store.listTokens()) {
    if (tok.appId !== appId || tok.userId !== userId || tok.type === 'system_user') continue;
    if (!removedPerm) continue;
    const nextScopes = tok.scopes.filter((s) => s !== removedPerm);
    ctx.store.putToken({ ...tok, scopes: nextScopes });
    const prev = getTokenMeta(ctx.store, tok.token);
    if (prev) {
      saveTokenMeta(ctx, tok.token, {
        ...prev,
        granular_scopes: prev.granular_scopes.filter((g) => g.scope !== removedPerm),
      });
    }
  }
}

export function buildGranularScopes(input: {
  scopes: readonly string[];
  pageIds: readonly string[];
  adAccountIds: readonly string[];
  wabaId?: string;
  igAccountIds: readonly string[];
}): GranularScope[] {
  return input.scopes.map((scope) => {
    if (scope.startsWith('pages_') && input.pageIds.length > 0) {
      return { scope, target_ids: [...input.pageIds] };
    }
    if (scope.startsWith('ads_') && input.adAccountIds.length > 0) {
      return { scope, target_ids: [...input.adAccountIds] };
    }
    if (scope.startsWith('whatsapp_business_') && input.wabaId) {
      return { scope, target_ids: [input.wabaId] };
    }
    if (scope.startsWith('instagram_') && input.igAccountIds.length > 0) {
      return { scope, target_ids: [...input.igAccountIds] };
    }
    return { scope };
  });
}

export function saveDeletionRecord(ctx: SimContext, rec: DataDeletionRecord): void {
  putInternal(ctx.store, `${DELETION_PREFIX}${rec.confirmation_code}`, 'SimDataDeletionRequest', rec, ctx.clock.nowMs());
}

export function getDeletionRecord(store: SimStore, code: string): DataDeletionRecord | null {
  const obj = store.getObject(`${DELETION_PREFIX}${code}`);
  if (!obj) return null;
  const f = obj.fields;
  return {
    confirmation_code: String(f.confirmation_code ?? code),
    app_id: String(f.app_id ?? ''),
    user_id: String(f.user_id ?? ''),
    url: String(f.url ?? ''),
    status: f.status === 'complete' ? 'complete' : 'pending',
    issued_at: Number(f.issued_at ?? 0),
    callback_url: typeof f.callback_url === 'string' ? f.callback_url : undefined,
    callback_status: typeof f.callback_status === 'number' ? f.callback_status : null,
  };
}

export function listDeletionRecords(store: SimStore): DataDeletionRecord[] {
  return store.listObjects('SimDataDeletionRequest', 200)
    .map((obj) => getDeletionRecord(store, String(obj.fields.confirmation_code ?? '')))
    .filter((r): r is DataDeletionRecord => r !== null);
}

// docs: development/create-an-app/app-dashboard/data-deletion-callback.md
export function base64UrlEncode(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlDecode(raw: string): Buffer {
  const normalized = raw.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

export function createSignedRequest(payload: Record<string, unknown>, appSecret: string): string {
  const encodedPayload = base64UrlEncode(Buffer.from(JSON.stringify({
    algorithm: 'HMAC-SHA256',
    ...payload,
  }), 'utf8'));
  const sig = createHmac('sha256', appSecret).update(encodedPayload, 'utf8').digest();
  return `${base64UrlEncode(sig)}.${encodedPayload}`;
}

export function parseSignedRequest(signedRequest: string, appSecret: string): Record<string, unknown> | null {
  const dot = signedRequest.indexOf('.');
  if (dot <= 0) return null;
  const encodedSig = signedRequest.slice(0, dot);
  const encodedPayload = signedRequest.slice(dot + 1);
  if (!encodedSig || !encodedPayload) return null;
  let providedSig: Buffer;
  let decodedPayload: unknown;
  try {
    providedSig = base64UrlDecode(encodedSig);
    decodedPayload = JSON.parse(base64UrlDecode(encodedPayload).toString('utf8')) as unknown;
  } catch {
    return null;
  }
  const expectedSig = createHmac('sha256', appSecret).update(encodedPayload, 'utf8').digest();
  if (providedSig.length !== expectedSig.length || !timingSafeEqual(providedSig, expectedSig)) {
    return null;
  }
  if (!decodedPayload || typeof decodedPayload !== 'object' || Array.isArray(decodedPayload)) {
    return null;
  }
  return decodedPayload as Record<string, unknown>;
}

export function ensurePageToken(ctx: SimContext, appId: string, userId: string, pageId: string, scopes: readonly string[]): string {
  const page = ctx.store.getObject(pageId);
  const existingToken = typeof page?.fields.access_token === 'string' && page.fields.access_token.length > 0
    ? page.fields.access_token
    : issueOAuthAccessToken(ctx, 'page-token');
  const nowSec = ctx.clock.nowSeconds();
  const record: TokenRecord = {
    token: existingToken,
    appId,
    type: 'page',
    userId,
    pageId,
    scopes: scopes.filter((s) => s !== 'public_profile' && s !== 'email'),
    expiresAt: null,
    isValid: true,
    issuedAt: nowSec,
  };
  ctx.store.putToken(record);
  ctx.store.connect(userId, 'accounts', pageId);
  if (page && page.fields.access_token !== existingToken) {
    ctx.store.putObject({ ...page, fields: { ...page.fields, access_token: existingToken }, updated: ctx.clock.nowMs() });
  }
  return existingToken;
}
