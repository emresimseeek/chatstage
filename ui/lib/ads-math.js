// Pure helpers for Ads and Business views: currency formatting, insights aggregation,
// delivery status tones, and secret masking.
const ZERO_DECIMAL = new Set(['CLP', 'COP', 'CRC', 'HUF', 'IDR', 'ISK', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);

export function currencyOffset(currency) {
  return ZERO_DECIMAL.has(String(currency || 'USD').toUpperCase()) ? 1 : 100;
}

export function formatMoney(amount, currency = 'USD') {
  const n = Number(amount);
  const code = String(currency || 'USD').toUpperCase();
  const digits = currencyOffset(code) === 1 ? 0 : 2;
  if (!Number.isFinite(n)) return `0${digits ? '.00' : ''} ${code}`;
  return `${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${code}`;
}

export function formatMinorBudget(minor, currency = 'USD') {
  const n = Number(minor);
  if (!Number.isFinite(n) || n <= 0) return '';
  return formatMoney(n / currencyOffset(currency), currency);
}

export function formatCount(val) {
  const n = Math.round(Number(val) || 0);
  return n.toLocaleString('en-US');
}

export function pickPrimaryResult(actions) {
  if (!Array.isArray(actions) || actions.length === 0) return { type: '', count: 0 };
  const order = ['purchase', 'lead', 'onsite_conversion.messaging_conversation_started_7d', 'link_click'];
  const labels = {
    purchase: 'purchase',
    lead: 'lead',
    'onsite_conversion.messaging_conversation_started_7d': 'conversation',
    link_click: 'link_click',
  };
  for (const key of order) {
    const found = actions.find((a) => a?.action_type === key && Number(a.value) > 0);
    if (found) return { type: labels[key], count: Number(found.value) || 0 };
  }
  return { type: '', count: 0 };
}

export function aggregateInsightRows(rows) {
  const out = { spend: 0, impressions: 0, clicks: 0, results: 0, resultType: '' };
  const typeTotals = new Map();
  for (const r of rows || []) {
    out.spend += Number(r?.spend) || 0;
    out.impressions += Number(r?.impressions) || 0;
    out.clicks += Number(r?.clicks) || 0;
    const res = pickPrimaryResult(r?.actions);
    if (res.count > 0) {
      typeTotals.set(res.type, (typeTotals.get(res.type) || 0) + res.count);
    }
  }
  for (const pref of ['purchase', 'lead', 'conversation', 'link_click']) {
    if (typeTotals.has(pref)) {
      out.resultType = pref;
      out.results = typeTotals.get(pref);
      break;
    }
  }
  return out;
}

export function indexInsightsBy(rows, idField) {
  const grouped = new Map();
  for (const r of rows || []) {
    const id = r?.[idField];
    if (!id) continue;
    const list = grouped.get(id) || [];
    list.push(r);
    grouped.set(id, list);
  }
  const result = new Map();
  for (const [id, list] of grouped) result.set(id, aggregateInsightRows(list));
  return result;
}

export function statusTone(raw) {
  const s = String(raw || '').toUpperCase();
  if (['ACTIVE', 'APPROVED', 'CONNECTED', 'VERIFIED', 'GREEN', 'AVAILABLE', 'PUBLISHED', 'ACCEPTED', 'LIVE'].includes(s)) return 'ok';
  if (['DISAPPROVED', 'REJECTED', 'FAILED', 'BANNED', 'RESTRICTED', 'BLOCKED', 'RED', 'WITH_ISSUES', 'DELETED', 'DISABLED', 'CLOSED', 'REVOKED'].includes(s)) return 'danger';
  if (['PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED', 'PENDING', 'PENDING_REVIEW', 'IN_PROCESS', 'IN_REVIEW', 'YELLOW', 'LIMITED', 'DUPLICATE', 'PENDING_BILLING_INFO', 'UNSETTLED', 'PENDING_NEED_MORE_INFO', 'PENDING_SUBMISSION'].includes(s)) return 'warn';
  return '';
}

export function maskSecret(value) {
  const s = String(value || '');
  if (!s) return '—';
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 4)}••••••••${s.slice(-4)}`;
}

export function extractDomain(urlRaw) {
  if (!urlRaw || typeof urlRaw !== 'string') return 'example.invalid';
  try { return new URL(urlRaw).hostname; } catch { return urlRaw; }
}
