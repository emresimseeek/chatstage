// Instagram Account, Media, Containers, Content Publishing and Comment Moderation.
// docs: instagram-platform/content-publishing.md
// docs: instagram-platform/comment-moderation.md
// docs: instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit.md
// docs: instagram-platform/instagram-graph-api/reference/ig-media/comments.md
// docs: instagram-platform/instagram-graph-api/reference/ig-comment.md
import { invalidParameter, missingParameter, unknownObject } from '../../core/errors.ts';
import { parseFields } from '../../core/fields.ts';
import { paginate, parsePagingParams } from '../../core/paging.ts';
import type { GraphObject, NodeHooks, OutgoingResponse, RequestContext } from '../../core/types.ts';
import { resolvePublicBaseUrl, toAbsoluteUrl } from '../../core/url.ts';
import {
  assertBasicScope,
  assertCommentsScope,
  assertFacebookLoginOnly,
  assertPublishScope,
  resolveIgTarget,
} from './auth.ts';
import {
  igCaptionTooLong,
  igCarouselCountInvalid,
  igContainerNotFound,
  igInvalidMediaUrl,
  igMediaExpired,
  igMediaNotFound,
  igMediaNotReady,
  igQuotaExceeded,
  igTagLimitExceeded,
  igUnknownMediaType,
} from './errors.ts';
import {
  countContainerEventsSince,
  countPublishEventsSince,
  getIgSettings,
  recordContainerEvent,
  recordPublishEvent,
} from './store.ts';
import {
  MAX_CAPTION_CHARS,
  MAX_CONTAINERS_PER_DAY,
  MAX_HASHTAGS_PER_CAPTION,
  MAX_SPONSORS_PER_POST,
  MAX_USER_TAGS_PER_MEDIA,
  MS_24_HOURS,
} from './types.ts';

const VALID_MEDIA_TYPES = new Set(['IMAGE', 'VIDEO', 'REELS', 'STORIES', 'CAROUSEL']);

function asStr(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function isoTime(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+0000');
}

function parseListParam(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean);
      } catch {
        return [];
      }
    }
    return trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

function validateCaption(caption: string): void {
  if (caption.length > MAX_CAPTION_CHARS) {
    throw igCaptionTooLong(caption.length, MAX_CAPTION_CHARS);
  }
  const hashtags = caption.match(/#[A-Za-z0-9_]+/g) ?? [];
  if (hashtags.length > MAX_HASHTAGS_PER_CAPTION) {
    throw invalidParameter(`Caption exceeds maximum of ${String(MAX_HASHTAGS_PER_CAPTION)} hashtags`, 'caption');
  }
  const mentions = caption.match(/@[A-Za-z0-9_.]+/g) ?? [];
  if (mentions.length > MAX_USER_TAGS_PER_MEDIA) {
    throw igTagLimitExceeded(MAX_USER_TAGS_PER_MEDIA);
  }
}

function serializeObjectFields(ctx: RequestContext, obj: GraphObject, defaultFields: readonly string[]): Record<string, unknown> {
  const fieldsParam = ctx.req.query.get('fields');
  const selections = fieldsParam ? parseFields(fieldsParam) : defaultFields.map((name) => ({ name, modifiers: [] }));
  const out: Record<string, unknown> = { id: obj.id };
  for (const sel of selections) {
    if (sel.name === 'id') continue;
    if (sel.name === 'timestamp' && obj.fields.timestamp === undefined) {
      out.timestamp = isoTime(obj.created);
    } else if (sel.name === 'owner' && typeof obj.fields.owner_id === 'string') {
      out.owner = { id: obj.fields.owner_id };
    } else if (Object.hasOwn(obj.fields, sel.name)) {
      const val = obj.fields[sel.name];
      if ((sel.name === 'media_url' || sel.name === 'thumbnail_url' || sel.name === 'profile_picture_url') && typeof val === 'string' && val.length > 0) {
        out[sel.name] = toAbsoluteUrl(ctx, val, { req: ctx.req });
      } else {
        out[sel.name] = val;
      }
    }
  }
  return out;
}

export function handleListUserMedia(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const target = resolveIgTarget(ctx, pathParams.id ?? 'me');
  assertBasicScope(ctx, target.loginMode);
  const items = ctx.store
    .listConnected(target.igUser.id, 'media')
    .filter((m) => m.fields.media_product_type !== 'STORY')
    .sort((a, b) => b.created - a.created);
  const serialized = items.map((m) => serializeObjectFields(ctx, m, ['id', 'caption', 'media_type', 'media_product_type', 'media_url', 'permalink', 'timestamp']));
  const pagingInput = parsePagingParams(ctx.req.query, ctx.req.params);
  const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
  return { status: 200, body: paginate(serialized, pagingInput, baseUrl, ctx.req.query) };
}

export function handleListUserStories(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const target = resolveIgTarget(ctx, pathParams.id ?? 'me');
  assertBasicScope(ctx, target.loginMode);
  const now = ctx.clock.nowMs();
  const items = ctx.store.listConnected(target.igUser.id, 'media')
    .filter((m) => m.fields.media_product_type === 'STORY' && m.created >= now - MS_24_HOURS && m.created <= now);
  return {
    status: 200,
    body: {
      data: items.map((m) => serializeObjectFields(ctx, m, ['id', 'media_type', 'media_url', 'timestamp'])),
    },
  };
}

function validateCarouselChildren(ctx: RequestContext, rawChildren: unknown, maxItems: number): string[] {
  const childrenIds = parseListParam(rawChildren);
  if (childrenIds.length < 2 || childrenIds.length > maxItems) {
    throw igCarouselCountInvalid(maxItems);
  }
  for (const childId of childrenIds) {
    const child = ctx.store.getObject(childId);
    if (!child || child.type !== 'IGContainer') throw igContainerNotFound(childId);
    if (child.fields.container_media_type === 'REELS') {
      throw invalidParameter('Reels cannot appear in carousels', 'children');
    }
  }
  return childrenIds;
}

export function handleCreateContainer(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const target = resolveIgTarget(ctx, pathParams.id ?? 'me');
  assertPublishScope(ctx, target.loginMode);

  if (countContainerEventsSince(ctx, target.igUser.id, ctx.clock.nowMs() - MS_24_HOURS) >= MAX_CONTAINERS_PER_DAY) {
    throw invalidParameter(`Daily container limit (${String(MAX_CONTAINERS_PER_DAY)}) reached`);
  }

  const mediaType = asStr(ctx.req.params.media_type)?.toUpperCase() ?? 'IMAGE';
  if (!VALID_MEDIA_TYPES.has(mediaType)) throw igUnknownMediaType(mediaType);

  const isCarouselItem = ctx.req.params.is_carousel_item === true || ctx.req.params.is_carousel_item === 'true';
  const caption = typeof ctx.req.params.caption === 'string' ? ctx.req.params.caption : undefined;
  if (caption !== undefined) validateCaption(caption);

  const imageUrl = asStr(ctx.req.params.image_url);
  const videoUrl = asStr(ctx.req.params.video_url);
  const uploadType = asStr(ctx.req.params.upload_type);
  const isAiGenerated = ctx.req.params.is_ai_generated === true || ctx.req.params.is_ai_generated === 'true';
  if (isAiGenerated && isCarouselItem) {
    throw invalidParameter('is_ai_generated cannot be set on carousel child containers', 'is_ai_generated');
  }

  const sponsors = parseListParam(ctx.req.params.branded_content_sponsor_ids);
  if (sponsors.length > MAX_SPONSORS_PER_POST) {
    throw invalidParameter(`Maximum number of sponsors exceeded. Limit is ${String(MAX_SPONSORS_PER_POST)} per post.`, 'branded_content_sponsor_ids');
  }
  if (sponsors.includes(target.igUser.id)) {
    throw invalidParameter('Cannot tag yourself as sponsor.', 'branded_content_sponsor_ids');
  }

  const settings = getIgSettings(ctx);
  let childrenIds: string[] = [];
  if (mediaType === 'CAROUSEL') {
    childrenIds = validateCarouselChildren(ctx, ctx.req.params.children, settings.carousel_max);
  } else if (uploadType === 'resumable') {
    assertFacebookLoginOnly(ctx, 'Resumable upload');
  } else if (mediaType === 'IMAGE' && !imageUrl) {
    throw igInvalidMediaUrl('');
  } else if ((mediaType === 'VIDEO' || mediaType === 'REELS') && !videoUrl) {
    throw igInvalidMediaUrl('');
  } else if (mediaType === 'STORIES' && !imageUrl && !videoUrl) {
    throw igInvalidMediaUrl('');
  }

  const containerId = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const isResumable = uploadType === 'resumable';
  const statusCode = isResumable ? 'IN_PROGRESS' : (mediaType === 'VIDEO' || mediaType === 'REELS') ? settings.container_initial_status : 'FINISHED';

  const container: GraphObject = {
    id: containerId,
    type: 'IGContainer',
    fields: {
      id: containerId, owner_id: target.igUser.id, container_media_type: mediaType, is_carousel_item: isCarouselItem,
      children: childrenIds, caption, alt_text: asStr(ctx.req.params.alt_text), image_url: imageUrl, video_url: videoUrl,
      is_ai_generated: isAiGenerated, is_paid_partnership: sponsors.length > 0 || ctx.req.params.is_paid_partnership === true,
      branded_content_sponsor_ids: sponsors, trial_params: ctx.req.params.trial_params, status_code: statusCode, status: statusCode,
      copyright_check_status: { status: 'completed', matches_found: false },
    },
    created: now, updated: now, deleted: false,
  };
  ctx.store.putObject(container);
  recordContainerEvent(ctx, target.igUser.id, containerId);

  if (isResumable) {
    return { status: 200, body: { id: containerId, uri: `${resolvePublicBaseUrl(ctx, { req: ctx.req })}/ig-api-upload/${ctx.req.version}/${containerId}` } };
  }
  return { status: 200, body: { id: containerId } };
}

export function handleResumableUpload(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const containerId = pathParams.containerId ?? '';
  const container = ctx.store.getObject(containerId);
  if (!container || container.type !== 'IGContainer') {
    throw igContainerNotFound(containerId);
  }
  container.fields.status_code = 'FINISHED';
  container.fields.status = 'FINISHED';
  ctx.store.putObject({ ...container, updated: ctx.clock.nowMs() });
  return { status: 200, body: { success: true, message: 'Upload successful.' } };
}

export function handlePublishMedia(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const target = resolveIgTarget(ctx, pathParams.id ?? 'me');
  assertPublishScope(ctx, target.loginMode);

  const creationId = asStr(ctx.req.params.creation_id);
  if (!creationId) throw missingParameter('creation_id');
  const container = ctx.store.getObject(creationId);
  if (!container || container.type !== 'IGContainer' || container.fields.owner_id !== target.igUser.id) {
    throw igContainerNotFound(creationId);
  }
  const cStart = typeof container.fields._sim_window_start_ms === 'number' ? container.fields._sim_window_start_ms : container.created;
  if (ctx.clock.nowMs() - Math.min(cStart, ctx.clock.nowMs()) > MS_24_HOURS || container.fields.status_code === 'EXPIRED') throw igMediaExpired();
  if (container.fields.status_code !== 'FINISHED') {
    throw igMediaNotReady();
  }

  const settings = getIgSettings(ctx);
  const pubDefault = ctx.usage.limits.peek('ig_publishing:default');
  if (pubDefault && !pubDefault.allowed && ctx.usage.limits.isRuleEnabled('ig_publishing')) {
    throw igQuotaExceeded();
  }
  const used = countPublishEventsSince(ctx, target.igUser.id, ctx.clock.nowMs() - MS_24_HOURS);
  if (used >= settings.publishing_quota_total) {
    throw igQuotaExceeded();
  }
  const igPubRes = ctx.usage.checkNamedLimit('ig_publishing', `ig_publishing:${target.igUser.id}`, { limit: settings.publishing_quota_total });
  if (!igPubRes.allowed) {
    throw igQuotaExceeded();
  }

  const cType = String(container.fields.container_media_type ?? 'IMAGE');
  const mediaType = cType === 'CAROUSEL'
    ? 'CAROUSEL_ALBUM'
    : cType === 'REELS' || cType === 'VIDEO'
      ? 'VIDEO'
      : cType === 'STORIES' && container.fields.video_url
        ? 'VIDEO'
        : 'IMAGE';
  const productType = cType === 'REELS' ? 'REELS' : cType === 'STORIES' ? 'STORY' : 'FEED';

  const mediaId = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const shortcode = `SIM${mediaId.slice(-6)}`;
  const mediaObj: GraphObject = {
    id: mediaId,
    type: 'IGMedia',
    fields: {
      id: mediaId,
      owner_id: target.igUser.id,
      username: target.igUser.fields.username ?? 'example_retail',
      caption: container.fields.caption,
      alt_text: container.fields.alt_text,
      media_type: mediaType,
      media_product_type: productType,
      media_url: container.fields.image_url ?? container.fields.video_url,
      permalink: `https://instagram.invalid/p/${shortcode}/`,
      shortcode,
      timestamp: isoTime(now),
      is_ai_generated: container.fields.is_ai_generated === true,
      is_comment_enabled: true,
      like_count: 0,
      comments_count: 0,
    },
    created: now,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(mediaObj);
  ctx.store.connect(target.igUser.id, 'media', mediaId);

  if (cType === 'CAROUSEL' && Array.isArray(container.fields.children)) {
    for (const childId of container.fields.children) {
      const child = ctx.store.getObject(String(childId));
      if (!child) continue;
      const childMediaId = ctx.ids.nextId();
      ctx.store.putObject({
        id: childMediaId,
        type: 'IGMedia',
        fields: {
          id: childMediaId,
          owner_id: target.igUser.id,
          media_type: child.fields.container_media_type === 'VIDEO' ? 'VIDEO' : 'IMAGE',
          media_url: child.fields.image_url ?? child.fields.video_url,
          timestamp: isoTime(now),
        },
        created: now,
        updated: now,
        deleted: false,
      });
      ctx.store.connect(mediaId, 'children', childMediaId);
    }
  }

  container.fields.status_code = 'PUBLISHED';
  container.fields.status = 'PUBLISHED';
  ctx.store.putObject({ ...container, updated: now });
  recordPublishEvent(ctx, target.igUser.id, mediaId);
  return { status: 200, body: { id: mediaId } };
}

export function handleContentPublishingLimit(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const target = resolveIgTarget(ctx, pathParams.id ?? 'me');
  assertPublishScope(ctx, target.loginMode);
  const sinceSec = Number.parseInt(ctx.req.query.get('since') ?? '', 10);
  const sinceMs = Number.isFinite(sinceSec)
    ? Math.max(sinceSec * 1000, ctx.clock.nowMs() - MS_24_HOURS)
    : ctx.clock.nowMs() - MS_24_HOURS;
  const settings = getIgSettings(ctx);
  const quotaUsage = countPublishEventsSince(ctx, target.igUser.id, sinceMs);
  return {
    status: 200,
    body: {
      data: [
        {
          quota_usage: quotaUsage,
          config: {
            quota_total: settings.publishing_quota_total,
            quota_duration: 86400,
          },
        },
      ],
    },
  };
}

export function handleMediaComments(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const mediaId = pathParams.id ?? '';
  const media = ctx.store.getObject(mediaId);
  if (!media || media.type !== 'IGMedia') throw igMediaNotFound(mediaId);
  const target = resolveIgTarget(ctx, String(media.fields.owner_id ?? 'me'));
  assertCommentsScope(ctx, target.loginMode);

  if (ctx.req.method === 'GET') {
    const comments = ctx.store.listConnected(mediaId, 'comments').reverse();
    const serialized = comments.map((c) => serializeObjectFields(ctx, c, ['id', 'text', 'timestamp']));
    return { status: 200, body: { data: serialized.slice(0, 50) } };
  }

  const message = asStr(ctx.req.params.message);
  if (!message) throw missingParameter('message');
  const commentId = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const comment: GraphObject = {
    id: commentId,
    type: 'IGComment',
    fields: {
      id: commentId,
      media_id: mediaId,
      media: { id: mediaId, media_product_type: media.fields.media_product_type ?? 'FEED' },
      from: { id: target.igUser.id, username: target.igUser.fields.username ?? 'example_retail' },
      username: target.igUser.fields.username ?? 'example_retail',
      text: message,
      timestamp: isoTime(now),
      hidden: false,
      like_count: 0,
    },
    created: now,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(comment);
  ctx.store.connect(mediaId, 'comments', commentId);
  media.fields.comments_count = Number(media.fields.comments_count ?? 0) + 1;
  ctx.store.putObject({ ...media, updated: now });
  return { status: 200, body: { id: commentId } };
}

export function handleOrderedComments(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  assertFacebookLoginOnly(ctx, 'ordered_comments');
  return handleMediaComments(ctx, pathParams);
}

export function handleCommentReplies(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const commentId = pathParams.id ?? '';
  const parent = ctx.store.getObject(commentId);
  if (!parent || parent.type !== 'IGComment') throw unknownObject(commentId);
  const mediaId = String(parent.fields.media_id ?? '');
  const media = ctx.store.getObject(mediaId);
  const target = resolveIgTarget(ctx, String(media?.fields.owner_id ?? 'me'));
  assertCommentsScope(ctx, target.loginMode);

  if (ctx.req.method === 'GET') {
    const replies = ctx.store.listConnected(commentId, 'replies');
    return {
      status: 200,
      body: { data: replies.map((r) => serializeObjectFields(ctx, r, ['id', 'text', 'timestamp'])) },
    };
  }

  const message = asStr(ctx.req.params.message);
  if (!message) throw missingParameter('message');
  const replyId = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const reply: GraphObject = {
    id: replyId,
    type: 'IGComment',
    fields: {
      id: replyId,
      media_id: mediaId,
      parent_id: commentId,
      media: { id: mediaId, media_product_type: media?.fields.media_product_type ?? 'FEED' },
      from: { id: target.igUser.id, username: target.igUser.fields.username ?? 'example_retail' },
      username: target.igUser.fields.username ?? 'example_retail',
      text: message,
      timestamp: isoTime(now),
      hidden: false,
      like_count: 0,
    },
    created: now,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(reply);
  ctx.store.connect(commentId, 'replies', replyId);
  if (media) {
    media.fields.comments_count = Number(media.fields.comments_count ?? 0) + 1;
    ctx.store.putObject({ ...media, updated: now });
  }
  return { status: 200, body: { id: replyId } };
}

export const igUserHooks: NodeHooks = {
  read: {
    media_count: (ctx, obj) => ctx.store.listConnected(obj.id, 'media').filter((m) => m.fields.media_product_type !== 'STORY').length,
    is_published: (_ctx, obj) => obj.fields.is_published ?? true,
    has_profile_pic: (_ctx, obj) => Boolean(obj.fields.profile_picture_url),
    profile_picture_url: (ctx, obj) => (typeof obj.fields.profile_picture_url === 'string' && obj.fields.profile_picture_url.length > 0
      ? toAbsoluteUrl(ctx, obj.fields.profile_picture_url, { req: ctx.req })
      : obj.fields.profile_picture_url),
  },
};

export const igCommentHooks: NodeHooks = {
  beforeUpdate: (_ctx, obj, params) => {
    if (params.hide !== undefined) {
      const hidden = params.hide === true || params.hide === 'true';
      return { ...obj.fields, hidden };
    }
    return params;
  },
};

export const igMediaHooks: NodeHooks = {
  read: {
    media_url: (ctx, obj) => (typeof obj.fields.media_url === 'string' && obj.fields.media_url.length > 0
      ? toAbsoluteUrl(ctx, obj.fields.media_url, { req: ctx.req })
      : obj.fields.media_url),
    thumbnail_url: (ctx, obj) => (typeof obj.fields.thumbnail_url === 'string' && obj.fields.thumbnail_url.length > 0
      ? toAbsoluteUrl(ctx, obj.fields.thumbnail_url, { req: ctx.req })
      : obj.fields.thumbnail_url),
  },
  beforeUpdate: (_ctx, obj, params) => {
    if (params.comment_enabled !== undefined) {
      const enabled = params.comment_enabled === true || params.comment_enabled === 'true';
      return { ...obj.fields, is_comment_enabled: enabled };
    }
    return params;
  },
};
