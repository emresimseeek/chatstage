// Pure formatting helpers shared by views and unit tests.
export function formatTime(ms, lang = 'en') {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const locale = lang === 'tr' ? 'tr-TR' : 'en-GB';
  return d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

export function formatDateTime(ms, lang = 'en') {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const locale = lang === 'tr' ? 'tr-TR' : 'en-GB';
  return d.toLocaleString(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function formatDayLabel(ms, nowMs, t, lang = 'en') {
  const key = dayKey(ms);
  if (key === dayKey(nowMs)) return t('chat.today');
  if (key === dayKey(nowMs - 86_400_000)) return t('chat.yesterday');
  const locale = lang === 'tr' ? 'tr-TR' : 'en-US';
  return new Date(ms).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatListTime(ms, nowMs, lang = 'en') {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  if (dayKey(ms) === dayKey(nowMs)) return formatTime(ms, lang);
  if (dayKey(ms) === dayKey(nowMs - 86_400_000)) return lang === 'tr' ? 'Dün' : 'Yesterday';
  const locale = lang === 'tr' ? 'tr-TR' : 'en-GB';
  return new Date(ms).toLocaleDateString(locale, { day: '2-digit', month: '2-digit' });
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function prettyJson(value) {
  if (value === undefined) return '';
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function messagePreview(msg, t) {
  if (!msg) return '';
  if (msg.unsent) return t('chat.unsent');
  if (msg.text && String(msg.text).trim()) return msg.text;
  switch (msg.type) {
    case 'text': return t('chat.type.text');
    case 'image': return msg.media?.caption ? `${t('chat.type.image')}: ${msg.media.caption}` : t('chat.type.image');
    case 'video': return msg.media?.caption ? `${t('chat.type.video')}: ${msg.media.caption}` : t('chat.type.video');
    case 'audio': return msg.media?.voice ? t('chat.type.voice') : t('chat.type.audio');
    case 'document': return msg.media?.filename ? `${t('chat.type.document')}: ${msg.media.filename}` : t('chat.type.document');
    case 'sticker': return t('chat.type.sticker');
    case 'location': return msg.location?.name ? `${t('chat.type.location')}: ${msg.location.name}` : t('chat.type.location');
    case 'contacts': return t('chat.type.contacts');
    case 'reaction': return msg.text || t('chat.type.reaction');
    case 'template': {
      const tt = String(msg.template?.template_type || '').toLowerCase();
      if (tt === 'calling_optin') return t('mcall.optin.preview');
      if (tt === 'call_prompt') return t('mcall.prompt.preview');
      const lbl = msg.template?.body || msg.template?.text || msg.template?.elements?.[0]?.title;
      if (lbl) return lbl;
      const name = msg.template?.name || msg.template?.template_type || '';
      return name ? `${t('chat.type.template')}: ${name}` : t('chat.type.template');
    }
    case 'call': {
      const c = msg.call || {};
      if (c.missed) return t(c.video ? 'mcall.line.previewMissedVideo' : 'mcall.line.previewMissedVoice');
      const base = t(c.video ? 'mcall.line.previewVideo' : 'mcall.line.previewVoice');
      return c.duration > 0 ? `${base} (${formatDuration(c.duration)})` : base;
    }
    case 'interactive': return msg.interactive?.body?.text || t('chat.type.interactive');
    case 'postback': return msg.postback?.title || t('chat.type.postback');
    case 'button': return t('chat.type.button');
    case 'button_reply': return msg.interactive?.button_reply?.title || t('chat.type.button_reply');
    case 'list_reply': return msg.interactive?.list_reply?.title || t('chat.type.list_reply');
    case 'order': return t('chat.type.order');
    case 'system': return msg.system?.body || t('chat.type.system');
    case 'unsupported': return t('chat.type.unsupported');
    default: return msg.story ? t('chat.type.story') : t('chat.type.message');
  }
}

export function windowStatus(openUntil, nowMs) {
  if (!openUntil || !Number.isFinite(openUntil)) return 'none';
  return openUntil > nowMs ? 'open' : 'closed';
}
