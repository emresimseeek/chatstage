// Instagram account/media insights (invented consistent deterministic numbers) and hashtag search.
// docs: instagram-platform/insights.md
// docs: instagram-platform/reference/instagram-media/insights.md
// docs: instagram-platform/api-reference/instagram-user/insights.md
// docs: instagram-platform/instagram-api-with-facebook-login/hashtag-search.md
import { createHash } from 'node:crypto';
import { invalidParameter, missingParameter, unknownObject } from '../../core/errors.ts';
import type { GraphObject, OutgoingResponse, RequestContext } from '../../core/types.ts';
import {
  assertBasicScope,
  assertFacebookLoginOnly,
  assertInsightsScope,
  resolveIgTarget,
} from './auth.ts';
import { igFacebookLoginOnly, igMediaNotFound, igNotEnoughViewers } from './errors.ts';
import { listRecentHashtagSearches, recordHashtagSearch } from './store.ts';
import { MAX_HASHTAG_SEARCHES_7_DAYS, MS_7_DAYS } from './types.ts';

const FB_ONLY_USER_METRICS = new Set([
  'active_follower_count',
  'follower_demographics_percentage',
  'total_views',
  'viewers',
]);

const FB_ONLY_MEDIA_METRICS = new Set([
  'link_clicks',
  'reposts',
  'viewers',
  'total_comments',
  'total_likes',
  'total_views',
  'total_viewers',
]);

function deterministicNumber(seed: string, min: number, max: number): number {
  const hash = createHash('sha256').update(seed).digest();
  const n = hash.readUInt32BE(0);
  return min + (n % (max - min + 1));
}

function stableHashtagId(name: string): string {
  const hash = createHash('sha256').update(`ig_hashtag:${name.toLowerCase()}`).digest();
  const num = hash.readBigUInt64BE(0) % 1000000000000n;
  return `178${num.toString().padStart(12, '0')}`;
}

export function handleGetInsights(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const id = pathParams.id ?? '';
  const obj = ctx.store.getObject(id);
  if (!obj) throw unknownObject(id);

  if (obj.type === 'IGUser') {
    return handleAccountInsights(ctx, obj);
  }
  if (obj.type === 'IGMedia') {
    return handleMediaInsights(ctx, obj);
  }
  throw unknownObject(id);
}

function handleAccountInsights(ctx: RequestContext, igUser: GraphObject): OutgoingResponse {
  const target = resolveIgTarget(ctx, igUser.id);
  assertInsightsScope(ctx, target.loginMode);
  const metricParam = ctx.req.query.get('metric');
  if (!metricParam) throw missingParameter('metric');
  const metrics = metricParam.split(',').map((m) => m.trim()).filter(Boolean);
  const period = ctx.req.query.get('period') ?? 'day';
  const metricType = ctx.req.query.get('metric_type') ?? 'total_value';

  const data = metrics.map((name) => {
    if (target.loginMode === 'instagram' && FB_ONLY_USER_METRICS.has(name)) {
      throw igFacebookLoginOnly(`Account insight metric '${name}'`);
    }
    // Invented deterministic numbers (clearly marked in id/description metadata only where safe,
    // documented in docs/gaps/instagram.md).
    const value = deterministicNumber(`${igUser.id}:${name}:${period}`, 10, 500);
    if (metricType === 'total_value') {
      return {
        name,
        period,
        title: name,
        description: `Simulated (invented) metric: ${name}`,
        total_value: { value },
        id: `${igUser.id}/insights/${name}/${period}`,
      };
    }
    return {
      name,
      period,
      title: name,
      description: `Simulated (invented) metric: ${name}`,
      values: [{ value, end_time: ctx.clock.nowIso().replace(/\.\d{3}Z$/, '+0000') }],
      id: `${igUser.id}/insights/${name}/${period}`,
    };
  });
  return { status: 200, body: { data } };
}

function handleMediaInsights(ctx: RequestContext, media: GraphObject): OutgoingResponse {
  const ownerId = String(media.fields.owner_id ?? 'me');
  const target = resolveIgTarget(ctx, ownerId);
  assertInsightsScope(ctx, target.loginMode);
  const metricParam = ctx.req.query.get('metric');
  if (!metricParam) throw missingParameter('metric');
  const metrics = metricParam.split(',').map((m) => m.trim()).filter(Boolean);

  if (media.fields.media_product_type === 'STORY') {
    const viewers = media.fields.sim_viewers !== undefined
      ? Number(media.fields.sim_viewers)
      : deterministicNumber(`${media.id}:viewers`, 5, 100);
    if (viewers < 5) {
      throw igNotEnoughViewers();
    }
  }

  const data = metrics.map((name) => {
    if (target.loginMode === 'instagram' && FB_ONLY_MEDIA_METRICS.has(name)) {
      throw igFacebookLoginOnly(`Media insight metric '${name}'`);
    }
    const base = name === 'comments' || name === 'total_comments'
      ? Number(media.fields.comments_count ?? 0)
      : name === 'likes' || name === 'total_likes'
        ? Number(media.fields.like_count ?? 0)
        : deterministicNumber(`${media.id}:${name}`, 5, 250);
    return {
      name,
      period: 'lifetime',
      title: name,
      description: `Simulated (invented) metric: ${name}`,
      values: [{ value: base }],
      id: `${media.id}/insights/${name}/lifetime`,
    };
  });
  return { status: 200, body: { data } };
}

function enforceHashtagQuota(ctx: RequestContext, igUserId: string, hashtagId: string, name: string): void {
  const recent = listRecentHashtagSearches(ctx, igUserId, ctx.clock.nowMs() - MS_7_DAYS);
  if (recent.some((r) => r.hashtag_id === hashtagId)) {
    return;
  }
  if (recent.length >= MAX_HASHTAG_SEARCHES_7_DAYS) {
    throw invalidParameter(`Hashtag search limit (${String(MAX_HASHTAG_SEARCHES_7_DAYS)} unique hashtags per 7 days) exceeded`);
  }
  recordHashtagSearch(ctx, igUserId, hashtagId, name);
}

export function handleHashtagSearch(ctx: RequestContext): OutgoingResponse {
  assertFacebookLoginOnly(ctx, 'Hashtag search');
  const userId = ctx.req.query.get('user_id');
  const q = ctx.req.query.get('q')?.trim().replace(/^#/, '');
  if (!userId) throw missingParameter('user_id');
  if (!q) throw missingParameter('q');
  const target = resolveIgTarget(ctx, userId);
  assertBasicScope(ctx, target.loginMode);
  if (/\p{Extended_Pictographic}/u.test(q)) {
    throw invalidParameter('Emojis in hashtag queries are not supported', 'q');
  }
  const normalized = q.toLowerCase();
  const id = stableHashtagId(normalized);
  enforceHashtagQuota(ctx, target.igUser.id, id, normalized);
  if (!ctx.store.getObject(id)) {
    const now = ctx.clock.nowMs();
    ctx.store.putObject({
      id,
      type: 'IGHashtag',
      fields: { id, name: normalized },
      created: now,
      updated: now,
      deleted: false,
    });
  }
  return { status: 200, body: { data: [{ id }] } };
}

export function handleHashtagMedia(
  ctx: RequestContext,
  pathParams: Record<string, string>,
  mode: 'top' | 'recent',
): OutgoingResponse {
  assertFacebookLoginOnly(ctx, `Hashtag ${mode}_media`);
  const hashtagId = pathParams.id ?? '';
  const hashtag = ctx.store.getObject(hashtagId);
  if (!hashtag || hashtag.type !== 'IGHashtag') throw igMediaNotFound(hashtagId);
  const userId = ctx.req.query.get('user_id');
  if (!userId) throw missingParameter('user_id');
  const target = resolveIgTarget(ctx, userId);
  assertBasicScope(ctx, target.loginMode);
  const tagName = String(hashtag.fields.name ?? '');
  enforceHashtagQuota(ctx, target.igUser.id, hashtagId, tagName);
  const needle = `#${tagName.toLowerCase()}`;
  const matches = ctx.store
    .listObjects('IGMedia', 500)
    .filter((m) => m.fields.media_product_type !== 'STORY' && String(m.fields.caption ?? '').toLowerCase().includes(needle))
    .sort((a, b) => (mode === 'top' ? Number(b.fields.like_count ?? 0) - Number(a.fields.like_count ?? 0) : b.created - a.created))
    .slice(0, mode === 'top' ? 200 : 50);
  return {
    status: 200,
    body: {
      data: matches.map((m) => ({
        id: m.id,
        caption: m.fields.caption,
        media_type: m.fields.media_type,
        permalink: m.fields.permalink,
      })),
    },
  };
}

export function handleRecentlySearchedHashtags(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  assertFacebookLoginOnly(ctx, 'recently_searched_hashtags');
  const target = resolveIgTarget(ctx, pathParams.id ?? 'me');
  assertBasicScope(ctx, target.loginMode);
  const entries = listRecentHashtagSearches(ctx, target.igUser.id, ctx.clock.nowMs() - MS_7_DAYS);
  return {
    status: 200,
    body: { data: entries.map((e) => ({ id: e.hashtag_id })) },
  };
}
