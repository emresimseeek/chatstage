// Instagram module: messaging (Facebook Login & Instagram Login), webhooks, profile,
// conversations, ice breakers, persistent menu, welcome flows, media publishing, comments, insights and hashtags.
import { nodeType } from '../../core/route-match.ts';
import type { RequestContext, SimContext, SimModule } from '../../core/types.ts';
import { isInstagramHost, isInstagramLoginToken } from './auth.ts';
import {
  handleCommentReplies,
  handleContentPublishingLimit,
  handleCreateContainer,
  handleListUserMedia,
  handleListUserStories,
  handleMediaComments,
  handleOrderedComments,
  handlePublishMedia,
  handleResumableUpload,
  igCommentHooks,
  igMediaHooks,
  igUserHooks,
} from './content.ts';
import { instagramControlRoutes } from './control.ts';
import {
  handleGetInsights,
  handleHashtagMedia,
  handleHashtagSearch,
  handleRecentlySearchedHashtags,
} from './insights.ts';
import { handleSendMessage, handleUploadAttachment } from './messaging.ts';
import {
  handleGetConversation,
  handleGetConversations,
  handleGetMessage,
  handleGetUserProfile,
  handleMessengerProfile,
  handleWelcomeMessageFlows,
} from './profile.ts';
import { getIgContact, saveIgContact, saveIgSettings } from './store.ts';
import { DEFAULT_IG_SETTINGS } from './types.ts';

function seedInstagram(ctx: SimContext): void {
  saveIgSettings(ctx, DEFAULT_IG_SETTINGS);
  const igUser = ctx.store.listObjects('IGUser', 1)[0];
  if (!igUser) return;

  const now = ctx.clock.nowMs();
  // Enrich seeded IGUser with profile metadata without altering seed/index.ts.
  ctx.store.putObject({
    ...igUser,
    fields: {
      ...igUser.fields,
      biography: 'Example local retail store account',
      website: 'https://example.invalid',
      profile_picture_url: 'https://example.invalid/ig-avatar.png',
      followers_count: 1250,
      follows_count: 180,
      is_published: true,
      has_profile_pic: true,
      shopping_product_tag_eligibility: false,
      legacy_instagram_user_id: igUser.id,
    },
    updated: now,
  });

  // Seed a sample published feed post and a sample story for content/comment/insight flows.
  const postId = '17900000000000001';
  if (!ctx.store.getObject(postId)) {
    ctx.store.putObject({
      id: postId,
      type: 'IGMedia',
      fields: {
        id: postId,
        owner_id: igUser.id,
        username: igUser.fields.username ?? 'example_retail',
        caption: 'Welcome to our local shop #retail #example',
        media_type: 'IMAGE',
        media_product_type: 'FEED',
        media_url: 'https://example.invalid/sample-post.jpg',
        permalink: 'https://instagram.invalid/p/SIM000001/',
        shortcode: 'SIM000001',
        timestamp: new Date(now).toISOString().replace(/\.\d{3}Z$/, '+0000'),
        is_comment_enabled: true,
        is_ai_generated: false,
        like_count: 24,
        comments_count: 0,
      },
      created: now,
      updated: now,
      deleted: false,
    });
    ctx.store.connect(igUser.id, 'media', postId);
  }

  const storyId = '17900000000000002';
  if (!ctx.store.getObject(storyId)) {
    ctx.store.putObject({
      id: storyId,
      type: 'IGMedia',
      fields: {
        id: storyId,
        owner_id: igUser.id,
        username: igUser.fields.username ?? 'example_retail',
        media_type: 'IMAGE',
        media_product_type: 'STORY',
        media_url: 'https://example.invalid/sample-story.jpg',
        timestamp: new Date(now).toISOString().replace(/\.\d{3}Z$/, '+0000'),
        sim_viewers: 18,
      },
      created: now,
      updated: now,
      deleted: false,
    });
    ctx.store.connect(igUser.id, 'media', storyId);
  }

  // Seed IG contacts matching the two seeded customers.
  for (const [id, name, handle, consented] of [
    ['100000000091', 'Sample Customer One', 'customer_one', true],
    ['100000000092', 'Sample Customer Two', 'customer_two', false],
  ] as const) {
    if (!getIgContact(ctx, id)) {
      saveIgContact(ctx, {
        id,
        name,
        handle,
        picture: '',
        follower_count: 85,
        is_verified_user: false,
        is_user_follow_business: true,
        is_business_follow_user: false,
        has_consented: consented,
        blocked_business: false,
        created_at: now,
      });
    }
  }
}

function recipientIdFromParams(ctx: RequestContext): string | undefined {
  let rec: unknown = ctx.req.params.recipient;
  if (typeof rec === 'string') {
    try { rec = JSON.parse(rec) as unknown; } catch { return undefined; }
  }
  if (rec && typeof rec === 'object' && !Array.isArray(rec)) {
    const id = (rec as Record<string, unknown>).id;
    if (typeof id === 'string' && id.trim()) return id.trim();
  }
  return undefined;
}

function isInstagramMessageTarget(ctx: RequestContext, id: string): boolean {
  const t = nodeType(ctx, id);
  if (t === 'IGUser') return true;
  if (t !== 'Page') return false;
  if (isInstagramHost(ctx.req.host) || isInstagramLoginToken(ctx.token)) return true;
  const recipientId = recipientIdFromParams(ctx);
  return recipientId !== undefined && ctx.store.getObject(`igc_${recipientId}`) !== null;
}

function isInstagramPlatformTarget(ctx: RequestContext, id: string): boolean {
  const t = nodeType(ctx, id);
  if (t === 'IGUser') return true;
  if (t !== 'Page') return false;
  const platform = String(ctx.req.query.get('platform') ?? ctx.req.params.platform ?? '').toLowerCase();
  return platform === 'instagram' || isInstagramHost(ctx.req.host) || isInstagramLoginToken(ctx.token);
}

function isInstagramAttachmentTarget(ctx: RequestContext, id: string): boolean {
  const t = nodeType(ctx, id);
  if (t === 'IGUser') return true;
  if (t !== 'Page') return false;
  return isInstagramHost(ctx.req.host) || isInstagramLoginToken(ctx.token);
}

const instagramModule: SimModule = {
  name: 'instagram',
  routes: [
    // Messaging API (both /{ig_id}/messages and /me/messages; also /{page_id}/messages when linked).
    { method: 'POST', pattern: '/me/messages', match: (ctx) => isInstagramMessageTarget(ctx, 'me'), coverage: ['IGUser/messages', 'Page/messages'], handler: handleSendMessage },
    { method: 'POST', pattern: '/:id/messages', match: (ctx, p) => isInstagramMessageTarget(ctx, p.id ?? ''), coverage: ['IGUser/messages', 'Page/messages'], handler: handleSendMessage },
    { method: 'POST', pattern: '/:id/message_attachments', match: (ctx, p) => isInstagramAttachmentTarget(ctx, p.id ?? ''), coverage: ['Page/message_attachments'], handler: handleUploadAttachment },
    // Conversations & message details
    { method: 'GET', pattern: '/:id/conversations', match: (ctx, p) => isInstagramPlatformTarget(ctx, p.id ?? ''), coverage: ['IGUser/conversations', 'Page/conversations'], handler: handleGetConversations },
    { method: 'GET', pattern: '/:conversationId/messages', handler: handleGetConversation },
    // Messenger profile (ice breakers & persistent menu) & welcome message flows
    { method: 'GET', pattern: '/:id/messenger_profile', match: (ctx, p) => isInstagramPlatformTarget(ctx, p.id ?? ''), coverage: ['IGUser/messenger_profile'], handler: handleMessengerProfile },
    { method: 'POST', pattern: '/:id/messenger_profile', match: (ctx, p) => isInstagramPlatformTarget(ctx, p.id ?? ''), coverage: ['IGUser/messenger_profile'], handler: handleMessengerProfile },
    { method: 'DELETE', pattern: '/:id/messenger_profile', match: (ctx, p) => isInstagramPlatformTarget(ctx, p.id ?? ''), coverage: ['IGUser/messenger_profile'], handler: handleMessengerProfile },
    { method: 'GET', pattern: '/:id/welcome_message_flows', handler: handleWelcomeMessageFlows },
    { method: 'POST', pattern: '/:id/welcome_message_flows', handler: handleWelcomeMessageFlows },
    { method: 'DELETE', pattern: '/:id/welcome_message_flows', handler: handleWelcomeMessageFlows },
    // Content publishing & media
    { method: 'GET', pattern: '/:id/media', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'IGUser', coverage: ['IGUser/media'], handler: handleListUserMedia },
    { method: 'POST', pattern: '/:id/media', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'IGUser', coverage: ['IGUser/media'], handler: handleCreateContainer },
    { method: 'POST', pattern: '/ig-api-upload/:version/:containerId', handler: handleResumableUpload },
    { method: 'POST', pattern: '/ig-api-upload/:containerId', handler: handleResumableUpload },
    { method: 'POST', pattern: '/:id/media_publish', coverage: ['IGUser/media_publish'], handler: handlePublishMedia },
    { method: 'GET', pattern: '/:id/content_publishing_limit', coverage: ['IGUser/content_publishing_limit'], handler: handleContentPublishingLimit },
    { method: 'GET', pattern: '/:id/stories', coverage: ['IGUser/stories'], handler: handleListUserStories },
    // Comments & replies
    { method: 'GET', pattern: '/:id/comments', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'IGMedia', coverage: ['IGMedia/comments'], handler: handleMediaComments },
    { method: 'POST', pattern: '/:id/comments', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'IGMedia', coverage: ['IGMedia/comments'], handler: handleMediaComments },
    { method: 'GET', pattern: '/:id/ordered_comments', handler: handleOrderedComments },
    { method: 'GET', pattern: '/:id/replies', coverage: ['IGComment/replies'], handler: handleCommentReplies },
    { method: 'POST', pattern: '/:id/replies', coverage: ['IGComment/replies'], handler: handleCommentReplies },
    // Insights & hashtags
    { method: 'GET', pattern: '/:id/insights', match: (ctx, p) => { const t = nodeType(ctx, p.id ?? ''); return t === 'IGUser' || t === 'IGMedia'; }, coverage: ['IGUser/insights', 'IGMedia/insights'], handler: handleGetInsights },
    { method: 'GET', pattern: '/ig_hashtag_search', handler: handleHashtagSearch },
    { method: 'GET', pattern: '/:id/top_media', coverage: ['IGHashtag/top_media'], handler: (ctx, p) => handleHashtagMedia(ctx, p, 'top') },
    { method: 'GET', pattern: '/:id/recent_media', coverage: ['IGHashtag/recent_media'], handler: (ctx, p) => handleHashtagMedia(ctx, p, 'recent') },
    { method: 'GET', pattern: '/:id/recently_searched_hashtags', coverage: ['IGUser/recently_searched_hashtags'], handler: handleRecentlySearchedHashtags },
  ],
  hooks: {
    IGUser: igUserHooks,
    IGMedia: igMediaHooks,
    IGComment: igCommentHooks,
  },
  control: instagramControlRoutes,
  seed: seedInstagram,
};

export { handleGetMessage, handleGetUserProfile };
export default instagramModule;
