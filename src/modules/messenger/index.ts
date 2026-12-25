// Messenger Platform module entrypoint.
// docs: business-messaging/messenger-platform/send-messages.md
// docs: business-messaging/messenger-platform/webhooks.md
// docs: business-messaging/messenger-platform/conversations.md
import { GraphError, resolveLocale } from '../../core/errors.ts';
import { nodeType } from '../../core/route-match.ts';
import type { RequestContext, SimModule } from '../../core/types.ts';
import { messengerControlRoutes } from './control.ts';
import {
  handleCustomLabels,
  handleCustomUserSettings,
  handleMessengerProfile,
  handlePersonas,
  handleThreadLabelAssociation,
  readUserProfileField,
} from './profile-api.ts';
import {
  handleExtendThreadControl,
  handleGetConversations,
  handleGetThreadOwner,
  handlePassThreadControl,
  handleReleaseThreadControl,
  handleRequestThreadControl,
  handleTakeThreadControl,
  readMessageFrom,
  readMessageTo,
  readThreadComputedField,
  readThreadIsOwner,
} from './routing-api.ts';
import { handleSendMessage, handleUploadAttachment } from './send.ts';
import { seedMessenger, upgradeMessengerSeedMedia } from './seed.ts';
import {
  clampMessengerClockRewind,
  getOrCreateContact,
  getOrCreateThread,
  saveMessage,
  saveThread,
  toContractMessage,
} from './state.ts';
import type { MessengerMessageRecord } from './types.ts';

function isInstagramHost(host: string): boolean {
  const normalized = host.split(':')[0]?.toLowerCase() ?? '';
  return normalized === 'graph.instagram.com' || normalized === 'api.instagram.com';
}

function isInstagramLoginToken(token: RequestContext['token']): boolean {
  return token !== null && token.scopes.some((s) => s.startsWith('instagram_business_'));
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

function isInstagramMessageRequest(ctx: RequestContext): boolean {
  if (isInstagramHost(ctx.req.host) || isInstagramLoginToken(ctx.token)) return true;
  const recipientId = recipientIdFromParams(ctx);
  return recipientId !== undefined && ctx.store.getObject(`igc_${recipientId}`) !== null;
}

function isInstagramPlatformRequest(ctx: RequestContext): boolean {
  const platform = String(ctx.req.query.get('platform') ?? ctx.req.params.platform ?? '').toLowerCase();
  return platform === 'instagram' || isInstagramHost(ctx.req.host) || isInstagramLoginToken(ctx.token);
}

const messengerModule: SimModule = {
  name: 'messenger',
  routes: [
    // Send API & Attachment Upload API
    { method: 'POST', pattern: '/me/messages', match: (ctx) => nodeType(ctx, 'me') === 'Page' && !isInstagramMessageRequest(ctx), coverage: ['Page/messages'], handler: handleSendMessage },
    { method: 'POST', pattern: '/:id/messages', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'Page' && !isInstagramMessageRequest(ctx), coverage: ['Page/messages'], handler: handleSendMessage },
    { method: 'POST', pattern: '/me/message_attachments', match: (ctx) => nodeType(ctx, 'me') === 'Page' && !isInstagramHost(ctx.req.host) && !isInstagramLoginToken(ctx.token), coverage: ['Page/message_attachments'], handler: handleUploadAttachment },
    { method: 'POST', pattern: '/:id/message_attachments', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'Page' && !isInstagramHost(ctx.req.host) && !isInstagramLoginToken(ctx.token), coverage: ['Page/message_attachments'], handler: handleUploadAttachment },

    // Messenger Profile & Custom User Settings
    { method: 'GET', pattern: '/me/messenger_profile', match: (ctx) => nodeType(ctx, 'me') === 'Page' && !isInstagramPlatformRequest(ctx), coverage: ['Page/messenger_profile'], handler: handleMessengerProfile },
    { method: 'POST', pattern: '/me/messenger_profile', match: (ctx) => nodeType(ctx, 'me') === 'Page' && !isInstagramPlatformRequest(ctx), coverage: ['Page/messenger_profile'], handler: handleMessengerProfile },
    { method: 'DELETE', pattern: '/me/messenger_profile', match: (ctx) => nodeType(ctx, 'me') === 'Page' && !isInstagramPlatformRequest(ctx), coverage: ['Page/messenger_profile'], handler: handleMessengerProfile },
    { method: 'GET', pattern: '/:id/messenger_profile', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'Page' && !isInstagramPlatformRequest(ctx), coverage: ['Page/messenger_profile'], handler: handleMessengerProfile },
    { method: 'POST', pattern: '/:id/messenger_profile', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'Page' && !isInstagramPlatformRequest(ctx), coverage: ['Page/messenger_profile'], handler: handleMessengerProfile },
    { method: 'DELETE', pattern: '/:id/messenger_profile', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'Page' && !isInstagramPlatformRequest(ctx), coverage: ['Page/messenger_profile'], handler: handleMessengerProfile },
    { method: 'GET', pattern: '/me/custom_user_settings', coverage: ['Page/custom_user_settings'], handler: handleCustomUserSettings },
    { method: 'POST', pattern: '/me/custom_user_settings', coverage: ['Page/custom_user_settings'], handler: handleCustomUserSettings },
    { method: 'DELETE', pattern: '/me/custom_user_settings', coverage: ['Page/custom_user_settings'], handler: handleCustomUserSettings },
    { method: 'GET', pattern: '/:id/custom_user_settings', coverage: ['Page/custom_user_settings'], handler: handleCustomUserSettings },
    { method: 'POST', pattern: '/:id/custom_user_settings', coverage: ['Page/custom_user_settings'], handler: handleCustomUserSettings },
    { method: 'DELETE', pattern: '/:id/custom_user_settings', coverage: ['Page/custom_user_settings'], handler: handleCustomUserSettings },

    // Personas & Custom Labels
    { method: 'GET', pattern: '/me/personas', coverage: ['Page/personas'], handler: handlePersonas },
    { method: 'POST', pattern: '/me/personas', coverage: ['Page/personas'], handler: handlePersonas },
    { method: 'GET', pattern: '/:id/personas', coverage: ['Page/personas'], handler: handlePersonas },
    { method: 'POST', pattern: '/:id/personas', coverage: ['Page/personas'], handler: handlePersonas },
    { method: 'GET', pattern: '/me/custom_labels', coverage: ['Page/custom_labels'], handler: handleCustomLabels },
    { method: 'POST', pattern: '/me/custom_labels', coverage: ['Page/custom_labels'], handler: handleCustomLabels },
    { method: 'GET', pattern: '/:id/custom_labels', coverage: ['Page/custom_labels'], handler: handleCustomLabels },
    { method: 'POST', pattern: '/:id/custom_labels', coverage: ['Page/custom_labels'], handler: handleCustomLabels },
    { method: 'POST', pattern: '/:id/label', coverage: ['PageUserMessageThreadLabel/label'], handler: handleThreadLabelAssociation },
    { method: 'DELETE', pattern: '/:id/label', coverage: ['PageUserMessageThreadLabel/label'], handler: handleThreadLabelAssociation },

    // Conversations & Handover Protocol
    {
      method: 'GET',
      pattern: '/:id',
      match: (ctx, p) => {
        const id = p.id ?? '';
        return id.startsWith('t_') && !ctx.store.getObject(id);
      },
      handler: (ctx) => {
        const isTr = resolveLocale(ctx.req) === 'tr';
        throw new GraphError({
          status: 400,
          code: 33,
          subcode: 1893013,
          type: 'OAuthException',
          message: isTr ? '(#33) Geçersiz yazışma kodu sağlandı' : '(#33) Invalid conversation id provided',
        });
      },
    },
    { method: 'GET', pattern: '/me/conversations', match: (ctx) => nodeType(ctx, 'me') === 'Page' && !isInstagramPlatformRequest(ctx), coverage: ['Page/conversations'], handler: handleGetConversations },
    { method: 'GET', pattern: '/:id/conversations', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'Page' && !isInstagramPlatformRequest(ctx), coverage: ['Page/conversations'], handler: handleGetConversations },
    { method: 'GET', pattern: '/:id/thread_owner', coverage: ['Page/thread_owner'], handler: handleGetThreadOwner },
    { method: 'POST', pattern: '/:id/pass_thread_control', coverage: ['Page/pass_thread_control'], handler: handlePassThreadControl },
    { method: 'POST', pattern: '/:id/take_thread_control', coverage: ['Page/take_thread_control'], handler: handleTakeThreadControl },
    { method: 'POST', pattern: '/:id/request_thread_control', coverage: ['Page/request_thread_control'], handler: handleRequestThreadControl },
    { method: 'POST', pattern: '/:id/release_thread_control', coverage: ['Page/release_thread_control'], handler: handleReleaseThreadControl },
    { method: 'POST', pattern: '/:id/extend_thread_control', coverage: ['Page/extend_thread_control'], handler: handleExtendThreadControl },
  ],
  hooks: {
    User: {
      read: {
        first_name: (ctx, obj) => readUserProfileField(ctx, obj, 'first_name'),
        last_name: (ctx, obj) => readUserProfileField(ctx, obj, 'last_name'),
        profile_pic: (ctx, obj) => readUserProfileField(ctx, obj, 'profile_pic'),
        locale: (ctx, obj) => readUserProfileField(ctx, obj, 'locale'),
        timezone: (ctx, obj) => readUserProfileField(ctx, obj, 'timezone'),
        gender: (ctx, obj) => readUserProfileField(ctx, obj, 'gender'),
      },
    },
    UnifiedThread: {
      read: {
        is_owner: (ctx, obj) => readThreadIsOwner(ctx, obj),
        unread_count: (ctx, obj) => readThreadComputedField(ctx, obj, 'unread_count'),
        message_count: (ctx, obj) => readThreadComputedField(ctx, obj, 'message_count'),
        can_reply: (ctx, obj) => readThreadComputedField(ctx, obj, 'can_reply'),
        senders: (ctx, obj) => readThreadComputedField(ctx, obj, 'senders'),
        participants: (ctx, obj) => readThreadComputedField(ctx, obj, 'participants'),
        former_participants: (ctx, obj) => readThreadComputedField(ctx, obj, 'former_participants'),
        link: (ctx, obj) => readThreadComputedField(ctx, obj, 'link'),
        snippet: (ctx, obj) => readThreadComputedField(ctx, obj, 'snippet'),
        is_subscribed: (ctx, obj) => readThreadComputedField(ctx, obj, 'is_subscribed'),
        scoped_thread_key: (ctx, obj) => readThreadComputedField(ctx, obj, 'scoped_thread_key'),
        wallpaper: (ctx, obj) => readThreadComputedField(ctx, obj, 'wallpaper'),
      },
    },
    MessengerMessage: {
      read: {
        from: (ctx, obj) => readMessageFrom(ctx, obj),
        to: (ctx, obj) => readMessageTo(ctx, obj),
        reply_to: (_ctx, obj) => (typeof obj.fields.reply_to === 'string'
          ? { mid: obj.fields.reply_to, is_self_reply: obj.fields.is_self_reply === true }
          : undefined),
      },
    },
  },
  control: messengerControlRoutes,
  init(ctx): void {
    upgradeMessengerSeedMedia(ctx);
    ctx.events.subscribe((event) => {
      if (event.type !== 'messenger.call_line') return;
      const d = event.data;
      const business = typeof d.business === 'string' ? d.business : '';
      const contact = typeof d.contact === 'string' ? d.contact : '';
      const call = d.call && typeof d.call === 'object' && !Array.isArray(d.call) ? (d.call as Record<string, unknown>) : null;
      if (!business || !contact || !call) return;
      const page = ctx.store.getObject(business);
      if (!page || page.type !== 'Page') return;
      getOrCreateContact(ctx, contact);
      const thread = getOrCreateThread(ctx, business, contact, 'messenger');
      const at = typeof d.at === 'number' ? d.at : ctx.clock.nowMs();
      const id = typeof d.id === 'string' && d.id ? d.id : `m_call_${ctx.ids.nextId()}`;
      const msg: MessengerMessageRecord = {
        id,
        thread_id: thread.id,
        page_id: business,
        contact_id: contact,
        platform: 'messenger',
        direction: d.direction === 'in' ? 'in' : 'out',
        type: 'call',
        at,
        call,
        reactions: [],
        edited: false,
        edit_count: 0,
        unsent: false,
      };
      saveMessage(ctx, msg);
      thread.updated_at = Math.max(thread.updated_at, at);
      saveThread(ctx, thread);
      ctx.events.emit('chat.message', toContractMessage(msg, ctx));
    });
    ctx.clock.onRewind?.((nowMs) => clampMessengerClockRewind(ctx, nowMs));
  },
  seed: seedMessenger,
};

export default messengerModule;
