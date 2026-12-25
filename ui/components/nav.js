// 56px navigation rail (bottom bar on phones) with tooltips and a Settings popover menu.
import { clear, el } from '../lib/dom.js';
import { getLang, setLang, t } from '../i18n/index.js';
import { buildRouteHash } from '../lib/router.js';
import { icon } from './icons.js';
import { openMenu, withTooltip } from './kit.js';

const NAV_ITEMS = [
  { view: 'phone', labelKey: 'nav.customers', iconFn: icon.chats },
  { view: 'connect', labelKey: 'nav.connect', iconFn: icon.connect },
  { view: 'whatsapp', labelKey: 'nav.whatsapp', iconFn: icon.fileText },
  { view: 'webhooks', labelKey: 'nav.webhooks', iconFn: icon.webhooks },
  { view: 'faults', labelKey: 'nav.limitsFaults', iconFn: icon.faults },
  { view: 'ads', labelKey: 'nav.ads', iconFn: icon.ads },
  { view: 'business', labelKey: 'nav.business', iconFn: icon.business },
];

export function createNavRail({ onThemeToggle, getTheme, onServerAddresses, onServerSettings, onLogout, mode = 'local' }) {
  const root = el('nav', { class: 'nav-rail', 'aria-label': t('app.name') });
  const itemsWrap = el('div', { class: 'nav-items' });
  const footWrap = el('div', { class: 'nav-foot' });

  const logo = withTooltip(
    el('a', { class: 'nav-logo', href: '#/phone', 'aria-label': t('app.name') }, icon.brand(28)),
    t('app.name'),
  );
  root.append(logo, itemsWrap, footWrap);

  let activeView = 'phone';
  let connStatus = 'connecting';

  function statusLabel() {
    if (connStatus === 'live') return t('conn.live');
    if (connStatus === 'lost') return t('conn.lost');
    return t('conn.connecting');
  }

  function openSettingsMenu(anchor) {
    const theme = getTheme();
    const lang = getLang();
    const menuItems = [
      { type: 'status', state: connStatus === 'live' ? 'ok' : connStatus === 'lost' ? 'bad' : 'warn', label: statusLabel() },
      { type: 'sep' },
      {
        icon: theme === 'dark' ? icon.sun(17) : icon.moon(17),
        label: t('nav.theme.toggle'),
        meta: theme === 'dark' ? t('nav.theme.light') : t('nav.theme.dark'),
        onSelect: () => onThemeToggle?.(),
      },
      {
        icon: icon.globe(17),
        label: t('nav.lang.toggle'),
        meta: lang === 'en' ? 'TR' : 'EN',
        onSelect: () => setLang(lang === 'en' ? 'tr' : 'en'),
      },
    ];
    if (typeof onServerAddresses === 'function') {
      menuItems.push({
        icon: icon.link(17),
        label: t('server.addressesTitle'),
        onSelect: () => onServerAddresses(),
      });
    }
    if (typeof onServerSettings === 'function') {
      menuItems.push({
        icon: icon.server(17),
        label: t('nav.server'),
        onSelect: () => onServerSettings(),
      });
    }
    if (mode === 'server' && typeof onLogout === 'function') {
      menuItems.push({ type: 'sep' });
      menuItems.push({
        icon: icon.signOut(17),
        label: t('nav.signOut'),
        danger: true,
        onSelect: () => onLogout(),
      });
    }
    const isMobile = window.innerWidth <= 640;
    openMenu(anchor, menuItems, { align: isMobile ? 'right' : 'left', placement: 'top' });
  }

  function render() {
    clear(itemsWrap);
    clear(footWrap);
    for (const item of NAV_ITEMS) {
      const label = t(item.labelKey);
      const isOn = activeView === item.view;
      const link = el('a', {
        class: `nav-btn${isOn ? ' on' : ''}`,
        href: buildRouteHash({ view: item.view, channel: item.view === 'phone' ? 'whatsapp' : undefined }),
        'aria-label': label,
        'aria-current': isOn ? 'page' : undefined,
      }, item.iconFn(21));
      itemsWrap.appendChild(withTooltip(link, label));
    }

    const settingsBtn = el('button', {
      type: 'button',
      class: 'nav-btn',
      'aria-label': t('nav.settings'),
      'aria-haspopup': 'menu',
      onClick: (ev) => openSettingsMenu(ev.currentTarget),
    }, icon.settings(21), connStatus === 'lost' ? el('span', { class: 'nav-conn-dot', 'aria-hidden': 'true' }) : null);
    footWrap.appendChild(withTooltip(settingsBtn, t('nav.settings')));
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
