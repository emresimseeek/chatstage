// Pages API feed, posts, photos, comments and `feed` webhook emission.
// docs: pages-api/posts.md
// docs: pages-api/comments-mentions.md
// docs: pages-api/webhooks-for-pages.md
import { invalidParameter, missingParameter, unknownObject } from '../../core/errors.ts';
import { parseFields } from '../../core/fields.ts';
import { paginate, parsePagingParams } from '../../core/paging.ts';
import type { GraphObject, OutgoingResponse, RequestContext, SimContext } from '../../core/types.ts';
import {
  assertPageAccess,
  commentAsUserError,
  hasScope,
  pageFeedReadEngagementRequiredError,
  pagePermission283Error,
  pageTokenRequiredError,
  resolvePageNode,
} from './permissions.ts';

const MIN_SCHEDULE_OFFSET_SEC = 10 * 60;
const MAX_SCHEDULE_OFFSET_SEC = 30 * 24 * 60 * 60;

function formatGraphTime(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+0000');
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function parseScheduledTimeSec(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.floor(raw);
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) return Math.floor(parsed / 1000);
  }
  throw invalidParameter('Invalid scheduled_publish_time', 'scheduled_publish_time');
}

function serializePost(obj: GraphObject, rawFields: string | null): Record<string, unknown> {
  const selections = parseFields(rawFields ?? undefined);
  if (selections.length === 0) {
    return {
      id: obj.id,
      created_time: formatGraphTime(obj.created),
      ...(typeof obj.fields.message === 'string' ? { message: obj.fields.message } : {}),
    };
  }
  const out: Record<string, unknown> = { id: obj.id };
  for (const sel of selections) {
    if (sel.name === 'id') out.id = obj.id;
    else if (sel.name === 'created_time') out.created_time = formatGraphTime(obj.created);
    else if (sel.name === 'updated_time') out.updated_time = formatGraphTime(obj.updated);
    else if (sel.name === 'permalink_url') out.permalink_url = `https://www.facebook.com/${obj.id}`;
    else if (Object.hasOwn(obj.fields, sel.name)) out[sel.name] = obj.fields[sel.name];
  }
  return out;
}

function serializeComment(obj: GraphObject, rawFields: string | null): Record<string, unknown> {
  const selections = parseFields(rawFields ?? undefined);
  if (selections.length === 0) {
    return {
      id: obj.id,
      created_time: formatGraphTime(obj.created),
      ...(typeof obj.fields.message === 'string' ? { message: obj.fields.message } : {}),
    };
  }
  const out: Record<string, unknown> = { id: obj.id };
  for (const sel of selections) {
    if (sel.name === 'id') out.id = obj.id;
    else if (sel.name === 'created_time') out.created_time = formatGraphTime(obj.created);
    else if (Object.hasOwn(obj.fields, sel.name)) out[sel.name] = obj.fields[sel.name];
  }
  return out;
}

export async function emitPageFeedWebhook(
  ctx: SimContext,
  pageId: string,
  value: Record<string, unknown>,
): Promise<void> {
  const subscribed = ctx.store.getSubscribedApps(pageId);
  const nowSec = ctx.clock.nowSeconds();
  for (const entry of subscribed) {
    if (!entry.subscribedFields.includes('feed')) continue;
    await ctx.webhooks.dispatch({
      object: 'page',
      objectId: pageId,
      field: 'feed',
      appId: entry.appId,
      payload: {
        object: 'page',
        entry: [
          {
            id: pageId,
            time: nowSec,
            changes: [{ field: 'feed', value }],
          },
        ],
      },
    });
  }
}

function assertCanReadPageFeed(ctx: RequestContext, page: GraphObject): void {
  if (!ctx.token) throw pageTokenRequiredError();
  if (!hasScope(ctx, 'pages_read_engagement') && !hasScope(ctx, 'pages_read_user_engagement')) {
    throw pageFeedReadEngagementRequiredError();
  }
  assertPageAccess(ctx, page, { anyScopes: ['pages_read_engagement', 'pages_read_user_engagement'] });
}

export async function handlePageFeed(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): Promise<OutgoingResponse> {
  const page = resolvePageNode(ctx, pathParams.id ?? 'me');
  if (ctx.req.method === 'GET') {
    assertCanReadPageFeed(ctx, page);
    const includeHidden = ctx.req.query.get('include_hidden') === 'true';
    const rawFields = ctx.req.query.get('fields') ?? asNonEmptyString(ctx.req.params.fields) ?? null;
    const posts = ctx.store.listConnected(page.id, 'feed')
      .filter((o) => o.type === 'PagePost' && (includeHidden || o.fields.is_hidden !== true))
      .sort((a, b) => b.created - a.created);
    const paging = parsePagingParams(ctx.req.query, ctx.req.params);
    const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
    return {
      status: 200,
      body: paginate(posts.map((p) => serializePost(p, rawFields)), paging, baseUrl, ctx.req.query),
    };
  }

  if (ctx.req.method === 'POST') {
    if (ctx.token && (ctx.token.type === 'page' || ctx.token.type === 'system_user') && !hasScope(ctx, 'pages_read_engagement')) {
      throw pagePermission283Error('pages_read_engagement');
    }
    assertPageAccess(ctx, page, {
      requirePageToken: true,
      anyScopes: ['pages_manage_posts'],
      anyTasks: ['CREATE_CONTENT', 'MANAGE', 'MODERATE'],
    });
    const message = asNonEmptyString(ctx.req.params.message);
    const link = asNonEmptyString(ctx.req.params.link);
    if (!message && !link) {
      throw missingParameter('message');
    }
    const published = ctx.req.params.published !== false && ctx.req.params.published !== 'false';
    const scheduledSec = parseScheduledTimeSec(ctx.req.params.scheduled_publish_time);
    if (!published && scheduledSec !== null) {
      const nowSec = ctx.clock.nowSeconds();
      if (scheduledSec < nowSec + MIN_SCHEDULE_OFFSET_SEC || scheduledSec > nowSec + MAX_SCHEDULE_OFFSET_SEC) {
        throw invalidParameter('scheduled_publish_time must be between 10 minutes and 30 days from now', 'scheduled_publish_time');
      }
    }

    const postId = `${page.id}_${ctx.ids.nextId()}`;
    const now = ctx.clock.nowMs();
    const post: GraphObject = {
      id: postId,
      type: 'PagePost',
      fields: {
        id: postId,
        page_id: page.id,
        from: { id: page.id, name: page.fields.name },
        ...(message ? { message } : {}),
        ...(link ? { link } : {}),
        published,
        is_published: published,
        is_hidden: false,
        ...(scheduledSec !== null ? { scheduled_publish_time: scheduledSec } : {}),
        ...(ctx.req.params.targeting ? { targeting: ctx.req.params.targeting } : {}),
        ...(ctx.req.params.feed_targeting ? { feed_targeting: ctx.req.params.feed_targeting } : {}),
        created_by_app_id: ctx.app?.id ?? ctx.token?.appId ?? '',
      },
      created: now,
      updated: now,
      deleted: false,
    };
    ctx.store.putObject(post);
    ctx.store.connect(page.id, 'feed', postId);
    ctx.store.connect(page.id, 'posts', postId);
    if (published) {
      ctx.store.connect(page.id, 'published_posts', postId);
      await emitPageFeedWebhook(ctx, page.id, {
        from: { id: page.id, name: page.fields.name },
        item: 'post',
        post_id: postId,
        verb: 'add',
        created_time: ctx.clock.nowSeconds(),
        is_hidden: false,
        ...(message ? { message } : {}),
        ...(link ? { link } : {}),
      });
    }
    return { status: 200, body: { id: postId } };
  }

  throw invalidParameter(`Unsupported method ${ctx.req.method}`);
}

export async function handlePagePhotos(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): Promise<OutgoingResponse> {
  const page = resolvePageNode(ctx, pathParams.id ?? 'me');
  if (ctx.req.method === 'GET') {
    assertCanReadPageFeed(ctx, page);
    const photos = ctx.store.listConnected(page.id, 'photos').filter((o) => o.type === 'Photo');
    const paging = parsePagingParams(ctx.req.query, ctx.req.params);
    const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
    return {
      status: 200,
      body: paginate(
        photos.map((ph) => ({ id: ph.id, created_time: formatGraphTime(ph.created), ...(ph.fields.caption ? { caption: ph.fields.caption } : {}) })),
        paging,
        baseUrl,
        ctx.req.query,
      ),
    };
  }

  if (ctx.req.method === 'POST') {
    if (ctx.token && (ctx.token.type === 'page' || ctx.token.type === 'system_user') && !hasScope(ctx, 'pages_read_engagement')) {
      throw pagePermission283Error('pages_read_engagement');
    }
    assertPageAccess(ctx, page, {
      requirePageToken: true,
      anyScopes: ['pages_manage_posts'],
      anyTasks: ['CREATE_CONTENT', 'MANAGE', 'MODERATE'],
    });
    const url = asNonEmptyString(ctx.req.params.url);
    const file = ctx.req.files[0];
    if (!url && !file) {
      throw missingParameter('url');
    }
    const caption = asNonEmptyString(ctx.req.params.caption ?? ctx.req.params.message);
    const published = ctx.req.params.published !== false && ctx.req.params.published !== 'false';
    const photoId = ctx.ids.nextId();
    const postId = `${page.id}_${ctx.ids.nextId()}`;
    const now = ctx.clock.nowMs();
    ctx.store.putObject({
      id: photoId,
      type: 'Photo',
      fields: {
        id: photoId,
        page_id: page.id,
        ...(url ? { source: url, url } : {}),
        ...(caption ? { name: caption, caption } : {}),
        published,
      },
      created: now,
      updated: now,
      deleted: false,
    });
    ctx.store.connect(page.id, 'photos', photoId);

    ctx.store.putObject({
      id: postId,
      type: 'PagePost',
      fields: {
        id: postId,
        page_id: page.id,
        from: { id: page.id, name: page.fields.name },
        ...(caption ? { message: caption } : {}),
        ...(url ? { full_picture: url } : {}),
        photo_id: photoId,
        published,
        is_published: published,
        is_hidden: false,
        created_by_app_id: ctx.app?.id ?? ctx.token?.appId ?? '',
      },
      created: now,
      updated: now,
      deleted: false,
    });
    ctx.store.connect(page.id, 'feed', postId);
    ctx.store.connect(page.id, 'posts', postId);
    if (published) {
      ctx.store.connect(page.id, 'published_posts', postId);
      await emitPageFeedWebhook(ctx, page.id, {
        from: { id: page.id, name: page.fields.name },
        item: 'photo',
        photo_id: photoId,
        post_id: postId,
        verb: 'add',
        created_time: ctx.clock.nowSeconds(),
        is_hidden: false,
        ...(caption ? { message: caption } : {}),
        ...(url ? { link: url } : {}),
      });
    }
    return { status: 200, body: { id: photoId, post_id: postId } };
  }

  throw invalidParameter(`Unsupported method ${ctx.req.method}`);
}

export async function handleCommentsEdge(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): Promise<OutgoingResponse> {
  const targetId = pathParams.id ?? '';
  const target = ctx.store.getObject(targetId);
  if (!target || (target.type !== 'PagePost' && target.type !== 'Comment' && target.type !== 'Photo')) {
    throw unknownObject(targetId);
  }
  const pageId = String(target.fields.page_id ?? '');
  const page = ctx.store.getObject(pageId);
  if (!page) throw unknownObject(pageId);

  if (ctx.req.method === 'GET') {
    assertCanReadPageFeed(ctx, page);
    const rawFields = ctx.req.query.get('fields') ?? asNonEmptyString(ctx.req.params.fields) ?? null;
    const comments = ctx.store.listConnected(target.id, 'comments')
      .filter((o) => o.type === 'Comment');
    const paging = parsePagingParams(ctx.req.query, ctx.req.params);
    const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
    return {
      status: 200,
      body: paginate(comments.map((c) => serializeComment(c, rawFields)), paging, baseUrl, ctx.req.query),
    };
  }

  if (ctx.req.method === 'POST') {
    if (ctx.token?.type === 'user') {
      throw commentAsUserError();
    }
    assertPageAccess(ctx, page, {
      requirePageToken: true,
      anyScopes: ['pages_manage_engagement'],
      anyTasks: ['MODERATE', 'CREATE_CONTENT'],
    });
    if (page.fields.is_published === false) {
      throw invalidParameter('Cannot comment on an unpublished Page');
    }
    const message = asNonEmptyString(ctx.req.params.message);
    if (!message) {
      throw missingParameter('message');
    }
    const commentId = `${target.id}_${ctx.ids.nextId()}`;
    const now = ctx.clock.nowMs();
    const postId = target.type === 'PagePost' ? target.id : String(target.fields.post_id ?? target.id);
    const parentId = target.type === 'Comment' ? target.id : postId;
    const comment: GraphObject = {
      id: commentId,
      type: 'Comment',
      fields: {
        id: commentId,
        page_id: page.id,
        post_id: postId,
        parent_id: parentId,
        from: { id: page.id, name: page.fields.name },
        message,
        is_hidden: false,
      },
      created: now,
      updated: now,
      deleted: false,
    };
    ctx.store.putObject(comment);
    ctx.store.connect(target.id, 'comments', commentId);
    await emitPageFeedWebhook(ctx, page.id, {
      from: { id: page.id, name: page.fields.name },
      item: 'comment',
      comment_id: commentId,
      parent_id: parentId,
      post_id: postId,
      verb: 'add',
      created_time: ctx.clock.nowSeconds(),
      is_hidden: false,
      message,
    });
    return { status: 200, body: { id: commentId } };
  }

  throw invalidParameter(`Unsupported method ${ctx.req.method}`);
}

export function createPagePostUpdateHook(ctx: RequestContext, obj: GraphObject): void {
  const creatorApp = typeof obj.fields.created_by_app_id === 'string' ? obj.fields.created_by_app_id : '';
  const callerApp = ctx.app?.id ?? ctx.token?.appId ?? '';
  if (creatorApp && callerApp && creatorApp !== callerApp) {
    throw invalidParameter('An app can only update a Page post if the post was made using that app.');
  }
  const pageId = String(obj.fields.page_id ?? '');
  const page = ctx.store.getObject(pageId);
  if (page) {
    assertPageAccess(ctx, page, {
      requirePageToken: true,
      anyScopes: ['pages_manage_posts'],
      anyTasks: ['CREATE_CONTENT', 'MANAGE', 'MODERATE'],
    });
  }
}

export function createPagePostDeleteHook(ctx: RequestContext, obj: GraphObject): void {
  const pageId = String(obj.fields.page_id ?? '');
  const page = ctx.store.getObject(pageId);
  if (page) {
    assertPageAccess(ctx, page, {
      requirePageToken: true,
      anyScopes: ['pages_manage_posts'],
      anyTasks: ['CREATE_CONTENT', 'MANAGE', 'MODERATE'],
    });
  }
}
