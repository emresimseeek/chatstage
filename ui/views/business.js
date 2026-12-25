// Business Manager orchestrator: calm categorized sidebar, addressable hash routing,
// unsaved-changes guard, and full-page section/editor dispatch.
// Does NOT import whatsapp.js (WhatsApp Manager owns its own top-level view).
import { clear, el } from '../lib/dom.js';
import { loadWorld } from '../lib/graph.js';
import { graphErrorBox } from '../components/controls.js';
import { bindScrollVisibility } from '../components/stream.js';
import { renderAppDetail, renderAppEditor, renderAppsList } from './business/apps.js';
import { renderAssetsPage } from './business/assets.js';
import { renderAudiencesPage } from './business/audiences.js';
import { renderPixelsPage } from './business/pixels.js';
import { renderCatalogDetail, renderCatalogsList } from './business/catalogs.js';
import { renderIgDetail, renderIgList } from './business/instagram.js';
import { renderPageDetail, renderPagesList } from './business/pages.js';
import { renderPartnersPage, renderPeoplePage, renderSystemUsersPage } from './business/people.js';
import { renderPortfolioDetail, renderPortfolioEditor, renderPortfoliosList } from './business/portfolios.js';
import { bt } from './business/text.js';
import { ctrlReq } from './business/ui.js';

const SIDEBAR_GROUPS = [
  { groupKey: 'nav.group.apps', items: [{ key: 'apps', labelKey: 'nav.apps' }] },
  {
    groupKey: 'nav.group.biz',
    items: [
      { key: 'portfolios', labelKey: 'nav.portfolios' },
      { key: 'people', labelKey: 'nav.people' },
      { key: 'system-users', labelKey: 'nav.systemUsers' },
      { key: 'partners', labelKey: 'nav.partners' },
      { key: 'assets', labelKey: 'nav.assets' },
    ],
  },
  {
    groupKey: 'nav.group.channels',
    items: [
      { key: 'pages', labelKey: 'nav.pages' },
      { key: 'instagram', labelKey: 'nav.instagram' },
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
  const raw = String(location.hash || '').replace(/^#\/?/, '').split('?')[0];
  const parts = raw.split('/').filter(Boolean);
  if (parts[0] !== 'business') return ['apps'];
  return parts.length > 1 ? parts.slice(1) : ['apps'];
}

export function createBusinessView() {
  const root = el('div', { class: 'full-view' });
  const header = el('div', { class: 'pane-header' });
  const shell = el('div', { class: 'bm-shell' });
  const sidebar = el('aside', { class: 'bm-sidebar', 'aria-label': 'Business sections' });
  const main = el('div', { class: 'bm-main' });
  bindScrollVisibility(sidebar);
  bindScrollVisibility(main);
  shell.append(sidebar, main);
  root.append(header, shell);

  let dirty = false;
  let loading = false;
  let error = null;
  let active = false;
  let parts = parseBizHash();

  const ctx = {
    apps: [],
    portfolios: [],
    restrictions: new Map(),
    agencyRequests: [],
    webhooks: [],
    webhookCatalog: null,
    permissionsCatalog: null,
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
        parts = parseBizHash();
        renderSidebar();
        renderMain();
      } else {
        location.hash = targetHash;
      }
    },
  };

  function renderHeader() {
    clear(header);
    header.append(
      el('div', { class: 'bm-header-left' },
        el('h2', { class: 'pane-title' }, bt('title')),
        dirty ? el('span', { class: 'pill warn' }, bt('common.unsavedBadge')) : null,
      ),
      el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void loadAll() }, bt('common.refresh')),
    );
  }

  function renderSidebar() {
    clear(sidebar);
    const activeSec = parts[0] || 'apps';
    for (const grp of SIDEBAR_GROUPS) {
      sidebar.appendChild(el('div', { class: 'bm-nav-group' }, bt(grp.groupKey)));
      for (const item of grp.items) {
        sidebar.appendChild(el('button', {
          type: 'button',
          class: `bm-nav-item${activeSec === item.key ? ' active' : ''}`,
          'aria-current': activeSec === item.key ? 'page' : undefined,
          onClick: () => ctx.go(item.key),
        }, bt(item.labelKey)));
      }
    }
  }

  function renderMain() {
    clear(main);
    if (loading) { main.appendChild(el('div', { class: 'empty-state' }, bt('common.loading'))); return; }
    if (error) { main.appendChild(el('div', { class: 'bm-page' }, graphErrorBox(error))); return; }

    const [sec, p1, p2, p3] = parts;
    let node;
    if (sec === 'apps') {
      if (p1 === 'new') node = renderAppEditor(ctx, null);
      else if (p1 && p2 === 'edit') node = renderAppEditor(ctx, (ctx.apps || []).find((a) => a.id === p1) || null);
      else if (p1) node = renderAppDetail(ctx, p1, p2 || 'overview');
      else node = renderAppsList(ctx);
    } else if (sec === 'portfolios') {
      if (p1 === 'new') node = renderPortfolioEditor(ctx, null);
      else if (p1 && p2 === 'edit') node = renderPortfolioEditor(ctx, (ctx.portfolios || []).find((p) => p.id === p1) || null);
      else if (p1) node = renderPortfolioDetail(ctx, p1);
      else node = renderPortfoliosList(ctx);
    } else if (sec === 'people') {
      node = renderPeoplePage(ctx);
    } else if (sec === 'system-users') {
      node = renderSystemUsersPage(ctx);
    } else if (sec === 'partners') {
      node = renderPartnersPage(ctx);
    } else if (sec === 'assets') {
      const mode = p2 === 'new' ? 'new' : p3 === 'edit' ? 'edit' : p3 === 'assign' ? 'assign' : 'list';
      node = renderAssetsPage(ctx, p1 || 'pages', mode, p2 || '');
    } else if (sec === 'pages') {
      node = p1 ? renderPageDetail(ctx, p1, p2 || 'profile') : renderPagesList(ctx);
    } else if (sec === 'instagram') {
      node = p1 ? renderIgDetail(ctx, p1, p2 || 'profile') : renderIgList(ctx);
    } else if (sec === 'catalogs') {
      node = p1 ? renderCatalogDetail(ctx, p1, p2 || 'products', p3 || '') : renderCatalogsList(ctx);
    } else if (sec === 'audiences') {
      node = renderAudiencesPage(ctx, p1 || '', p2 || '');
    } else if (sec === 'pixels') {
      node = renderPixelsPage(ctx, p1 || '');
    } else {
      node = renderAppsList(ctx);
    }
    if (node) main.appendChild(node);
    renderHeader();
    main.querySelector('.bm-tab.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }

  async function loadAll() {
    loading = true;
    error = null;
    renderMain();
    try {
      const [world, appsRes, pfRes, restRes, agencyRes, whRes, whCat, permCat] = await Promise.all([
        loadWorld(true),
        ctrlReq('GET', '/_sim/business/apps').catch(() => ({ data: [] })),
        ctrlReq('GET', '/_sim/business/portfolios').catch(() => ({ data: [] })),
        ctrlReq('GET', '/_sim/business/restrictions').catch(() => ({ data: [] })),
        ctrlReq('GET', '/_sim/business/agency-requests').catch(() => ({ data: [] })),
        ctrlReq('GET', '/_sim/webhooks?limit=100').catch(() => ({ data: [] })),
        ctrlReq('GET', '/_sim/login/webhook-catalog').catch(() => null),
        ctrlReq('GET', '/_sim/login/permissions-catalog').catch(() => null),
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
    const nextParts = parseBizHash();
    if (dirty && !window.confirm(bt('common.unsaved'))) return;
    dirty = false;
    parts = nextParts;
    renderSidebar();
    renderMain();
  };

  window.addEventListener('hashchange', onHash);
  window.addEventListener('beforeunload', (ev) => {
    if (dirty) { ev.preventDefault(); ev.returnValue = ''; }
  });

  renderHeader();
  renderSidebar();

  return {
    el: root,
    mount() {
      active = true;
      parts = parseBizHash();
      renderHeader();
      renderSidebar();
      void loadAll();
    },
    handleEvent(ev) {
      if (ev.type === '_reconnected' || ev.type.startsWith('business.') || ev.type.startsWith('catalog.') || ev.type === 'conversions.event') {
        if (!dirty) void loadAll();
      }
    },
    refreshLabels() {
      renderHeader();
      renderSidebar();
      renderMain();
    },
  };
}
