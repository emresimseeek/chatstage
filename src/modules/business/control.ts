// Control API routes under /_sim/business/* for verification, restrictions, app roles,
// app review access levels, agency requests and WABA sharing.
// docs: ads-commerce/marketing-api/reference/business.md
// docs: ads-commerce/marketing-api/reference/ad-account.md
// docs: development/build-and-test/app-roles.md
import type { OutgoingResponse, RequestContext, Route } from '../../core/types.ts';
import {
  canAppAccessExternalAsset,
  getAgencyRequest,
  getAppMode,
  getAppPermissions,
  getAppRoles,
  getRestriction,
  listAgencyRequests,
  listRestrictions,
  normalizeVerificationStatus,
  saveAgencyRequest,
  saveRestriction,
  setAppRole,
  upsertAppPermission,
  VERIFICATION_STATUSES,
  type AppAccessLevel,
  type AppPermissionStatus,
  type AppRoleName,
} from './state.ts';
import {
  dispatchAccountUpdateWebhook,
  dispatchRestrictionWebhooks,
  dispatchVerificationWebhooks,
} from './webhooks.ts';

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function parseList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((v) => String(v).trim()).filter(Boolean);
  if (typeof raw === 'string') return raw.split(',').map((v) => v.trim()).filter(Boolean);
  return [];
}

function handleListPortfolios(ctx: RequestContext): OutgoingResponse {
  return {
    status: 200,
    body: {
      data: ctx.store.listObjects('Business', 100).map((b) => ({
        id: b.id,
        name: b.fields.name,
        verification_status: b.fields.verification_status ?? 'not_verified',
        restriction: getRestriction(ctx.store, b.id),
        business_users: ctx.store.listConnected(b.id, 'business_users').map((u) => ({ id: u.id, name: u.fields.name, role: u.fields.role })),
        system_users: ctx.store.listConnected(b.id, 'system_users').map((s) => ({ id: s.id, name: s.fields.name, role: s.fields.role })),
        owned_pages: ctx.store.listConnected(b.id, 'owned_pages').map((x) => x.id),
        client_pages: ctx.store.listConnected(b.id, 'client_pages').map((x) => x.id),
        owned_ad_accounts: ctx.store.listConnected(b.id, 'owned_ad_accounts').map((x) => x.id),
        owned_whatsapp_business_accounts: ctx.store.listConnected(b.id, 'owned_whatsapp_business_accounts').map((x) => x.id),
        owned_instagram_accounts: ctx.store.listConnected(b.id, 'owned_instagram_accounts').map((x) => x.id),
        owned_apps: ctx.store.listConnected(b.id, 'owned_apps').map((x) => x.id),
      })),
      next: null,
    },
  };
}

async function handleSetVerification(ctx: RequestContext, pp: Record<string, string>): Promise<OutgoingResponse> {
  const biz = ctx.store.getObject(pp.id ?? '');
  if (!biz || biz.type !== 'Business') {
    return { status: 404, body: { error: { code: 'not_found', message: 'Business not found' } } };
  }
  const status = normalizeVerificationStatus(String(ctx.req.params.status ?? ''));
  if (!status) {
    return { status: 400, body: { error: { code: 'invalid_status', message: `status must be one of: unverified, ${VERIFICATION_STATUSES.join(', ')}` } } };
  }
  const previousStatus = String(biz.fields.verification_status ?? 'not_verified');
  ctx.store.putObject({ ...biz, fields: { ...biz.fields, verification_status: status }, updated: ctx.clock.nowMs() });
  ctx.events.emit('business.verification_changed', { business_id: biz.id, previous_status: previousStatus, status });
  await dispatchVerificationWebhooks(ctx, biz.id, status, parseList(ctx.req.params.rejection_reasons));
  return { status: 200, body: { id: biz.id, previous_status: previousStatus, verification_status: status } };
}

export async function applyRestrictionControl(ctx: RequestContext): Promise<OutgoingResponse> {
  const p = ctx.req.params;
  const objectId = asString(p.object_id);
  if (!objectId) return { status: 400, body: { error: { code: 'missing_field', message: 'Missing object_id' } } };
  const obj = ctx.store.getObject(objectId);
  if (!obj) return { status: 404, body: { error: { code: 'not_found', message: `Object '${objectId}' not found` } } };
  const restricted = Boolean(p.restricted);
  const restrictionTypes = parseList(p.restriction_types);
  const reason = asString(p.reason);
  const remediation = asString(p.remediation);
  const expiration = typeof p.expiration === 'number' ? p.expiration : null;
  const blockApi = p.block_api === true;
  const rec = saveRestriction(ctx, {
    object_id: objectId, object_type: obj.type, restricted, restriction_types: restrictionTypes,
    reason, remediation, expiration, block_api: blockApi, updated_at: ctx.clock.nowMs(),
  });
  // docs: ads-commerce/marketing-api/reference/ad-account.md (2 = DISABLED, 11 = BUSINESS_MANAGER_INTEGRITY_POLICY).
  if (obj.type === 'AdAccount') {
    ctx.store.putObject({ ...obj, fields: { ...obj.fields, account_status: restricted ? 2 : 1, disable_reason: restricted ? 11 : 0 }, updated: ctx.clock.nowMs() });
  } else if (obj.type === 'WhatsAppBusinessPhoneNumber') {
    ctx.store.putObject({ ...obj, fields: { ...obj.fields, status: restricted ? 'RESTRICTED' : 'CONNECTED' }, updated: ctx.clock.nowMs() });
  }
  ctx.faults.restrictAccount(objectId, restricted && blockApi);
  ctx.events.emit('business.restriction_changed', { object_id: objectId, object_type: obj.type, restricted, restriction_types: restrictionTypes, reason, expiration, block_api: blockApi });
  await dispatchRestrictionWebhooks(ctx, objectId, obj.type, restricted, restrictionTypes, remediation, expiration);
  return { status: 200, body: rec };
}

function handleGetApp(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const appId = pp.id ?? '';
  const app = ctx.store.getApp(appId);
  const obj = ctx.store.getObject(appId);
  if (!app || !obj) return { status: 404, body: { error: { code: 'not_found', message: 'App not found' } } };
  return { status: 200, body: { id: app.id, name: app.name, app_mode: getAppMode(ctx.store, app.id), settings: obj.fields, roles: getAppRoles(ctx.store, app.id), permissions: getAppPermissions(ctx.store, app.id) } };
}

function handleUpdateAppSettings(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const appId = pp.id ?? '';
  const obj = ctx.store.getObject(appId);
  if (!obj) return { status: 404, body: { error: { code: 'not_found', message: 'App not found' } } };
  const updated = { ...obj, fields: { ...obj.fields, ...ctx.req.params, id: appId }, updated: ctx.clock.nowMs() };
  ctx.store.putObject(updated);
  if (typeof ctx.req.params.name === 'string') {
    const app = ctx.store.getApp(appId);
    if (app) ctx.store.putApp({ ...app, name: ctx.req.params.name });
  }
  return { status: 200, body: { id: appId, settings: updated.fields } };
}

function handleSetAccessLevel(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const appId = pp.id ?? '';
  if (!ctx.store.getApp(appId)) return { status: 404, body: { error: { code: 'not_found', message: 'App not found' } } };
  const permission = asString(ctx.req.params.permission);
  if (!permission) return { status: 400, body: { error: { code: 'missing_field', message: 'Missing permission' } } };
  const level: AppAccessLevel = ctx.req.params.access_level === 'advanced' ? 'advanced' : 'standard';
  const statusRaw = asString(ctx.req.params.status);
  const status: AppPermissionStatus = statusRaw === 'in_review' || statusRaw === 'rejected' || statusRaw === 'not_submitted' ? statusRaw : 'live';
  const permissions = upsertAppPermission(ctx, appId, { permission, access_level: level, status });
  ctx.events.emit('business.app_access_changed', { app_id: appId, permission, access_level: level, status });
  return { status: 200, body: { app_id: appId, permissions } };
}

function handleSetAppRole(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const appId = pp.id ?? '';
  if (!ctx.store.getApp(appId)) return { status: 404, body: { error: { code: 'not_found', message: 'App not found' } } };
  const userId = asString(ctx.req.params.user_id);
  const roleRaw = asString(ctx.req.params.role);
  if (!userId || !roleRaw) return { status: 400, body: { error: { code: 'missing_field', message: 'Missing user_id or role' } } };
  if (roleRaw !== 'administrators' && roleRaw !== 'developers' && roleRaw !== 'testers' && roleRaw !== 'analytics_users') {
    return { status: 400, body: { error: { code: 'invalid_role', message: 'Invalid app role' } } };
  }
  const action = ctx.req.params.action === 'remove' ? 'remove' : 'add';
  const roles = setAppRole(ctx, appId, userId, roleRaw as AppRoleName, action);
  ctx.events.emit('business.app_role_changed', { app_id: appId, user_id: userId, role: roleRaw, action });
  return { status: 200, body: { app_id: appId, roles } };
}

function handleResolveAgencyRequest(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const req = getAgencyRequest(ctx.store, pp.id ?? '');
  if (!req) return { status: 404, body: { error: { code: 'not_found', message: 'Agency request not found' } } };
  const action = ctx.req.params.action === 'reject' ? 'rejected' : 'approved';
  const updated = saveAgencyRequest(ctx, { ...req, status: action });
  if (action === 'approved') {
    ctx.store.connect(req.from_business_id, req.edge, req.asset_id);
    ctx.store.connect(req.target_business_id, 'agencies', req.from_business_id);
    ctx.store.connect(req.from_business_id, 'clients', req.target_business_id);
  }
  return { status: 200, body: updated };
}

async function handleShareWaba(ctx: RequestContext, pp: Record<string, string>): Promise<OutgoingResponse> {
  const biz = ctx.store.getObject(pp.id ?? '');
  const wabaId = asString(ctx.req.params.waba_id);
  if (!biz || biz.type !== 'Business') return { status: 404, body: { error: { code: 'not_found', message: 'Business not found' } } };
  if (!wabaId || !ctx.store.getObject(wabaId)) return { status: 404, body: { error: { code: 'not_found', message: 'WABA not found' } } };
  ctx.store.connect(biz.id, 'client_whatsapp_business_accounts', wabaId);
  await dispatchAccountUpdateWebhook(ctx, wabaId, { event: 'PARTNER_ADDED', waba_info: { waba_id: wabaId, owner_business_id: biz.id } });
  return { status: 200, body: { success: true, business_id: biz.id, waba_id: wabaId } };
}

export function buildBusinessControlRoutes(): Route[] {
  return [
    { method: 'GET', pattern: '/portfolios', handler: handleListPortfolios },
    { method: 'POST', pattern: '/portfolios/:id/verification', handler: handleSetVerification },
    { method: 'GET', pattern: '/restrictions', handler: (ctx) => ({ status: 200, body: { data: listRestrictions(ctx.store), next: null } }) },
    { method: 'POST', pattern: '/restrictions', handler: applyRestrictionControl },
    { method: 'GET', pattern: '/apps/:id', handler: handleGetApp },
    { method: 'POST', pattern: '/apps/:id/settings', handler: handleUpdateAppSettings },
    { method: 'POST', pattern: '/apps/:id/access-level', handler: handleSetAccessLevel },
    { method: 'POST', pattern: '/apps/:id/roles', handler: handleSetAppRole },
    { method: 'GET', pattern: '/agency-requests', handler: (ctx) => ({ status: 200, body: { data: listAgencyRequests(ctx.store), next: null } }) },
    { method: 'POST', pattern: '/agency-requests/:id/resolve', handler: handleResolveAgencyRequest },
    { method: 'POST', pattern: '/portfolios/:id/share-waba', handler: handleShareWaba },
    {
      method: 'GET',
      pattern: '/access-check',
      handler: (ctx) => ({
        status: 200,
        body: canAppAccessExternalAsset(
          ctx.store,
          asString(ctx.req.query.get('app_id')) ?? ctx.store.listApps()[0]?.id ?? '',
          asString(ctx.req.query.get('user_id')),
          asString(ctx.req.query.get('permission')) ?? '',
          asString(ctx.req.query.get('asset_id')) ?? '',
        ),
      }),
    },
  ];
}
