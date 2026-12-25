// Pages API management endpoints: settings, roles, ratings, blocked users and control helpers.
// docs: pages-api/manage-pages.md
// docs: pages-api/overview.md
import { GraphError, invalidParameter, localizedErrorText, missingParameter, resolveLocale } from '../../core/errors.ts';
import type { OutgoingResponse, RequestContext, Route } from '../../core/types.ts';
import { emitPageFeedWebhook } from './feed.ts';
import { assertPageAccess, getUserTasksForPage, resolvePageNode } from './permissions.ts';

export const DEFAULT_PAGE_SETTINGS: Record<string, boolean> = {
  USERS_CAN_POST: true,
  USERS_CAN_MESSAGE: true,
  USERS_CAN_POST_PHOTOS: true,
  USERS_CAN_TAG_PHOTOS: true,
  SHOW_RECENT_POSTS_BY_OTHERS: true,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function parseBool(value: unknown): boolean {
  return value === true || value === 'true';
}

export function handlePageSettings(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const page = resolvePageNode(ctx, pathParams.id ?? 'me');
  assertPageAccess(ctx, page, {
    requirePageToken: true,
    anyScopes: ['pages_manage_metadata'],
    anyTasks: ['MANAGE'],
  });
  const stored = isRecord(page.fields.page_settings)
    ? { ...DEFAULT_PAGE_SETTINGS, ...(page.fields.page_settings as Record<string, boolean>) }
    : { ...DEFAULT_PAGE_SETTINGS };

  if (ctx.req.method === 'GET') {
    const data = Object.entries(stored).map(([setting, value]) => ({ setting, value }));
    return { status: 200, body: { data } };
  }

  if (ctx.req.method === 'POST') {
    let option = ctx.req.params.option;
    if (typeof option === 'string') {
      try {
        option = JSON.parse(option) as unknown;
      } catch {
        throw invalidParameter('Invalid JSON in option', 'option');
      }
    }
    if (!isRecord(option)) {
      throw missingParameter('option');
    }
    for (const [key, val] of Object.entries(option)) {
      if (!Object.hasOwn(DEFAULT_PAGE_SETTINGS, key)) {
        throw invalidParameter(`Unknown page setting: ${key}`, 'option');
      }
      stored[key] = parseBool(val);
    }
    ctx.store.putObject({
      ...page,
      fields: { ...page.fields, page_settings: stored },
      updated: ctx.clock.nowMs(),
    });
    return { status: 200, body: { success: true } };
  }

  throw invalidParameter(`Unsupported method ${ctx.req.method}`);
}

export function handlePageRoles(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const page = resolvePageNode(ctx, pathParams.id ?? 'me');
  assertPageAccess(ctx, page, {
    anyScopes: ['pages_manage_metadata', 'pages_show_list'],
    anyTasks: ['MANAGE'],
  });
  const admins = ctx.store.listObjects('User', 100).filter((u) => {
    const pages = ctx.store.listConnected(u.id, 'accounts');
    return pages.some((p) => p.id === page.id);
  });
  const data = admins.map((u) => ({
    name: u.fields.name,
    id: u.id,
    tasks: getUserTasksForPage(page, u.id),
  }));
  return { status: 200, body: { data } };
}

export function handlePageRatings(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const page = resolvePageNode(ctx, pathParams.id ?? 'me');
  // Observed on real API: /{page}/ratings requires pages_read_user_content (400 code 283).
  if (ctx.token && ctx.token.type !== 'app' && !ctx.token.scopes.includes('*') && !ctx.token.scopes.includes('pages_read_user_content')) {
    throw new GraphError({
      status: 400,
      code: 283,
      type: 'OAuthException',
      message: '(#283) Requires pages_read_user_content permission to manage the object',
    });
  }
  const ratings = ctx.store.listConnected(page.id, 'ratings').map((r) => ({
    created_time: Math.floor(r.created / 1000),
    recommendation_type: r.fields.recommendation_type ?? 'positive',
    review_text: r.fields.review_text ?? '',
    reviewer: r.fields.reviewer,
  }));
  return { status: 200, body: { data: ratings } };
}

export function handlePageTabs(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  resolvePageNode(ctx, pathParams.id ?? 'me');
  const isTr = resolveLocale(ctx.req) === 'tr';
  // docs: pages-api/error-codes.md (200/2069033); observed on real API for New Pages Experience.
  throw new GraphError({
    status: 400,
    code: 200,
    subcode: 2069033,
    type: 'OAuthException',
    message: 'Permissions error',
    userTitle: isTr ? 'Yeni Sayfa Deneyiminde Kullanılamayan Özellik' : 'Feature Not Available on New Pages Experience',
    userMessage: isTr
      ? "Bu API'nin ilgili kullanıcı arayüzü özelliği kullanımdan kaldırıldı veya yeni Sayfalar deneyimi için mevcut değil."
      : 'The corresponding UI feature of this API is deprecated or not available for the new Pages experience.',
  });
}

export function handlePageBlocked(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const page = resolvePageNode(ctx, pathParams.id ?? 'me');
  assertPageAccess(ctx, page, {
    requirePageToken: true,
    anyScopes: ['pages_manage_metadata', 'pages_messaging'],
    anyTasks: ['MODERATE', 'MANAGE'],
  });

  if (ctx.req.method === 'GET') {
    const blocked = ctx.store.listConnected(page.id, 'blocked').map((u) => ({
      id: u.id,
      name: u.fields.name,
    }));
    return { status: 200, body: { data: blocked } };
  }

  const userId = asNonEmptyString(
    ctx.req.params.user ?? ctx.req.params.psid ?? ctx.req.params.uid ?? ctx.req.query.get('user') ?? ctx.req.query.get('uid'),
  );
  if (!userId) {
    throw missingParameter('user');
  }
  const userObj = ctx.store.getObject(userId);

  if (ctx.req.method === 'POST') {
    if (userObj) {
      ctx.store.putObject({
        ...userObj,
        fields: { ...userObj.fields, messenger_blocked: true },
        updated: ctx.clock.nowMs(),
      });
      ctx.store.connect(page.id, 'blocked', userObj.id);
    }
    return { status: 200, body: { [userId]: true } };
  }

  if (ctx.req.method === 'DELETE') {
    if (userObj) {
      ctx.store.putObject({
        ...userObj,
        fields: { ...userObj.fields, messenger_blocked: false },
        updated: ctx.clock.nowMs(),
      });
      ctx.store.disconnect(page.id, 'blocked', userObj.id);
    }
    return { status: 200, body: { [userId]: true } };
  }

  throw invalidParameter(`Unsupported method ${ctx.req.method}`);
}

const VALID_PAGE_INSIGHT_METRICS = new Set([
  'page_impressions',
  'page_impressions_unique',
  'page_impressions_paid',
  'page_impressions_organic',
  'page_post_engagements',
  'page_engaged_users',
  'page_fans',
  'page_fan_adds',
  'page_fan_removes',
  'page_follows',
  'page_views_total',
  'page_actions_post_reactions_total',
  'page_video_views',
  'page_daily_follows',
  'page_daily_follows_unique',
  'page_daily_unfollows_unique',
  'page_media_view',
  'page_total_actions',
  'page_messages_active_threads_unique',
  'page_messages_new_conversations_unique',
  'page_messages_blocked_conversations_unique',
  'page_messages_reported_conversations_unique',
]);

export function handlePageInsights(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const page = resolvePageNode(ctx, pathParams.id ?? 'me');
  // Observed on real API (December 2026): missing metric check runs before pages_read_engagement permission check.
  const metric = asNonEmptyString(ctx.req.query.get('metric') ?? ctx.req.params.metric);
  if (!metric) {
    const locale = resolveLocale(ctx.req);
    throw new GraphError({
      status: 400,
      code: 3001,
      subcode: 1504028,
      type: 'OAuthException',
      message: 'Invalid query',
      userTitle: localizedErrorText('no_metric_specified_title', locale),
      userMessage: localizedErrorText('no_metric_specified_msg', locale),
      isTransient: true,
    });
  }
  const metrics = metric.split(',').map((m) => m.trim()).filter(Boolean);
  for (const m of metrics) {
    if (!VALID_PAGE_INSIGHT_METRICS.has(m)) {
      throw invalidParameter('The value must be a valid insights metric');
    }
  }
  assertPageAccess(ctx, page, {
    anyScopes: ['pages_read_engagement', 'read_insights'],
  });
  return { status: 200, body: { data: [] } };
}

export const pagesControlRoutes: Route[] = [
  {
    method: 'POST',
    pattern: '/:pageId/feed/visitor-post',
    public: true,
    handler: async (ctx, pathParams) => {
      const pageId = pathParams.pageId ?? '';
      const page = ctx.store.getObject(pageId);
      if (!page || page.type !== 'Page') {
        return { status: 404, body: { error: { code: 'not_found', message: `Page '${pageId}' not found` } } };
      }
      const fromId = asNonEmptyString(ctx.req.params.from_id) ?? ctx.ids.nextId();
      const fromName = asNonEmptyString(ctx.req.params.from_name) ?? 'Visitor Example';
      const message = asNonEmptyString(ctx.req.params.message) ?? '';
      const postId = `${page.id}_${ctx.ids.nextId()}`;
      const now = ctx.clock.nowMs();
      ctx.store.putObject({
        id: postId,
        type: 'PagePost',
        fields: { id: postId, page_id: page.id, from: { id: fromId, name: fromName }, message, is_hidden: false, is_published: true },
        created: now,
        updated: now,
        deleted: false,
      });
      ctx.store.connect(page.id, 'feed', postId);
      await emitPageFeedWebhook(ctx, page.id, {
        from: { id: fromId, name: fromName },
        item: 'post',
        post_id: postId,
        verb: 'add',
        created_time: ctx.clock.nowSeconds(),
        is_hidden: false,
        message,
      });
      return { status: 201, body: { id: postId, from_id: fromId } };
    },
  },
  {
    method: 'POST',
    pattern: '/:pageId/posts/:postId/comments',
    public: true,
    handler: async (ctx, pathParams) => {
      const pageId = pathParams.pageId ?? '';
      const postId = pathParams.postId ?? '';
      const page = ctx.store.getObject(pageId);
      const post = ctx.store.getObject(postId);
      if (!page || !post) {
        return { status: 404, body: { error: { code: 'not_found', message: 'Page or post not found' } } };
      }
      const fromId = asNonEmptyString(ctx.req.params.from_id) ?? ctx.ids.nextId();
      const fromName = asNonEmptyString(ctx.req.params.from_name) ?? 'Visitor Example';
      const message = asNonEmptyString(ctx.req.params.message) ?? '';
      const commentId = `${postId}_${ctx.ids.nextId()}`;
      const now = ctx.clock.nowMs();
      ctx.store.putObject({
        id: commentId,
        type: 'Comment',
        fields: { id: commentId, page_id: page.id, post_id: postId, parent_id: postId, from: { id: fromId, name: fromName }, message, is_hidden: false },
        created: now,
        updated: now,
        deleted: false,
      });
      ctx.store.connect(postId, 'comments', commentId);
      await emitPageFeedWebhook(ctx, page.id, {
        from: { id: fromId, name: fromName },
        item: 'comment',
        comment_id: commentId,
        parent_id: postId,
        post_id: postId,
        verb: 'add',
        created_time: ctx.clock.nowSeconds(),
        is_hidden: false,
        message,
      });
      return { status: 201, body: { id: commentId, from_id: fromId } };
    },
  },
];
