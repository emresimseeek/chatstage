// Shared helpers, control wrappers, constants, and safe WhatsApp markdown renderer.
import { ApiError } from '../../lib/api.js';
import { clear, el } from '../../lib/dom.js';
import { getUserToken } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { codeBlock, confirm as kitConfirm, statusDot } from '../../components/kit.js';

export const WA_LANGUAGES = [
  'en_US', 'en_GB', 'en', 'tr', 'de', 'fr', 'es', 'es_ES', 'es_MX', 'it', 'pt_BR', 'pt_PT',
  'nl', 'pl', 'ru', 'ar', 'ar_EG', 'ar_AE', 'hi', 'id', 'ja', 'ko', 'zh_CN', 'zh_TW',
  'sv', 'da', 'fi', 'nb', 'cs', 'ro', 'uk', 'he', 'th', 'vi', 'el', 'hu', 'az', 'fa',
];

export const REJECTION_REASONS = [
  'INVALID_FORMAT', 'INCORRECT_CATEGORY', 'ABUSIVE_CONTENT', 'PROMOTIONAL', 'SCAM', 'TAG_CONTENT_MISMATCH',
];

export const PROFILE_VERTICALS = [
  'OTHER', 'AUTO', 'BEAUTY', 'APPAREL', 'EDU', 'ENTERTAIN', 'EVENT_PLAN', 'FINANCE',
  'GROCERY', 'GOVT', 'HOTEL', 'HEALTH', 'NONPROFIT', 'PROF_SERVICES', 'RETAIL', 'TRAVEL', 'RESTAURANT',
];

export const FLOW_CATEGORIES = [
  'SIGN_UP', 'SIGN_IN', 'APPOINTMENT_BOOKING', 'LEAD_GENERATION', 'SHOPPING',
  'CONTACT_US', 'CUSTOMER_SUPPORT', 'SURVEY', 'OTHER',
];

export const CURRENCIES = ['USD', 'EUR', 'GBP', 'TRY', 'BRL', 'INR', 'MXN', 'AED', 'SAR', 'JPY'];
export const TIMEZONE_IDS = ['0', '1', '14', '24', '25', '47', '54', '63', '70', '89', '132'];
export const HEALTH_STATES = ['ok', 'unverified', 'locked', 'unregistered', 'payment_missing'];
export const PHONE_STATUSES = ['CONNECTED', 'DISCONNECTED', 'RESTRICTED', 'BANNED', 'FLAGGED'];
export const QUALITY_LEVELS = ['GREEN', 'YELLOW', 'RED', 'UNKNOWN'];
export const LIMIT_TIERS = ['TIER_250', 'TIER_2K', 'TIER_10K', 'TIER_100K', 'TIER_UNLIMITED'];

const enc = encodeURIComponent;

async function ctrlReq(method, path, body) {
  const opts = { method, credentials: 'same-origin', headers: { Accept: 'application/json' } };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  const text = await res.text();
  let json = null;
  if (text) { try { json = JSON.parse(text); } catch { json = null; } }
  if (!res.ok) {
    const e = json?.error || {};
    throw new ApiError(res.status, e.code || `http_${res.status}`, e.message || `Request failed (${res.status})`);
  }
  return json;
}

export const waCtrl = {
  createAccount: (body) => ctrlReq('POST', '/_sim/whatsapp/accounts', body),
  updateAccountMeta: (id, body) => ctrlReq('POST', `/_sim/whatsapp/accounts/${enc(id)}/meta`, body),
  createPhone: (wabaId, body) => ctrlReq('POST', `/_sim/whatsapp/accounts/${enc(wabaId)}/phone_numbers`, body),
  getPhoneState: (id) => ctrlReq('GET', `/_sim/whatsapp/phones/${enc(id)}/state`),
  setPhoneWebhook: (id, body) => ctrlReq('POST', `/_sim/whatsapp/phones/${enc(id)}/webhook`, body),
  phoneDisplayName: (id, body) => ctrlReq('POST', `/_sim/whatsapp/phones/${enc(id)}/display_name`, body),
  templateStats: (wabaId) => ctrlReq('GET', `/_sim/whatsapp/templates/stats?waba_id=${enc(wabaId)}`),
  duplicateTemplate: (id, body) => ctrlReq('POST', `/_sim/whatsapp/templates/${enc(id)}/duplicate`, body),
  scheduleReview: (id, delayMs) => ctrlReq('POST', `/_sim/whatsapp/templates/${enc(id)}/schedule_review`, { delay_ms: delayMs }),
  getReviewSettings: () => ctrlReq('GET', '/_sim/whatsapp/settings/review'),
  saveReviewSettings: (body) => ctrlReq('POST', '/_sim/whatsapp/settings/review', body),
};

export async function uploadResumableMedia(appId, file) {
  const token = await getUserToken();
  const startUrl = `/v27.0/${enc(appId)}/uploads?file_length=${file.size}&file_type=${enc(file.type || 'application/octet-stream')}&file_name=${enc(file.name)}`;
  const startRes = await fetch(startUrl, { method: 'POST', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
  const startJson = await startRes.json().catch(() => null);
  if (!startRes.ok || !startJson?.id) {
    throw new Error(startJson?.error?.message || `Upload init failed (${startRes.status})`);
  }
  const buf = await file.arrayBuffer();
  const upRes = await fetch(`/v27.0/${startJson.id}`, {
    method: 'POST',
    headers: { Authorization: `OAuth ${token}`, file_offset: '0', 'Content-Type': file.type || 'application/octet-stream' },
    body: buf,
  });
  const upJson = await upRes.json().catch(() => null);
  if (!upRes.ok || !upJson?.h) {
    throw new Error(upJson?.error?.message || `Upload transfer failed (${upRes.status})`);
  }
  return upJson.h;
}

export function renderWaFormattedText(raw, container) {
  const text = String(raw || '');
  const tokenRe = /(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~|`[^`\n]+`)/g;
  let last = 0;
  for (const m of text.matchAll(tokenRe)) {
    const idx = m.index ?? 0;
    if (idx > last) container.appendChild(document.createTextNode(text.slice(last, idx)));
    const tok = m[0];
    const inner = tok.slice(1, -1);
    if (tok.startsWith('*')) container.appendChild(el('strong', {}, inner));
    else if (tok.startsWith('_')) container.appendChild(el('em', {}, inner));
    else if (tok.startsWith('~')) container.appendChild(el('s', {}, inner));
    else container.appendChild(el('code', {}, inner));
    last = idx + tok.length;
  }
  if (last < text.length) container.appendChild(document.createTextNode(text.slice(last)));
  return container;
}

export function substituteVars(text, format, exampleMap) {
  return String(text || '').replace(/\{\{([^{}]+)\}\}/g, (whole, key) => {
    const k = String(key).trim();
    const val = exampleMap?.[k];
    return val !== undefined && val !== '' ? String(val) : whole;
  });
}

export function extractTemplateVars(text, format) {
  const found = [];
  const seen = new Set();
  for (const m of String(text || '').matchAll(/\{\{([^{}]+)\}\}/g)) {
    const k = String(m[1]).trim();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    found.push(k);
  }
  if (format === 'POSITIONAL') {
    found.sort((a, b) => Number(a) - Number(b));
  }
  return found;
}

export function healthLabel(v) {
  if (v === 'ok') return t('biz.phone.healthOk');
  if (v === 'unverified') return t('biz.phone.healthUnverified');
  if (v === 'locked') return t('biz.phone.healthLocked');
  if (v === 'unregistered') return t('biz.phone.healthUnreg');
  return t('biz.phone.healthPayment');
}

export function kvRow(label, valueNode) {
  return el('div', { class: 'wa-kv' }, el('span', {}, label), valueNode);
}

export function statusInline(value, label, { badValues = ['REJECTED', 'DISABLED', 'BANNED', 'BLOCKED', 'DECLINED', 'RESTRICTED', 'DISCONNECTED'], warnValues = ['PENDING', 'PAUSED', 'IN_APPEAL', 'FLAGGED', 'PENDING_REVIEW', 'NOT_VERIFIED', 'THROTTLED', 'LIMITED'] } = {}) {
  const k = String(value || '').toUpperCase();
  const state = badValues.includes(k) ? 'bad' : warnValues.includes(k) ? 'warn' : 'ok';
  return el('span', { class: `wa-status-inline${state === 'bad' ? ' is-bad' : ''}` }, statusDot(state), label);
}

export function rawJsonFold(label, data, open = false) {
  return el('details', { class: 'wa-raw-fold', open },
    el('summary', {}, el('span', {}, label), el('span', { class: 'k-muted', style: { fontSize: '12px' } }, open ? '−' : '+')),
    codeBlock(data),
  );
}

export function buildSelect(options, value, onChange, labelFn) {
  const sel = el('select', { class: 'k-select' },
    options.map((o) => el('option', { value: o, selected: String(o) === String(value) }, labelFn ? labelFn(o) : o)),
  );
  if (onChange) sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}

export function openConfirmModal({ title, body, confirmLabel, danger = false, onConfirm }) {
  void kitConfirm({
    title,
    message: body,
    confirmLabel: confirmLabel || t('wa.confirmDelete'),
    cancelLabel: t('chat.cancel'),
    danger,
  }).then(async (ok) => {
    if (ok) await onConfirm();
  });
}

export function openUnsavedModal(onDiscard) {
  openConfirmModal({
    title: t('wa.unsavedTitle'),
    body: t('wa.unsavedBody'),
    confirmLabel: t('wa.discard'),
    danger: true,
    onConfirm: onDiscard,
  });
}
