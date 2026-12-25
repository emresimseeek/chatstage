// Instagram module: messaging (Facebook Login & Instagram Login), webhooks, profile,
// conversations, ice breakers, persistent menu, welcome flows, media publishing, comments, insights and hashtags.
import { nodeType } from '../../core/route-match.ts';
import type { RequestContext, SimModule } from '../../core/types.ts';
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
import { clampInstagramClockRewind } from './store.ts';
import {
  handleGetConversation,
  handleGetConversations,
  handleGetMessage,
  handleGetUserProfile,
  handleMessengerProfile,
  handleWelcomeMessageFlows,
} from './profile.ts';
import { seedInstagram, upgradeInstagramSeedMedia } from './seed.ts';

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

function isMessengerOnlyFieldRequest(ctx: RequestContext): boolean {
  const raw = ctx.req.query.get('fields') ?? '';
  if (!raw) return false;
  const fields = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const messengerOnly = new Set(['first_name', 'last_name', 'locale', 'timezone', 'gender']);
  return fields.some((f) => messengerOnly.has(f));
}

function isInstagramUserProfileTarget(ctx: RequestContext, id: string): boolean {
  if (!id || id === 'me') return false;
  if (ctx.store.getObject(`igc_${id}`) === null) return false;
  if (isInstagramHost(ctx.req.host) || isInstagramLoginToken(ctx.token)) return true;
  return !isMessengerOnlyFieldRequest(ctx);
}

const instagramModule: SimModule = {
  name: 'instagram',
  routes: [
    // Instagram User Profile API (GET /{igsid}?fields=name,username,profile_pic,...)
    { method: 'GET', pattern: '/:igsid', match: (ctx, p) => isInstagramUserProfileTarget(ctx, p.igsid ?? ''), coverage: ['IGUser/profile'], handler: handleGetUserProfile },
    // Messaging API (both /{ig_id}/messages and /me/messages; also /{page_id}/messages when linked).
    { method: 'POST', pattern: '/me/messages', match: (ctx) => isInstagramMessageTarget(ctx, 'me'), coverage: ['IGUser/messages', 'Page/messages'], handler: handleSendMessage },
    { method: 'POST', pattern: '/:id/messages', match: (ctx, p) => isInstagramMessageTarget(ctx, p.id ?? ''), coverage: ['IGUser/messages', 'Page/messages'], handler: handleSendMessage },
    { method: 'POST', pattern: '/:id/message_attachments', match: (ctx, p) => isInstagramAttachmentTarget(ctx, p.id ?? ''), coverage: ['Page/message_attachments'], handler: handleUploadAttachment },
    // Conversations & message details
    { method: 'GET', pattern: '/:id/conversations', match: (ctx, p) => isInstagramPlatformTarget(ctx, p.id ?? ''), coverage: ['IGUser/conversations', 'Page/conversations'], handler: handleGetConversations },
    { method: 'GET', pattern: '/:conversationId/messages', match: (ctx, p) => nodeType(ctx, p.conversationId ?? '') === 'InstagramSimConversation', handler: handleGetConversation },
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
  init(ctx): void {
    upgradeInstagramSeedMedia(ctx);
    ctx.clock.onRewind?.((nowMs) => clampInstagramClockRewind(ctx, nowMs));
  },
  seed: seedInstagram,
};

export { handleGetMessage, handleGetUserProfile };
export default instagramModule;
