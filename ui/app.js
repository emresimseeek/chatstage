// Application bootstrap: theme, i18n, hash router, SSE stream, and views.
import { api } from './lib/api.js';
import { clear, el } from './lib/dom.js';
import { SimEventStream } from './lib/events.js';
import { getLang, onLangChange, t } from './i18n/index.js';
import { navigate, parseRoute } from './lib/router.js';
import { createNavRail } from './components/nav.js';
import { button, emptyState, head, panel } from './components/kit.js';
import { registerConnectOpener } from './lib/connect.js';
import { closeModal, openServerAddressesModal } from './components/modals.js';
import { mountLoginScreen, openServerSettingsModal } from './login.js';
import { createAdsView } from './views/ads.js';
import { createBusinessView } from './views/business.js';
import { openConnectDialog } from './views/connect.js';
import { createFaultsView } from './views/faults.js';
import { createPhoneView } from './views/phone.js';
import { createWebhooksView } from './views/webhooks.js';
import { createWhatsappView } from './views/whatsapp.js';

const THEME_KEY = 'chatstage.theme';

function loadInitialTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch { /* ignore */ }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

let theme = loadInitialTheme();
let simClockOffsetMs = 0;

function applyTheme(next) {
  theme = next;
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem(THEME_KEY, next); } catch { /* ignore */ }
}

function getSimNowMs() {
  return Date.now() + simClockOffsetMs;
}

async function syncClock() {
  try {
    const h = await api.health();
    if (typeof h?.nowMs === 'number') {
      simClockOffsetMs = h.nowMs - Date.now();
    }
  } catch { /* fallback to system clock */ }
}

function createConnectFallback(mode, onLogout) {
  const root = panel({ className: 'k-flex-1' });
  root.style.flex = '1';
  const render = () => {
    clear(root);
    root.append(
      head({ title: t('nav.connect') }),
      emptyState({
        message: t('conn.openSettingsHint'),
        action: button({
          label: t('nav.server'),
          variant: 'main',
          onClick: () => { void openServerSettingsModal({ mode, onLogout }); },
        }),
      }),
    );
  };
  render();
  return { el: root, mount: render, handleEvent() {}, refreshLabels: render };
}

function mountApp(appEl, mode, onLogout) {
  clear(appEl);
  const stream = new SimEventStream('/_sim/events?stream=1');
  const openServer = () => {
    void openServerSettingsModal({ mode, onLogout: () => { cleanup(); onLogout(); } });
  };
  const openAddresses = () => {
    void openServerAddressesModal();
  };
  const nav = createNavRail({
    mode,
    getTheme: () => theme,
    onThemeToggle: () => {
      applyTheme(theme === 'dark' ? 'light' : 'dark');
      nav.rerender();
    },
    onServerAddresses: openAddresses,
    onServerSettings: openServer,
    onLogout: mode === 'server'
      ? async () => { try { await api.logout(); } catch { /* ignore */ } cleanup(); onLogout(); }
      : null,
  });

  const connBanner = el('div', { class: 'conn-banner', hidden: true, role: 'alert' });
  const viewHost = el('main', { class: 'view-host' });
  const workspace = el('div', { class: 'workspace' }, connBanner, viewHost);
  let connectDlg = null;
  let returnHash = '#/phone?channel=whatsapp';
  const showConnectDialog = (channel) => {
    const ch = channel || 'whatsapp';
    if (connectDlg) {
      connectDlg.setChannel(ch);
      return;
    }
    const targetHash = `#/connect/${ch}`;
    if (!location.hash.startsWith('#/connect')) {
      returnHash = location.hash || '#/phone?channel=whatsapp';
      history.replaceState(null, '', targetHash);
    }
    connectDlg = openConnectDialog({
      initialChannel: ch,
      onChannelChange: (nextCh) => {
        history.replaceState(null, '', `#/connect/${nextCh}`);
      },
      onClose: () => {
        connectDlg = null;
        if (location.hash.startsWith('#/connect')) {
          history.replaceState(null, '', returnHash);
        }
        nav.update({ view: activeViewKey || 'phone' });
      },
    });
    nav.update({ view: 'connect' });
  };
  registerConnectOpener(showConnectDialog);

  const onKeydown = (ev) => {
    if (ev.key === 'Escape') {
      if (connectDlg) { connectDlg.close(); return; }
      closeModal();
      views.phone.closeOverlays();
    } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k' && activeViewKey === 'phone') {
      ev.preventDefault();
      views.phone.focusSearch();
    }
  };
  const clockTimer = setInterval(() => views.phone.refreshClock(), 30_000);
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(clockTimer);
    registerConnectOpener(null);
    if (connectDlg) { connectDlg.close(); connectDlg = null; }
    window.removeEventListener('hashchange', applyRoute);
    window.removeEventListener('keydown', onKeydown);
    window.removeEventListener('chatstage:unauthorized', onUnauth);
    stream.close();
  };
  const onUnauth = () => {
    cleanup();
    onLogout();
  };
  appEl.append(nav.el, workspace);

  const views = {
    phone: createPhoneView({
      getSimNowMs,
      onRouteChange: (next) => navigate(next, true),
    }),
    connect: createConnectFallback(mode, () => { cleanup(); onLogout(); }),
    whatsapp: createWhatsappView(),
    webhooks: createWebhooksView(),
    faults: createFaultsView(),
    business: createBusinessView(),
    ads: createAdsView(),
  };

  let activeViewKey = '';
  let lastSubKey = '';
  let lastHash = location.hash || '#/phone?channel=whatsapp';

  function renderBanner(status) {
    clear(connBanner);
    if (status === 'lost') {
      connBanner.hidden = false;
      connBanner.append(
        el('span', {}, t('conn.lost')),
        button({ label: t('conn.retry'), size: 'sm', onClick: () => stream.reconnectNow() }),
      );
    } else {
      connBanner.hidden = true;
    }
  }

  function applyRoute() {
    const route = parseRoute(location.hash);
    if (route.view === 'connect') {
      const ch = route.parts?.[0] || 'whatsapp';
      if (!activeViewKey) {
        activeViewKey = 'phone';
        lastSubKey = 'phone:whatsapp::';
        clear(viewHost);
        viewHost.appendChild(views.phone.el);
        views.phone.mount({ view: 'phone', parts: [], channel: 'whatsapp', business: '', contact: '', waba: '' });
      }
      showConnectDialog(ch);
      return;
    }
    if (connectDlg) {
      connectDlg.close();
    }
    const subKey = route.view === 'phone'
      ? `phone:${route.channel}:${route.business}:${route.contact}`
      : `${route.view}:${(route.parts || []).join('/')}:${route.waba || ''}`;
    if (activeViewKey && (activeViewKey !== route.view || (route.view === 'whatsapp' && lastSubKey !== subKey))) {
      const curView = views[activeViewKey];
      if (curView?.canLeave && !curView.canLeave(() => {
        lastHash = location.hash;
        applyRoute();
      })) {
        history.replaceState(null, '', lastHash);
        return;
      }
    }
    lastHash = location.hash || lastHash;
    nav.update({ view: route.view });
    if (activeViewKey !== route.view) {
      activeViewKey = route.view;
      lastSubKey = subKey;
      clear(viewHost);
      viewHost.appendChild(views[route.view].el);
      views[route.view].mount(route);
    } else if ((route.view === 'whatsapp' || route.view === 'phone') && lastSubKey !== subKey) {
      lastSubKey = subKey;
      views[route.view].mount(route);
    }
  }

  stream.onStatus((status) => {
    nav.update({ status });
    renderBanner(status);
  });

  stream.onEvent((ev) => {
    if (ev.type === '_reconnected') void syncClock();
    connectDlg?.handleEvent?.(ev);
    views[activeViewKey]?.handleEvent?.(ev);
  });

  onLangChange(() => {
    nav.rerender();
    renderBanner(stream.status);
    connectDlg?.refreshLabels?.();
    for (const v of Object.values(views)) v.refreshLabels?.();
  });

  window.addEventListener('hashchange', applyRoute);
  window.addEventListener('keydown', onKeydown);
  window.addEventListener('chatstage:unauthorized', onUnauth, { once: true });

  void syncClock().then(() => views.phone.refreshClock());
  if (!location.hash) navigate({ view: 'phone', channel: 'whatsapp' }, true);
  applyRoute();
  stream.start();
}

async function bootstrap() {
  applyTheme(theme);
  document.documentElement.lang = getLang();
  const appEl = document.getElementById('app');
  if (!appEl) return;

  const showLogin = () => {
    mountLoginScreen(appEl, {
      onAuthenticated: () => { void bootstrap(); },
    });
  };

  try {
    const auth = await api.authStatus();
    globalThis.__CHATSTAGE_ICE_SERVERS = Array.isArray(auth?.iceServers) ? auth.iceServers : [];
    if (auth?.mode === 'server' && !auth.authenticated) {
      showLogin();
      return;
    }
    mountApp(appEl, auth?.mode === 'server' ? 'server' : 'local', showLogin);
  } catch {
    mountApp(appEl, 'local', showLogin);
  }
}

void bootstrap();
