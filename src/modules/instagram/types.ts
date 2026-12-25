// Internal types for the Instagram simulator module.
export type IgLoginMode = 'facebook' | 'instagram';

export type IgMessageType =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'document'
  | 'sticker'
  | 'interactive'
  | 'button_reply'
  | 'list_reply'
  | 'template'
  | 'unsupported';

export interface IgMediaPayload {
  id?: string;
  url: string;
  mime_type?: string;
  filename?: string;
  size?: number;
  caption?: string;
  voice?: boolean;
}

export interface IgReactionEntry {
  by: 'business' | 'customer';
  emoji: string;
  reaction?: string;
}

export interface IgStoryContext {
  kind: 'mention' | 'reply';
  story_id: string;
  url: string;
}

export interface IgReferralContext {
  ref?: string;
  source?: string;
  type?: string;
  ad_id?: string;
  product?: { id: string };
  ads_context_data?: {
    ad_title?: string;
    photo_url?: string;
    video_url?: string;
    post_id?: string;
  };
}

export interface IgShareContext {
  kind: 'share' | 'ig_post' | 'ig_reel' | 'reel' | 'story' | 'ig_story' | 'media_share';
  url?: string;
  media_id?: string;
}

export interface IgMessageRecord {
  id: string;
  channel: 'instagram';
  business: string;
  contact: string;
  direction: 'in' | 'out';
  type: IgMessageType;
  at: number;
  text?: string;
  media?: IgMediaPayload;
  attachments?: Array<{ type: string; payload: Record<string, unknown> }>;
  interactive?: Record<string, unknown>;
  reply_to?: string;
  story?: IgStoryContext;
  share?: IgShareContext;
  referral?: IgReferralContext;
  quick_reply_payload?: string;
  postback_title?: string;
  postback_payload?: string;
  private_reply_comment_id?: string;
  messaging_tag?: string;
  reactions: IgReactionEntry[];
  status?: 'accepted' | 'sent' | 'delivered' | 'read' | 'failed';
  error?: { code: number; title: string };
  edited: boolean;
  edit_count: number;
  unsent: boolean;
  is_self?: boolean;
  admin_text?: string;
  handoff_reason?: string;
}

export interface IgContactRecord {
  id: string;
  name: string;
  handle: string;
  picture: string;
  follower_count: number;
  is_verified_user: boolean;
  is_user_follow_business: boolean;
  is_business_follow_user: boolean;
  has_consented: boolean;
  blocked_business: boolean;
  created_at: number;
}

export interface IgConversationRecord {
  id: string;
  business: string;
  contact: string;
  updated_at: number;
  last_customer_message_at: number | null;
  last_customer_action_source: 'standard' | 'ctd_ad' | null;
  unread: number;
  last_read_by_customer: string | null;
  last_read_by_business: string | null;
}

export interface IgSettings {
  delivery: 'auto' | 'manual';
  delivered_after_ms: number;
  read: 'auto' | 'manual';
  webhook_mode: 'auto' | 'facebook' | 'instagram';
  carousel_max: number;
  publishing_quota_total: number;
  container_initial_status: 'IN_PROGRESS' | 'FINISHED';
}

export interface IgAttachmentRecord {
  id: string;
  owner_id: string;
  type: 'image' | 'video' | 'audio' | 'file';
  url?: string;
  media_id?: string;
  mime_type?: string;
  filename?: string;
  is_reusable: boolean;
  created_at: number;
}

export interface IgWelcomeFlowRecord {
  id: string;
  owner_id: string;
  name: string;
  eligible_platforms: string[];
  welcome_message_flow: unknown[];
  is_used_in_ad: boolean;
  last_update_time: string;
}

export interface IgHashtagSearchEntry {
  hashtag_id: string;
  name: string;
  searched_at: number;
}

export const DEFAULT_IG_SETTINGS: IgSettings = {
  delivery: 'auto',
  delivered_after_ms: 0,
  read: 'manual',
  webhook_mode: 'auto',
  carousel_max: 10,
  publishing_quota_total: 50,
  container_initial_status: 'FINISHED',
};

export const IG_SCOPES_FB = {
  basic: 'instagram_basic',
  messages: 'instagram_manage_messages',
  comments: 'instagram_manage_comments',
  publish: 'instagram_content_publish',
  insights: 'instagram_manage_insights',
} as const;

export const IG_SCOPES_IG_LOGIN = {
  basic: 'instagram_business_basic',
  messages: 'instagram_business_manage_messages',
  comments: 'instagram_business_manage_comments',
  publish: 'instagram_business_content_publish',
  insights: 'instagram_business_manage_insights',
} as const;

export const MS_24_HOURS = 24 * 60 * 60 * 1000;
export const MS_7_DAYS = 7 * 24 * 60 * 60 * 1000;
export const MAX_TEXT_BYTES = 1000;
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
export const MAX_QUICK_REPLIES = 13;
export const MAX_QUICK_REPLY_TITLE_CHARS = 20;
export const MAX_GENERIC_ELEMENTS = 10;
export const MAX_BUTTONS = 3;
export const MAX_BUTTON_TEXT_CHARS = 640;
export const MAX_GENERIC_TEXT_CHARS = 80;
export const MAX_ICE_BREAKERS = 4;
export const MAX_CONVERSATION_MESSAGE_DETAILS = 20;
export const MAX_CAPTION_CHARS = 2200;
export const MAX_HASHTAGS_PER_CAPTION = 30;
export const MAX_USER_TAGS_PER_MEDIA = 20;
export const MAX_CONTAINERS_PER_DAY = 400;
export const MAX_HASHTAG_SEARCHES_7_DAYS = 30;
export const MAX_SPONSORS_PER_POST = 2;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
