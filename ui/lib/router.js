// Hash-based URL router so every view, channel, business, and contact is addressable.
export const VALID_VIEWS = ['phone', 'webhooks', 'faults', 'business', 'ads'];
export const VALID_CHANNELS = ['whatsapp', 'messenger', 'instagram'];

export function parseRoute(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  const [pathPart, queryPart] = raw.split('?');
  const seg = (pathPart || '/phone').replace(/^\/+/, '').split('/')[0] || 'phone';
  const view = VALID_VIEWS.includes(seg) ? seg : 'phone';
  const sp = new URLSearchParams(queryPart || '');
  const ch = sp.get('channel');
  return {
    view,
    channel: VALID_CHANNELS.includes(ch) ? ch : 'whatsapp',
    business: sp.get('business') || '',
    contact: sp.get('contact') || '',
  };
}

export function buildRouteHash(route) {
  const view = VALID_VIEWS.includes(route.view) ? route.view : 'phone';
  if (view !== 'phone') return `#/${view}`;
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
