// Business Manager view strings helper + human-readable enum labels (EN & TR).
import { getLang, t } from '../../i18n/index.js';
import { enBiz } from './i18n-en.js';
import { trBiz } from './i18n-tr.js';

const DICTS = { en: enBiz, tr: trBiz };

const ENUMS_EN = {
  tokenType: { user: 'User', page: 'Page', system_user: 'System user', instagram_user: 'Instagram user', app: 'App' },
  accessLevel: { standard: 'Standard access', advanced: 'Advanced access' },
  permState: { live: 'Approved (live)', in_review: 'In review', rejected: 'Rejected', not_submitted: 'Not submitted' },
  verify: {
    verified: 'Verified', not_verified: 'Not verified', pending: 'Pending',
    pending_need_more_info: 'Needs more info', pending_submission: 'Needs submission',
    rejected: 'Rejected', failed: 'Failed', expired: 'Expired', revoked: 'Revoked', ineligible: 'Ineligible',
  },
  availability: {
    'in stock': 'In stock', 'out of stock': 'Out of stock', 'available for order': 'Available for order',
    discontinued: 'Discontinued', preorder: 'Preorder', pending: 'Pending',
  },
  condition: { new: 'New', refurbished: 'Refurbished', used: 'Used' },
  review: { approved: 'Approved', pending: 'Pending', rejected: 'Rejected' },
  role: { ADMIN: 'Admin', EMPLOYEE: 'Employee', administrators: 'Administrator', developers: 'Developer', testers: 'Tester', analytics_users: 'Analytics user' },
  verdict: { accepted: 'Accepted', duplicate: 'Duplicate', rejected: 'Rejected' },
  permGroup: { pages: 'Pages', instagram: 'Instagram', whatsapp: 'WhatsApp', ads: 'Ads', business: 'Business', login: 'Login', threads: 'Threads' },
};

const ENUMS_TR = {
  tokenType: { user: 'Kullanıcı', page: 'Page', system_user: 'System user', instagram_user: 'Instagram hesabı', app: 'App' },
  accessLevel: { standard: 'Standart erişim', advanced: 'Gelişmiş erişim' },
  permState: { live: 'Onaylı (live)', in_review: 'İncelemede', rejected: 'Reddedildi', not_submitted: 'Gönderilmedi' },
  verify: {
    verified: 'Doğrulandı', not_verified: 'Doğrulanmadı', pending: 'Beklemede',
    pending_need_more_info: 'Ek bilgi gerekli', pending_submission: 'Başvuru gerekli',
    rejected: 'Reddedildi', failed: 'Başarısız', expired: 'Süresi doldu', revoked: 'İptal edildi', ineligible: 'Uygun değil',
  },
  availability: {
    'in stock': 'Stokta', 'out of stock': 'Tükendi', 'available for order': 'Siparişe açık',
    discontinued: 'Satış dışı', preorder: 'Ön sipariş', pending: 'Beklemede',
  },
  condition: { new: 'Yeni', refurbished: 'Yenilenmiş', used: 'İkinci el' },
  review: { approved: 'Onaylandı', pending: 'Beklemede', rejected: 'Reddedildi' },
  role: { ADMIN: 'Admin', EMPLOYEE: 'Çalışan', administrators: 'Yönetici', developers: 'Developer', testers: 'Tester', analytics_users: 'Analitik kullanıcısı' },
  verdict: { accepted: 'Kabul edildi', duplicate: 'Tekrar', rejected: 'Reddedildi' },
  permGroup: { pages: 'Pages', instagram: 'Instagram', whatsapp: 'WhatsApp', ads: 'Ads', business: 'Business', login: 'Login', threads: 'Threads' },
};

export function bt(key, vars) {
  const dict = DICTS[getLang()] || enBiz;
  let text = dict[key] ?? enBiz[key] ?? t(key, vars);
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

export function enumLabel(kind, raw) {
  const map = (getLang() === 'tr' ? ENUMS_TR : ENUMS_EN)[kind];
  const key = String(raw ?? '');
  return map?.[key] ?? key;
}
