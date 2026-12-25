// OAuth Login Dialog and WhatsApp Embedded Signup HTML page + submission handlers.
// docs: facebook-login/guides/advanced/manual-flow.md
// docs: business-messaging/whatsapp/embedded-signup/implementation.md
// docs: business-messaging/whatsapp/embedded-signup/errors.md
import { uiSecurityHeaders } from '../../core/access.ts';
import { invalidParameter, missingParameter, unknownObject } from '../../core/errors.ts';
import type { OutgoingResponse, RequestContext } from '../../core/types.ts';
import {
  buildGranularScopes,
  ensurePageToken,
  getOAuthConfig,
  getOAuthSettings,
  getUserPermissions,
  isRedirectUriAllowed,
  issueOAuthAccessToken,
  issueOAuthCode,
  saveOAuthCode,
  saveTokenMeta,
  setUserPermissions,
  type OAuthConfig,
} from './state.ts';

const EMBEDDED_CANCEL_STEPS = [
  'ASSET_SELECTION',
  'ASSET_CREATION',
  'PHONE_NUMBER_SETUP',
  'PHONE_NUMBER_VERIFICATION',
  'SAVE',
  'WHATSAPP_BUSINESS_APP_ONBOARDING_PHONE_CREATION',
  'WHATSAPP_BUSINESS_APP_ONBOARDING_QR_CODE',
  'WHATSAPP_BUSINESS_APP_ONBOARDING_PHONE_VERIFICATION',
  'WHATSAPP_BUSINESS_APP_ONBOARDING_ACCOUNT_VERIFICATION',
] as const;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw.split(/[\s,]+/).map((v) => v.trim()).filter(Boolean);
  }
  return [];
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function resolveScopes(rawScope: string | undefined, config: OAuthConfig | null): string[] {
  const fromQuery = rawScope ? parseList(rawScope) : [];
  const base = fromQuery.length > 0 ? fromQuery : (config?.scopes ?? ['public_profile']);
  return [...new Set(base)];
}

function renderCheckboxList(
  name: string,
  items: ReadonlyArray<{ id: string; label: string; checked?: boolean; disabled?: boolean; note?: string }>,
): string {
  if (items.length === 0) return '<p class="muted">None available</p>';
  return items.map((item) => {
    const chk = item.checked ? ' checked' : '';
    const dis = item.disabled ? ' disabled' : '';
    const hidden = item.disabled && item.checked
      ? `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(item.id)}">`
      : '';
    const note = item.note ? ` <span class="muted">${escapeHtml(item.note)}</span>` : '';
    return `<label class="row"><input type="checkbox" name="${escapeHtml(name)}" value="${escapeHtml(item.id)}"${chk}${dis}> <span>${escapeHtml(item.label)}</span>${note}</label>${hidden}`;
  }).join('\n');
}

function renderErrorPage(title: string, message: string, status = 400): OutgoingResponse {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,sans-serif;background:#f5f2eb;color:#1f1d1a;margin:0;padding:32px}
main{max-width:520px;margin:0 auto;background:#fff;border:1px solid #d8d1c5;border-radius:8px;padding:24px}
h1{font-size:20px;margin:0 0 12px}p{line-height:1.5}</style></head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main></body></html>`;
  return { status, body: null, raw: Buffer.from(html, 'utf8'), contentType: 'text/html; charset=utf-8' };
}

function buildDialogOptions(ctx: RequestContext, config: OAuthConfig | null, appId: string) {
  const users = ctx.store.listObjects('User', 50).filter((u) => !u.fields.wa_id);
  const selectedUserId = users[0]?.id ?? '';
  const permState = selectedUserId ? getUserPermissions(ctx.store, appId, selectedUserId) : {};
  const authType = asString(ctx.req.query.get('auth_type'));
  const rawScopes = resolveScopes(asString(ctx.req.query.get('scope')), config);
  const visibleScopes = authType === 'rerequest'
    ? rawScopes
    : rawScopes.filter((s) => s === 'public_profile' || permState[s] !== 'declined');
  return {
    users,
    pages: ctx.store.listObjects('Page', 50),
    adAccounts: ctx.store.listObjects('AdAccount', 50),
    businesses: ctx.store.listObjects('Business', 50),
    wabas: ctx.store.listObjects('WhatsAppBusinessAccount', 50),
    phones: ctx.store.listObjects('WhatsAppBusinessPhoneNumber', 50),
    igAccounts: ctx.store.listObjects('IGUser', 50),
    scopes: visibleScopes,
    declinedBefore: rawScopes.filter((s) => permState[s] === 'declined' && authType !== 'rerequest'),
  };
}

export function handleOAuthDialog(ctx: RequestContext): OutgoingResponse {
  const appId = asString(ctx.req.query.get('client_id'));
  const redirectUri = asString(ctx.req.query.get('redirect_uri'));
  if (!appId) return renderErrorPage('Invalid OAuth Request', 'Missing required parameter: client_id');
  const app = ctx.store.getApp(appId);
  if (!app) return renderErrorPage('Invalid App ID', `Unknown app: ${appId}`);
  const configId = asString(ctx.req.query.get('config_id'));
  const config = configId ? getOAuthConfig(ctx.store, configId) : null;
  if (!redirectUri) return renderErrorPage('Invalid OAuth Request', 'Missing required parameter: redirect_uri');
  if (!isRedirectUriAllowed(ctx.store, appId, redirectUri, config, ctx.config.mode === 'server')) {
    return renderErrorPage('URL Blocked', `Can't Load URL: The domain of redirect_uri (${redirectUri}) isn't included in the app's domains.`);
  }
  const state = asString(ctx.req.query.get('state')) ?? '';
  const responseType = asString(ctx.req.query.get('response_type')) ?? 'code';
  const display = asString(ctx.req.query.get('display')) ?? 'page';
  const isEmbedded = config?.login_variation === 'whatsapp_embedded_signup' || ctx.req.query.has('extras');
  const data = buildDialogOptions(ctx, config, appId);

  const html = buildDialogHtml({
    appName: app.name,
    appId,
    redirectUri,
    state,
    responseType,
    display,
    configId: config?.id ?? '',
    tokenType: config?.token_type ?? 'user',
    isEmbedded,
    data,
  });
  return {
    status: 200,
    body: null,
    raw: Buffer.from(html, 'utf8'),
    contentType: 'text/html; charset=utf-8',
    headers: { 'Cache-Control': 'no-store', ...uiSecurityHeaders() },
  };
}

function buildDialogHtml(input: {
  appName: string;
  appId: string;
  redirectUri: string;
  state: string;
  responseType: string;
  display: string;
  configId: string;
  tokenType: 'user' | 'system_user';
  isEmbedded: boolean;
  data: ReturnType<typeof buildDialogOptions>;
}): string {
  const { data } = input;
  const userOptions = data.users.map((u) =>
    `<option value="${escapeHtml(u.id)}">${escapeHtml(String(u.fields.name ?? u.id))} (${escapeHtml(u.id)})</option>`).join('');
  const bizOptions = data.businesses.map((b) =>
    `<option value="${escapeHtml(b.id)}">${escapeHtml(String(b.fields.name ?? b.id))} (${escapeHtml(b.id)})</option>`).join('');
  const wabaOptions = data.wabas.map((w) =>
    `<option value="${escapeHtml(w.id)}">${escapeHtml(String(w.fields.name ?? w.id))} (${escapeHtml(w.id)})</option>`).join('');
  const phoneOptions = data.phones.map((p) =>
    `<option value="${escapeHtml(p.id)}">${escapeHtml(String(p.fields.display_phone_number ?? p.id))} (${escapeHtml(p.id)})</option>`).join('');
  const cancelSteps = EMBEDDED_CANCEL_STEPS.map((s) => `<option value="${s}">${s}</option>`).join('');
  const permHtml = renderCheckboxList(
    'granted_scopes',
    data.scopes.map((s) => ({
      id: s,
      label: s,
      checked: true,
      disabled: s === 'public_profile',
      note: s === 'public_profile' ? '(required)' : undefined,
    })),
  );
  const pageHtml = renderCheckboxList('page_ids', data.pages.map((p) => ({ id: p.id, label: `${String(p.fields.name ?? p.id)} (${p.id})`, checked: true })));
  const adHtml = renderCheckboxList('ad_account_ids', data.adAccounts.map((a) => ({ id: a.id, label: `${String(a.fields.name ?? a.id)} (${a.id})`, checked: true })));
  const igHtml = renderCheckboxList('ig_account_ids', data.igAccounts.map((i) => ({ id: i.id, label: `${String(i.fields.username ?? i.id)} (${i.id})`, checked: true })));
  const embeddedSection = input.isEmbedded ? `<fieldset><legend>WhatsApp Embedded Signup</legend>
<label class="field">Business Portfolio<select name="business_id">${bizOptions}</select></label>
<label class="field">Messaging Account (WABA)<select name="waba_id">${wabaOptions}</select></label>
<label class="field">Phone Number<select name="phone_number_id">${phoneOptions}</select></label>
<label class="field">Finish Event<select name="finish_event">
<option value="FINISH">FINISH (Cloud API)</option>
<option value="FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING">FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING</option>
</select></label></fieldset>` : '';
  const declinedNote = data.declinedBefore.length > 0
    ? `<p class="muted">Previously declined (use auth_type=rerequest to ask again): ${escapeHtml(data.declinedBefore.join(', '))}</p>`
    : '';
  const stepPicker = input.isEmbedded
    ? `<label class="field">Abandon step<select name="current_step">${cancelSteps}</select></label>`
    : '';

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${input.isEmbedded ? 'Embedded Signup' : 'OAuth Login'} - ${escapeHtml(input.appName)}</title>
<style>body{font-family:system-ui,sans-serif;background:#f5f2eb;color:#1f1d1a;margin:0;padding:24px}
main{max-width:520px;margin:0 auto;background:#fff;border:1px solid #d8d1c5;border-radius:8px;padding:24px}
h1{font-size:20px;margin:0 0 6px}.muted{color:#6a6258;font-size:13px;margin:0 0 12px}
fieldset{border:1px solid #e4ddd2;border-radius:6px;padding:12px;margin:14px 0}
legend{font-weight:600;font-size:13px;padding:0 6px}
.row{display:flex;gap:8px;align-items:center;padding:4px 0;font-size:14px}
.field{display:flex;flex-direction:column;gap:4px;font-size:13px;margin:8px 0}
select{padding:8px;border:1px solid #c9c0b2;border-radius:6px;background:#fff}
.actions{display:flex;gap:10px;margin-top:18px;flex-wrap:wrap}
button{padding:10px 18px;border-radius:6px;border:1px solid transparent;cursor:pointer;font-weight:600}
.primary{background:#1877f2;color:#fff}.secondary{background:#f0ebe1;color:#1f1d1a;border-color:#c9c0b2}</style></head>
<body><main><h1>${input.isEmbedded ? 'WhatsApp Embedded Signup' : 'Continue to ' + escapeHtml(input.appName)}</h1>
<p class="muted">App ID: ${escapeHtml(input.appId)} | Token type: ${escapeHtml(input.tokenType)}${input.configId ? ` | Config: ${escapeHtml(input.configId)}` : ''}</p>
${declinedNote}
<form method="post" action="/oauth/dialog/submit">
<input type="hidden" name="client_id" value="${escapeHtml(input.appId)}">
<input type="hidden" name="redirect_uri" value="${escapeHtml(input.redirectUri)}">
<input type="hidden" name="state" value="${escapeHtml(input.state)}">
<input type="hidden" name="response_type" value="${escapeHtml(input.responseType)}">
<input type="hidden" name="display" value="${escapeHtml(input.display)}">
<input type="hidden" name="config_id" value="${escapeHtml(input.configId)}">
<input type="hidden" name="requested_scopes" value="${escapeHtml(data.scopes.join(','))}">
<input type="hidden" name="embedded" value="${input.isEmbedded ? '1' : '0'}">
<fieldset><legend>Account</legend><label class="field">User<select name="user_id">${userOptions}</select></label></fieldset>
${embeddedSection}
<fieldset><legend>Permissions</legend>${permHtml}</fieldset>
<fieldset><legend>Pages</legend>${pageHtml}</fieldset>
<fieldset><legend>Ad Accounts</legend>${adHtml}</fieldset>
<fieldset><legend>Instagram Accounts</legend>${igHtml}</fieldset>
<div class="actions"><button class="primary" type="submit">${input.isEmbedded ? 'Finish' : 'Allow'}</button>
<button class="secondary" type="submit" formaction="/oauth/dialog/cancel">Cancel</button></div>
${stepPicker}</form></main></body></html>`;
}

function respondRedirectOrPostMessage(
  ctx: RequestContext,
  redirectUrl: string,
  jsonPayload: Record<string, unknown>,
  isPopup: boolean,
  embeddedEvent?: Record<string, unknown>,
): OutgoingResponse {
  const wantsJson = (ctx.req.headers.accept ?? '').includes('application/json') || ctx.req.params.format === 'json';
  if (wantsJson) {
    return { status: 200, body: { redirect_uri: redirectUrl, ...jsonPayload, ...(embeddedEvent ? { message_event: embeddedEvent } : {}) } };
  }
  if (isPopup) {
    let targetOrigin = '*';
    if (ctx.config.mode === 'server') {
      try { targetOrigin = new URL(redirectUrl).origin; } catch { targetOrigin = ctx.config.publicUrl; }
    }
    const oauthMsg = JSON.stringify({ type: 'CHATSTAGE_OAUTH_RESULT', ...jsonPayload });
    const embScript = embeddedEvent
      ? `window.opener.postMessage(${JSON.stringify(JSON.stringify(embeddedEvent))}, ${JSON.stringify(targetOrigin)});`
      : '';
    const html = `<!doctype html><html><body><script>
if (window.opener) { ${embScript} window.opener.postMessage(${oauthMsg}, ${JSON.stringify(targetOrigin)}); window.close(); }
else { window.location.replace(${JSON.stringify(redirectUrl)}); }
</script><p>Completing sign-in...</p></body></html>`;
    return { status: 200, body: null, raw: Buffer.from(html, 'utf8'), contentType: 'text/html; charset=utf-8' };
  }
  return { status: 302, headers: { Location: redirectUrl }, body: null, raw: Buffer.alloc(0), contentType: 'text/plain' };
}

export function buildEmbeddedFinishEvent(input: {
  finishEvent: string;
  wabaId?: string;
  phoneNumberId?: string;
  businessId?: string;
  pageIds: string[];
  adAccountIds: string[];
  igAccountIds: string[];
}): Record<string, unknown> {
  const data: Record<string, unknown> = {
    phone_number_id: input.phoneNumberId ?? '',
    waba_id: input.wabaId ?? '',
    business_id: input.businessId ?? '',
    dataset_ids: [],
  };
  if (input.adAccountIds.length > 0) data.ad_account_ids = input.adAccountIds;
  if (input.pageIds.length > 0) data.page_ids = input.pageIds;
  if (input.igAccountIds.length > 0) data.instagram_account_ids = input.igAccountIds;
  return { data, type: 'WA_EMBEDDED_SIGNUP', event: input.finishEvent };
}

function buildDialogRedirect(ctx: RequestContext, input: {
  redirectUri: string;
  responseType: string;
  state: string;
  appId: string;
  userId: string;
  granted: string[];
  granular: ReturnType<typeof buildGranularScopes>;
  code: string;
  shortLivedTtlS: number;
  nowSec: number;
  businessId?: string;
  configId?: string;
}): { redirectUrl: string; authResponse: Record<string, unknown>; issuedToken?: string; wantsCode: boolean } {
  const target = new URL(input.redirectUri);
  const types = input.responseType.split(/[\s,]+/).filter(Boolean);
  const wantsToken = types.includes('token');
  const wantsCode = types.includes('code') || !wantsToken;
  const authResponse: Record<string, unknown> = { userID: input.userId };
  let issuedToken: string | undefined;
  if (wantsToken) {
    issuedToken = issueOAuthAccessToken(ctx, 'oauth-token');
    ctx.store.putToken({
      token: issuedToken, appId: input.appId, type: 'user', userId: input.userId, scopes: input.granted,
      expiresAt: input.nowSec + input.shortLivedTtlS, isValid: true, issuedAt: input.nowSec,
    });
    saveTokenMeta(ctx, issuedToken, {
      granular_scopes: input.granular,
      data_access_expires_at: input.nowSec + 90 * 86400,
      business_id: input.businessId,
      config_id: input.configId,
    });
    authResponse.accessToken = issuedToken;
    authResponse.expiresIn = input.shortLivedTtlS;
    authResponse.grantedScopes = input.granted.join(',');
    const frag = new URLSearchParams({ access_token: issuedToken, expires_in: String(input.shortLivedTtlS) });
    if (wantsCode) frag.set('code', input.code);
    if (types.includes('granted_scopes')) frag.set('granted_scopes', input.granted.join(','));
    if (input.state) frag.set('state', input.state);
    target.hash = frag.toString();
  } else {
    target.searchParams.set('code', input.code);
    if (types.includes('granted_scopes')) target.searchParams.set('granted_scopes', input.granted.join(','));
    if (input.state) target.searchParams.set('state', input.state);
  }
  if (wantsCode) authResponse.code = input.code;
  return { redirectUrl: target.toString(), authResponse, issuedToken, wantsCode };
}

export function handleDialogSubmit(ctx: RequestContext): OutgoingResponse {
  const p = ctx.req.params;
  const appId = asString(p.client_id);
  const redirectUri = asString(p.redirect_uri);
  const userId = asString(p.user_id);
  if (!appId) throw missingParameter('client_id');
  if (!redirectUri) throw missingParameter('redirect_uri');
  if (!userId) throw missingParameter('user_id');
  if (!ctx.store.getApp(appId)) throw unknownObject(appId);
  if (!ctx.store.getObject(userId)) throw unknownObject(userId);
  const configId = asString(p.config_id);
  const config = configId ? getOAuthConfig(ctx.store, configId) : null;
  if (!isRedirectUriAllowed(ctx.store, appId, redirectUri, config, ctx.config.mode === 'server')) {
    throw invalidParameter(`redirect_uri is not allowed: ${redirectUri}`, 'redirect_uri');
  }
  const requested = parseList(p.requested_scopes);
  const grantedRaw = parseList(p.granted_scopes);
  const granted = [...new Set(grantedRaw.length > 0 ? grantedRaw : ['public_profile'])];
  if (requested.includes('public_profile') && !granted.includes('public_profile')) granted.unshift('public_profile');
  const declined = requested.filter((s) => !granted.includes(s));
  const isEmbedded = p.embedded === '1' || config?.login_variation === 'whatsapp_embedded_signup';
  // Login for Business requires all requested permissions to be granted (docs: facebook-login-for-business.md).
  if (config && declined.length > 0) {
    return handleDialogCancel(ctx);
  }
  const pageIds = parseList(p.page_ids);
  const adAccountIds = parseList(p.ad_account_ids);
  const igAccountIds = parseList(p.ig_account_ids);
  const wabaId = asString(p.waba_id);
  const phoneNumberId = asString(p.phone_number_id);
  const businessId = asString(p.business_id);
  const state = asString(p.state) ?? '';
  const responseType = asString(p.response_type) ?? 'code';
  const settings = getOAuthSettings(ctx.store);
  const nowSec = ctx.clock.nowSeconds();
  const granular = buildGranularScopes({ scopes: granted, pageIds, adAccountIds, wabaId, igAccountIds });
  setUserPermissions(ctx, appId, userId, granted, declined);
  for (const pid of pageIds) {
    ensurePageToken(ctx, appId, userId, pid, granted);
  }

  const code = issueOAuthCode(ctx, 'sim_code');
  const codeTtl = isEmbedded ? settings.embedded_code_ttl_s : settings.code_ttl_s;
  const expiresIn = config?.token_type === 'system_user'
    ? (config.expiration_days > 0 ? config.expiration_days * 86400 : 0)
    : settings.short_lived_ttl_s;
  saveOAuthCode(ctx, {
    code, app_id: appId, user_id: userId, redirect_uri: redirectUri,
    scopes: granted, declined_scopes: declined, granular_scopes: granular,
    page_ids: pageIds, ad_account_ids: adAccountIds, waba_id: wabaId,
    phone_number_id: phoneNumberId, ig_account_ids: igAccountIds,
    business_id: businessId, config_id: config?.id,
    token_type: config?.token_type ?? 'user',
    expires_at_s: nowSec + codeTtl, expires_in_s: expiresIn,
    used: false, issued_at_s: nowSec,
  });

  const { redirectUrl, authResponse, issuedToken, wantsCode } = buildDialogRedirect(ctx, {
    redirectUri, responseType, state, appId, userId, granted, granular, code,
    shortLivedTtlS: settings.short_lived_ttl_s, nowSec, businessId, configId: config?.id,
  });

  ctx.events.emit('oauth.dialog.completed', {
    appId, userId, scopes: granted, declined, pageIds, wabaId, phoneNumberId, businessId, configId: config?.id,
  });
  if (isEmbedded && businessId) {
    ctx.events.emit('business.integration.installed', {
      appId, businessId, configId: config?.id, wabaId, phoneNumberId,
    });
  }
  const finishEvent = isEmbedded ? buildEmbeddedFinishEvent({
    finishEvent: asString(p.finish_event) ?? 'FINISH',
    wabaId, phoneNumberId, businessId, pageIds, adAccountIds, igAccountIds,
  }) : undefined;
  return respondRedirectOrPostMessage(
    ctx, redirectUrl,
    { status: 'connected', authResponse, ...(issuedToken ? { access_token: issuedToken } : {}), code: wantsCode ? code : undefined, granted_scopes: granted, declined_scopes: declined },
    p.display === 'popup', finishEvent,
  );
}

export function handleDialogCancel(ctx: RequestContext): OutgoingResponse {
  const p = ctx.req.params;
  const appId = asString(p.client_id);
  const configId = asString(p.config_id);
  const config = configId ? getOAuthConfig(ctx.store, configId) : null;
  const redirectUri = asString(p.redirect_uri) ?? 'https://www.facebook.com/connect/login_success.html';
  if (appId) {
    if (!ctx.store.getApp(appId)) throw unknownObject(appId);
    if (!isRedirectUriAllowed(ctx.store, appId, redirectUri, config, ctx.config.mode === 'server')) {
      throw invalidParameter(`redirect_uri is not allowed: ${redirectUri}`, 'redirect_uri');
    }
  } else if (ctx.config.mode === 'server') {
    throw missingParameter('client_id');
  }
  const state = asString(p.state) ?? '';
  const target = new URL(redirectUri);
  target.searchParams.set('error_reason', 'user_denied');
  target.searchParams.set('error', 'access_denied');
  target.searchParams.set('error_description', 'Permissions error.');
  if (state) target.searchParams.set('state', state);
  const isEmbedded = p.embedded === '1';
  const cancelEvent = isEmbedded
    ? { data: { current_step: asString(p.current_step) ?? 'ASSET_SELECTION' }, type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL' }
    : undefined;
  return respondRedirectOrPostMessage(
    ctx, target.toString(),
    { status: 'not_authorized', authResponse: null, error: 'access_denied', error_reason: 'user_denied' },
    p.display === 'popup', cancelEvent,
  );
}
