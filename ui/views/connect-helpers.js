// Pure helpers for the Connect your application dialog.
import { t } from '../i18n/index.js';

export const CHANNELS = ['whatsapp', 'messenger', 'instagram'];

export const CHANNEL_META = {
  whatsapp: { badge: 'wa', labelKey: 'ch.whatsapp', object: 'whatsapp_business_account' },
  messenger: { badge: 'ms', labelKey: 'ch.messenger', object: 'page' },
  instagram: { badge: 'ig', labelKey: 'ch.instagram', object: 'instagram' },
};

const FIELD_LABEL_KEYS = {
  phone_number_id: 'connect.field.phone_number_id',
  waba_id: 'connect.field.waba_id',
  access_token: 'connect.field.access_token',
  app_secret: 'connect.field.app_secret',
  app_id: 'connect.field.app_id',
  page_id: 'connect.field.page_id',
  page_access_token: 'connect.field.page_access_token',
  ig_account_id: 'connect.field.ig_account_id',
  graph_url: 'connect.field.graph_url',
  graph_http_url: 'connect.field.graph_http_url',
  ca_url: 'connect.field.ca_url',
};

const KNOWN_ERRORS = new Set([
  'invalid_url',
  'host_not_allowed',
  'unreachable',
  'timeout',
  'tls',
  'wrong_verify_token',
  'http_error',
  'invalid_channel',
  'missing_account',
  'invalid_params',
]);

export function fieldLabel(key) {
  return t(FIELD_LABEL_KEYS[key] || key);
}

export function formatShortTime(tsMs) {
  if (typeof tsMs !== 'number' || !Number.isFinite(tsMs) || tsMs <= 0) return '';
  try {
    return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(tsMs));
  } catch {
    const d = new Date(tsMs);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
}

export function describeChannelState(view) {
  if (!view || !view.connected) {
    return { text: t('connect.stateDisconnected'), failing: false };
  }
  const ld = view.last_delivery;
  if (!ld) {
    return { text: t('connect.stateConnected'), failing: false };
  }
  if (ld.http_status === null || ld.http_status === undefined) {
    return { text: t('connect.stateFailingNoStatus'), failing: true };
  }
  if (ld.http_status >= 400) {
    return { text: t('connect.stateFailing', { status: ld.http_status }), failing: true };
  }
  const time = formatShortTime(ld.at);
  return {
    text: time ? t('connect.stateConnectedAt', { time }) : t('connect.stateConnected'),
    failing: false,
  };
}

export function connectErrorText(err) {
  const code = err && typeof err.code === 'string' ? err.code : '';
  const status = err && typeof err.http_status === 'number'
    ? err.http_status
    : (err && typeof err.status === 'number' ? err.status : undefined);
  if (KNOWN_ERRORS.has(code)) {
    return t(`connect.err.${code}`, { status: status ?? '' });
  }
  return t('connect.err.unknown');
}

const ADVANCED_KEYS = new Set(['app_id', 'graph_url', 'graph_http_url', 'ca_url']);

export function splitStep1Rows(data, channelView) {
  const all = buildStep1Rows(data, channelView);
  const primary = [];
  const advanced = [];
  for (const row of all) {
    if (ADVANCED_KEYS.has(row.key)) advanced.push(row);
    else primary.push(row);
  }
  return { primary, advanced, all };
}

export function buildStep1Rows(data, channelView) {
  const rows = [];
  for (const item of channelView?.values || []) {
    rows.push({
      key: item.key,
      label: fieldLabel(item.key),
      value: String(item.value ?? ''),
      secret: Boolean(item.secret),
    });
  }
  if (data?.graph_url) {
    rows.push({
      key: 'graph_url',
      label: fieldLabel('graph_url'),
      value: String(data.graph_url),
      secret: false,
    });
  }
  if (data?.graph_http_url && data.graph_http_url !== data.graph_url) {
    rows.push({
      key: 'graph_http_url',
      label: fieldLabel('graph_http_url'),
      value: String(data.graph_http_url),
      secret: false,
    });
  }
  return rows;
}

export function formatCopyAllText(rows) {
  return rows.map((r) => `${r.label}: ${r.value}`).join('\n');
}

export function maskSecretValue(raw) {
  const s = String(raw ?? '');
  if (s.length <= 8) return '••••••••';
  if (s.startsWith('EAA') && s.length > 14) {
    return `${s.slice(0, 4)}${'•'.repeat(16)}${s.slice(-4)}`;
  }
  return `${'•'.repeat(20)}${s.slice(-4)}`;
}
