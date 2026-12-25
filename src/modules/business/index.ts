// Business Manager module: portfolios, users, system users, assets, agency requests,
// verification state, restrictions, app settings, roles, app review access levels and webhooks.
// docs: ads-commerce/marketing-api/reference/business.md
// docs: ads-commerce/marketing-api/reference/system-user.md
// docs: ads-commerce/marketing-api/reference/business-user.md
// docs: ads-commerce/marketing-api/reference/ad-account.md
// docs: business-messaging/whatsapp/solution-providers/manage-system-users.md
// docs: development/build-and-test/app-roles.md
// docs: development/build-and-test/app-modes.md
import { GraphError, invalidParameter, missingParameter, unknownObject } from '../../core/errors.ts';
import { paginate, parsePagingParams } from '../../core/paging.ts';
import { nodeType } from '../../core/route-match.ts';
import type { OutgoingResponse, RequestContext, SimContext, SimModule } from '../../core/types.ts';
import { buildBusinessControlRoutes } from './control.ts';
import { buildBusinessManageControlRoutes } from './manage-control.ts';
import {
  countBusinessAdmins,
  deleteAssignment,
  getAppPermissions,
  getAppRoles,
  getAssignment,
  saveAssignment,
  setAppRole,
  upsertAppPermission,
} from './state.ts';
import { dispatchBusinessIntegrationWebhook } from './webhooks.ts';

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
        const parsed = JSON.parse(trimmed.replace(/'/g, '"')) as unknown;
        if (Array.isArray(parsed)) return parsed.map((v) => String(v).trim()).filter(Boolean);
      } catch {
        // Fall through to comma splitting.
      }
    }
    return trimmed.split(',').map((v) => v.trim()).filter(Boolean);
  }
  return [];
}

function requireBiz(ctx: RequestContext, bizId: string) {
  const biz = ctx.store.getObject(bizId);
  if (!biz || biz.type !== 'Business') throw unknownObject(bizId);
  return biz;
}

function handleGetSystemUsers(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const biz = requireBiz(ctx, pp.businessId ?? '');
  const data = ctx.store.listConnected(biz.id, 'system_users').map((s) => ({
    id: s.id, name: s.fields.name, role: s.fields.role ?? 'EMPLOYEE',
    created_time: new Date(s.created).toISOString().replace(/\.\d{3}Z$/, '+0000'),
  }));
  return { status: 200, body: { data } };
}

function handleCreateSystemUser(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const biz = requireBiz(ctx, pp.businessId ?? '');
  const name = asString(ctx.req.params.name);
  if (!name) throw missingParameter('name');
  const apps = [...ctx.store.listConnected(biz.id, 'owned_apps'), ...ctx.store.listConnected(biz.id, 'client_apps')];
  if (apps.length === 0) {
    throw new GraphError({ status: 400, code: 104001, type: 'OAuthException', message: 'In order to create a system user, an app must be part of this business. Please add an app and then try again.' });
  }
  const existing = ctx.store.listConnected(biz.id, 'system_users');
  if (existing.some((s) => s.fields.name === name)) {
    throw new GraphError({ status: 400, code: 1690089, type: 'OAuthException', message: 'System users cannot have duplicate names. Please use another name.' });
  }
  const role = asString(ctx.req.params.role) ?? 'EMPLOYEE';
  const id = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  ctx.store.putObject({ id, type: 'SystemUser', fields: { id, name, role, created_by: ctx.token?.userId }, created: now, updated: now, deleted: false });
  ctx.store.connect(biz.id, 'system_users', id);
  ctx.events.emit('business.system_user.created', { businessId: biz.id, id, name, role });
  return { status: 200, body: { id } };
}

function handleCreateBusinessUser(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const biz = requireBiz(ctx, pp.businessId ?? '');
  const email = asString(ctx.req.params.email);
  if (!email) throw missingParameter('email');
  const role = (asString(ctx.req.params.role) ?? 'EMPLOYEE').toUpperCase();
  const id = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const name = email.split('@')[0] ?? 'Business User';
  ctx.store.putObject({ id, type: 'BusinessUser', fields: { id, name, email, role, business: biz.id, two_fac_status: 'ENABLED' }, created: now, updated: now, deleted: false });
  ctx.store.connect(biz.id, 'business_users', id);
  const reqId = ctx.ids.nextId();
  ctx.store.putObject({ id: reqId, type: 'BusinessRoleRequest', fields: { id: reqId, email, role, status: 'PENDING', owner: biz.id }, created: now, updated: now, deleted: false });
  ctx.store.connect(biz.id, 'pending_users', reqId);
  return { status: 200, body: { id } };
}

async function handleLinkAsset(
  ctx: RequestContext,
  bizId: string,
  edge: string,
  assetId: string | undefined,
  expectedType: string,
  extra?: Record<string, unknown>,
): Promise<OutgoingResponse> {
  const biz = requireBiz(ctx, bizId);
  if (!assetId) throw missingParameter(expectedType === 'Page' ? 'page_id' : expectedType === 'AdAccount' ? 'adaccount_id' : 'app_id');
  const asset = ctx.store.getObject(assetId);
  if (!asset) throw unknownObject(assetId);
  const already = ctx.store.listConnected(biz.id, edge).some((item) => item.id === asset.id);
  if (already) {
    throw new GraphError({ status: 400, code: 3944, type: 'OAuthException', message: 'Your Business Manager already has access to this object.' });
  }
  ctx.store.connect(biz.id, edge, asset.id);
  if (edge === 'owned_apps') {
    ctx.store.putObject({ ...asset, fields: { ...asset.fields, owner_business: biz.id }, updated: ctx.clock.nowMs() });
  }
  if (ctx.app?.id) {
    await dispatchBusinessIntegrationWebhook(ctx, ctx.app.id, 'business_integration_update', biz.id);
  }
  return { status: 200, body: { access_status: 'CONFIRMED', id: asset.id, ...(extra ?? {}) } };
}

async function handleDeleteBizAsset(ctx: RequestContext, bizId: string, edgeOwned: string, edgeClient: string, idParam: string): Promise<OutgoingResponse> {
  const biz = requireBiz(ctx, bizId);
  const targetId = asString(ctx.req.params[idParam]);
  if (!targetId) throw missingParameter(idParam);
  ctx.store.disconnect(biz.id, edgeOwned, targetId);
  ctx.store.disconnect(biz.id, edgeClient, targetId);
  if (ctx.app?.id) {
    await dispatchBusinessIntegrationWebhook(ctx, ctx.app.id, 'business_integration_update', biz.id);
  }
  return { status: 200, body: { success: true } };
}

function handleGetAgenciesOrClients(ctx: RequestContext, bizId: string, edge: 'agencies' | 'clients'): OutgoingResponse {
  const biz = requireBiz(ctx, bizId);
  const data = ctx.store.listConnected(biz.id, edge).map((b) => ({
    id: b.id, name: b.fields.name, verification_status: b.fields.verification_status ?? 'not_verified',
    adaccount_permissions: [], application_permissions: [], page_permissions: [], productcatalog_permissions: [], shared_ca_count: 0,
  }));
  return { status: 200, body: { data } };
}

function handleDeleteAgencyOrClient(ctx: RequestContext, bizId: string, edge: 'agencies' | 'clients'): OutgoingResponse {
  const biz = requireBiz(ctx, bizId);
  const otherId = asString(ctx.req.params.business);
  if (!otherId) throw missingParameter('business');
  ctx.store.disconnect(biz.id, edge, otherId);
  ctx.store.disconnect(otherId, edge === 'agencies' ? 'clients' : 'agencies', biz.id);
  return { status: 200, body: { success: true } };
}

function handleAssignedUsers(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const assetId = pp.assetId ?? '';
  const asset = ctx.store.getObject(assetId);
  if (!asset) throw unknownObject(assetId);
  if (ctx.req.method === 'GET') {
    const bizFilter = asString(ctx.req.query.get('business'));
    if (!bizFilter) {
      throw missingParameter('business');
    }
    const bizNode = ctx.store.getObject(bizFilter);
    if (!bizNode || bizNode.type !== 'Business') {
      // Observed on real API: invalid business ID on assigned_users returns (#100).
      throw invalidParameter('Param business is not a valid business id ID');
    }
    const data = ctx.store.listConnected(asset.id, 'assigned_users')
      .map((u) => {
        const meta = getAssignment(ctx.store, asset.id, u.id);
        return { id: u.id, name: u.fields.name ?? u.id, tasks: meta?.tasks ?? ['MANAGE'], business_id: meta?.business_id };
      })
      .filter((row) => !row.business_id || row.business_id === bizFilter)
      .map(({ id, name, tasks }) => ({ id, name, tasks }));
    return { status: 200, body: { data } };
  }
  if (ctx.req.method === 'POST') {
    const userId = asString(ctx.req.params.user);
    if (!userId) throw missingParameter('user');
    if (!ctx.store.getObject(userId)) throw unknownObject(userId);
    const tasks = parseList(ctx.req.params.tasks);
    if (tasks.length === 0) throw missingParameter('tasks');
    const businessId = asString(ctx.req.params.business);
    saveAssignment(ctx, { object_id: asset.id, user_id: userId, business_id: businessId, tasks, updated_at: ctx.clock.nowMs() });
    ctx.events.emit('business.asset_assigned', { object_id: asset.id, user_id: userId, tasks, action: 'assigned' });
    return { status: 200, body: { success: true } };
  }
  if (ctx.req.method === 'DELETE') {
    const userId = asString(ctx.req.params.user);
    if (!userId) throw missingParameter('user');
    deleteAssignment(ctx, asset.id, userId);
    ctx.events.emit('business.asset_assigned', { object_id: asset.id, user_id: userId, tasks: [], action: 'removed' });
    return { status: 200, body: { success: true } };
  }
  throw invalidParameter(`Unsupported method ${ctx.req.method}`);
}

function handleAppRoles(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const appId = pp.appId ?? '';
  if (!ctx.store.getApp(appId)) throw unknownObject(appId);
  const data = getAppRoles(ctx.store, appId).map((r) => ({ app_id: appId, role: r.role, user: r.user }));
  const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
  return { status: 200, body: paginate(data, parsePagingParams(ctx.req.query, ctx.req.params), baseUrl, ctx.req.query) };
}

function handleAppPermissions(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const appId = pp.appId ?? '';
  if (!ctx.store.getApp(appId)) throw unknownObject(appId);
  const statusFilter = parseList(ctx.req.query.get('status'));
  const permFilter = parseList(ctx.req.query.get('permission'));
  const data = getAppPermissions(ctx.store, appId)
    .filter((entry) => (statusFilter.length === 0 || statusFilter.includes(entry.status)) && (permFilter.length === 0 || permFilter.includes(entry.permission)));
  return { status: 200, body: { data } };
}

function handleGetInstagramEdge(ctx: RequestContext, pp: Record<string, string>, edge: string): OutgoingResponse {
  const biz = requireBiz(ctx, pp.businessId ?? '');
  const owned = ctx.store.listConnected(biz.id, 'owned_instagram_accounts');
  const shared = ctx.store.listConnected(biz.id, 'instagram_accounts');
  const items = edge === 'owned_instagram_accounts' ? owned : [...new Map([...owned, ...shared].map((i) => [i.id, i])).values()];
  return { status: 200, body: { data: items.map((i) => ({ id: i.id, username: i.fields.username, name: i.fields.name })) } };
}

function seedBusiness(ctx: SimContext): void {
  const biz = ctx.store.listObjects('Business', 1)[0];
  const app = ctx.store.listApps()[0];
  const user = ctx.store.listObjects('User', 1)[0];
  const ig = ctx.store.listObjects('IGUser', 1)[0];
  const now = ctx.clock.nowMs();
  if (biz && app) {
    ctx.store.connect(biz.id, 'owned_apps', app.id);
    const appObj = ctx.store.getObject(app.id);
    if (appObj) {
      ctx.store.putObject({
        ...appObj,
        fields: {
          ...appObj.fields,
          owner_business: biz.id,
          app_mode: 'live',
          app_domains: ['127.0.0.1', 'localhost'],
          valid_oauth_redirect_uris: ['http://127.0.0.1', 'http://localhost', 'https://www.facebook.com/connect/login_success.html'],
        },
        updated: now,
      });
    }
  }
  if (biz && ig) {
    ctx.store.connect(biz.id, 'owned_instagram_accounts', ig.id);
  }
  if (biz && user && ctx.store.listConnected(biz.id, 'business_users').length === 0) {
    const buId = '100000000701';
    ctx.store.putObject({
      id: buId, type: 'BusinessUser',
      fields: { id: buId, name: String(user.fields.name ?? 'Admin User'), user_id: user.id, role: 'ADMIN', business: biz.id, two_fac_status: 'ENABLED' },
      created: now, updated: now, deleted: false,
    });
    ctx.store.connect(biz.id, 'business_users', buId);
  }
  if (biz && ctx.store.listConnected(biz.id, 'system_users').length === 0) {
    const suId = '100000000702';
    ctx.store.putObject({
      id: suId, type: 'SystemUser',
      fields: { id: suId, name: 'Example Integration System User', role: 'ADMIN' },
      created: now, updated: now, deleted: false,
    });
    ctx.store.connect(biz.id, 'system_users', suId);
  }
  if (app && user && getAppRoles(ctx.store, app.id).length === 0) {
    setAppRole(ctx, app.id, user.id, 'administrators', 'add');
  }
  if (app && getAppPermissions(ctx.store, app.id).length === 0) {
    for (const permission of ['public_profile', 'pages_show_list', 'pages_messaging', 'whatsapp_business_management', 'whatsapp_business_messaging', 'instagram_basic', 'instagram_manage_messages', 'business_management', 'ads_read', 'ads_management']) {
      upsertAppPermission(ctx, app.id, { permission, status: 'live', access_level: 'advanced' });
    }
  }
}

const businessModule: SimModule = {
  name: 'business',
  routes: [
    { method: 'GET', pattern: '/:businessId/system_users', coverage: ['Business/system_users'], handler: handleGetSystemUsers },
    { method: 'POST', pattern: '/:businessId/system_users', coverage: ['Business/system_users'], handler: handleCreateSystemUser },
    { method: 'POST', pattern: '/:businessId/business_users', coverage: ['Business/business_users'], handler: handleCreateBusinessUser },
    { method: 'POST', pattern: '/:businessId/owned_pages', coverage: ['Business/owned_pages'], handler: (ctx, pp) => handleLinkAsset(ctx, pp.businessId ?? '', 'owned_pages', asString(ctx.req.params.page_id), 'Page') },
    { method: 'POST', pattern: '/:businessId/client_pages', coverage: ['Business/client_pages'], handler: (ctx, pp) => handleLinkAsset(ctx, pp.businessId ?? '', 'client_pages', asString(ctx.req.params.page_id), 'Page', { permitted_tasks: parseList(ctx.req.params.permitted_tasks) }) },
    { method: 'POST', pattern: '/:businessId/owned_ad_accounts', coverage: ['Business/owned_ad_accounts'], handler: (ctx, pp) => handleLinkAsset(ctx, pp.businessId ?? '', 'owned_ad_accounts', asString(ctx.req.params.adaccount_id), 'AdAccount') },
    { method: 'POST', pattern: '/:businessId/owned_apps', coverage: ['Business/owned_apps'], handler: (ctx, pp) => handleLinkAsset(ctx, pp.businessId ?? '', 'owned_apps', asString(ctx.req.params.app_id), 'Application') },
    { method: 'POST', pattern: '/:businessId/client_apps', coverage: ['Business/client_apps'], handler: (ctx, pp) => handleLinkAsset(ctx, pp.businessId ?? '', 'client_apps', asString(ctx.req.params.app_id), 'Application') },
    { method: 'DELETE', pattern: '/:businessId/pages', coverage: ['Business/pages'], handler: (ctx, pp) => handleDeleteBizAsset(ctx, pp.businessId ?? '', 'owned_pages', 'client_pages', 'page_id') },
    { method: 'DELETE', pattern: '/:businessId/ad_accounts', match: (ctx, p) => nodeType(ctx, p.businessId ?? '') === 'Business', coverage: ['Business/ad_accounts'], handler: (ctx, pp) => handleDeleteBizAsset(ctx, pp.businessId ?? '', 'owned_ad_accounts', 'client_ad_accounts', 'adaccount_id') },
    { method: 'DELETE', pattern: '/:businessId/instagram_accounts', match: (ctx, p) => nodeType(ctx, p.businessId ?? '') === 'Business', coverage: ['Business/instagram_accounts'], handler: (ctx, pp) => handleDeleteBizAsset(ctx, pp.businessId ?? '', 'owned_instagram_accounts', 'instagram_accounts', 'instagram_account') },
    { method: 'GET', pattern: '/:businessId/owned_instagram_accounts', match: (ctx, p) => nodeType(ctx, p.businessId ?? '') === 'Business', coverage: ['Business/owned_instagram_accounts'], handler: (ctx, pp) => handleGetInstagramEdge(ctx, pp, 'owned_instagram_accounts') },
    { method: 'GET', pattern: '/:businessId/instagram_accounts', match: (ctx, p) => nodeType(ctx, p.businessId ?? '') === 'Business', coverage: ['Business/instagram_accounts'], handler: (ctx, pp) => handleGetInstagramEdge(ctx, pp, 'instagram_accounts') },
    { method: 'GET', pattern: '/:businessId/agencies', match: (ctx, p) => nodeType(ctx, p.businessId ?? '') === 'Business', coverage: ['Business/agencies'], handler: (ctx, pp) => handleGetAgenciesOrClients(ctx, pp.businessId ?? '', 'agencies') },
    { method: 'DELETE', pattern: '/:businessId/agencies', match: (ctx, p) => nodeType(ctx, p.businessId ?? '') === 'Business', coverage: ['Business/agencies'], handler: (ctx, pp) => handleDeleteAgencyOrClient(ctx, pp.businessId ?? '', 'agencies') },
    { method: 'GET', pattern: '/:businessId/clients', match: (ctx, p) => nodeType(ctx, p.businessId ?? '') === 'Business', coverage: ['Business/clients'], handler: (ctx, pp) => handleGetAgenciesOrClients(ctx, pp.businessId ?? '', 'clients') },
    { method: 'DELETE', pattern: '/:businessId/clients', match: (ctx, p) => nodeType(ctx, p.businessId ?? '') === 'Business', coverage: ['Business/clients'], handler: (ctx, pp) => handleDeleteAgencyOrClient(ctx, pp.businessId ?? '', 'clients') },
    { method: 'GET', pattern: '/:assetId/assigned_users', coverage: ['Page/assigned_users', 'AdAccount/assigned_users', 'WhatsAppBusinessAccount/assigned_users'], handler: handleAssignedUsers },
    { method: 'POST', pattern: '/:assetId/assigned_users', coverage: ['Page/assigned_users', 'AdAccount/assigned_users', 'WhatsAppBusinessAccount/assigned_users'], handler: handleAssignedUsers },
    { method: 'DELETE', pattern: '/:assetId/assigned_users', coverage: ['Page/assigned_users', 'AdAccount/assigned_users', 'WhatsAppBusinessAccount/assigned_users'], handler: handleAssignedUsers },
    { method: 'GET', pattern: '/:appId/roles', match: (ctx, p) => nodeType(ctx, p.appId ?? '') === 'Application', coverage: ['Application/roles'], handler: handleAppRoles },
    { method: 'GET', pattern: '/:appId/permissions', match: (ctx, p) => nodeType(ctx, p.appId ?? '') === 'Application', coverage: ['Application/permissions'], handler: handleAppPermissions },
  ],
  hooks: {
    BusinessUser: {
      beforeDelete: (ctx, obj) => {
        const bizId = typeof obj.fields.business === 'string' ? obj.fields.business : undefined;
        if (bizId && String(obj.fields.role ?? '').toUpperCase() === 'ADMIN' && countBusinessAdmins(ctx.store, bizId) <= 1) {
          throw new GraphError({ status: 400, code: 3914, type: 'OAuthException', message: 'It looks like you\'re trying to remove the last admin from this Business Manager. At least one admin is required in Business Manager.' });
        }
      },
      beforeUpdate: (ctx, obj, params) => {
        const bizId = typeof obj.fields.business === 'string' ? obj.fields.business : undefined;
        const nextRole = typeof params.role === 'string' ? params.role.toUpperCase() : undefined;
        if (bizId && nextRole && nextRole !== 'ADMIN' && String(obj.fields.role ?? '').toUpperCase() === 'ADMIN' && countBusinessAdmins(ctx.store, bizId) <= 1) {
          throw new GraphError({ status: 400, code: 3914, type: 'OAuthException', message: 'It looks like you\'re trying to remove the last admin from this Business Manager. At least one admin is required in Business Manager.' });
        }
        return params;
      },
    },
    Application: {
      read: {
        owner_business: (_ctx, obj) => (typeof obj.fields.owner_business === 'string' ? { id: obj.fields.owner_business } : undefined),
      },
    },
  },
  control: [...buildBusinessControlRoutes(), ...buildBusinessManageControlRoutes()],
  seed: seedBusiness,
};

export default businessModule;
