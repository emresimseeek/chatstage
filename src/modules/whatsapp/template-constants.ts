// Enum tables, required-field maps, and supported language list for WhatsApp message templates.
// docs: business-messaging/whatsapp/templates/template-management.md
// docs: business-messaging/whatsapp/templates/supported-languages.md

export const VALID_CATEGORY_LIST = ['UTILITY', 'MARKETING', 'AUTHENTICATION'] as const;
export const VALID_CATEGORIES = new Set<string>(VALID_CATEGORY_LIST);

// Full historical + current category filter enum observed on GET /{waba}/message_templates (December 2026).
export const VALID_FILTER_CATEGORY_LIST = [
  'ACCOUNT_UPDATE', 'PAYMENT_UPDATE', 'PERSONAL_FINANCE_UPDATE', 'SHIPPING_UPDATE',
  'RESERVATION_UPDATE', 'ISSUE_RESOLUTION', 'APPOINTMENT_UPDATE', 'TRANSPORTATION_UPDATE',
  'TICKET_UPDATE', 'ALERT_UPDATE', 'AUTO_REPLY', 'TRANSACTIONAL', 'OTP', 'UTILITY',
  'MARKETING', 'AUTHENTICATION', 'FREE_SERVICE',
] as const;
export const VALID_FILTER_CATEGORIES = new Set<string>(VALID_FILTER_CATEGORY_LIST);

// Exact orders observed on the real API (December 2026).
export const VALID_COMPONENT_TYPE_LIST = [
  'GREETING', 'HEADER', 'BODY', 'FOOTER', 'BUTTONS', 'CAROUSEL', 'ALBUM',
  'LIMITED_TIME_OFFER', 'CALL_PERMISSION_REQUEST', 'TAP_TARGET_CONFIGURATION', 'ATTACHMENT',
] as const;
export const VALID_COMPONENT_TYPES = new Set<string>(VALID_COMPONENT_TYPE_LIST);

export const VALID_HEADER_FORMAT_LIST = ['TEXT', 'IMAGE', 'DOCUMENT', 'VIDEO', 'LOCATION', 'GIF', 'COLLECTION'] as const;
export const VALID_HEADER_FORMATS = new Set<string>(VALID_HEADER_FORMAT_LIST);

export const VALID_BUTTON_TYPE_LIST = [
  'QUICK_REPLY', 'URL', 'PHONE_NUMBER', 'OTP', 'MPM', 'CATALOG', 'FLOW',
  'VOICE_CALL', 'VIDEO_CALL', 'POSTBACK', 'BOOKING_STATUS', 'PAYMENT_REQUEST',
  'REQUEST_CONTACT_INFO',
] as const;
export const VALID_BUTTON_TYPES = new Set<string>(VALID_BUTTON_TYPE_LIST);

// docs: business-messaging/whatsapp/templates/marketing-templates/coupon-templates.md
// docs: business-messaging/whatsapp/templates/marketing-templates/limited-time-offer-templates.md
export const MARKETING_BUTTON_TYPE_LIST = [...VALID_BUTTON_TYPE_LIST, 'COPY_CODE'] as const;
export const MARKETING_BUTTON_TYPES = new Set<string>(MARKETING_BUTTON_TYPE_LIST);

// docs: business-messaging/whatsapp/templates/components.md
export const BUTTON_MAX_COUNTS: Record<string, number> = {
  URL: 2,
  PHONE_NUMBER: 1,
  COPY_CODE: 1,
  VOICE_CALL: 1,
};

// docs: business-messaging/whatsapp/templates/components.md
// docs: business-messaging/whatsapp/flows/guides/sendingaflow.md
export const BUTTON_TEXT_MAX_LEN: Record<string, number> = {
  QUICK_REPLY: 40,
  URL: 40,
  PHONE_NUMBER: 40,
  FLOW: 25,
  CATALOG: 25,
  MPM: 25,
  VOICE_CALL: 25,
  VIDEO_CALL: 25,
};

// docs: business-messaging/whatsapp/templates/marketing-templates/media-card-carousel-templates.md
export const CAROUSEL_BUTTON_TYPES = new Set<string>(['QUICK_REPLY', 'URL', 'PHONE_NUMBER']);
export const CAROUSEL_HEADER_FORMATS = new Set<string>(['IMAGE', 'VIDEO']);

// docs: business-messaging/whatsapp/templates/supported-languages.md
export const SUPPORTED_TEMPLATE_LANGUAGES = new Set<string>([
  'af', 'sq', 'ar', 'ar_EG', 'ar_AE', 'ar_LB', 'ar_MA', 'ar_QA', 'az', 'be_BY', 'bn', 'bn_IN',
  'bg', 'ca', 'zh_CN', 'zh_HK', 'zh_TW', 'hr', 'cs', 'da', 'prs_AF', 'nl', 'nl_BE',
  'en', 'en_GB', 'en_US', 'en_AE', 'en_AU', 'en_CA', 'en_GH', 'en_IE', 'en_IN', 'en_JM',
  'en_MY', 'en_NZ', 'en_QA', 'en_SG', 'en_UG', 'en_ZA', 'et', 'fil', 'fi', 'fr', 'fr_BE',
  'fr_CA', 'fr_CH', 'fr_CI', 'fr_MA', 'ka', 'de', 'de_AT', 'de_CH', 'el', 'gu', 'ha', 'he',
  'hi', 'hu', 'id', 'ga', 'it', 'ja', 'kn', 'kk', 'rw_RW', 'ko', 'ky_KG', 'lo', 'lv', 'lt',
  'mk', 'ms', 'ml', 'mr', 'nb', 'ps_AF', 'fa', 'pl', 'pt_BR', 'pt_PT', 'pa', 'ro', 'ru',
  'sr', 'si_LK', 'sk', 'sl', 'es', 'es_AR', 'es_CL', 'es_CO', 'es_CR', 'es_DO', 'es_EC',
  'es_HN', 'es_MX', 'es_PA', 'es_PE', 'es_ES', 'es_UY', 'sw', 'sv', 'ta', 'te', 'th', 'tr',
  'uk', 'ur', 'uz', 'vi', 'zu',
]);

export const MEDIA_HEADER_FORMATS = new Set(['IMAGE', 'VIDEO', 'DOCUMENT', 'GIF']);

export const BUTTON_REQUIRED_FIELDS: Record<string, readonly string[]> = {
  URL: ['text', 'url'],
  PHONE_NUMBER: ['text', 'phone_number'],
  QUICK_REPLY: ['text'],
  COPY_CODE: ['example'],
  FLOW: ['text'],
  CATALOG: ['text'],
  MPM: ['text'],
  VOICE_CALL: ['text'],
  VIDEO_CALL: ['text'],
};

export function templateLanguageLabel(code: string): string {
  try {
    const label = new Intl.DisplayNames(['en'], { type: 'language' }).of(code.replace('_', '-'));
    if (label) return label;
  } catch {
    // Fall back to raw code.
  }
  return code;
}
