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

export function pagePermissionError(permission: string): GraphError {
  return new GraphError({
    status: 403,
    code: 200,
    type: 'OAuthException',
    message: `(#200) Requires ${permission} permission to manage the object`,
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

export function assertCanReadPageField(ctx: RequestContext, page: GraphObject, field: string): void {
  // Reading restricted Page metadata with only `pages_messaging` must fail.
  // docs: pages-api/manage-pages.md, pages-api/overview.md
  const publicMetadata = new Set(['id', 'name', 'category', 'category_list', 'picture']);
  if (publicMetadata.has(field)) return;
  if (!ctx.token) {
    throw pageTokenRequiredError();
  }
  if (ctx.token.type === 'page' && ctx.token.pageId && ctx.token.pageId !== page.id) {
    throw pagePermissionError('pages_read_engagement');
  }
  if (!hasScope(ctx, 'pages_read_engagement') && !hasScope(ctx, 'pages_manage_metadata') && !hasScope(ctx, 'pages_read_user_engagement')) {
    throw pagePermissionError('pages_read_engagement');
  }
}
