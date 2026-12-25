// Business Manager orchestrator: two calm kit panels (quiet nav + content), hash routing,
// live event updates, and single-entry auto-open for page-based sections.
import { clear, el } from '../lib/dom.js';
import { loadWorld } from '../lib/graph.js';
import { emptyState, head, panel, skeleton } from '../components/kit.js';
import { renderAppDetail, renderAppEditor, renderAppsList } from './business/apps.js';
import { renderAssetsPage } from './business/assets.js';
import { renderAudiencesPage } from './business/audiences.js';
import { renderCatalogDetail, renderCatalogsList } from './business/catalogs.js';
import { renderIgDetail, renderIgList } from './business/instagram.js';
import { renderPageDetail, renderPagesList } from './business/pages.js';
import { renderPartnersPage, renderPeoplePage, renderSystemUsersPage } from './business/people.js';
import { renderPortfolioDetail, renderPortfolioEditor, renderPortfoliosList } from './business/portfolios.js';
import { renderPixelsPage } from './business/pixels.js';
import { bt } from './business/text.js';
import { ctrlReq } from './business/ui.js';

const SIDEBAR_GROUPS = [
  {
    groupKey: 'nav.group.apps',
    items: [
      { key: 'apps', labelKey: 'nav.apps' },
      { key: 'pages', labelKey: 'nav.pages' },
      { key: 'instagram', labelKey: 'nav.instagram' },
    ],
  },
  {
    groupKey: 'nav.group.biz',
    items: [
      { key: 'people', labelKey: 'nav.people' },
      { key: 'system-users', labelKey: 'nav.systemUsers' },
      { key: 'partners', labelKey: 'nav.partners' },
      { key: 'assets', labelKey: 'nav.assets' },
      { key: 'portfolios', labelKey: 'nav.portfolios' },
    ],
  },
  {
    groupKey: 'nav.group.commerce',
    items: [
      { key: 'catalogs', labelKey: 'nav.catalogs' },
      { key: 'audiences', labelKey: 'nav.audiences' },
      { key: 'pixels', labelKey: 'nav.pixels' },
    ],
  },
];

function parseBizHash() {
  const raw = String(location.hash || '').replace(/^#\/?/, '');
  const [pathPart, queryPart = ''] = raw.split('?');
  const parts = pathPart.split('/').filter(Boolean);
  const query = new URLSearchParams(queryPart);
  if (parts[0] !== 'business') return { parts: ['apps'], forceList: false };
  return { parts: parts.length > 1 ? parts.slice(1) : ['apps'], forceList: query.get('list') === '1' };
}

export function createBusinessView() {
  const navScroll = el('div', { class: 'bm-nav-scroll' });
  const navPanel = panel({ surface: 'list', className: 'bm-nav-panel' },
    head({ title: bt('title'), tag: 'h2' }),
    navScroll,
  );
  const contentPanel = panel({ surface: 'panel', className: 'bm-content-panel' });
  const root = el('div', { class: 'bm-root' },
    el('div', { class: 'bm-split' }, navPanel, contentPanel),
  );

  let dirty = false;
  let loading = false;
  let error = null;
  let active = false;
  let route = parseBizHash();

  const ctx = {
    apps: [],
    portfolios: [],
    restrictions: new Map(),
    agencyRequests: [],
    webhooks: [],
    webhookCatalog: null,
    permissionsCatalog: null,
    connectInfo: null,
    objects: [],
    tokens: [],
    activeBizId: '',
    activeAdAccountId: '',
    lastMintedToken: null,
    setDirty: (v) => { dirty = Boolean(v); },
    isDirty: () => dirty,
    reload: () => loadAll(),
    rerender: () => { renderSidebar(); renderMain(); },
    go: (subPath, force = false) => {
      if (!force && dirty && !window.confirm(bt('common.unsaved'))) return;
      dirty = false;
      const clean = String(subPath || 'apps').replace(/^\/+/, '');
      const targetHash = `#/business/${clean}`;
      if (location.hash === targetHash) {
        route = parseBizHash();
        renderSidebar();
        renderMain();
      } else {
        location.hash = targetHash;
      }
    },
  };

  function renderSidebar() {
    clear(navScroll);
    const activeSec = route.parts[0] || 'apps';
    for (const grp of SIDEBAR_GROUPS) {
      navScroll.appendChild(el('div', { class: 'bm-nav-group' }, bt(grp.groupKey)));
      for (const item of grp.items) {
        navScroll.appendChild(el('button', {
          type: 'button',
          class: `bm-nav-item${activeSec === item.key ? ' k-on' : ''}`,
          'aria-current': activeSec === item.key ? 'page' : undefined,
          onClick: () => ctx.go(item.key),
        }, bt(item.labelKey)));
      }
    }
  }

  function singleId(items) {
    return !route.forceList && items.length === 1 ? items[0].id : '';
  }

  function renderSection() {
    const [sec, p1, p2, p3] = route.parts;
    if (sec === 'apps') {
      if (p1 === 'new') return renderAppEditor(ctx, null);
      if (p1 && p2 === 'edit') return renderAppEditor(ctx, (ctx.apps || []).find((a) => a.id === p1) || null);
      const id = p1 || singleId(ctx.apps || []);
      return id ? renderAppDetail(ctx, id, p2 || 'overview') : renderAppsList(ctx);
    }
    if (sec === 'pages') {
      const pages = (ctx.objects || []).filter((o) => o.type === 'Page');
      const id = p1 || singleId(pages);
      return id ? renderPageDetail(ctx, id, p2 || 'profile') : renderPagesList(ctx);
    }
    if (sec === 'instagram') {
      const igs = (ctx.objects || []).filter((o) => o.type === 'IGUser');
      const id = p1 || singleId(igs);
      return id ? renderIgDetail(ctx, id, p2 || 'profile') : renderIgList(ctx);
    }
    if (sec === 'people') return renderPeoplePage(ctx);
    if (sec === 'system-users') return renderSystemUsersPage(ctx);
    if (sec === 'partners') return renderPartnersPage(ctx);
    if (sec === 'assets') return renderAssetsPage(ctx, p1 || 'pages', p2 || '');
    if (sec === 'portfolios') {
      if (p1 === 'new') return renderPortfolioEditor(ctx, null);
      if (p1 && p2 === 'edit') return renderPortfolioEditor(ctx, (ctx.portfolios || []).find((p) => p.id === p1) || null);
      const id = p1 || singleId(ctx.portfolios || []);
      return id ? renderPortfolioDetail(ctx, id) : renderPortfoliosList(ctx);
    }
    if (sec === 'catalogs') {
      const cats = (ctx.objects || []).filter((o) => o.type === 'ProductCatalog');
      const id = p1 || singleId(cats);
      return id ? renderCatalogDetail(ctx, id, p2 || 'products', p3 || '') : renderCatalogsList(ctx);
    }
    if (sec === 'audiences') return renderAudiencesPage(ctx, p1 || '', p2 || '');
    if (sec === 'pixels') return renderPixelsPage(ctx, p1 || '');
    return renderAppsList(ctx);
  }

  function renderMain() {
    clear(contentPanel);
    if (loading && ctx.objects.length === 0 && ctx.apps.length === 0) {
      contentPanel.append(
        head({ title: bt('title'), tag: 'h2' }),
        el('div', { class: 'bm-content-body' }, skeleton(6)),
      );
      return;
    }
    if (error) {
      contentPanel.append(
        head({ title: bt('title'), tag: 'h2' }),
        el('div', { class: 'bm-content-body' }, emptyState({ message: error.message || String(error) })),
      );
      return;
    }
    const built = renderSection();
    if (Array.isArray(built)) contentPanel.append(...built);
    else if (built) contentPanel.appendChild(built);
    contentPanel.querySelector('.k-tab.k-on')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }

  async function loadAll() {
    loading = true;
    error = null;
    if (ctx.objects.length === 0 && ctx.apps.length === 0) renderMain();
    try {
      const [world, appsRes, pfRes, restRes, agencyRes, whRes, whCat, permCat, connectInfo] = await Promise.all([
        loadWorld(true),
        ctrlReq('GET', '/_sim/business/apps').catch(() => ({ data: [] })),
        ctrlReq('GET', '/_sim/business/portfolios').catch(() => ({ data: [] })),
        ctrlReq('GET', '/_sim/business/restrictions').catch(() => ({ data: [] })),
        ctrlReq('GET', '/_sim/business/agency-requests').catch(() => ({ data: [] })),
        ctrlReq('GET', '/_sim/webhooks?limit=100').catch(() => ({ data: [] })),
        ctrlReq('GET', '/_sim/login/webhook-catalog').catch(() => null),
        ctrlReq('GET', '/_sim/login/permissions-catalog').catch(() => null),
        ctrlReq('GET', '/_sim/connect').catch(() => null),
      ]);
      ctx.objects = Array.isArray(world?.objects) ? world.objects : [];
      ctx.tokens = Array.isArray(world?.tokens) ? world.tokens : [];
      ctx.apps = Array.isArray(appsRes?.data) ? appsRes.data : [];
      ctx.portfolios = Array.isArray(pfRes?.data) ? pfRes.data : [];
      ctx.restrictions = new Map((restRes?.data || []).map((r) => [r.object_id, r]));
      ctx.agencyRequests = Array.isArray(agencyRes?.data) ? agencyRes.data : [];
      ctx.webhooks = Array.isArray(whRes?.data) ? whRes.data : [];
      ctx.webhookCatalog = whCat;
      ctx.permissionsCatalog = permCat;
      ctx.connectInfo = connectInfo;
      if (!ctx.activeBizId && ctx.portfolios[0]) ctx.activeBizId = ctx.portfolios[0].id;
      const firstAct = ctx.objects.find((o) => o.type === 'AdAccount');
      if (!ctx.activeAdAccountId && firstAct) ctx.activeAdAccountId = firstAct.id;
      loading = false;
      renderSidebar();
      renderMain();
    } catch (e) {
      loading = false;
      error = e;
      renderMain();
    }
  }

  const onHash = () => {
    if (!active) return;
    if (!String(location.hash || '').startsWith('#/business')) {
      active = false;
      return;
    }
    const nextRoute = parseBizHash();
    if (dirty && !window.confirm(bt('common.unsaved'))) return;
    dirty = false;
    route = nextRoute;
    renderSidebar();
    renderMain();
  };

  window.addEventListener('hashchange', onHash);
  window.addEventListener('beforeunload', (ev) => {
    if (dirty) { ev.preventDefault(); ev.returnValue = ''; }
  });

  renderSidebar();

  return {
    el: root,
    mount() {
      active = true;
      route = parseBizHash();
      renderSidebar();
      void loadAll();
    },
    handleEvent(ev) {
      if (ev.type === '_reconnected' || ev.type.startsWith('business.') || ev.type.startsWith('catalog.') || ev.type === 'conversions.event' || ev.type.startsWith('webhook.')) {
        if (!dirty) void loadAll();
      }
    },
    refreshLabels() {
      const h = navPanel.querySelector('.k-head-title');
      if (h) h.textContent = bt('title');
      renderSidebar();
      renderMain();
    },
  };
}
