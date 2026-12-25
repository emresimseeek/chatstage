// Control API routes under /_sim/oauth/* for Login for Business configs, tokens, Embedded Signup and data deletion.
// docs: facebook-login/facebook-login-for-business.md
// docs: development/create-an-app/app-dashboard/data-deletion-callback.md
import type { OutgoingResponse, RequestContext, Route } from '../../core/types.ts';
import { buildEmbeddedFinishEvent } from './dialog.ts';
import {
  buildGranularScopes,
  createSignedRequest,
  deleteOAuthConfig,
  ensurePageToken,
  getOAuthSettings,
  getTokenMeta,
  issueOAuthAccessToken,
  issueOAuthCode,
  listDeletionRecords,
  listOAuthConfigs,
  saveOAuthCode,
  saveOAuthConfig,
  saveOAuthSettings,
  saveTokenMeta,
  type OAuthConfig,
} from './state.ts';

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function parseList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((v) => String(v).trim()).filter(Boolean);
  if (typeof raw === 'string') return raw.split(/[\s,]+/).map((v) => v.trim()).filter(Boolean);
  return [];
}

function handleCreateConfig(ctx: RequestContext): OutgoingResponse {
  const p = ctx.req.params;
  const appId = asString(p.app_id) ?? ctx.store.listApps()[0]?.id ?? '';
  if (!ctx.store.getApp(appId)) {
    return { status: 404, body: { error: { code: 'not_found', message: `App '${appId}' not found` } } };
  }
  const variation = p.login_variation === 'whatsapp_embedded_signup' || p.login_variation === 'instagram'
    ? p.login_variation
    : 'standard';
  const cfg: OAuthConfig = {
    id: asString(p.id) ?? ctx.ids.nextId(),
    app_id: appId,
    name: asString(p.name) ?? 'Login Configuration',
    login_variation: variation,
    token_type: p.token_type === 'system_user' ? 'system_user' : 'user',
    expiration_days: typeof p.expiration_days === 'number' ? p.expiration_days : 60,
    scopes: parseList(p.scopes),
    assets: parseList(p.assets),
    redirect_uris: parseList(p.redirect_uris),
    created_at: ctx.clock.nowMs(),
  };
  return { status: 201, body: saveOAuthConfig(ctx, cfg) };
}

function handleExpireToken(ctx: RequestContext): OutgoingResponse {
  const raw = asString(ctx.req.params.token);
  const tok = raw ? ctx.store.getToken(raw) : null;
  if (!tok) return { status: 404, body: { error: { code: 'not_found', message: 'Token not found' } } };
  const expiredAt = ctx.clock.nowSeconds() - 1;
  ctx.store.putToken({ ...tok, expiresAt: expiredAt });
  return { status: 200, body: { ok: true, expires_at: expiredAt } };
}

function handleInvalidateToken(ctx: RequestContext): OutgoingResponse {
  const raw = asString(ctx.req.params.token);
  const tok = raw ? ctx.store.getToken(raw) : null;
  if (!tok) return { status: 404, body: { error: { code: 'not_found', message: 'Token not found' } } };
  const reason = asString(ctx.req.params.reason) ?? 'Invalidated via control API';
  ctx.store.putToken({ ...tok, isValid: false });
  const prev = getTokenMeta(ctx.store, tok.token);
  saveTokenMeta(ctx, tok.token, {
    granular_scopes: prev?.granular_scopes ?? [],
    data_access_expires_at: prev?.data_access_expires_at ?? 0,
    invalidated_reason: reason,
  });
  return { status: 200, body: { ok: true, is_valid: false } };
}

function handleCreateSystemToken(ctx: RequestContext): OutgoingResponse {
  const p = ctx.req.params;
  const appId = asString(p.app_id) ?? ctx.store.listApps()[0]?.id ?? '';
  if (!ctx.store.getApp(appId)) {
    return { status: 404, body: { error: { code: 'not_found', message: 'App not found' } } };
  }
  const userId = asString(p.system_user_id) ?? asString(p.user_id) ?? ctx.store.listObjects('SystemUser', 1)[0]?.id;
  const scopes = parseList(p.scopes);
  const assets = parseList(p.assets);
  const expiresIn = typeof p.expires_in_s === 'number' ? p.expires_in_s : 0;
  const now = ctx.clock.nowSeconds();
  const token = issueOAuthAccessToken(ctx, 'sys-token');
  ctx.store.putToken({
    token, appId, type: 'system_user', userId, scopes,
    expiresAt: expiresIn > 0 ? now + expiresIn : null, isValid: true, issuedAt: now,
  });
  saveTokenMeta(ctx, token, {
    granular_scopes: scopes.map((scope) => (assets.length > 0 ? { scope, target_ids: assets } : { scope })),
    data_access_expires_at: expiresIn > 0 ? now + expiresIn : 0,
    business_id: asString(p.business_id),
    asset_ids: assets,
  });
  return { status: 201, body: { access_token: token, token_type: 'bearer', expires_at: expiresIn > 0 ? now + expiresIn : null } };
}

function handleEmbeddedComplete(ctx: RequestContext): OutgoingResponse {
  const p = ctx.req.params;
  const appId = asString(p.app_id) ?? ctx.store.listApps()[0]?.id ?? '';
  const userId = asString(p.user_id) ?? ctx.store.listObjects('User', 1)[0]?.id ?? '';
  const businessId = asString(p.business_id) ?? ctx.store.listObjects('Business', 1)[0]?.id ?? '';
  const wabaId = asString(p.waba_id) ?? ctx.store.listObjects('WhatsAppBusinessAccount', 1)[0]?.id ?? '';
  const phoneNumberId = asString(p.phone_number_id) ?? ctx.store.listObjects('WhatsAppBusinessPhoneNumber', 1)[0]?.id ?? '';
  const scopes = parseList(p.scopes).length > 0 ? parseList(p.scopes) : ['whatsapp_business_management', 'whatsapp_business_messaging'];
  const pageIds = parseList(p.page_ids);
  const adAccountIds = parseList(p.ad_account_ids);
  const igAccountIds = parseList(p.ig_account_ids);
  const now = ctx.clock.nowSeconds();
  const code = issueOAuthCode(ctx, 'sim_code');
  const settings = getOAuthSettings(ctx.store);
  const granular = buildGranularScopes({ scopes, pageIds, adAccountIds, wabaId, igAccountIds });
  saveOAuthCode(ctx, {
    code, app_id: appId, user_id: userId, redirect_uri: asString(p.redirect_uri) ?? '',
    scopes, declined_scopes: [], granular_scopes: granular,
    page_ids: pageIds, ad_account_ids: adAccountIds, waba_id: wabaId,
    phone_number_id: phoneNumberId, ig_account_ids: igAccountIds,
    business_id: businessId, config_id: asString(p.config_id),
    token_type: 'system_user', expires_at_s: now + settings.embedded_code_ttl_s,
    expires_in_s: settings.long_lived_ttl_s, used: false, issued_at_s: now,
  });
  for (const pid of pageIds) ensurePageToken(ctx, appId, userId, pid, scopes);
  ctx.events.emit('business.integration.installed', { appId, businessId, configId: asString(p.config_id), wabaId, phoneNumberId });
  const messageEvent = buildEmbeddedFinishEvent({
    finishEvent: asString(p.finish_event) ?? 'FINISH',
    wabaId, phoneNumberId, businessId, pageIds, adAccountIds, igAccountIds,
  });
  return { status: 200, body: { code, message_event: messageEvent } };
}

function handleDeletionTrigger(ctx: RequestContext): OutgoingResponse {
  const appId = asString(ctx.req.params.app_id) ?? ctx.store.listApps()[0]?.id ?? '';
  const userId = asString(ctx.req.params.user_id) ?? ctx.store.listObjects('User', 1)[0]?.id ?? '';
  const app = ctx.store.getApp(appId);
  if (!app) return { status: 404, body: { error: { code: 'not_found', message: 'App not found' } } };
  const now = ctx.clock.nowSeconds();
  const signedRequest = createSignedRequest({ user_id: userId, issued_at: now, expires: now + 3600 }, app.secret);
  return { status: 200, body: { app_id: appId, user_id: userId, signed_request: signedRequest } };
}

export function buildOAuthControlRoutes(): Route[] {
  return [
    { method: 'GET', pattern: '/settings', handler: (ctx) => ({ status: 200, body: getOAuthSettings(ctx.store) }) },
    { method: 'POST', pattern: '/settings', handler: (ctx) => ({ status: 200, body: saveOAuthSettings(ctx, ctx.req.params) }) },
    { method: 'GET', pattern: '/configs', handler: (ctx) => ({ status: 200, body: { data: listOAuthConfigs(ctx.store, asString(ctx.req.query.get('app_id'))), next: null } }) },
    { method: 'POST', pattern: '/configs', handler: handleCreateConfig },
    {
      method: 'DELETE',
      pattern: '/configs/:id',
      handler: (ctx, pp) => deleteOAuthConfig(ctx, pp.id ?? '')
        ? { status: 200, body: { deleted: true } }
        : { status: 404, body: { error: { code: 'not_found', message: 'Config not found' } } },
    },
    {
      method: 'GET',
      pattern: '/tokens',
      handler: (ctx) => ({
        status: 200,
        body: {
          data: ctx.store.listTokens().map((t) => ({
            app_id: t.appId, type: t.type, user_id: t.userId, page_id: t.pageId,
            scopes: t.scopes, expires_at: t.expiresAt, is_valid: t.isValid, issued_at: t.issuedAt,
            token_preview: `${t.token.slice(0, 8)}...`,
            meta: getTokenMeta(ctx.store, t.token),
          })),
          next: null,
        },
      }),
    },
    { method: 'POST', pattern: '/tokens/expire', handler: handleExpireToken },
    { method: 'POST', pattern: '/tokens/invalidate', handler: handleInvalidateToken },
    { method: 'POST', pattern: '/tokens/system-user', handler: handleCreateSystemToken },
    { method: 'POST', pattern: '/embedded-signup/complete', handler: handleEmbeddedComplete },
    { method: 'GET', pattern: '/data-deletion/requests', handler: (ctx) => ({ status: 200, body: { data: listDeletionRecords(ctx.store), next: null } }) },
    { method: 'POST', pattern: '/data-deletion/trigger', handler: handleDeletionTrigger },
  ];
}
