// Management control routes for Business Manager UI under /_sim/business/*.
// Covers operations without a public Graph API endpoint (creating apps, rotating secrets,
// sending sample webhook events, minting tokens, portfolio/asset CRUD, IG-Page linking).
// Login and same-origin enforcement are handled by src/control/index.ts.
// docs: development/build-and-test/app-modes.md
// docs: development/create-an-app/app-dashboard/webhooks.md
// docs: ads-commerce/marketing-api/reference/business.md
import { randomBytes } from 'node:crypto';
import type { AppRecord, GraphObject, OutgoingResponse, RequestContext, Route, TokenType } from '../../core/types.ts';
import { getAppMode, getAppPermissions, getAppRoles, getRestriction, setAppRole, upsertAppPermission } from './state.ts';

const ASSET_TYPE_MAP: Record<string, { type: string; ownedEdge: string; altEdge?: string }> = {
  pages: { type: 'Page', ownedEdge: 'owned_pages', altEdge: 'client_pages' },
  instagram: { type: 'IGUser', ownedEdge: 'owned_instagram_accounts', altEdge: 'instagram_accounts' },
  wabas: { type: 'WhatsAppBusinessAccount', ownedEdge: 'owned_whatsapp_business_accounts', altEdge: 'client_whatsapp_business_accounts' },
  ad_accounts: { type: 'AdAccount', ownedEdge: 'owned_ad_accounts', altEdge: 'client_ad_accounts' },
  pixels: { type: 'AdsPixel', ownedEdge: 'owned_pixels' },
  catalogs: { type: 'ProductCatalog', ownedEdge: 'owned_product_catalogs' },
};

const DEFAULT_SAMPLE_PAYLOADS: Record<string, Record<string, unknown>> = {
  messages: {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: '15550100070', phone_number_id: '100000000070' },
    contacts: [{ profile: { name: 'Sample User' }, wa_id: '15550100099' }],
    messages: [{ from: '15550100099', id: 'wamid.sample_test', timestamp: '1700000000', text: { body: 'Sample test message' }, type: 'text' }],
  },
  message_template_status_update: {
    event: 'APPROVED',
    message_template_id: '100000000000',
    message_template_name: 'sample_template',
    message_template_language: 'en_US',
    reason: 'NONE',
  },
  account_update: { event: 'VERIFIED_ACCOUNT', phone_number: '15550100070' },
  phone_number_quality_update: { display_phone_number: '15550100070', event: 'FLAGGED', current_limit: 'TIER_1K' },
  feed: { item: 'status', verb: 'add', message: 'Sample test feed post', created_time: 1700000000 },
  leadgen: { form_id: '100000000301', leadgen_id: 'sample_lead_1', page_id: '100000000040', created_time: 1700000000 },
  comments: { id: 'sample_comment_1', text: 'Sample test comment', from: { id: '15550100099', username: 'sample_user' } },
  mentions: { comment_id: 'sample_comment_1', media_id: 'sample_media_1' },
};

function asStr(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asStrList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((v) => String(v).trim()).filter(Boolean);
  if (typeof raw === 'string') return raw.split(/[\n,]+/).map((v) => v.trim()).filter(Boolean);
  return [];
}

function err(status: number, code: string, message: string): OutgoingResponse {
  return { status, body: { error: { code, message } } };
}

function makeAppRecord(app: AppRecord, ctx: RequestContext): Record<string, unknown> {
  const obj = ctx.store.getObject(app.id);
  const f = obj?.fields ?? {};
  const subs = ctx.store.getSubscriptions(app.id).map((s) => ({
    object: s.object,
    callback_url: s.callbackUrl,
    verify_token: s.verifyToken,
    fields: s.fields.map((name) => ({ name, version: ctx.spec.latestVersion })),
    active: s.active,
    updated_at: s.updatedAt,
  }));
  return {
    id: app.id,
    name: app.name,
    secret: app.secret,
    created: app.created,
    app_mode: getAppMode(ctx.store, app.id),
    category: f.category ?? 'Business',
    icon_url: f.icon_url ?? '',
    link: f.link ?? '',
    privacy_policy_url: f.privacy_policy_url ?? '',
    app_domains: Array.isArray(f.app_domains) ? f.app_domains : [],
    valid_oauth_redirect_uris: Array.isArray(f.valid_oauth_redirect_uris) ? f.valid_oauth_redirect_uris : [],
    owner_business: typeof f.owner_business === 'string' ? f.owner_business : null,
    roles: getAppRoles(ctx.store, app.id),
    permissions: getAppPermissions(ctx.store, app.id),
    subscriptions: subs,
  };
}

function handleListApps(ctx: RequestContext): OutgoingResponse {
  return {
    status: 200,
    body: {
      data: ctx.store.listApps().filter((app) => ctx.store.getObject(app.id) !== null).map((app) => makeAppRecord(app, ctx)),
      next: null,
    },
  };
}

function handleCreateApp(ctx: RequestContext): OutgoingResponse {
  const p = ctx.req.params;
  const name = asStr(p.name);
  if (!name) return err(400, 'missing_name', 'Application name is required');
  const id = asStr(p.id) ?? ctx.ids.nextId();
  if (ctx.store.getApp(id)) return err(409, 'already_exists', `Application '${id}' already exists`);
  const now = ctx.clock.nowMs();
  const secret = `sim-secret-${randomBytes(12).toString('hex')}`;
  const mode = p.app_mode === 'development' ? 'development' : 'live';
  const ownerBiz = asStr(p.owner_business);
  ctx.store.putApp({ id, name, secret, created: now });
  ctx.store.putObject({
    id,
    type: 'Application',
    fields: {
      id,
      name,
      category: asStr(p.category) ?? 'Business',
      icon_url: asStr(p.icon_url) ?? '',
      link: asStr(p.link) ?? 'https://example.invalid/app',
      privacy_policy_url: asStr(p.privacy_policy_url) ?? '',
      app_mode: mode,
      app_domains: asStrList(p.app_domains),
      valid_oauth_redirect_uris: asStrList(p.valid_oauth_redirect_uris),
      ...(ownerBiz ? { owner_business: ownerBiz } : {}),
    },
    created: now,
    updated: now,
    deleted: false,
  });
  if (ownerBiz && ctx.store.getObject(ownerBiz)?.type === 'Business') {
    ctx.store.connect(ownerBiz, 'owned_apps', id);
  }
  const user = ctx.store.listObjects('User', 1)[0];
  if (user) setAppRole(ctx, id, user.id, 'administrators', 'add');
  upsertAppPermission(ctx, id, { permission: 'public_profile', status: 'live', access_level: 'standard' });
  ctx.events.emit('business.app.created', { id, name });
  return { status: 201, body: makeAppRecord({ id, name, secret, created: now }, ctx) };
}

function handleDeleteApp(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const id = pp.id ?? '';
  const app = ctx.store.getApp(id);
  if (!app) return err(404, 'not_found', `Application '${id}' not found`);
  for (const biz of ctx.store.listObjects('Business', 200)) {
    ctx.store.disconnect(biz.id, 'owned_apps', id);
    ctx.store.disconnect(biz.id, 'client_apps', id);
  }
  for (const sub of ctx.store.getSubscriptions(id)) {
    ctx.store.deleteSubscription(id, sub.object);
  }
  for (const tok of ctx.store.listTokens()) {
    if (tok.appId === id) ctx.store.putToken({ ...tok, isValid: false });
  }
  ctx.store.deleteObject(id, ctx.clock.nowMs());
  ctx.events.emit('business.app.deleted', { id });
  return { status: 200, body: { ok: true, id } };
}

function handleRenewAppSecret(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const id = pp.id ?? '';
  const app = ctx.store.getApp(id);
  if (!app) return err(404, 'not_found', `Application '${id}' not found`);
  const nextSecret = `sim-secret-${randomBytes(12).toString('hex')}`;
  ctx.store.putApp({ ...app, secret: nextSecret });
  ctx.events.emit('business.app.secret_renewed', { id });
  return { status: 200, body: { id, secret: nextSecret } };
}

function handleGetAppSubscriptions(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const id = pp.id ?? '';
  if (!ctx.store.getApp(id)) return err(404, 'not_found', `Application '${id}' not found`);
  const data = ctx.store.getSubscriptions(id).map((s) => ({
    object: s.object,
    callback_url: s.callbackUrl,
    verify_token: s.verifyToken,
    fields: s.fields.map((name) => ({ name, version: ctx.spec.latestVersion })),
    active: s.active,
    updated_at: s.updatedAt,
  }));
  return { status: 200, body: { data, next: null } };
}

async function handleTestWebhook(ctx: RequestContext, pp: Record<string, string>): Promise<OutgoingResponse> {
  const appId = pp.id ?? '';
  if (!ctx.store.getApp(appId)) return err(404, 'not_found', `Application '${appId}' not found`);
  const object = asStr(ctx.req.params.object) ?? 'whatsapp_business_account';
  const field = asStr(ctx.req.params.field);
  if (!field) return err(400, 'missing_field', 'Webhook field is required');
  const objectId = asStr(ctx.req.params.object_id) ?? appId;
  const sampleValue = DEFAULT_SAMPLE_PAYLOADS[field] ?? { sample: true, field, object };
  const payload =
    object === 'page' || object === 'instagram'
      ? {
          object,
          entry: [{ id: objectId, time: ctx.clock.nowSeconds(), ...(field === 'messages' ? { messaging: [{ sender: { id: '15550100099' }, recipient: { id: objectId }, timestamp: ctx.clock.nowMs(), message: { mid: `m_sample_${ctx.ids.nextId()}`, text: 'Sample webhook test' } }] } : { changes: [{ field, value: sampleValue }] }) }],
        }
      : {
          object,
          entry: [{ id: objectId, time: ctx.clock.nowSeconds(), changes: [{ field, value: sampleValue }] }],
        };
  const deliveries = await ctx.webhooks.dispatch({ object, objectId, field, appId, payload });
  return { status: 200, body: { ok: true, deliveries } };
}

function handleMintToken(ctx: RequestContext): OutgoingResponse {
  const p = ctx.req.params;
  const appId = asStr(p.app_id) ?? ctx.store.listApps()[0]?.id ?? '';
  const app = ctx.store.getApp(appId);
  if (!app) return err(404, 'not_found', 'Application not found');
  const rawType = asStr(p.type) ?? 'user';
  const tokenType: TokenType =
    rawType === 'page' || rawType === 'system_user' || rawType === 'instagram_user' || rawType === 'app'
      ? rawType
      : 'user';
  if (tokenType === 'app') {
    return { status: 200, body: { token: `${app.id}|${app.secret}`, type: 'app', app_id: app.id, scopes: [], expires_at: null } };
  }
  const scopes = asStrList(p.scopes);
  const ttlSec = typeof p.expires_in_s === 'number' && Number.isFinite(p.expires_in_s) ? Math.max(0, Math.floor(p.expires_in_s)) : 0;
  const nowSec = ctx.clock.nowSeconds();
  const expiresAt = ttlSec > 0 ? nowSec + ttlSec : null;
  const token = `sim-${tokenType}-${randomBytes(10).toString('hex')}`;
  const userId = asStr(p.user_id);
  const pageId = asStr(p.page_id);
  if (tokenType === 'page' && !pageId) return err(400, 'missing_page_id', 'page_id is required for a page token');
  ctx.store.putToken({
    token,
    appId: app.id,
    type: tokenType,
    ...(userId ? { userId } : {}),
    ...(pageId ? { pageId } : {}),
    scopes,
    granularScopes: scopes.map((scope) => ({ scope })),
    expiresAt,
    isValid: true,
    issuedAt: nowSec,
  });
  ctx.events.emit('business.token.minted', { appId: app.id, type: tokenType });
  return { status: 201, body: { token, type: tokenType, app_id: app.id, user_id: userId ?? null, page_id: pageId ?? null, scopes, expires_at: expiresAt } };
}

function handleCreatePortfolio(ctx: RequestContext): OutgoingResponse {
  const name = asStr(ctx.req.params.name);
  if (!name) return err(400, 'missing_name', 'Portfolio name is required');
  const id = asStr(ctx.req.params.id) ?? ctx.ids.nextId();
  if (ctx.store.getObject(id)) return err(409, 'already_exists', `Portfolio '${id}' already exists`);
  const now = ctx.clock.nowMs();
  const obj: GraphObject = {
    id,
    type: 'Business',
    fields: {
      id,
      name,
      verification_status: asStr(ctx.req.params.verification_status) ?? 'not_verified',
      vertical: asStr(ctx.req.params.vertical) ?? 'OTHER',
    },
    created: now,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(obj);
  const user = ctx.store.listObjects('User', 1)[0];
  if (user) ctx.store.connect(user.id, 'businesses', id);
  ctx.events.emit('business.portfolio.created', { id, name });
  return { status: 201, body: obj };
}

function handleUpdatePortfolio(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const id = pp.id ?? '';
  const biz = ctx.store.getObject(id);
  if (!biz || biz.type !== 'Business') return err(404, 'not_found', 'Business portfolio not found');
  const nextFields = { ...biz.fields };
  for (const key of ['name', 'vertical', 'primary_page', 'timezone_id', 'link']) {
    if (typeof ctx.req.params[key] === 'string') nextFields[key] = ctx.req.params[key];
  }
  const updated: GraphObject = { ...biz, fields: { ...nextFields, id }, updated: ctx.clock.nowMs() };
  ctx.store.putObject(updated);
  ctx.events.emit('business.portfolio.updated', { id });
  return { status: 200, body: { ...updated, restriction: getRestriction(ctx.store, id) } };
}

function handleDeletePortfolio(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const id = pp.id ?? '';
  const biz = ctx.store.getObject(id);
  if (!biz || biz.type !== 'Business') return err(404, 'not_found', 'Business portfolio not found');
  ctx.store.deleteObject(id, ctx.clock.nowMs());
  ctx.events.emit('business.portfolio.deleted', { id });
  return { status: 200, body: { ok: true, id } };
}

function handleAddPartner(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const bizId = pp.id ?? '';
  const biz = ctx.store.getObject(bizId);
  if (!biz || biz.type !== 'Business') return err(404, 'not_found', 'Business portfolio not found');
  const partnerId = asStr(ctx.req.params.partner_id);
  if (!partnerId) return err(400, 'missing_partner_id', 'partner_id is required');
  const partner = ctx.store.getObject(partnerId);
  if (!partner || partner.type !== 'Business') return err(404, 'not_found', 'Partner business not found');
  if (partnerId === bizId) return err(400, 'invalid_partner', 'A business cannot be its own partner');
  const isClient = ctx.req.params.direction === 'client';
  ctx.store.connect(bizId, isClient ? 'clients' : 'agencies', partnerId);
  ctx.store.connect(partnerId, isClient ? 'agencies' : 'clients', bizId);
  ctx.events.emit('business.partner.added', { businessId: bizId, partnerId, direction: isClient ? 'client' : 'agency' });
  return { status: 200, body: { ok: true, business_id: bizId, partner_id: partnerId } };
}

function handleCreateAsset(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const kind = pp.kind ?? '';
  const spec = ASSET_TYPE_MAP[kind];
  if (!spec) return err(400, 'invalid_kind', `Unknown asset kind '${kind}'`);
  const p = ctx.req.params;
  const name = asStr(p.name) ?? asStr(p.username);
  if (!name) return err(400, 'missing_name', 'Asset name is required');
  const rawId = asStr(p.id) ?? ctx.ids.nextId();
  const id = kind === 'ad_accounts' && !rawId.startsWith('act_') ? `act_${rawId}` : rawId;
  if (ctx.store.getObject(id)) return err(409, 'already_exists', `Asset '${id}' already exists`);
  const now = ctx.clock.nowMs();
  const fields: Record<string, unknown> = { ...p, id, name };
  delete fields.business_id;
  if (kind === 'pages') {
    fields.category = asStr(p.category) ?? 'Business';
    fields.tasks = ['ANALYZE', 'ADVERTISE', 'MODERATE', 'CREATE_CONTENT', 'MANAGE'];
    fields.is_published = p.is_published !== false;
    fields.access_token = `sim-page-${randomBytes(8).toString('hex')}`;
    const app = ctx.store.listApps()[0];
    if (app) {
      ctx.store.putToken({
        token: String(fields.access_token), appId: app.id, type: 'page', pageId: id,
        scopes: ['pages_show_list', 'pages_messaging', 'pages_manage_metadata', 'pages_read_engagement', 'pages_manage_posts', 'pages_manage_engagement', 'instagram_basic', 'instagram_manage_messages'],
        expiresAt: null, isValid: true, issuedAt: ctx.clock.nowSeconds(),
      });
    }
    const user = ctx.store.listObjects('User', 1)[0];
    if (user) ctx.store.connect(user.id, 'accounts', id);
  } else if (kind === 'instagram') {
    fields.username = asStr(p.username) ?? name.toLowerCase().replace(/[^a-z0-9_.]+/g, '_');
  } else if (kind === 'ad_accounts') {
    fields.account_id = id.replace(/^act_/, '');
    fields.currency = asStr(p.currency) ?? 'USD';
    fields.account_status = 1;
    fields.timezone_name = asStr(p.timezone_name) ?? 'UTC';
  } else if (kind === 'wabas') {
    fields.currency = asStr(p.currency) ?? 'USD';
    fields.timezone_id = asStr(p.timezone_id) ?? '0';
  } else if (kind === 'catalogs') {
    fields.vertical = asStr(p.vertical) ?? 'commerce';
  } else if (kind === 'pixels') {
    fields.creation_time = ctx.clock.nowSeconds();
  }
  const obj: GraphObject = { id, type: spec.type, fields, created: now, updated: now, deleted: false };
  ctx.store.putObject(obj);
  const bizId = asStr(p.business_id) ?? ctx.store.listObjects('Business', 1)[0]?.id;
  if (bizId && ctx.store.getObject(bizId)?.type === 'Business') {
    ctx.store.connect(bizId, spec.ownedEdge, id);
  }
  ctx.events.emit('business.asset.created', { kind, id, type: spec.type });
  return { status: 201, body: obj };
}

function handleUpdateAsset(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const kind = pp.kind ?? '';
  const id = pp.id ?? '';
  const spec = ASSET_TYPE_MAP[kind];
  if (!spec) return err(400, 'invalid_kind', `Unknown asset kind '${kind}'`);
  const obj = ctx.store.getObject(id);
  if (!obj || obj.type !== spec.type) return err(404, 'not_found', `Asset '${id}' not found`);
  const nextFields: Record<string, unknown> = { ...obj.fields, ...ctx.req.params, id };
  const updated: GraphObject = { ...obj, fields: nextFields, updated: ctx.clock.nowMs() };
  ctx.store.putObject(updated);
  ctx.events.emit('business.asset.updated', { kind, id });
  return { status: 200, body: updated };
}

function handleDeleteAsset(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const kind = pp.kind ?? '';
  const id = pp.id ?? '';
  const spec = ASSET_TYPE_MAP[kind];
  if (!spec) return err(400, 'invalid_kind', `Unknown asset kind '${kind}'`);
  const obj = ctx.store.getObject(id);
  if (!obj || obj.type !== spec.type) return err(404, 'not_found', `Asset '${id}' not found`);
  for (const biz of ctx.store.listObjects('Business', 200)) {
    ctx.store.disconnect(biz.id, spec.ownedEdge, id);
    if (spec.altEdge) ctx.store.disconnect(biz.id, spec.altEdge, id);
  }
  ctx.store.deleteObject(id, ctx.clock.nowMs());
  ctx.events.emit('business.asset.deleted', { kind, id });
  return { status: 200, body: { ok: true, id } };
}

function handleLinkIgPage(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const igId = pp.id ?? '';
  const ig = ctx.store.getObject(igId);
  if (!ig || ig.type !== 'IGUser') return err(404, 'not_found', 'Instagram account not found');
  const pageId = asStr(ctx.req.params.page_id);
  for (const pg of ctx.store.listObjects('Page', 200)) {
    if (pg.fields.instagram_business_account === igId && pg.id !== pageId) {
      const next = { ...pg.fields };
      delete next.instagram_business_account;
      ctx.store.putObject({ ...pg, fields: next, updated: ctx.clock.nowMs() });
      ctx.store.disconnect(pg.id, 'instagram_accounts', igId);
    }
  }
  if (!pageId) {
    ctx.events.emit('business.ig_page_unlinked', { ig_id: igId });
    return { status: 200, body: { ok: true, ig_id: igId, page_id: null } };
  }
  const page = ctx.store.getObject(pageId);
  if (!page || page.type !== 'Page') return err(404, 'not_found', 'Page not found');
  ctx.store.putObject({ ...page, fields: { ...page.fields, instagram_business_account: igId }, updated: ctx.clock.nowMs() });
  ctx.store.connect(pageId, 'instagram_accounts', igId);
  ctx.events.emit('business.ig_page_linked', { ig_id: igId, page_id: pageId });
  return { status: 200, body: { ok: true, ig_id: igId, page_id: pageId } };
}

export function buildBusinessManageControlRoutes(): Route[] {
  return [
    { method: 'GET', pattern: '/apps', handler: handleListApps },
    { method: 'POST', pattern: '/apps', handler: handleCreateApp },
    { method: 'DELETE', pattern: '/apps/:id', handler: handleDeleteApp },
    { method: 'POST', pattern: '/apps/:id/renew-secret', handler: handleRenewAppSecret },
    { method: 'GET', pattern: '/apps/:id/subscriptions', handler: handleGetAppSubscriptions },
    { method: 'POST', pattern: '/apps/:id/webhooks/test', handler: handleTestWebhook },
    { method: 'POST', pattern: '/tokens/mint', handler: handleMintToken },
    { method: 'POST', pattern: '/portfolios', handler: handleCreatePortfolio },
    { method: 'POST', pattern: '/portfolios/:id', handler: handleUpdatePortfolio },
    { method: 'DELETE', pattern: '/portfolios/:id', handler: handleDeletePortfolio },
    { method: 'POST', pattern: '/portfolios/:id/partners', handler: handleAddPartner },
    { method: 'POST', pattern: '/assets/:kind', handler: handleCreateAsset },
    { method: 'POST', pattern: '/assets/:kind/:id', handler: handleUpdateAsset },
    { method: 'DELETE', pattern: '/assets/:kind/:id', handler: handleDeleteAsset },
    { method: 'POST', pattern: '/instagram/:id/link-page', handler: handleLinkIgPage },
  ];
}
