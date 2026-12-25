// Messenger Platform module entrypoint.
// docs: business-messaging/messenger-platform/send-messages.md
// docs: business-messaging/messenger-platform/webhooks.md
// docs: business-messaging/messenger-platform/conversations.md
import type { SimModule } from '../../core/types.ts';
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
  readThreadIsOwner,
} from './routing-api.ts';
import { handleSendMessage, handleUploadAttachment } from './send.ts';

const messengerModule: SimModule = {
  name: 'messenger',
  routes: [
    // Send API & Attachment Upload API
    { method: 'POST', pattern: '/me/messages', coverage: ['Page/messages'], handler: handleSendMessage },
    { method: 'POST', pattern: '/:id/messages', coverage: ['Page/messages'], handler: handleSendMessage },
    { method: 'POST', pattern: '/me/message_attachments', coverage: ['Page/message_attachments'], handler: handleUploadAttachment },
    { method: 'POST', pattern: '/:id/message_attachments', coverage: ['Page/message_attachments'], handler: handleUploadAttachment },

    // Messenger Profile & Custom User Settings
    { method: 'GET', pattern: '/me/messenger_profile', coverage: ['Page/messenger_profile'], handler: handleMessengerProfile },
    { method: 'POST', pattern: '/me/messenger_profile', coverage: ['Page/messenger_profile'], handler: handleMessengerProfile },
    { method: 'DELETE', pattern: '/me/messenger_profile', coverage: ['Page/messenger_profile'], handler: handleMessengerProfile },
    { method: 'GET', pattern: '/:id/messenger_profile', coverage: ['Page/messenger_profile'], handler: handleMessengerProfile },
    { method: 'POST', pattern: '/:id/messenger_profile', coverage: ['Page/messenger_profile'], handler: handleMessengerProfile },
    { method: 'DELETE', pattern: '/:id/messenger_profile', coverage: ['Page/messenger_profile'], handler: handleMessengerProfile },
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
    { method: 'GET', pattern: '/me/conversations', coverage: ['Page/conversations'], handler: handleGetConversations },
    { method: 'GET', pattern: '/:id/conversations', coverage: ['Page/conversations'], handler: handleGetConversations },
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
};

export default messengerModule;
