// Pages API permissions, tasks, token checks and documented error codes.
// docs: pages-api/overview.md
// docs: pages-api/manage-pages.md
// docs: pages-api/error-codes.md
import { GraphError, unknownObject } from '../../core/errors.ts';
import type { GraphObject, RequestContext } from '../../core/types.ts';

export type PageTask =
  | 'ADVERTISE'
  | 'ANALYZE'
  | 'CREATE_CONTENT'
  | 'MANAGE'
  | 'MANAGE_LEADS'
  | 'MESSAGING'
  | 'MODERATE'
  | 'VIEW_MONETIZATION_INSIGHTS';

export const ALL_PAGE_TASKS: readonly PageTask[] = [
  'ANALYZE',
  'ADVERTISE',
  'MODERATE',
  'CREATE_CONTENT',
  'MANAGE',
  'MESSAGING',
  'MANAGE_LEADS',
  'VIEW_MONETIZATION_INSIGHTS',
];

export function pageTokenRequiredError(): GraphError {
  return new GraphError({
    status: 401,
    code: 190,
    subcode: 2069032,
    type: 'OAuthException',
    message: 'A Page access token is required for this call.',
  });
}

export function missingTaskError(task: PageTask): GraphError {
  return new GraphError({
    status: 403,
    code: 1,
    subcode: 2853006,
    type: 'OAuthException',
    message: `Viewer doesn't have permission to perform this action (requires ${task} task).`,
  });
}

export function pageReadEngagementRequiredError(): GraphError {
  // Observed on the real API, December 2026: reading Page nodes without pages_read_engagement returns 400 #100.
  return new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message: "(#100) Object does not exist, cannot be loaded due to missing permission or reviewable feature, or does not support this operation. This endpoint requires the 'pages_read_engagement' permission or the 'Page Public Content Access' feature or the 'Page Public Metadata Access' feature. Refer to https://developers.facebook.com/docs/apps/review/login-permissions#manage-pages, https://developers.facebook.com/docs/apps/review/feature#reference-PAGES_ACCESS and https://developers.facebook.com/docs/apps/review/feature#page-public-metadata-access for details.",
  });
}

export function pageFeedReadEngagementRequiredError(): GraphError {
  // Observed on the real API, December 2026: reading Page/feed without pages_read_engagement returns 400 #10.
  return new GraphError({
    status: 400,
    code: 10,
    type: 'OAuthException',
    message: "(#10) This endpoint requires the 'pages_read_engagement' permission or the 'Page Public Content Access' feature. Refer to https://developers.facebook.com/docs/apps/review/login-permissions#manage-pages and https://developers.facebook.com/docs/apps/review/feature#reference-PAGES_ACCESS for details.",
  });
}

export function pagePermissionError(permission: string): GraphError {
  return new GraphError({
    status: 403,
    code: 200,
    type: 'OAuthException',
    message: `(#200) Requires ${permission} permission to manage the object`,
  });
}

export function pagePermission283Error(permission: string): GraphError {
  // Observed on the real API, December 2026: POST /{page}/feed without pages_read_engagement returns 400 #283.
  return new GraphError({
    status: 400,
    code: 283,
    type: 'OAuthException',
    message: `(#283) Requires ${permission} permission to manage the object`,
  });
}

export function commentAsUserError(): GraphError {
  return new GraphError({
    status: 400,
    code: 1705,
    type: 'OAuthException',
    message: '(#1705) There was an error posting to this wall',
  });
}

export function pageInsightsFollowerError(): GraphError {
  return new GraphError({
    status: 400,
    code: 2874008,
    type: 'OAuthException',
    message: 'Facebook Page insights are only available for Pages with at least 100 Page followers.',
  });
}

export function resolvePageNode(ctx: RequestContext, idOrMe: string): GraphObject {
  const targetId = idOrMe === 'me'
    ? (ctx.token?.type === 'page' && ctx.token.pageId ? ctx.token.pageId : '')
    : idOrMe;
  if (!targetId) {
    throw pageTokenRequiredError();
  }
  const obj = ctx.store.getObject(targetId);
  if (!obj || obj.type !== 'Page') {
    throw unknownObject(targetId);
  }
  return obj;
}

export function hasScope(ctx: RequestContext, scope: string): boolean {
  const token = ctx.token;
  if (!token) return false;
  if (token.type === 'app' || token.scopes.includes('*')) return true;
  return token.scopes.includes(scope);
}

export function getUserTasksForPage(page: GraphObject, userId?: string): string[] {
  const roleMap = page.fields.page_roles;
  if (roleMap && typeof roleMap === 'object' && !Array.isArray(roleMap) && userId) {
    const tasks = (roleMap as Record<string, unknown>)[userId];
    if (Array.isArray(tasks)) return tasks.map(String);
  }
  if (Array.isArray(page.fields.tasks)) {
    return page.fields.tasks.map(String);
  }
  return [...ALL_PAGE_TASKS];
}

export function assertPageAccess(
  ctx: RequestContext,
  page: GraphObject,
  options: {
    requirePageToken?: boolean;
    anyScopes?: readonly string[];
    anyTasks?: readonly PageTask[];
  },
): void {
  const token = ctx.token;
  if (!token) {
    throw pageTokenRequiredError();
  }
  if (options.requirePageToken && token.type !== 'page' && token.type !== 'system_user') {
    throw pageTokenRequiredError();
  }
  if (token.type === 'page' && token.pageId && token.pageId !== page.id) {
    throw pagePermissionError(options.anyScopes?.[0] ?? 'pages_read_engagement');
  }
  if (options.anyScopes && options.anyScopes.length > 0) {
    const ok = options.anyScopes.some((s) => hasScope(ctx, s));
    if (!ok) {
      throw pagePermissionError(options.anyScopes[0]!);
    }
  }
  if (options.anyTasks && options.anyTasks.length > 0 && token.type !== 'app' && !token.scopes.includes('*')) {
    const tasks = getUserTasksForPage(page, token.userId);
    if (!options.anyTasks.some((t) => tasks.includes(t))) {
      throw missingTaskError(options.anyTasks[0]!);
    }
  }
}

export function assertCanReadPage(ctx: RequestContext, page: GraphObject): void {
  // Observed on the real API, December 2026: GET /{page} (even default fields or id,name,category)
  // and GET /me with a Page token require pages_read_engagement; pages_manage_metadata alone is denied.
  if (!ctx.token) {
    throw pageTokenRequiredError();
  }
  if (ctx.token.type === 'page' && ctx.token.pageId && ctx.token.pageId !== page.id) {
    throw pageReadEngagementRequiredError();
  }
  if (!hasScope(ctx, 'pages_read_engagement') && !hasScope(ctx, 'pages_read_user_engagement')) {
    throw pageReadEngagementRequiredError();
  }
}

export function assertCanReadPageField(ctx: RequestContext, page: GraphObject, _field: string): void {
  assertCanReadPage(ctx, page);
}
