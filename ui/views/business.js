// Business view orchestrator: quiet categorized left list + single object detail pane.
import { api } from '../lib/api.js';
import { clear, el } from '../lib/dom.js';
import { maskSecret } from '../lib/ads-math.js';
import { graph, loadWorld } from '../lib/graph.js';
import { t } from '../i18n/index.js';
import { graphErrorBox, statusPill } from '../components/controls.js';
import { bindScrollVisibility } from '../components/stream.js';
import { renderCatalogDetail, renderTokenDetail, renderUserDetail } from './business/assets.js';
import { renderAppDetail, renderIgDetail, renderPageDetail, renderPortfolioDetail } from './business/sections.js';
import { renderPhoneDetail, renderTemplateDetail, renderWabaDetail } from './business/whatsapp.js';

const SECTIONS = ['portfolios', 'apps', 'pages', 'instagram', 'wabas', 'phones', 'templates', 'catalogs', 'people', 'systemUsers', 'tokens'];

function buildListGroups(world, portfolios) {
  const objects = Array.isArray(world?.objects) ? world.objects : [];
  const apps = Array.isArray(world?.apps) ? world.apps : [];
  const tokens = Array.isArray(world?.tokens) ? world.tokens : [];
  const byType = (type) => objects.filter((o) => o.type === type);

  const pfMap = new Map(portfolios.map((p) => [p.id, p]));
  return {
    portfolios: byType('Business').map((o) => ({ kind: 'portfolios', id: o.id, name: o.fields?.name || o.id, sub: o.id, status: o.fields?.verification_status || 'not_verified', raw: o, portfolio: pfMap.get(o.id) })),
    apps: apps.map((a) => ({ kind: 'apps', id: a.id, name: a.name || a.id, sub: a.id, status: 'live', appRec: a, raw: objects.find((o) => o.id === a.id) || a })),
    pages: byType('Page').map((o) => ({ kind: 'pages', id: o.id, name: o.fields?.name || o.id, sub: o.fields?.category || o.id, status: 'ACTIVE', raw: o })),
    instagram: byType('IGUser').map((o) => ({ kind: 'instagram', id: o.id, name: o.fields?.name || o.fields?.username || o.id, sub: o.fields?.username ? `@${o.fields.username}` : o.id, status: 'CONNECTED', raw: o })),
    wabas: byType('WhatsAppBusinessAccount').map((o) => ({ kind: 'wabas', id: o.id, name: o.fields?.name || o.id, sub: o.id, status: 'ACTIVE', raw: o })),
    phones: byType('WhatsAppBusinessPhoneNumber').map((o) => ({ kind: 'phones', id: o.id, name: o.fields?.display_phone_number || o.id, sub: o.fields?.verified_name || o.id, status: o.fields?.status || 'CONNECTED', raw: o })),
    templates: byType('WhatsAppBusinessHSM').map((o) => ({ kind: 'templates', id: o.id, name: o.fields?.name || o.id, sub: `${o.fields?.language || ''} · ${o.fields?.category || ''}`.trim(), status: o.fields?.status || 'PENDING', raw: o })),
    catalogs: byType('ProductCatalog').map((o) => ({ kind: 'catalogs', id: o.id, name: o.fields?.name || o.id, sub: o.id, status: o.fields?.vertical || 'commerce', raw: o })),
    people: byType('BusinessUser').map((o) => ({ kind: 'people', id: o.id, name: o.fields?.name || o.id, sub: o.fields?.role || o.id, status: o.fields?.role || 'ADMIN', raw: o })),
    systemUsers: byType('SystemUser').map((o) => ({ kind: 'systemUsers', id: o.id, name: o.fields?.name || o.id, sub: o.fields?.role || o.id, status: o.fields?.role || 'ADMIN', raw: o })),
    tokens: tokens.map((tk, idx) => ({ kind: 'tokens', id: `${tk.type}:${tk.appId}:${idx}`, name: `${tk.type} token`, sub: maskSecret(tk.token), status: tk.isValid === false ? 'REVOKED' : 'ACTIVE', tokenRec: tk })),
  };
}

export function createBusinessView() {
  const root = el('div', { class: 'full-view' });
  const header = el('div', { class: 'pane-header' });
  const split = el('div', { class: 'biz-split' });
  const listPane = el('div', { class: 'biz-list-pane' });
  const searchWrap = el('div', { class: 'biz-search-wrap' });
  const listScroll = el('div', { class: 'biz-list-scroll' });
  const detailPane = el('div', { class: 'biz-detail' });
  bindScrollVisibility(listScroll);
  bindScrollVisibility(detailPane);
  listPane.append(searchWrap, listScroll);
  split.append(listPane, detailPane);
  root.append(header, split);

  let groups = {};
  let selectedKey = '';
  let search = '';
  let loading = false;
  let error = null;
  const ctxState = {
    rawGraph: null,
    restrictions: new Map(),
    appDetails: new Map(),
    agencyRequests: [],
    webhooks: [],
    waSettings: {},
    products: [],
    tokens: [],
    reload: () => loadAll(),
  };

  const searchIn = el('input', {
    type: 'search', class: 'input',
    onInput: () => { search = searchIn.value.trim().toLowerCase(); renderList(); },
  });

  function renderHeader() {
    clear(header);
    header.append(
      el('h2', { class: 'pane-title' }, t('biz.title')),
      el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void loadAll() }, t('chat.refresh')),
    );
    searchIn.placeholder = t('biz.search');
    clear(searchWrap);
    searchWrap.appendChild(searchIn);
  }

  function findSelectedItem() {
    for (const sec of SECTIONS) {
      const found = (groups[sec] || []).find((it) => `${it.kind}:${it.id}` === selectedKey);
      if (found) return found;
    }
    return null;
  }

  function renderList() {
    clear(listScroll);
    if (loading) { listScroll.appendChild(el('div', { class: 'empty-state' }, t('biz.loading'))); return; }
    if (error) { listScroll.appendChild(el('div', { style: { padding: '12px' } }, graphErrorBox(error))); return; }

    let totalShown = 0;
    for (const sec of SECTIONS) {
      const rows = (groups[sec] || []).filter((it) => !search || `${it.name} ${it.id} ${it.sub}`.toLowerCase().includes(search));
      if (rows.length === 0) continue;
      totalShown += rows.length;
      listScroll.appendChild(el('div', { class: 'biz-group-head' }, el('span', {}, t(`biz.sec.${sec}`)), el('span', { class: 'tabular' }, String(rows.length))));
      for (const it of rows) {
        const key = `${it.kind}:${it.id}`;
        listScroll.appendChild(el('button', {
          type: 'button',
          class: `biz-item${key === selectedKey ? ' active' : ''}`,
          onClick: () => { selectedKey = key; renderList(); void selectItem(it); },
        },
          el('div', { class: 'biz-item-text' },
            el('span', { class: 'biz-item-name' }, it.name),
            el('span', { class: 'biz-item-sub mono' }, it.sub),
          ),
          statusPill(it.status, undefined, { hideWhenOk: true }),
        ));
      }
    }
    if (totalShown === 0) listScroll.appendChild(el('div', { class: 'empty-state' }, t('biz.empty')));
  }

  function renderDetail() {
    clear(detailPane);
    const item = findSelectedItem();
    if (!item) { detailPane.appendChild(el('div', { class: 'empty-state' }, t('biz.select'))); return; }
    let node = null;
    if (item.kind === 'portfolios') node = renderPortfolioDetail(item, ctxState);
    else if (item.kind === 'apps') node = renderAppDetail(item, ctxState);
    else if (item.kind === 'pages') node = renderPageDetail(item, ctxState);
    else if (item.kind === 'instagram') node = renderIgDetail(item, ctxState);
    else if (item.kind === 'wabas') node = renderWabaDetail(item, ctxState);
    else if (item.kind === 'phones') node = renderPhoneDetail(item, ctxState);
    else if (item.kind === 'templates') node = renderTemplateDetail(item, ctxState);
    else if (item.kind === 'catalogs') node = renderCatalogDetail(item, ctxState);
    else if (item.kind === 'people' || item.kind === 'systemUsers') node = renderUserDetail(item, ctxState);
    else if (item.kind === 'tokens') node = renderTokenDetail(item);
    if (node) detailPane.appendChild(node);
  }

  async function selectItem(item) {
    ctxState.rawGraph = null;
    renderDetail();
    try {
      if (item.kind === 'pages' || item.kind === 'instagram' || item.kind === 'wabas') {
        const [node, subs] = await Promise.all([
          graph.get(`/${item.id}`).catch(() => null),
          graph.get(`/${item.id}/subscribed_apps`).catch(() => null),
        ]);
        ctxState.rawGraph = { ...(node || {}), ...(subs ? { subscribed_apps: subs } : {}) };
      } else if (item.kind === 'phones') {
        ctxState.rawGraph = await graph.get(`/${item.id}`, {
          fields: 'id,display_phone_number,verified_name,quality_rating,status,code_verification_status,name_status,messaging_limit_tier,health_status',
        }).catch(() => item.raw?.fields || null);
      } else if (item.kind === 'catalogs') {
        const prods = await graph.get(`/${item.id}/products`, {
          fields: 'id,retailer_id,name,title,price,availability,condition,brand,image_url,image_link', limit: 100,
        }).catch(() => null);
        ctxState.rawGraph = { ...(item.raw?.fields || {}), ...(prods ? { products: prods } : {}) };
      } else if (item.kind !== 'tokens') {
        ctxState.rawGraph = await graph.get(`/${item.id}`).catch(() => item.raw?.fields || null);
      }
      renderDetail();
    } catch { /* fallback to stored fields */ }
  }

  async function loadAll() {
    loading = true; error = null; renderList();
    try {
      const [world, pfRes, restRes, agencyRes, whRes, waSet] = await Promise.all([
        loadWorld(true),
        api.listPortfolios().catch(() => ({ data: [] })),
        api.listRestrictions().catch(() => ({ data: [] })),
        api.listAgencyRequests().catch(() => ({ data: [] })),
        api.listWebhooks(100).catch(() => ({ data: [] })),
        api.getSettings('whatsapp').catch(() => ({})),
      ]);
      ctxState.restrictions = new Map((restRes?.data || []).map((r) => [r.object_id, r]));
      ctxState.agencyRequests = agencyRes?.data || [];
      ctxState.webhooks = whRes?.data || [];
      ctxState.waSettings = waSet || {};
      ctxState.products = (world?.objects || []).filter((o) => o.type === 'ProductItem');
      ctxState.tokens = world?.tokens || [];
      ctxState.appDetails = new Map();
      for (const a of world?.apps || []) {
        const d = await api.getBizApp(a.id).catch(() => null);
        if (d) ctxState.appDetails.set(a.id, d);
      }
      groups = buildListGroups(world, pfRes?.data || []);
      if (!selectedKey && groups.portfolios?.[0]) selectedKey = `portfolios:${groups.portfolios[0].id}`;
      loading = false;
      renderList();
      const sel = findSelectedItem();
      if (sel) await selectItem(sel); else renderDetail();
    } catch (err) {
      loading = false; error = err; renderList();
    }
  }

  renderHeader();
  return {
    el: root,
    mount() { renderHeader(); void loadAll(); },
    handleEvent(ev) {
      if (ev.type.startsWith('business.') || ev.type.startsWith('template.') || ev.type === '_reconnected') void loadAll();
    },
    refreshLabels() { renderHeader(); renderList(); renderDetail(); },
  };
}
