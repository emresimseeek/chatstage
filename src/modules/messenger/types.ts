// Shared types and documented limits for the Messenger Platform module.
// docs: business-messaging/messenger-platform/send-messages.md
// docs: business-messaging/messenger-platform/reference/messenger-platform-send-api.md
// docs: business-messaging/messenger-platform/send-messages/saving-assets.md
// docs: business-messaging/messenger-platform/send-messages/quick-replies.md

export const MESSENGER_LIMITS = {
  maxTextLength: 2000,
  maxButtonTemplateTextLength: 640,
  maxTitleLength: 80,
  maxImageGridTitleLength: 45,
  maxSubtitleLength: 80,
  maxMetadataLength: 1000,
  maxQuickReplies: 13,
  maxQuickReplyTitleLength: 20,
  maxQuickReplyPayloadLength: 1000,
  maxMultipleImages: 30,
  maxGenericElements: 10,
  maxProductElements: 10,
  maxReceiptElements: 100,
  maxButtonsPerElement: 3,
  maxImageGridImages: 6,
  minImageGridImages: 2,
  maxPersistentMenuItems: 20,
  maxPersistentMenuTitleLength: 30,
  maxIceBreakers: 4,
  maxWhitelistedDomains: 50,
  maxCommandsPerLocale: 100,
  maxCommandNameLength: 32,
  maxCommandDescriptionLength: 64,
  maxPersonaNameLength: 50,
  maxFeedbackTitleLength: 65,
  maxFeedbackSubtitleLength: 80,
  maxFeedbackButtonTitleLength: 20,
  maxFeedbackQuestionTitleLength: 85,
  maxFeedbackPlaceholderLength: 65,
  maxFeedbackFollowUpLength: 400,
  maxFeedbackIdLength: 80,
  maxEditsPerMessage: 5,
  maxImageBytes: 8 * 1024 * 1024,
  maxMediaBytes: 25 * 1024 * 1024,
  maxListLimit: 100,
  maxConversationMessageDetails: 20,
  standardWindowMs: 24 * 60 * 60 * 1000,
  adWindowMs: 7 * 24 * 60 * 60 * 1000,
  humanAgentWindowMs: 7 * 24 * 60 * 60 * 1000,
  customerFeedbackWindowMs: 7 * 24 * 60 * 60 * 1000,
  privateReplyWindowMs: 7 * 24 * 60 * 60 * 1000,
  attachmentTtlMs: 90 * 24 * 60 * 60 * 1000,
  threadControlDefaultDurationSec: 24 * 60 * 60,
} as const;

export const DEPRECATED_MESSAGE_TAGS = new Set([
  'CONFIRMED_EVENT_UPDATE',
  'ACCOUNT_UPDATE',
  'POST_PURCHASE_UPDATE',
]);

export const SUPPORTED_MESSAGE_TAGS = new Set([
  'HUMAN_AGENT',
  'CUSTOMER_FEEDBACK',
  'CONFIRMED_EVENT_UPDATE',
  'ACCOUNT_UPDATE',
  'POST_PURCHASE_UPDATE',
]);

// Order matches real API error response (observed December 2026).
export const MESSAGING_TYPES_LIST = [
  'RESPONSE',
  'UPDATE',
  'MESSAGE_TAG',
  'UTILITY',
] as const;

export const SUPPORTED_MESSAGING_TYPES = new Set<string>(MESSAGING_TYPES_LIST);

export const SENDER_ACTIONS_LIST = [
  'mark_seen',
  'typing_on',
  'typing_off',
  'react',
  'unreact',
] as const;

export const SUPPORTED_SENDER_ACTIONS = new Set<string>(SENDER_ACTIONS_LIST);

export const NOTIFICATION_TYPES_LIST = [
  'REGULAR',
  'SILENT_PUSH',
  'NO_PUSH',
] as const;

export const SUPPORTED_NOTIFICATION_TYPES = new Set<string>(NOTIFICATION_TYPES_LIST);

export const LIKE_STICKER_ID = 369239263222822;
export const PAGE_INBOX_APP_ID = '26390203743090';

export interface MessengerSettings {
  delivery: 'auto' | 'manual';
  delivered_after_ms: number;
  read: 'auto' | 'manual';
  sticker_transition_dual_attachment: boolean;
  enforce_window: boolean;
}

export interface StoredReaction {
  by: 'business' | 'customer';
  emoji: string;
  reaction: string;
  at: number;
}

export interface StoredAttachment {
  type: string;
  payload: Record<string, unknown>;
}

export interface StoredMediaInfo {
  id: string;
  url: string;
  mime_type: string;
  filename?: string;
  size: number;
  caption?: string;
  voice?: boolean;
}

export interface MessengerMessageRecord {
  id: string;
  thread_id: string;
  page_id: string;
  contact_id: string;
  platform: 'messenger' | 'instagram';
  direction: 'in' | 'out';
  type: string;
  at: number;
  text?: string;
  attachments?: StoredAttachment[];
  media?: StoredMediaInfo;
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  call?: Record<string, unknown>;
  interactive?: Record<string, unknown>;
  template?: Record<string, unknown>;
  quick_replies?: Array<Record<string, unknown>>;
  quick_reply_payload?: string;
  postback?: { title?: string; payload?: string };
  referral?: Record<string, unknown>;
  commands?: Array<{ name: string }>;
  reply_to?: string;
  is_self_reply?: boolean;
  metadata?: string;
  app_id?: string;
  persona_id?: string;
  messaging_type?: string;
  tag?: string;
  notification_type?: string;
  private_reply_target?: string;
  reactions: StoredReaction[];
  status?: 'accepted' | 'sent' | 'delivered' | 'read' | 'failed';
  error?: { code: number; title: string };
  edited: boolean;
  edit_count: number;
  unsent: boolean;
}

export interface MessengerThreadRecord {
  id: string;
  page_id: string;
  contact_id: string;
  platform: 'messenger' | 'instagram';
  updated_at: number;
  unread: number;
  last_customer_message_at: number | null;
  window_open_until: number | null;
  last_ad_referral_at: number | null;
  delivery_watermark: number;
  read_watermark: number;
  owner_app_id: string | null;
  owner_expiration: number | null;
  folder: string;
}

export interface ReusableAttachmentRecord {
  id: string;
  page_id: string;
  type: 'image' | 'video' | 'audio' | 'file';
  url?: string;
  media_id?: string;
  mime_type: string;
  file_size: number;
  created_at: number;
  expires_at: number;
}

export interface MessengerProfileData {
  get_started?: { payload: string };
  greeting?: Array<{ locale: string; text: string }>;
  ice_breakers?: unknown[];
  persistent_menu?: Array<Record<string, unknown>>;
  whitelisted_domains?: string[];
  account_linking_url?: string;
  commands?: Array<Record<string, unknown>>;
  subject_to_new_eu_privacy_rules?: boolean;
}

// docs: business-messaging/messenger-platform/messenger-profile/supported-locales.md
export const SUPPORTED_GREETING_LOCALES = new Set<string>([
  'default',
  'af_ZA', 'ar_AR', 'bn_IN', 'cs_CZ', 'da_DK', 'de_DE', 'el_GR', 'en_GB', 'en_US',
  'es_ES', 'es_LA', 'fi_FI', 'fr_FR', 'gu_IN', 'he_IL', 'hi_IN', 'hr_HR', 'hu_HU',
  'id_ID', 'it_IT', 'ja_JP', 'kn_IN', 'ko_KR', 'ml_IN', 'mr_IN', 'ms_MY', 'nb_NO',
  'nl_NL', 'pa_IN', 'pl_PL', 'pt_BR', 'pt_PT', 'ro_RO', 'ru_RU', 'sk_SK', 'sv_SE',
  'ta_IN', 'te_IN', 'th_TH', 'tl_PH', 'tr_TR', 'uk_UA', 'vi_VN', 'zh_CN', 'zh_HK', 'zh_TW',
]);
