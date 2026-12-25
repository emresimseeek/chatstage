// Narrow left navigation rail with view links, connection dot, theme & language switchers.
import { clear, el } from '../lib/dom.js';
import { getLang, setLang, t } from '../i18n/index.js';
import { buildRouteHash } from '../lib/router.js';
import { icon } from './icons.js';

const NAV_ITEMS = [
  { view: 'phone', labelKey: 'nav.phone', iconFn: icon.phone },
  { view: 'whatsapp', labelKey: 'nav.whatsapp', iconFn: icon.chat },
  { view: 'business', labelKey: 'nav.business', iconFn: icon.business },
  { view: 'ads', labelKey: 'nav.ads', iconFn: icon.ads },
  { view: 'webhooks', labelKey: 'nav.webhooks', iconFn: icon.webhooks },
  { view: 'faults', labelKey: 'nav.faults', iconFn: icon.faults },
];

export function createNavRail({ onThemeToggle, getTheme, onServerSettings }) {
  const root = el('nav', { class: 'nav-rail', 'aria-label': 'Primary navigation' });
  const top = el('div', { class: 'nav-top' });
  const bottom = el('div', { class: 'nav-bottom' });
  root.append(top, bottom);

  let activeView = 'phone';
  let connStatus = 'connecting';

  function render() {
    clear(top);
    clear(bottom);
    top.appendChild(el('div', { class: 'nav-brand', title: 'chatstage', role: 'img', 'aria-label': 'chatstage' }, icon.brand(24)));
    for (const item of NAV_ITEMS) {
      const cls = `nav-item${activeView === item.view ? ' active' : ''}`;
      const href = buildRouteHash({ view: item.view, channel: 'whatsapp' });
      top.appendChild(el('a', {
        class: cls,
        href,
        'aria-current': activeView === item.view ? 'page' : undefined,
      }, item.iconFn(18), el('span', {}, t(item.labelKey))));
    }

    const theme = getTheme();
    bottom.appendChild(el('div', {
      class: 'conn-indicator',
      title: t(connStatus === 'live' ? 'conn.live' : connStatus === 'lost' ? 'conn.lost' : 'conn.connecting'),
      role: 'status',
      'aria-label': t(connStatus === 'live' ? 'conn.live' : connStatus === 'lost' ? 'conn.lost' : 'conn.connecting'),
    }, el('span', { class: `conn-dot ${connStatus}` })));

    if (typeof onServerSettings === 'function') {
      bottom.appendChild(el('button', {
        type: 'button',
        class: 'nav-util',
        title: t('nav.server'),
        'aria-label': t('nav.server'),
        onClick: onServerSettings,
      }, icon.server(16)));
    }

    bottom.appendChild(el('button', {
      type: 'button',
      class: 'nav-util',
      title: t('nav.theme.toggle'),
      'aria-label': t('nav.theme.toggle'),
      onClick: onThemeToggle,
    }, theme === 'dark' ? icon.sun(16) : icon.moon(16)));

    const lang = getLang();
    bottom.appendChild(el('button', {
      type: 'button',
      class: 'nav-util',
      title: t('nav.lang.toggle'),
      'aria-label': t('nav.lang.toggle'),
      onClick: () => setLang(lang === 'en' ? 'tr' : 'en'),
    }, lang.toUpperCase()));
  }

  render();

  return {
    el: root,
    update({ view, status }) {
      if (view !== undefined) activeView = view;
      if (status !== undefined) connStatus = status;
      render();
    },
    rerender: render,
  };
}
