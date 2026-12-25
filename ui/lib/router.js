// Hash-based URL router so every view, channel, business, contact, and sub-route is addressable.
export const VALID_VIEWS = ['phone', 'connect', 'whatsapp', 'business', 'ads', 'webhooks', 'faults'];
export const VALID_CHANNELS = ['whatsapp', 'messenger', 'instagram'];

export function parseRoute(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  const [pathPart, queryPart] = raw.split('?');
  const parts = (pathPart || '/phone').replace(/^\/+/, '').split('/').filter(Boolean);
  const seg = parts[0] || 'phone';
  const view = VALID_VIEWS.includes(seg) ? seg : 'phone';
  const sp = new URLSearchParams(queryPart || '');
  const ch = sp.get('channel');
  return {
    view,
    parts: parts.slice(1).map((p) => decodeURIComponent(p)),
    channel: VALID_CHANNELS.includes(ch) ? ch : 'whatsapp',
    business: sp.get('business') || '',
    contact: sp.get('contact') || '',
    waba: sp.get('waba') || '',
  };
}

export function buildRouteHash(route) {
  const view = VALID_VIEWS.includes(route.view) ? route.view : 'phone';
  if (view !== 'phone') {
    const suffix = Array.isArray(route.parts) && route.parts.length > 0
      ? `/${route.parts.map((p) => encodeURIComponent(String(p))).join('/')}`
      : '';
    const sp = new URLSearchParams();
    if (route.waba) sp.set('waba', route.waba);
    const q = sp.toString();
    return `#/${view}${suffix}${q ? `?${q}` : ''}`;
  }
  const sp = new URLSearchParams();
  if (route.channel && VALID_CHANNELS.includes(route.channel)) {
    sp.set('channel', route.channel);
  }
  if (route.business) sp.set('business', route.business);
  if (route.contact) sp.set('contact', route.contact);
  const q = sp.toString();
  return q ? `#/phone?${q}` : '#/phone';
}

export function navigate(route, replace = false) {
  const next = buildRouteHash(route);
  if (location.hash === next) return;
  if (replace) {
    history.replaceState(null, '', next);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    location.hash = next;
  }
}
