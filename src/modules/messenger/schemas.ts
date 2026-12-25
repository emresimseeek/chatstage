// Data-driven validation tables for Messenger Send API and Messenger Profile API.
// docs: business-messaging/messenger-platform/reference/messenger-platform-send-api.md
// docs: business-messaging/messenger-platform/reference/messenger-profile-api.md
// docs: business-messaging/messenger-platform/reference/messenger-profile-api/ice-breakers.md
// docs: business-messaging/messenger-platform/send-messages/persistent-menu.md
// docs: business-messaging/messenger-platform/reference/messenger-profile-api/domain-whitelisting.md
// docs: business-messaging/messenger-platform/reference/messenger-profile-api/commands.md
import { isPlainObject, type ParamExclusiveRule, type ParamFieldRule } from '../../core/param-check.ts';
import { MESSENGER_LIMITS } from './types.ts';

export const ALLOWED_MESSAGE_KEYS = [
  'text',
  'dynamic_text',
  'attachment',
  'attachments',
  'quick_reply_type',
  'quick_replies',
  'sticker_id',
  'template',
  'metadata',
] as const;

export const SUPPORTED_ATTACHMENT_TYPES = [
  'image',
  'video',
  'audio',
  'file',
  'template',
  'location',
  'fallback',
  'sticker',
] as const;

export const SUPPORTED_QUICK_REPLY_TYPES = [
  'text',
  'user_phone_number',
  'user_email',
  'location',
] as const;

/** Mutually exclusive top-level fields checked before recipient lookup (observed real API, December 2026). */
export const SEND_TOP_LEVEL_EXCLUSIVES: readonly ParamExclusiveRule[] = [
  {
    keys: ['message', 'sender_action'],
    code: 100,
    subcode: 2018014,
    message: '(#100) Cannot send both message and state at the same time',
  },
];

/** Mutually exclusive body fields inside `message` checked before recipient lookup. */
export const MESSAGE_BODY_EXCLUSIVES: readonly ParamExclusiveRule[] = [
  {
    keys: ['text', 'attachment', 'dynamic_text'],
    code: 100,
    subcode: 2018191,
    message: '(#100) Only one of the text, attachment, and dynamic_text fields can be specified',
  },
];

/** Pre-recipient field rules for the parsed `message` object. */
export const MESSAGE_PRECHECK_RULES: readonly ParamFieldRule[] = [
  {
    path: 'message',
    expected: 'object',
    allowedKeys: ALLOWED_MESSAGE_KEYS,
    unknownKeyParam: 'message',
  },
  {
    path: 'message.text',
    maxLength: MESSENGER_LIMITS.maxTextLength,
    message: (p) => `(#100) Length of param ${p} must be less than or equal to ${MESSENGER_LIMITS.maxTextLength}`,
  },
  {
    path: 'message.quick_replies',
    expected: 'array',
    maxItems: MESSENGER_LIMITS.maxQuickReplies,
    code: 105,
    message: (p) => `(#105) param ${p} has too many elements.`,
  },
  {
    path: 'message.quick_replies.*.content_type',
    required: true,
    enum: SUPPORTED_QUICK_REPLY_TYPES,
    message: (p) => `(#100) Param ${p} has an invalid value. Please check our developer doc for details.`,
  },
  {
    path: 'message.quick_replies.*.title',
    required: true,
    when: (_root, parent) => parent.content_type === 'text' && !(typeof parent.image_url === 'string' && parent.image_url.trim().length > 0),
    subcode: 2018098,
    message: '(#100) Title is required for this quick reply content type',
  },
  {
    path: 'message.attachment.type',
    required: true,
    when: (_root, parent) => isPlainObject(parent),
    enum: SUPPORTED_ATTACHMENT_TYPES,
    message: (p, value) => (value === undefined || value === null || (typeof value === 'string' && !value.trim())
      ? `(#100) The parameter ${p} is required`
      : `(#100) Param ${p} is not supported. Please check developer docs for details`),
  },
];

/** Post-recipient table rules for Messenger `message` content fields. */
export const MESSAGE_POSTCHECK_RULES: readonly ParamFieldRule[] = [
  {
    path: 'message.metadata',
    expected: 'string',
    maxLength: MESSENGER_LIMITS.maxMetadataLength,
    message: (p) => `(#100) ${p} must be a string (max ${MESSENGER_LIMITS.maxMetadataLength} chars)`,
  },
  {
    path: 'message.quick_replies.*.title',
    maxLength: MESSENGER_LIMITS.maxQuickReplyTitleLength,
    message: (p) => `(#100) Length of param ${p} must be less than or equal to ${MESSENGER_LIMITS.maxQuickReplyTitleLength}`,
  },
  {
    path: 'message.quick_replies.*.payload',
    maxLength: MESSENGER_LIMITS.maxQuickReplyPayloadLength,
    message: (p) => `(#100) Length of param ${p} must be less than or equal to ${MESSENGER_LIMITS.maxQuickReplyPayloadLength}`,
  },
];

/** Table rules for Messenger Profile API properties. */
export const PROFILE_PERSISTENT_MENU_RULES: readonly ParamFieldRule[] = [
  {
    path: 'persistent_menu',
    expected: 'array',
    minItems: 1,
    message: '(#100) persistent_menu must be a non-empty array',
  },
  {
    path: 'persistent_menu.*.locale',
    required: true,
    message: (p) => `(#100) The parameter ${p} is required`,
  },
  {
    path: 'persistent_menu.*.call_to_actions',
    expected: 'array',
    maxItems: MESSENGER_LIMITS.maxPersistentMenuItems,
    message: () => `(#100) persistent_menu allows at most ${MESSENGER_LIMITS.maxPersistentMenuItems} items`,
  },
  {
    path: 'persistent_menu.*.call_to_actions.*.type',
    required: true,
    enum: ['web_url', 'postback'],
    message: (p) => `(#100) Param ${p} is not supported. Please check developer docs for details.`,
  },
  {
    path: 'persistent_menu.*.call_to_actions.*.title',
    required: true,
    maxLength: MESSENGER_LIMITS.maxPersistentMenuTitleLength,
    message: (p) => `(#100) Length of param ${p} must be less than or equal to ${MESSENGER_LIMITS.maxPersistentMenuTitleLength}`,
  },
];

export const PROFILE_WHITELIST_RULES: readonly ParamFieldRule[] = [
  {
    path: 'whitelisted_domains',
    expected: 'array',
    maxItems: MESSENGER_LIMITS.maxWhitelistedDomains,
    message: () => `(#100) whitelisted_domains must be an array (max ${MESSENGER_LIMITS.maxWhitelistedDomains})`,
  },
  {
    path: 'whitelisted_domains.*',
    expected: 'https_fqdn',
    message: (p) => `(#100) Param ${p} is not a valid URI.`,
  },
];

export const PROFILE_COMMANDS_RULES: readonly ParamFieldRule[] = [
  {
    path: 'commands',
    expected: 'array',
    minItems: 1,
    message: '(#100) commands must be a non-empty array',
  },
  {
    path: 'commands.*.locale',
    required: true,
    message: (p) => `(#100) The parameter ${p} is required`,
  },
  {
    path: 'commands.*.commands',
    expected: 'array',
    minItems: 1,
    maxItems: MESSENGER_LIMITS.maxCommandsPerLocale,
    message: () => `(#100) commands array must have 1 to ${MESSENGER_LIMITS.maxCommandsPerLocale} entries`,
  },
  {
    path: 'commands.*.commands.*.name',
    required: true,
    maxLength: MESSENGER_LIMITS.maxCommandNameLength,
    message: () => `(#100) command.name must be 1-${MESSENGER_LIMITS.maxCommandNameLength} chars and not start with "/"`,
  },
  {
    path: 'commands.*.commands.*.description',
    required: true,
    maxLength: MESSENGER_LIMITS.maxCommandDescriptionLength,
    message: () => `(#100) command.description must be 1-${MESSENGER_LIMITS.maxCommandDescriptionLength} chars`,
  },
];

export const PROFILE_GET_STARTED_RULES: readonly ParamFieldRule[] = [
  {
    path: 'get_started',
    expected: 'object',
    message: '(#100) The parameter get_started[payload] is required',
  },
  {
    path: 'get_started.payload',
    required: true,
    message: (p) => `(#100) The parameter ${p} is required`,
  },
];

export const PROFILE_ACCOUNT_LINKING_RULES: readonly ParamFieldRule[] = [
  {
    path: 'account_linking_url',
    expected: 'https_fqdn',
    message: () => '(#100) account_linking_url must use https protocol',
  },
];
