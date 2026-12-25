// Persistent Business Manager state stored as GraphObjects inside SimStore (no SQL).
// docs: ads-commerce/marketing-api/reference/business.md
// docs: ads-commerce/marketing-api/reference/system-user.md
// docs: ads-commerce/marketing-api/reference/business-user.md
// docs: development/build-and-test/app-roles.md
// docs: development/build-and-test/app-modes.md
import type { SimStore } from '../../core/store.ts';
import type { GraphObject, SimContext } from '../../core/types.ts';

export const VERIFICATION_STATUSES = [
  'expired',
  'failed',
  'ineligible',
  'not_verified',
  'pending',
  'pending_need_more_info',
  'pending_submission',
  'rejected',
  'revoked',
  'verified',
] as const;

export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export type AppRoleName = 'administrators' | 'developers' | 'testers' | 'analytics_users';
export type AppAccessLevel = 'standard' | 'advanced';
export type AppPermissionStatus = 'live' | 'in_review' | 'rejected' | 'not_submitted';
export type AppMode = 'development' | 'live';

export interface RestrictionRecord {
  object_id: string;
  object_type: string;
  restricted: boolean;
  restriction_types: string[];
  reason?: string;
  remediation?: string;
  expiration?: number | null;
  block_api: boolean;
  updated_at: number;
}

export interface AppPermissionEntry {
  permission: string;
  status: AppPermissionStatus;
  access_level: AppAccessLevel;
}

export interface AppRoleEntry {
  user: string;
  role: AppRoleName;
}

export interface AssetAssignment {
  object_id: string;
  user_id: string;
  business_id?: string;
  tasks: string[];
  updated_at: number;
}

export interface AgencyRequest {
  id: string;
  from_business_id: string;
  target_business_id: string;
  asset_id: string;
  edge: string;
  tasks: string[];
  status: 'pending' | 'approved' | 'rejected';
  created_at: number;
}

const RESTRICTION_PREFIX = 'sim_biz_restriction:';
const ASSIGNMENT_PREFIX = 'sim_biz_assign:';
const APP_PERMS_PREFIX = 'sim_biz_app_perms:';
const APP_ROLES_PREFIX = 'sim_biz_app_roles:';
const AGENCY_REQ_PREFIX = 'sim_biz_agency_req:';

function putInternal<T extends object>(store: SimStore, id: string, type: string, data: T, now: number): void {
  store.putObject({ id, type, fields: { ...data, id }, created: now, updated: now, deleted: false });
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
}

export function normalizeVerificationStatus(raw: string): VerificationStatus | null {
  const lower = raw.trim().toLowerCase();
  if (lower === 'unverified') return 'not_verified';
  for (const s of VERIFICATION_STATUSES) {
    if (s === lower) return s;
  }
  return null;
}

export function saveRestriction(ctx: SimContext, rec: RestrictionRecord): RestrictionRecord {
  putInternal(ctx.store, `${RESTRICTION_PREFIX}${rec.object_id}`, 'SimRestriction', rec, ctx.clock.nowMs());
  return rec;
}

export function getRestriction(store: SimStore, objectId: string): RestrictionRecord | null {
  const obj = store.getObject(`${RESTRICTION_PREFIX}${objectId}`);
  if (!obj) return null;
  const f = obj.fields;
  return {
    object_id: String(f.object_id ?? objectId),
    object_type: String(f.object_type ?? 'Object'),
    restricted: Boolean(f.restricted),
    restriction_types: readStringArray(f.restriction_types),
    reason: typeof f.reason === 'string' ? f.reason : undefined,
    remediation: typeof f.remediation === 'string' ? f.remediation : undefined,
    expiration: typeof f.expiration === 'number' ? f.expiration : null,
    block_api: Boolean(f.block_api),
    updated_at: Number(f.updated_at ?? 0),
  };
}

export function listRestrictions(store: SimStore): RestrictionRecord[] {
  return store.listObjects('SimRestriction', 500)
    .map((obj) => getRestriction(store, String(obj.fields.object_id ?? '')))
    .filter((r): r is RestrictionRecord => r !== null);
}

export function saveAssignment(ctx: SimContext, rec: AssetAssignment): AssetAssignment {
  const key = `${ASSIGNMENT_PREFIX}${rec.object_id}:${rec.user_id}`;
  putInternal(ctx.store, key, 'SimAssetAssignment', rec, ctx.clock.nowMs());
  ctx.store.connect(rec.object_id, 'assigned_users', rec.user_id);
  const edgeByType: Record<string, string> = {
    Page: 'assigned_pages',
    AdAccount: 'assigned_ad_accounts',
    WhatsAppBusinessAccount: 'assigned_whatsapp_business_accounts',
    IGUser: 'assigned_instagram_accounts',
    ProductCatalog: 'assigned_product_catalogs',
    BusinessAssetGroup: 'assigned_business_asset_groups',
  };
  const asset = ctx.store.getObject(rec.object_id);
  const reverseEdge = asset ? edgeByType[asset.type] : undefined;
  if (reverseEdge) {
    ctx.store.connect(rec.user_id, reverseEdge, rec.object_id);
  }
  return rec;
}

export function getAssignment(store: SimStore, objectId: string, userId: string): AssetAssignment | null {
  const obj = store.getObject(`${ASSIGNMENT_PREFIX}${objectId}:${userId}`);
  if (!obj) return null;
  const f = obj.fields;
  return {
    object_id: String(f.object_id ?? objectId),
    user_id: String(f.user_id ?? userId),
    business_id: typeof f.business_id === 'string' ? f.business_id : undefined,
    tasks: readStringArray(f.tasks),
    updated_at: Number(f.updated_at ?? 0),
  };
}

export function deleteAssignment(ctx: SimContext, objectId: string, userId: string): boolean {
  ctx.store.disconnect(objectId, 'assigned_users', userId);
  return ctx.store.deleteObject(`${ASSIGNMENT_PREFIX}${objectId}:${userId}`, ctx.clock.nowMs());
}

export function getAppRoles(store: SimStore, appId: string): AppRoleEntry[] {
  const obj = store.getObject(`${APP_ROLES_PREFIX}${appId}`);
  if (!obj || !Array.isArray(obj.fields.roles)) return [];
  const out: AppRoleEntry[] = [];
  for (const item of obj.fields.roles) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const role = rec.role;
    if (
      typeof rec.user === 'string' &&
      (role === 'administrators' || role === 'developers' || role === 'testers' || role === 'analytics_users')
    ) {
      out.push({ user: rec.user, role });
    }
  }
  return out;
}

export function setAppRole(ctx: SimContext, appId: string, userId: string, role: AppRoleName, action: 'add' | 'remove'): AppRoleEntry[] {
  const current = getAppRoles(ctx.store, appId).filter((r) => !(r.user === userId && (action === 'remove' || r.role === role)));
  if (action === 'add') current.push({ user: userId, role });
  putInternal(ctx.store, `${APP_ROLES_PREFIX}${appId}`, 'SimAppRoles', { app_id: appId, roles: current }, ctx.clock.nowMs());
  return current;
}

export function getAppPermissions(store: SimStore, appId: string): AppPermissionEntry[] {
  const obj = store.getObject(`${APP_PERMS_PREFIX}${appId}`);
  if (!obj || !Array.isArray(obj.fields.permissions)) return [];
  const out: AppPermissionEntry[] = [];
  for (const item of obj.fields.permissions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const status = rec.status;
    const level = rec.access_level;
    if (
      typeof rec.permission === 'string' &&
      (status === 'live' || status === 'in_review' || status === 'rejected' || status === 'not_submitted') &&
      (level === 'standard' || level === 'advanced')
    ) {
      out.push({ permission: rec.permission, status, access_level: level });
    }
  }
  return out;
}

export function upsertAppPermission(ctx: SimContext, appId: string, entry: AppPermissionEntry): AppPermissionEntry[] {
  const current = getAppPermissions(ctx.store, appId).filter((p) => p.permission !== entry.permission);
  current.push(entry);
  putInternal(ctx.store, `${APP_PERMS_PREFIX}${appId}`, 'SimAppPermissions', { app_id: appId, permissions: current }, ctx.clock.nowMs());
  return current;
}

export function getAppMode(store: SimStore, appId: string): AppMode {
  const obj = store.getObject(appId);
  return obj?.fields.app_mode === 'development' ? 'development' : 'live';
}

export function saveAgencyRequest(ctx: SimContext, req: AgencyRequest): AgencyRequest {
  putInternal(ctx.store, `${AGENCY_REQ_PREFIX}${req.id}`, 'SimAgencyRequest', req, ctx.clock.nowMs());
  return req;
}

export function getAgencyRequest(store: SimStore, id: string): AgencyRequest | null {
  const obj = store.getObject(`${AGENCY_REQ_PREFIX}${id}`);
  if (!obj) return null;
  const f = obj.fields;
  const status = f.status;
  return {
    id: String(f.id ?? id).replace(AGENCY_REQ_PREFIX, ''),
    from_business_id: String(f.from_business_id ?? ''),
    target_business_id: String(f.target_business_id ?? ''),
    asset_id: String(f.asset_id ?? ''),
    edge: String(f.edge ?? ''),
    tasks: readStringArray(f.tasks),
    status: status === 'approved' || status === 'rejected' ? status : 'pending',
    created_at: Number(f.created_at ?? 0),
  };
}

export function listAgencyRequests(store: SimStore): AgencyRequest[] {
  return store.listObjects('SimAgencyRequest', 200)
    .map((obj) => getAgencyRequest(store, String(obj.fields.id ?? '').replace(AGENCY_REQ_PREFIX, '')))
    .filter((r): r is AgencyRequest => r !== null);
}

export function countBusinessAdmins(store: SimStore, bizId: string): number {
  return store.listConnected(bizId, 'business_users')
    .filter((u) => String(u.fields.role ?? '').toUpperCase() === 'ADMIN')
    .length;
}

export function isBusinessAdmin(store: SimStore, bizId: string, userId: string): boolean {
  const direct = store.listConnected(bizId, 'business_users').find((u) => u.id === userId || u.fields.user_id === userId);
  return Boolean(direct && String(direct.fields.role ?? '').toUpperCase() === 'ADMIN');
}

export function findOwningBusiness(store: SimStore, assetId: string): GraphObject | null {
  const edges = ['owned_pages', 'owned_ad_accounts', 'owned_apps', 'owned_whatsapp_business_accounts', 'owned_instagram_accounts'];
  for (const biz of store.listObjects('Business', 200)) {
    for (const edge of edges) {
      if (store.listConnected(biz.id, edge).some((item) => item.id === assetId)) {
        return biz;
      }
    }
  }
  return null;
}

export function canAppAccessExternalAsset(
  store: SimStore,
  appId: string,
  userId: string | undefined,
  permission: string,
  targetAssetId: string,
): { allowed: boolean; reason?: string } {
  const mode = getAppMode(store, appId);
  if (mode === 'development') {
    const roles = getAppRoles(store, appId);
    if (!userId || !roles.some((r) => r.user === userId)) {
      return { allowed: false, reason: 'App is in Development mode and user has no app role' };
    }
    return { allowed: true };
  }
  const appObj = store.getObject(appId);
  const ownerBizId = typeof appObj?.fields.owner_business === 'string' ? appObj.fields.owner_business : undefined;
  const assetBiz = findOwningBusiness(store, targetAssetId);
  if (!ownerBizId || !assetBiz || assetBiz.id === ownerBizId) {
    return { allowed: true };
  }
  const perm = getAppPermissions(store, appId).find((p) => p.permission === permission);
  if (perm?.access_level === 'advanced' && perm.status === 'live') {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: `Advanced access for ${permission} is required to access assets owned by another business`,
  };
}
