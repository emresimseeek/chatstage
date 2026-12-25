// OAuth module: login dialog, JS SDK, code exchange, long-lived/session/BISU tokens,
// debug_token with granular_scopes, /me/permissions, Login for Business configs,
// Embedded Signup and signed_request data deletion callbacks.
// docs: facebook-login/guides/advanced/manual-flow.md
// docs: facebook-login/guides/access-tokens/get-long-lived.md
// docs: facebook-login/guides/access-tokens/get-session-info.md
// docs: facebook-login/guides/permissions/request-revoke.md
// docs: facebook-login/facebook-login-for-business.md
// docs: development/create-an-app/app-dashboard/data-deletion-callback.md
import { buildDebugTokenData, extractAccessToken, extractAppSecretProof, resolveAuth } from '../../core/auth.ts'; import { resolvePublicBaseUrl } from '../../core/url.ts';
import {
  GraphError,
  incorrectSignature,
  invalidParameter,
  localizedErrorText,
  missingAccessToken,
  missingParameter,
  missingPermission,
  resolveLocale,
  unknownObject,
} from '../../core/errors.ts';
import { nodeType } from '../../core/route-match.ts';
import type { OutgoingResponse, RequestContext, SimContext, SimModule } from '../../core/types.ts';
import { buildOAuthControlRoutes } from './control.ts';
import { handleDialogCancel, handleDialogSubmit, handleOAuthDialog } from './dialog.ts';
import { renderGateScript } from './gate.ts';
import { buildJsSdk } from './sdk.ts';
import {
  clampOAuthClockRewind,
  clearUserPermissions,
  getDeletionRecord,
  getOAuthCode,
  getOAuthSettings,
  getTokenMeta,
  getUserPermissions,
  invalidateUserTokens,
  isRedirectUriAllowed,
  issueConfirmationCode,
  issueOAuthAccessToken,
  issueOAuthCode,
  listOAuthConfigs,
  parseSignedRequest,
  saveDeletionRecord,
  saveOAuthCode,
  saveOAuthConfig,
  saveTokenMeta,
  setUserPermissions,
  syncTokenScopes,
} from './state.ts';

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function parseList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((v) => String(v).trim()).filter(Boolean);
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) return parsed.map((v) => String(v).trim()).filter(Boolean);
      } catch {
        // Fall through to delimiter split.
      }
    }
    return trimmed.split(/[\s,]+/).map((v) => v.trim()).filter(Boolean);
  }
  return [];
}

function handleSdkJs(ctx: RequestContext): OutgoingResponse {
  const origin = resolvePublicBaseUrl(ctx, { req: ctx.req });
  return {
    status: 200,
    body: null,
    raw: Buffer.from(buildJsSdk(origin), 'utf8'),
    contentType: 'application/javascript; charset=utf-8',
    headers: { 'Cache-Control': 'no-store' },
  };
}

function handleClientCredentials(ctx: RequestContext): OutgoingResponse {
  const clientId = asString(ctx.req.params.client_id);
  const clientSecret = asString(ctx.req.params.client_secret);
  if (!clientId) throw missingParameter('client_id');
  if (!clientSecret) throw missingParameter('client_secret');
  const app = ctx.store.getApp(clientId);
  if (!app) throw invalidParameter('Invalid client_id');
  if (app.secret !== clientSecret) {
    // Observed on real API: wrong client_secret returns 400 code 1 "Error validating client secret."
    throw new GraphError({ status: 400, code: 1, type: 'OAuthException', message: 'Error validating client secret.' });
  }
  return { status: 200, body: { access_token: `${app.id}|${app.secret}`, token_type: 'bearer' } };
}

function handleExchangeToken(ctx: RequestContext): OutgoingResponse {
  const clientId = asString(ctx.req.params.client_id);
  const clientSecret = asString(ctx.req.params.client_secret);
  const exchangeToken = asString(ctx.req.params.fb_exchange_token);
  if (!clientId) throw missingParameter('client_id');
  if (!exchangeToken) throw missingParameter('fb_exchange_token');
  const app = ctx.store.getApp(clientId);
  if (!app) throw invalidParameter('Invalid client_id');
  if (!clientSecret || app.secret !== clientSecret) {
    throw new GraphError({ status: 400, code: 1, type: 'OAuthException', message: 'Error validating client secret.' });
  }
  const existing = ctx.store.getToken(exchangeToken);
  const now = ctx.clock.nowSeconds();
  if (!existing || !existing.isValid || (existing.expiresAt !== null && existing.expiresAt <= now)) {
    throw invalidParameter('Invalid or expired fb_exchange_token');
  }
  const settings = getOAuthSettings(ctx.store);
  const newToken = issueOAuthAccessToken(ctx, 'long-token');
  const expiresIn = settings.long_lived_ttl_s;
  ctx.store.putToken({
    token: newToken,
    appId: app.id,
    type: existing.type,
    userId: existing.userId,
    pageId: existing.pageId,
    scopes: existing.scopes,
    expiresAt: now + expiresIn,
    isValid: true,
    issuedAt: now,
  });
  const prevMeta = getTokenMeta(ctx.store, exchangeToken);
  saveTokenMeta(ctx, newToken, {
    granular_scopes: prevMeta?.granular_scopes ?? existing.scopes.map((scope) => ({ scope })),
    data_access_expires_at: now + 90 * 86400,
    business_id: prevMeta?.business_id,
    config_id: prevMeta?.config_id,
    asset_ids: prevMeta?.asset_ids,
  });
  return { status: 200, body: { access_token: newToken, token_type: 'bearer', expires_in: expiresIn } };
}

function handleAttenuateToken(ctx: RequestContext): OutgoingResponse {
  const clientId = asString(ctx.req.params.client_id);
  const exchangeToken = asString(ctx.req.params.fb_exchange_token);
  if (!clientId) throw missingParameter('client_id');
  if (!exchangeToken) throw missingParameter('fb_exchange_token');
  if (!ctx.store.getApp(clientId)) throw invalidParameter('Invalid client_id');
  const existing = ctx.store.getToken(exchangeToken);
  const now = ctx.clock.nowSeconds();
  if (!existing || !existing.isValid || (existing.expiresAt !== null && existing.expiresAt <= now)) {
    throw invalidParameter('Invalid or expired fb_exchange_token');
  }
  const sessionToken = issueOAuthAccessToken(ctx, 'session-info-token');
  const expiresIn = existing.expiresAt ? Math.max(0, existing.expiresAt - now) : getOAuthSettings(ctx.store).long_lived_ttl_s;
  ctx.store.putToken({
    token: sessionToken,
    appId: existing.appId,
    type: existing.type,
    userId: existing.userId,
    pageId: existing.pageId,
    scopes: [],
    expiresAt: existing.expiresAt ?? now + expiresIn,
    isValid: true,
    issuedAt: now,
  });
  // Session info tokens omit granular_scopes (docs: facebook-login/guides/access-tokens/get-session-info.md).
  saveTokenMeta(ctx, sessionToken, {
    granular_scopes: [],
    data_access_expires_at: existing.expiresAt ?? now + expiresIn,
    is_session_info: true,
  });
  return { status: 200, body: { access_token: sessionToken, token_type: 'bearer', expires_in: expiresIn } };
}

function handleCodeExchange(ctx: RequestContext): OutgoingResponse {
  const clientId = asString(ctx.req.params.client_id);
  const clientSecret = asString(ctx.req.params.client_secret);
  const code = asString(ctx.req.params.code);
  const redirectUri = asString(ctx.req.params.redirect_uri);
  if (!clientId) throw missingParameter('client_id');
  if (!code) throw missingParameter('code');
  const app = ctx.store.getApp(clientId);
  if (!app) throw invalidParameter('Invalid client_id');
  if (redirectUri && !isRedirectUriAllowed(ctx.store, app.id, redirectUri, null, ctx.config.mode === 'server')) {
    throw new GraphError({
      status: 400,
      code: 191,
      type: 'OAuthException',
      message: localizedErrorText('oauth_domain_mismatch', resolveLocale(ctx.req)) ?? 'Can\'t Load URL: The domain of this URL isn\'t included in the app\'s domains.',
    });
  }
  const record = getOAuthCode(ctx.store, code);
  if (!record) {
    // Observed on real API, December 2026: no (#100) prefix.
    throw new GraphError({ status: 400, code: 100, type: 'OAuthException', message: 'Invalid verification code format.' });
  }
  if (!record.is_client_code) {
    if (!clientSecret) throw missingParameter('client_secret');
    if (app.secret !== clientSecret) throw invalidParameter('Invalid client_id or client_secret');
  }
  if (record.app_id !== app.id) throw invalidParameter('Authorization code does not match client_id', 'code');
  if (record.used) throw invalidParameter('This authorization code has been used.', 'code');
  const now = ctx.clock.nowSeconds();
  if (record.expires_at_s <= now) throw invalidParameter('This authorization code has expired.', 'code');
  if (redirectUri && record.redirect_uri && redirectUri !== record.redirect_uri) {
    throw invalidParameter('Error validating verification code. Please make sure your redirect_uri is identical to the one you used in the OAuth dialog request', 'redirect_uri');
  }
  saveOAuthCode(ctx, { ...record, used: true });
  const expiresAt = record.expires_in_s > 0 ? now + record.expires_in_s : null;
  const newToken = issueOAuthAccessToken(ctx, record.token_type === 'system_user' ? 'bisu-token' : 'oauth-token');
  ctx.store.putToken({
    token: newToken,
    appId: app.id,
    type: record.token_type,
    userId: record.user_id,
    scopes: record.scopes,
    expiresAt,
    isValid: true,
    issuedAt: now,
  });
  saveTokenMeta(ctx, newToken, {
    granular_scopes: record.granular_scopes,
    data_access_expires_at: expiresAt ?? 0,
    business_id: record.business_id,
    config_id: record.config_id,
    asset_ids: [...record.page_ids, ...record.ad_account_ids, ...record.ig_account_ids, ...(record.waba_id ? [record.waba_id] : [])],
  });
  const body: Record<string, unknown> = { access_token: newToken, token_type: 'bearer' };
  if (record.expires_in_s > 0) body.expires_in = record.expires_in_s;
  const machineId = asString(ctx.req.params.machine_id);
  if (record.is_client_code && machineId) body.machine_id = machineId;
  return { status: 200, body };
}

function handleOauthAccessToken(ctx: RequestContext): OutgoingResponse {
  if (!asString(ctx.req.params.client_id)) {
    throw new GraphError({ status: 400, code: 101, type: 'OAuthException', message: 'Missing client_id parameter.' });
  }
  const grantType = asString(ctx.req.params.grant_type);
  if (grantType === 'client_credentials') return handleClientCredentials(ctx);
  if (grantType === 'fb_exchange_token') return handleExchangeToken(ctx);
  if (grantType === 'fb_attenuate_token') return handleAttenuateToken(ctx);
  if (grantType === 'authorization_code' || (!grantType && asString(ctx.req.params.code))) return handleCodeExchange(ctx);
  if (grantType) {
    // Observed on real API: unsupported grant_type returns 400 code 100 without (#100) prefix.
    throw new GraphError({
      status: 400,
      code: 100,
      type: 'OAuthException',
      message: `Invalid grant_type: '${grantType}'. Supported types: authorization_code, client_credentials`,
    });
  }
  throw invalidParameter('Unsupported or missing grant_type / code parameter', 'grant_type');
}

function handleClientCode(ctx: RequestContext): OutgoingResponse {
  const clientId = asString(ctx.req.params.client_id);
  const clientSecret = asString(ctx.req.params.client_secret);
  const redirectUri = asString(ctx.req.params.redirect_uri);
  if (!clientId) throw missingParameter('client_id');
  if (!clientSecret) throw missingParameter('client_secret');
  if (!redirectUri) throw missingParameter('redirect_uri');
  const app = ctx.store.getApp(clientId);
  if (!app || app.secret !== clientSecret) throw invalidParameter('Invalid client_id or client_secret');
  if (!isRedirectUriAllowed(ctx.store, app.id, redirectUri, null, ctx.config.mode === 'server')) {
    throw invalidParameter(`redirect_uri is not allowed: ${redirectUri}`, 'redirect_uri');
  }
  if (!ctx.token || !ctx.token.userId) throw missingPermission('valid user access token');
  const settings = getOAuthSettings(ctx.store);
  const now = ctx.clock.nowSeconds();
  const code = issueOAuthCode(ctx, 'sim_ccode');
  saveOAuthCode(ctx, {
    code, app_id: app.id, user_id: ctx.token.userId, redirect_uri: redirectUri,
    scopes: ctx.token.scopes, declined_scopes: [],
    granular_scopes: getTokenMeta(ctx.store, ctx.token.token)?.granular_scopes ?? [],
    page_ids: [], ad_account_ids: [], ig_account_ids: [],
    token_type: 'user', expires_at_s: now + settings.code_ttl_s,
    expires_in_s: settings.long_lived_ttl_s, used: false, issued_at_s: now,
    is_client_code: true, source_token: ctx.token.token,
  });
  return { status: 200, body: { code } };
}

function handleDebugToken(ctx: RequestContext): OutgoingResponse {
  if (!extractAccessToken(ctx.req)) {
    throw missingAccessToken();
  }
  try {
    const auth = resolveAuth(ctx.req, ctx.store, ctx.clock, true);
    ctx.token = auth.token;
    ctx.app = auth.app;
  } catch (err) {
    if (err instanceof GraphError && err.code === 190 && err.message === 'Invalid OAuth access token - Cannot parse access token') {
      // Observed on real API, December 2026: debug_token returns 400 (not 401) for an unparsable access_token.
      throw new GraphError({ status: 400, code: 190, type: 'OAuthException', message: err.message });
    }
    throw err;
  }
  const inputToken = asString(ctx.req.query.get('input_token') ?? ctx.req.params.input_token);
  if (!inputToken) throw missingParameter('input_token', { field: 'debug_token' });
  const base = buildDebugTokenData(inputToken, ctx.store, ctx.clock);
  const meta = getTokenMeta(ctx.store, inputToken);
  const tok = ctx.store.getToken(inputToken);
  const now = ctx.clock.nowSeconds();
  if (tok && !tok.isValid && !base.error) {
    base.error = { code: 190, subcode: 467, message: meta?.invalidated_reason ?? 'Invalid OAuth access token.' };
  } else if (tok && tok.expiresAt !== null && tok.expiresAt <= now && !base.error) {
    base.error = { code: 190, subcode: 463, message: 'Error validating access token: Session has expired.' };
  }
  if (meta) {
    base.data_access_expires_at = meta.data_access_expires_at;
    if (!meta.is_session_info) {
      base.granular_scopes = meta.granular_scopes;
    }
    if (meta.metadata) base.metadata = meta.metadata;
    if (meta.business_id) base.profile_id = base.profile_id ?? meta.business_id;
  } else if (tok && !base.granular_scopes) {
    base.granular_scopes = tok.granularScopes ?? tok.scopes.map((scope) => ({ scope }));
  }
  return { status: 200, body: { data: base } };
}

function resolveTargetUserId(ctx: RequestContext, pathParams: Record<string, string>): string {
  const id = pathParams.userId ?? 'me';
  if (id === 'me') {
    if (!ctx.token?.userId) throw unknownObject('me');
    return ctx.token.userId;
  }
  if (!ctx.store.getObject(id)) throw unknownObject(id);
  return id;
}

function handleGetPermissions(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const userId = resolveTargetUserId(ctx, pathParams);
  const appId = ctx.token?.appId ?? ctx.app?.id ?? '';
  const stored = getUserPermissions(ctx.store, appId, userId);
  const merged: Record<string, 'granted' | 'declined'> = { ...stored };
  if (Object.keys(merged).length === 0 && ctx.token) {
    for (const s of ctx.token.scopes) merged[s] = 'granted';
  }
  const statusFilter = asString(ctx.req.query.get('status'));
  const permFilter = pathParams.permission ?? asString(ctx.req.query.get('permission'));
  const data = Object.entries(merged)
    .filter(([perm, status]) => (!statusFilter || status === statusFilter) && (!permFilter || perm === permFilter))
    .map(([permission, status]) => ({ permission, status }));
  return { status: 200, body: { data } };
}

function handleDeletePermissions(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const userId = resolveTargetUserId(ctx, pathParams);
  const appId = ctx.token?.appId ?? ctx.app?.id ?? '';
  const perm = pathParams.permission ?? asString(ctx.req.params.permission);
  if (perm) {
    setUserPermissions(ctx, appId, userId, [], [perm]);
    syncTokenScopes(ctx, appId, userId, perm);
    ctx.events.emit('oauth.permission.revoked', { appId, userId, permission: perm });
  } else {
    clearUserPermissions(ctx, appId, userId);
    invalidateUserTokens(ctx, appId, userId, 'User de-authorized the application');
    ctx.events.emit('oauth.app.deauthorized', { appId, userId });
  }
  return { status: 200, body: { success: true } };
}

function handleSystemUserAccessTokens(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const bizId = pathParams.businessId ?? '';
  if (!ctx.store.getObject(bizId)) throw unknownObject(bizId);
  if (!extractAppSecretProof(ctx.req)) throw incorrectSignature('(#104) appsecret_proof is required');
  if (!ctx.token || !ctx.app) throw missingPermission('business_management');
  if (ctx.token.type !== 'app' && !ctx.token.scopes.includes('business_management')) {
    throw missingPermission('business_management');
  }
  const sysUserId = asString(ctx.req.params.system_user_id) ?? ctx.store.listConnected(bizId, 'system_users')[0]?.id ?? ctx.token.userId ?? bizId;
  const fetchOnly = String(ctx.req.params.fetch_only) === 'true';
  if (fetchOnly) {
    const existing = ctx.store.listTokens().find((t) => t.type === 'system_user' && t.appId === ctx.app?.id && t.userId === sysUserId && t.isValid);
    if (!existing) throw unknownObject(sysUserId);
    return { status: 200, body: { access_token: existing.token } };
  }
  const requestedScopes = parseList(ctx.req.params.scope);
  const scopes = requestedScopes.length > 0 ? requestedScopes : ctx.token.scopes;
  const assets = parseList(ctx.req.params.asset);
  const expires60 = String(ctx.req.params.set_token_expires_in_60_days) === 'true';
  const now = ctx.clock.nowSeconds();
  const expiresAt = expires60 ? now + 60 * 86400 : null;
  const token = issueOAuthAccessToken(ctx, 'sys-token');
  ctx.store.putToken({ token, appId: ctx.app.id, type: 'system_user', userId: sysUserId, scopes, expiresAt, isValid: true, issuedAt: now });
  saveTokenMeta(ctx, token, {
    granular_scopes: scopes.map((scope) => (assets.length > 0 ? { scope, target_ids: assets } : { scope })),
    data_access_expires_at: expiresAt ?? 0,
    business_id: bizId,
    asset_ids: assets,
  });
  ctx.events.emit('oauth.system_token.created', { businessId: bizId, appId: ctx.app.id, systemUserId: sysUserId, scopes });
  return { status: 200, body: { access_token: token } };
}

function handleBusinessAccessToken(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const bizId = pathParams.businessId ?? '';
  if (!ctx.store.getObject(bizId)) throw unknownObject(bizId);
  const appId = asString(ctx.req.params.app_id);
  const scopes = parseList(ctx.req.params.scope);
  if (!appId) throw missingParameter('app_id');
  if (scopes.length === 0) throw missingParameter('scope');
  if (!ctx.store.getApp(appId)) throw unknownObject(appId);
  const sysUserName = asString(ctx.req.params.system_user_name) ?? 'Integration System User';
  const existing = ctx.store.listConnected(bizId, 'system_users').find((s) => s.fields.name === sysUserName);
  const sysUserId = existing?.id ?? ctx.ids.nextId();
  if (!existing) {
    const nowMs = ctx.clock.nowMs();
    ctx.store.putObject({ id: sysUserId, type: 'SystemUser', fields: { id: sysUserId, name: sysUserName, role: 'ADMIN' }, created: nowMs, updated: nowMs, deleted: false });
    ctx.store.connect(bizId, 'system_users', sysUserId);
  }
  const token = issueOAuthAccessToken(ctx, 'sys-token');
  const now = ctx.clock.nowSeconds();
  ctx.store.putToken({ token, appId, type: 'system_user', userId: sysUserId, scopes, expiresAt: null, isValid: true, issuedAt: now });
  saveTokenMeta(ctx, token, { granular_scopes: scopes.map((scope) => ({ scope })), data_access_expires_at: 0, business_id: bizId });
  return { status: 200, body: { access_token: token } };
}

function handleDataDeletionCallback(ctx: RequestContext): OutgoingResponse {
  const signedRequest = asString(ctx.req.params.signed_request);
  const appId = asString(ctx.req.params.app_id ?? ctx.req.query.get('app_id')) ?? ctx.store.listApps()[0]?.id ?? '';
  if (!signedRequest) throw missingParameter('signed_request');
  const app = ctx.store.getApp(appId);
  if (!app) throw unknownObject(appId);
  const data = parseSignedRequest(signedRequest, app.secret);
  if (!data || typeof data.user_id !== 'string') {
    throw new GraphError({ status: 400, code: 100, type: 'OAuthException', message: '(#100) Invalid signed_request signature or payload' });
  }
  const confirmationCode = issueConfirmationCode(ctx, 'del');
  const baseUrl = resolvePublicBaseUrl(ctx, { req: ctx.req });
  const statusUrl = `${baseUrl}/data_deletion/status/${confirmationCode}`;
  invalidateUserTokens(ctx, app.id, data.user_id, 'User requested data deletion');
  clearUserPermissions(ctx, app.id, data.user_id);
  saveDeletionRecord(ctx, { confirmation_code: confirmationCode, app_id: app.id, user_id: data.user_id, url: statusUrl, status: 'complete', issued_at: ctx.clock.nowMs() });
  ctx.events.emit('oauth.data_deletion.requested', { appId: app.id, userId: data.user_id, confirmationCode });
  return { status: 200, body: { url: statusUrl, confirmation_code: confirmationCode } };
}

function handleDataDeletionStatus(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const code = pathParams.code ?? '';
  const rec = getDeletionRecord(ctx.store, code);
  if (!rec) throw unknownObject(code);
  return { status: 200, body: rec };
}

function seedOAuth(ctx: SimContext): void {
  const app = ctx.store.listApps()[0];
  if (!app) return;
  if (listOAuthConfigs(ctx.store, app.id).length > 0) return;
  saveOAuthConfig(ctx, {
    id: '200000000001',
    app_id: app.id,
    name: 'WhatsApp Embedded Signup Configuration',
    login_variation: 'whatsapp_embedded_signup',
    token_type: 'system_user',
    expiration_days: 60,
    scopes: ['whatsapp_business_management', 'whatsapp_business_messaging'],
    assets: ['whatsapp_business_account'],
    redirect_uris: [],
    created_at: ctx.clock.nowMs(),
  });
}

const oauthModule: SimModule = {
  name: 'oauth',
  routes: [
    { method: 'GET', pattern: '/dialog/oauth', public: true, handler: handleOAuthDialog },
    { method: 'GET', pattern: '/oauth-gate.js', public: true, handler: () => renderGateScript() },
    { method: 'POST', pattern: '/oauth/dialog/submit', public: true, handler: handleDialogSubmit },
    { method: 'POST', pattern: '/oauth/dialog/cancel', public: true, handler: handleDialogCancel },
    { method: 'GET', pattern: '/sdk.js', public: true, handler: handleSdkJs },
    { method: 'GET', pattern: '/en_US/sdk.js', public: true, handler: handleSdkJs },
    { method: 'GET', pattern: '/oauth/access_token', public: true, handler: handleOauthAccessToken },
    { method: 'POST', pattern: '/oauth/access_token', public: true, handler: handleOauthAccessToken },
    { method: 'GET', pattern: '/oauth/client_code', handler: handleClientCode },
    { method: 'GET', pattern: '/debug_token', public: true, handler: handleDebugToken },
    { method: 'GET', pattern: '/me/permissions', coverage: ['User/permissions'], handler: handleGetPermissions },
    { method: 'GET', pattern: '/me/permissions/:permission', coverage: ['User/permissions'], handler: handleGetPermissions },
    { method: 'DELETE', pattern: '/me/permissions', coverage: ['User/permissions'], handler: handleDeletePermissions },
    { method: 'DELETE', pattern: '/me/permissions/:permission', coverage: ['User/permissions'], handler: handleDeletePermissions },
    { method: 'GET', pattern: '/:userId/permissions', match: (ctx, p) => nodeType(ctx, p.userId ?? '') === 'User', coverage: ['User/permissions'], handler: handleGetPermissions },
    { method: 'GET', pattern: '/:userId/permissions/:permission', match: (ctx, p) => nodeType(ctx, p.userId ?? '') === 'User', coverage: ['User/permissions'], handler: handleGetPermissions },
    { method: 'DELETE', pattern: '/:userId/permissions', coverage: ['User/permissions'], handler: handleDeletePermissions },
    { method: 'DELETE', pattern: '/:userId/permissions/:permission', coverage: ['User/permissions'], handler: handleDeletePermissions },
    { method: 'POST', pattern: '/:businessId/system_user_access_tokens', coverage: ['Business/system_user_access_tokens'], handler: handleSystemUserAccessTokens },
    { method: 'POST', pattern: '/:businessId/access_token', coverage: ['Business/access_token'], handler: handleBusinessAccessToken },
    { method: 'POST', pattern: '/data_deletion/callback', public: true, handler: handleDataDeletionCallback },
    { method: 'GET', pattern: '/data_deletion/status/:code', public: true, handler: handleDataDeletionStatus },
  ],
  hooks: { Application: { read: { config_ids: (ctx, obj) => listOAuthConfigs(ctx.store, obj.id).map((c) => c.id) } } },
  control: buildOAuthControlRoutes(),
  init: (ctx) => { ctx.clock.onRewind?.((nowMs) => clampOAuthClockRewind(ctx, nowMs)); },
  seed: seedOAuth,
};

export default oauthModule;
