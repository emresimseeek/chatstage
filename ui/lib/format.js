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
  if (msg.text) return msg.text;
  switch (msg.type) {
    case 'image': return msg.media?.caption ? `Photo: ${msg.media.caption}` : '[Photo]';
    case 'video': return msg.media?.caption ? `Video: ${msg.media.caption}` : '[Video]';
    case 'audio': return msg.media?.voice ? '[Voice message]' : '[Audio]';
    case 'document': return msg.media?.filename ? `[File] ${msg.media.filename}` : '[Document]';
    case 'sticker': return '[Sticker]';
    case 'location': return msg.location?.name ? `[Location] ${msg.location.name}` : '[Location]';
    case 'contacts': return '[Contact card]';
    case 'template': return msg.template?.body || msg.template?.text || msg.template?.elements?.[0]?.title || `[Template] ${msg.template?.name || msg.template?.template_type || ''}`;
    case 'interactive': return msg.interactive?.body?.text || msg.text || '[Interactive]';
    case 'postback': return msg.postback?.title || msg.text || '[Postback]';
    case 'button_reply': return msg.interactive?.button_reply?.title || msg.text || '[Button reply]';
    case 'list_reply': return msg.interactive?.list_reply?.title || msg.text || '[List reply]';
    default: return msg.story ? `[Story ${msg.story.kind}]` : `[${msg.type || 'message'}]`;
  }
}

export function windowStatus(openUntil, nowMs) {
  if (!openUntil || !Number.isFinite(openUntil)) return 'none';
  return openUntil > nowMs ? 'open' : 'closed';
}
