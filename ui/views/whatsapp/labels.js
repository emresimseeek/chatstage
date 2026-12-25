// Human-readable EN/TR labels for Meta API enums, languages, and timezones.
import { getLang } from '../../i18n/index.js';

export const WA_TIMEZONES = [
  { id: '0', name: 'UTC', offset: 'UTC+00:00' },
  { id: '1', name: 'America/Los_Angeles (Pacific Time)', offset: 'UTC-08:00' },
  { id: '2', name: 'America/Denver (Mountain Time)', offset: 'UTC-07:00' },
  { id: '6', name: 'America/Chicago (Central Time)', offset: 'UTC-06:00' },
  { id: '7', name: 'America/New_York (Eastern Time)', offset: 'UTC-05:00' },
  { id: '14', name: 'America/Sao_Paulo', offset: 'UTC-03:00' },
  { id: '24', name: 'Europe/London', offset: 'UTC+00:00' },
  { id: '25', name: 'Europe/Berlin', offset: 'UTC+01:00' },
  { id: '47', name: 'Europe/Paris', offset: 'UTC+01:00' },
  { id: '54', name: 'Europe/Istanbul', offset: 'UTC+03:00' },
  { id: '63', name: 'Asia/Dubai', offset: 'UTC+04:00' },
  { id: '70', name: 'Asia/Kolkata', offset: 'UTC+05:30' },
  { id: '89', name: 'Asia/Singapore', offset: 'UTC+08:00' },
  { id: '99', name: 'Asia/Tokyo', offset: 'UTC+09:00' },
  { id: '132', name: 'Australia/Sydney', offset: 'UTC+10:00' },
];

const LABELS = {
  en: {
    // Categories
    UTILITY: 'Utility', MARKETING: 'Marketing', AUTHENTICATION: 'Authentication',
    // Template statuses
    APPROVED: 'Approved', PENDING: 'In review', REJECTED: 'Rejected', PAUSED: 'Paused',
    DISABLED: 'Disabled', IN_APPEAL: 'In appeal', PENDING_DELETION: 'Pending deletion',
    DELETED: 'Deleted', ARCHIVED: 'Archived', LIMIT_EXCEEDED: 'Limit exceeded',
    // Quality (WhatsApp Manager wording)
    GREEN: 'High quality', YELLOW: 'Medium quality', RED: 'Low quality', UNKNOWN: 'Quality pending',
    // Media & button types
    IMAGE: 'Image', VIDEO: 'Video', DOCUMENT: 'Document', LOCATION: 'Location', TEXT: 'Text',
    QUICK_REPLY: 'Quick reply', URL: 'Website URL', PHONE_NUMBER: 'Phone number',
    FLOW: 'Flow', CATALOG: 'Catalog', MPM: 'Multi-product', VOICE_CALL: 'Voice call',
    // Phone / Flow / Account statuses
    CONNECTED: 'Connected', DISCONNECTED: 'Disconnected', RESTRICTED: 'Restricted',
    BANNED: 'Banned', FLAGGED: 'Flagged', VERIFIED: 'Verified', NOT_VERIFIED: 'Not verified',
    DECLINED: 'Declined', PENDING_REVIEW: 'Pending review', DRAFT: 'Draft',
    PUBLISHED: 'Published', DEPRECATED: 'Deprecated', THROTTLED: 'Throttled', BLOCKED: 'Blocked',
    ENABLED: 'Enabled', DISABLED_CALL: 'Disabled', DEFAULT: 'Default', DISABLE_ALL: 'Hidden',
    // Param formats & reasons
    POSITIONAL: 'Numbered', NAMED: 'Named',
    NONE: 'None', INVALID_FORMAT: 'Invalid format', INCORRECT_CATEGORY: 'Incorrect category',
    ABUSIVE_CONTENT: 'Abusive content', PROMOTIONAL: 'Promotional content', SCAM: 'Scam or fraud',
    TAG_CONTENT_MISMATCH: 'Category mismatch',
    // Limit tiers
    TIER_250: '250 / 24h', TIER_1K: '1,000 / 24h', TIER_2K: '2,000 / 24h', TIER_10K: '10,000 / 24h',
    TIER_100K: '100,000 / 24h', TIER_UNLIMITED: 'Unlimited',
    // Verticals
    OTHER: 'Other', AUTO: 'Automotive', BEAUTY: 'Beauty & spa', APPAREL: 'Apparel',
    EDU: 'Education', ENTERTAIN: 'Entertainment', EVENT_PLAN: 'Event planning', FINANCE: 'Finance',
    GROCERY: 'Grocery', GOVT: 'Government', HOTEL: 'Hotel & lodging', HEALTH: 'Health',
    NONPROFIT: 'Non-profit', PROF_SERVICES: 'Professional services', RETAIL: 'Retail',
    TRAVEL: 'Travel', RESTAURANT: 'Restaurant',
    // Currencies
    USD: 'US Dollar', EUR: 'Euro', GBP: 'British Pound', TRY: 'Turkish Lira',
    BRL: 'Brazilian Real', INR: 'Indian Rupee', MXN: 'Mexican Peso', AED: 'UAE Dirham',
    SAR: 'Saudi Riyal', JPY: 'Japanese Yen',
    // Flow categories
    SIGN_UP: 'Sign up', SIGN_IN: 'Sign in', APPOINTMENT_BOOKING: 'Appointment booking',
    LEAD_GENERATION: 'Lead generation', SHOPPING: 'Shopping', CONTACT_US: 'Contact us',
    CUSTOMER_SUPPORT: 'Customer support', SURVEY: 'Survey',
    // OTP & calling settings
    COPY_CODE: 'Copy code', ONE_TAP: 'One-tap autofill', ZERO_TAP: 'Zero-tap',
    ALLOW_APPROVED_PERMISSION_ONLY: 'Approved permission only',
    ALLOW_UNLESS_PERMISSION_REVOKED: 'Allow unless revoked',
    RESTRICTED_BUSINESS_INITIATED_CALLING: 'Business-initiated calls restricted',
    RESTRICTED_USER_INITIATED_CALLING: 'User-initiated calls restricted',
    RESTRICTED_USER_INITIATED_CALLING_CALL_BUTTON_HIDDEN: 'Call button hidden',
  },
  tr: {
    UTILITY: 'Bilgilendirme', MARKETING: 'Pazarlama', AUTHENTICATION: 'Doğrulama',
    APPROVED: 'Onaylı', PENDING: 'İncelemede', REJECTED: 'Reddedildi', PAUSED: 'Duraklatıldı',
    DISABLED: 'Devre dışı', IN_APPEAL: 'İtirazda', PENDING_DELETION: 'Silinmeyi bekliyor',
    DELETED: 'Silindi', ARCHIVED: 'Arşivlendi', LIMIT_EXCEEDED: 'Limit aşıldı',
    GREEN: 'Yüksek kalite', YELLOW: 'Orta kalite', RED: 'Düşük kalite', UNKNOWN: 'Kalite bekleniyor',
    IMAGE: 'Görsel', VIDEO: 'Video', DOCUMENT: 'Belge', LOCATION: 'Konum', TEXT: 'Metin',
    QUICK_REPLY: 'Hızlı yanıt', URL: 'Web bağlantısı', PHONE_NUMBER: 'Telefon numarası',
    FLOW: 'Flow', CATALOG: 'Katalog', MPM: 'Çoklu ürün', VOICE_CALL: 'Sesli arama',
    CONNECTED: 'Bağlı', DISCONNECTED: 'Bağlı değil', RESTRICTED: 'Kısıtlı',
    BANNED: 'Yasaklı', FLAGGED: 'İşaretli', VERIFIED: 'Doğrulandı', NOT_VERIFIED: 'Doğrulanmadı',
    DECLINED: 'Reddedildi', PENDING_REVIEW: 'İncelemede', DRAFT: 'Taslak',
    PUBLISHED: 'Yayında', DEPRECATED: 'Kullanım dışı', THROTTLED: 'Kısıtlı hız', BLOCKED: 'Engelli',
    ENABLED: 'Etkin', DISABLED_CALL: 'Kapalı', DEFAULT: 'Varsayılan', DISABLE_ALL: 'Gizli',
    POSITIONAL: 'Numaralı', NAMED: 'İsimli',
    NONE: 'Yok', INVALID_FORMAT: 'Geçersiz format', INCORRECT_CATEGORY: 'Yanlış kategori',
    ABUSIVE_CONTENT: 'Uygunsuz içerik', PROMOTIONAL: 'Tanıtım içeriği', SCAM: 'Dolandırıcılık',
    TAG_CONTENT_MISMATCH: 'Kategori uyuşmazlığı',
    TIER_250: '250 / 24s', TIER_1K: '1.000 / 24s', TIER_2K: '2.000 / 24s', TIER_10K: '10.000 / 24s',
    TIER_100K: '100.000 / 24s', TIER_UNLIMITED: 'Sınırsız',
    OTHER: 'Diğer', AUTO: 'Otomotiv', BEAUTY: 'Güzellik ve spa', APPAREL: 'Giyim',
    EDU: 'Eğitim', ENTERTAIN: 'Eğlence', EVENT_PLAN: 'Etkinlik planlama', FINANCE: 'Finans',
    GROCERY: 'Market', GOVT: 'Kamu', HOTEL: 'Otel', HEALTH: 'Sağlık',
    NONPROFIT: 'Kâr amacı gütmeyen', PROF_SERVICES: 'Profesyonel hizmetler', RETAIL: 'Perakende',
    TRAVEL: 'Seyahat', RESTAURANT: 'Restoran',
    USD: 'ABD Doları', EUR: 'Euro', GBP: 'İngiliz Sterlini', TRY: 'Türk Lirası',
    BRL: 'Brezilya Reali', INR: 'Hindistan Rupisi', MXN: 'Meksika Pesosu', AED: 'BAE Dirhemi',
    SAR: 'Suudi Riyali', JPY: 'Japon Yeni',
    SIGN_UP: 'Kayıt ol', SIGN_IN: 'Giriş yap', APPOINTMENT_BOOKING: 'Randevu',
    LEAD_GENERATION: 'Potansiyel müşteri', SHOPPING: 'Alışveriş', CONTACT_US: 'İletişim',
    CUSTOMER_SUPPORT: 'Müşteri desteği', SURVEY: 'Anket',
    COPY_CODE: 'Kodu kopyala', ONE_TAP: 'Tek dokunuş otomatik doldur', ZERO_TAP: 'Otomatik (zero-tap)',
    ALLOW_APPROVED_PERMISSION_ONLY: 'Yalnızca onaylı izinle',
    ALLOW_UNLESS_PERMISSION_REVOKED: 'İptal edilmedikçe izinli',
    RESTRICTED_BUSINESS_INITIATED_CALLING: 'İşletme aramaları kısıtlı',
    RESTRICTED_USER_INITIATED_CALLING: 'Müşteri aramaları kısıtlı',
    RESTRICTED_USER_INITIATED_CALLING_CALL_BUTTON_HIDDEN: 'Arama düğmesi gizli',
  },
};

export function waLabel(raw, lang = getLang()) {
  const key = String(raw ?? '').trim().toUpperCase();
  const dict = LABELS[lang] || LABELS.en;
  return dict[key] || LABELS.en[key] || String(raw ?? '');
}

export function waQualityLabel(raw, lang = getLang()) {
  return waLabel(raw || 'UNKNOWN', lang);
}

export function waQualityTone(raw) {
  const k = String(raw || 'UNKNOWN').toUpperCase();
  if (k === 'RED') return 'danger';
  if (k === 'YELLOW') return 'warn';
  return '';
}

export function waStatusTone(raw) {
  const k = String(raw || '').toUpperCase();
  if (k === 'REJECTED' || k === 'DISABLED' || k === 'BANNED' || k === 'BLOCKED' || k === 'DECLINED' || k === 'RESTRICTED' || k === 'DISCONNECTED') return 'danger';
  if (k === 'PENDING' || k === 'PAUSED' || k === 'IN_APPEAL' || k === 'FLAGGED' || k === 'PENDING_REVIEW' || k === 'NOT_VERIFIED' || k === 'THROTTLED' || k === 'LIMITED') return 'warn';
  return '';
}

export function waLanguageLabel(code, lang = getLang()) {
  const raw = String(code || '').trim();
  if (!raw) return '';
  try {
    const bcp = raw.replace('_', '-');
    const name = new Intl.DisplayNames([lang === 'tr' ? 'tr' : 'en'], { type: 'language' }).of(bcp);
    if (name && name.toLowerCase() !== bcp.toLowerCase()) return name;
  } catch { /* fallback */ }
  return raw;
}

export function waTimezoneLabel(id) {
  const s = String(id ?? '0');
  const found = WA_TIMEZONES.find((z) => z.id === s);
  return found ? `${found.name} (${found.offset})` : `Timezone ${s}`;
}

export function formatShortDate(raw, lang = getLang()) {
  if (!raw) return '—';
  const ms = Number(raw) > 1e12 ? Number(raw) : Number(raw) * 1000;
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  return new Date(ms).toLocaleDateString(lang === 'tr' ? 'tr-TR' : 'en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}
