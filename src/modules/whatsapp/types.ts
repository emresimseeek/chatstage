// Shared internal types for the WhatsApp Cloud API module.
// docs: business-messaging/whatsapp/messages/send-messages.md
// docs: docs/control-api.md

export type WaMessageStatus = 'accepted' | 'sent' | 'delivered' | 'read' | 'played' | 'failed';

export type WaMessageType =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'document'
  | 'sticker'
  | 'location'
  | 'contacts'
  | 'reaction'
  | 'interactive'
  | 'button'
  | 'button_reply'
  | 'list_reply'
  | 'template'
  | 'order'
  | 'system'
  | 'unsupported';

export type WaHealthState = 'ok' | 'unverified' | 'locked' | 'unregistered' | 'payment_missing';

export interface WaSettings {
  delivery: 'auto' | 'manual';
  delivered_after_ms: number;
  read: 'auto' | 'manual';
  unlucky_order: boolean;
  status_version: 'v24' | 'v23';
  parent_bsuid_enabled: boolean;
  identity_check_enabled: boolean;
  free_tier_remaining: number;
  rate_limit_per_min: number;
  pair_limit_per_6s: number;
  business_health_state: WaHealthState;
  auto_approve_templates: boolean;
}

export interface WaContactRecord {
  id: string;
  wa_id: string;
  phone: string;
  name: string;
  handle: string;
  picture: string;
  user_id: string;
  parent_user_id: string;
  username?: string;
  phone_hidden?: boolean;
  identity_key_hash: string;
}

export interface WaMediaMeta {
  id: string;
  owner_id: string;
  mime_type: string;
  sha256: string;
  file_size: number;
  filename?: string;
  source: 'upload' | 'inbound';
  created_at: number;
  expires_at: number;
  download_tokens: Record<string, number>;
  resumable_handle?: string;
}

export interface WaUploadSession {
  id: string;
  app_id: string;
  file_length: number;
  file_type: string;
  file_name: string;
  chunks_base64: string;
  file_offset: number;
  completed: boolean;
  handle?: string;
  created_at: number;
}

export interface WaReaction {
  by: 'business' | 'customer';
  emoji: string;
}

export interface WaRenderedTemplateCard {
  header?: Record<string, unknown>;
  body?: string;
  buttons: Array<Record<string, unknown>>;
}

export interface WaRenderedTemplate {
  name: string;
  language: string;
  header?: Record<string, unknown>;
  body: string;
  footer?: string;
  buttons: Array<Record<string, unknown>>;
  limited_time_offer?: {
    text?: string;
    has_expiration?: boolean;
    expiration_time_ms?: number;
  };
  call_permission_request?: boolean;
  cards?: WaRenderedTemplateCard[];
}

export interface WaMessageRecord {
  id: string;
  channel: 'whatsapp';
  business: string;
  contact: string;
  direction: 'in' | 'out';
  type: WaMessageType;
  at: number;
  text?: string;
  media?: {
    id: string;
    url: string;
    mime_type: string;
    filename?: string;
    size: number;
    caption?: string;
    voice?: boolean;
    animated?: boolean;
    source_link?: string;
  };
  location?: {
    latitude: number;
    longitude: number;
    name?: string;
    address?: string;
    url?: string;
  };
  contacts?: Array<Record<string, unknown>>;
  interactive?: Record<string, unknown>;
  template?: WaRenderedTemplate;
  order?: Record<string, unknown>;
  system?: Record<string, unknown>;
  unsupported?: Record<string, unknown>;
  referral?: Record<string, unknown>;
  context?: Record<string, unknown>;
  reply_to?: string;
  reactions: WaReaction[];
  status?: WaMessageStatus;
  error?: {
    code: number;
    title: string;
    details?: string;
  };
  edited: boolean;
  unsent: boolean;
  biz_opaque_callback_data?: string;
  category?: string;
  conversation_id?: string;
  sent_to_bsuid?: boolean;
  sent_to_parent_bsuid?: boolean;
  recipient_input?: string;
  pricing_emitted?: boolean;
  status_history?: string[];
  original_payload?: Record<string, unknown>;
  is_voice?: boolean;
  template_id?: string;
  click_count?: number;
}

export interface WaChatRecord {
  id: string;
  business: string;
  contact: string;
  last_message_id?: string;
  last_inbound_at: number | null;
  unread: number;
  free_entry_point_until: number | null;
  pair_send_timestamps: number[];
  customer_typing: boolean;
  business_typing: boolean;
}

export interface WaBlockedUserEntry {
  wa_id?: string;
  user_id?: string;
  blocked_at: number;
}

export interface WaTemplateComponent {
  type: string;
  format?: string;
  text?: string;
  example?: Record<string, unknown>;
  buttons?: Array<Record<string, unknown>>;
  cards?: Array<Record<string, unknown>>;
  limited_time_offer?: Record<string, unknown>;
  add_security_recommendation?: boolean;
  code_expiration_minutes?: number;
}

export interface WaTemplateRecord {
  id: string;
  waba_id: string;
  name: string;
  language: string;
  category: string;
  sub_category?: string;
  parameter_format: 'POSITIONAL' | 'NAMED';
  status: string;
  quality_score: { score: string; date: number };
  rejected_reason: string;
  components: WaTemplateComponent[];
  library_template_name?: string;
  message_send_ttl_seconds?: number;
  allow_category_change?: boolean;
  disable_ios_autofill?: boolean;
  is_primary_device_delivery_only?: boolean;
  correct_category?: string;
  previous_category?: string;
  edit_timestamps: number[];
  last_updated_time: number;
  deleted_at?: number;
}

export interface WaQrCodeRecord {
  code: string;
  phone_id: string;
  prefilled_message: string;
  deep_link_url: string;
  qr_image_url?: string;
  format?: 'SVG' | 'PNG';
}

export interface WaFlowRecord {
  id: string;
  waba_id: string;
  name: string;
  categories: string[];
  status: 'DRAFT' | 'PUBLISHED' | 'DEPRECATED' | 'BLOCKED' | 'THROTTLED';
  validation_errors: Array<Record<string, unknown>>;
  flow_json?: string;
  endpoint_uri?: string;
  application_id?: string;
  preview_token?: string;
  preview_expires_at?: string;
}

export interface WaErrorDescriptor {
  code: number;
  title: string;
  details: string;
  httpStatus: number;
  type?: string;
  isTransient?: boolean;
}
