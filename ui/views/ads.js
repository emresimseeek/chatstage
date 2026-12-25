// Ads view orchestrator: Campaigns / Lead forms / Conversions, simulated clock menu, slide-over detail.
import { api } from '../lib/api.js';
import { clear, el } from '../lib/dom.js';
import { aggregateInsightRows, formatCount, formatMoney, indexInsightsBy } from '../lib/ads-math.js';
import { graph, loadWorld } from '../lib/graph.js';
import { getLang, t } from '../i18n/index.js';
import { graphErrorBox } from '../components/controls.js';
import { button, openMenu, panel, select, tabs, toast } from '../components/kit.js';
import { icon } from '../components/icons.js';
import { createConversionsTab } from './ads/conversions.js';
import { openAdsEntityModal } from './ads/form.js';
import { renderAdsInspector } from './ads/inspector.js';
import { createLeadsTab } from './ads/leads.js';
import { renderAdsTable } from './ads/table.js';

const PRESETS = ['today', 'yesterday', 'last_3d', 'last_7d', 'last_14d', 'last_28d', 'last_30d', 'last_90d', 'maximum', 'custom'];
const CAMP_FIELDS = 'id,name,objective,status,configured_status,effective_status,daily_budget,lifetime_budget,special_ad_categories,buying_type';
const ADSET_FIELDS = 'id,name,campaign_id,status,configured_status,effective_status,daily_budget,lifetime_budget,optimization_goal,billing_event,bid_strategy,bid_amount,targeting,dsa_beneficiary,dsa_payor,promoted_object';
const AD_FIELDS = 'id,name,campaign_id,adset_id,status,configured_status,effective_status,review_state,creative,ad_review_feedback,issues_info';
const INSIGHT_FIELDS = 'campaign_id,adset_id,ad_id,impressions,spend,clicks,actions,date_start,date_stop';

async function fetchClock() {
  const res = await fetch('/_sim/clock', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
  if (!res.ok) return null;
  return res.json();
}

async function resetClockToNow() {
  const res = await fetch('/_sim/clock', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ setNowMs: Date.now() }),
  });
  if (!res.ok) throw new Error(`Clock reset failed (${res.status})`);
  return res.json();
}

function formatClockLabel(nowMs) {
  if (!Number.isFinite(nowMs)) return '—';
  const d = new Date(nowMs);
  const now = new Date();
  const locale = getLang() === 'tr' ? 'tr-TR' : 'en-US';
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  return d.toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
}

export function createAdsView() {
  const headPanel = el('header', { class: 'ads-head-panel' });
  const toolbar = el('div', { class: 'ads-toolbar' });
  const kpiLine = el('div', { class: 'ads-kpi-line' });
  const tableHost = el('div', { class: 'ads-table-host' });
  const tablePanel = el('div', { class: 'ads-table-panel' }, toolbar, kpiLine, tableHost);
  const detailPanel = el('div', { class: 'ads-detail-panel' });
  detailPanel.hidden = true;
  const campaignsArea = el('div', { class: 'ads-campaigns-split' }, tablePanel, detailPanel);

  const leadsTab = createLeadsTab();
  const convTab = createConversionsTab();
  const root = panel({ className: 'ads-page' }, headPanel, campaignsArea);

  const state = {
    tab: 'campaigns', accounts: [], account: null, pageId: '', pageName: 'Example Retail Page',
    preset: 'last_7d', since: '', until: '', loading: false, error: null,
    campaigns: [], adsets: [], ads: [], creatives: [],
    expandedCampaignId: '', expandedAdsetId: '',
    metrics: { campaign: new Map(), adset: new Map(), ad: new Map() },
    totals: { spend: 0, impressions: 0, clicks: 0, results: 0, resultType: '' },
    selected: null, dailyInsights: [], dailyLoading: false,
    clockMs: Date.now(),
  };

  function dateQuery() {
    if (state.preset === 'custom' && state.since && state.until) return { time_range: { since: state.since, until: state.until } };
    return { date_preset: state.preset === 'custom' ? 'last_7d' : state.preset };
  }

  function renderHeader() {
    clear(headPanel);
    const tabBar = tabs({
      active: state.tab,
      items: [
        { id: 'campaigns', label: t('ads.tab.campaigns') },
        { id: 'leads', label: t('ads.tab.leads') },
        { id: 'conversions', label: t('ads.tab.conversions') },
      ],
      onChange: (key) => switchTab(key),
    });
    const right = el('div', { class: 'k-head-actions' });
    if (state.tab === 'campaigns') {
      right.appendChild(button({
        label: t('ads.createCampaign'),
        variant: 'main',
        disabled: !state.account,
        onClick: () => openForm('create', 'campaign'),
      }));
    }
    headPanel.appendChild(el('header', { class: 'ads-head' },
      el('div', { class: 'ads-head-left' },
        el('h2', { class: 'k-head-title' }, t('ads.title')),
        tabBar.el,
      ),
      right,
    ));
  }

  function switchTab(next) {
    document.querySelector('.k-menu')?.remove();
    state.tab = next; renderHeader();
    for (const pane of [campaignsArea, leadsTab.el, convTab.el]) pane.remove();
    if (next === 'campaigns') { root.appendChild(campaignsArea); void loadAccountData(); }
    else if (next === 'leads') { root.appendChild(leadsTab.el); void leadsTab.load(); }
    else { root.appendChild(convTab.el); void convTab.load(); }
  }

  function openClockMenu(anchor) {
    openMenu(anchor, [
      { label: t('ads.advanceHours', { h: 1 }), onSelect: () => void advanceClock(1) },
      { label: t('ads.advanceHours', { h: 6 }), onSelect: () => void advanceClock(6) },
      { label: t('ads.advanceHours', { h: 24 }), onSelect: () => void advanceClock(24) },
      { type: 'sep' },
      { label: t('ads.clockReset'), onSelect: () => void backToNow() },
    ], { align: 'right', placement: 'bottom' });
    const menu = document.querySelector('.k-menu');
    if (menu) {
      menu.appendChild(el('div', { class: 'k-menu-sep', role: 'separator' }));
      menu.appendChild(el('p', { class: 'ads-clock-note' }, t('ads.clockNote')));
    }
  }

  function renderToolbar() {
    clear(toolbar);
    const left = el('div', { class: 'ads-toolbar-group' });

    if (state.accounts.length > 1) {
      const acctSel = select({
        ariaLabel: t('ads.account'),
        value: state.account?.id || '',
        options: state.accounts.map((a) => ({ value: a.id, label: `${a.name || a.id} (${a.currency || 'USD'})` })),
        onChange: () => {
          state.account = state.accounts.find((a) => a.id === acctSel.value) || null;
          state.selected = null;
          state.expandedCampaignId = '';
          state.expandedAdsetId = '';
          syncDetailVisibility();
          void loadAccountData();
        },
      });
      left.appendChild(acctSel);
    }

    const presetSel = select({
      ariaLabel: t('ads.dateRange'),
      value: state.preset,
      options: PRESETS.map((p) => ({ value: p, label: t(`ads.preset.${p}`) })),
      onChange: () => {
        state.preset = presetSel.value;
        renderToolbar();
        if (state.preset !== 'custom' || (state.since && state.until)) void loadInsightsOnly();
      },
    });
    left.appendChild(presetSel);

    if (state.preset === 'custom') {
      const sIn = el('input', {
        type: 'date', class: 'k-input ads-date-in', value: state.since, 'aria-label': t('ads.since'),
        onChange: () => { state.since = sIn.value; if (state.since && state.until) void loadInsightsOnly(); },
      });
      const uIn = el('input', {
        type: 'date', class: 'k-input ads-date-in', value: state.until, 'aria-label': t('ads.until'),
        onChange: () => { state.until = uIn.value; if (state.since && state.until) void loadInsightsOnly(); },
      });
      left.append(sIn, uIn);
    }

    const clockBtn = el('button', {
      type: 'button',
      class: 'k-btn ads-clock-btn k-num',
      'aria-haspopup': 'menu',
      'aria-label': t('ads.advance'),
      onClick: () => openClockMenu(clockBtn),
    },
      el('span', {}, formatClockLabel(state.clockMs)),
      icon.caretDown(12),
    );

    toolbar.append(left, el('div', { class: 'ads-toolbar-group' }, clockBtn));
  }

  function renderKpis() {
    clear(kpiLine);
    const tot = state.totals;
    const cur = state.account?.currency || 'USD';
    const hasResults = tot.results > 0;
    const hasImp = tot.impressions > 0;
    const cpr = hasResults ? formatMoney(tot.spend / tot.results, cur) : '—';
    const ctr = hasImp ? `${((tot.clicks / tot.impressions) * 100).toFixed(2)}%` : '—';
    const items = [
      [t('ads.kpi.spend'), hasImp || tot.spend > 0 ? formatMoney(tot.spend, cur) : '—'],
      [t('ads.kpi.impressions'), hasImp ? formatCount(tot.impressions) : '—'],
      [t('ads.kpi.clicks'), tot.clicks > 0 ? formatCount(tot.clicks) : '—'],
      [t('ads.kpi.results'), hasResults ? `${formatCount(tot.results)} ${t(`ads.result.${tot.resultType}`)}` : '—'],
      [t('ads.kpi.cpr'), cpr],
      [t('ads.kpi.ctr'), ctr],
    ];
    for (const [label, value] of items) {
      kpiLine.appendChild(el('div', { class: 'ads-kpi' },
        el('span', { class: 'ads-kpi-label' }, label),
        el('span', { class: 'ads-kpi-val k-num' }, value),
      ));
    }
  }

  function syncDetailVisibility() {
    const open = Boolean(state.selected?.item);
    detailPanel.hidden = !open;
    campaignsArea.classList.toggle('has-detail', open);
  }

  function closeDetail() {
    if (!state.selected) return;
    state.selected = null;
    syncDetailVisibility();
    renderTable();
  }

  function renderTable() {
    if (state.error) {
      clear(tableHost);
      tableHost.appendChild(el('div', { class: 'ads-pad' }, graphErrorBox(state.error)));
      return;
    }
    renderAdsTable({
      container: tableHost,
      state,
      onSelect: selectEntity,
      onToggleExpand: toggleExpand,
      onToggleStatus: toggleStatus,
      onAddChild: (lvl, pid) => openForm('create', lvl, null, pid),
      onCreateCampaign: () => openForm('create', 'campaign'),
    });
  }

  function renderInspector() {
    syncDetailVisibility();
    if (!state.selected?.item) {
      clear(detailPanel);
      return;
    }
    renderAdsInspector({
      container: detailPanel,
      state,
      onEdit: (lvl, item) => openForm('edit', lvl, item),
      onReview: reviewAd,
      onAddChild: (lvl, pid) => openForm('create', lvl, null, pid),
      onClose: closeDetail,
    });
  }

  function renderAllCampaignUi() {
    renderKpis();
    renderTable();
    renderInspector();
  }

  async function refreshClock() {
    try {
      const info = await fetchClock();
      if (info && Number.isFinite(info.nowMs)) {
        state.clockMs = info.nowMs;
        renderToolbar();
      }
    } catch { /* ignore transient clock read failure */ }
  }

  async function loadAccounts() {
    try {
      const world = await loadWorld();
      const objects = Array.isArray(world?.objects) ? world.objects : [];
      const bizObj = objects.find((o) => o.type === 'Business');
      let rawIds = [];
      if (bizObj) {
        const owned = await graph.get(`/${bizObj.id}/owned_ad_accounts`, { limit: 50 }).catch(() => null);
        rawIds = (owned?.data || []).map((a) => a.id).filter(Boolean);
      }
      if (rawIds.length === 0) {
        rawIds = objects.filter((o) => o.type === 'AdAccount').map((o) => o.id);
      }
      const details = await Promise.all(
        rawIds.map((id) => graph.get(`/${id}`, { fields: 'id,name,currency,account_status' }).catch(() => null)),
      );
      state.accounts = details.filter(Boolean);
      const pageObj = objects.find((o) => o.type === 'Page');
      if (pageObj) { state.pageId = pageObj.id; state.pageName = pageObj.fields?.name || pageObj.id; }
      if (!state.account && state.accounts[0]) state.account = state.accounts[0];
      renderHeader();
      renderToolbar();
      await Promise.all([loadAccountData(), refreshClock()]);
    } catch (err) {
      state.error = err;
      renderAllCampaignUi();
    }
  }

  async function loadAccountData() {
    if (!state.account) { renderAllCampaignUi(); return; }
    state.loading = true; state.error = null; renderAllCampaignUi();
    try {
      const aid = state.account.id;
      const [cRes, asRes, aRes, crRes, insRes] = await Promise.all([
        graph.get(`/${aid}/campaigns`, { fields: CAMP_FIELDS, limit: 100 }),
        graph.get(`/${aid}/adsets`, { fields: ADSET_FIELDS, limit: 100 }),
        graph.get(`/${aid}/ads`, { fields: AD_FIELDS, limit: 100 }),
        graph.get(`/${aid}/adcreatives`, { fields: 'id,name,title,body,image_url,thumbnail_url,object_story_spec', limit: 100 }),
        graph.get(`/${aid}/insights`, { level: 'ad', fields: INSIGHT_FIELDS, limit: 200, ...dateQuery() }),
      ]);
      state.campaigns = cRes?.data || [];
      state.adsets = asRes?.data || [];
      state.ads = aRes?.data || [];
      state.creatives = crRes?.data || [];
      applyInsightRows(insRes?.data || []);
      if (!state.expandedCampaignId && state.campaigns[0]) state.expandedCampaignId = state.campaigns[0].id;
      if (!state.expandedAdsetId && state.adsets[0]?.campaign_id === state.expandedCampaignId) state.expandedAdsetId = state.adsets[0].id;
      refreshSelectedRef();
      if (state.selected) void loadDailyInsights(state.selected.id);
    } catch (err) {
      state.error = err;
    } finally {
      state.loading = false;
      renderAllCampaignUi();
    }
  }

  function applyInsightRows(rows) {
    state.metrics = { campaign: indexInsightsBy(rows, 'campaign_id'), adset: indexInsightsBy(rows, 'adset_id'), ad: indexInsightsBy(rows, 'ad_id') };
    state.totals = aggregateInsightRows(rows);
  }

  async function loadInsightsOnly() {
    if (!state.account) return;
    try {
      const ins = await graph.get(`/${state.account.id}/insights`, { level: 'ad', fields: INSIGHT_FIELDS, limit: 200, ...dateQuery() });
      applyInsightRows(ins?.data || []);
      renderAllCampaignUi();
      if (state.selected) void loadDailyInsights(state.selected.id);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function loadDailyInsights(id) {
    state.dailyLoading = true;
    renderInspector();
    try {
      const res = await graph.get(`/${id}/insights`, { time_increment: 1, fields: 'impressions,spend,clicks,date_start,date_stop', limit: 90, ...dateQuery() });
      state.dailyInsights = res?.data || [];
    } catch {
      state.dailyInsights = [];
    } finally {
      state.dailyLoading = false;
      renderInspector();
    }
  }

  function refreshSelectedRef() {
    if (!state.selected) return;
    const pool = state.selected.level === 'campaign' ? state.campaigns : state.selected.level === 'adset' ? state.adsets : state.ads;
    const found = pool.find((x) => x.id === state.selected.id);
    state.selected = found ? { level: state.selected.level, id: found.id, item: found } : null;
  }

  function selectEntity(level, item) {
    state.selected = { level, id: item.id, item };
    renderAllCampaignUi();
    void loadDailyInsights(item.id);
  }

  function toggleExpand(level, id) {
    if (level === 'campaign') {
      state.expandedCampaignId = state.expandedCampaignId === id ? '' : id;
      state.expandedAdsetId = '';
    } else if (level === 'adset') {
      state.expandedAdsetId = state.expandedAdsetId === id ? '' : id;
    }
    renderTable();
  }

  async function toggleStatus(level, item, nextStatus) {
    const prev = { status: item.status, configured_status: item.configured_status, effective_status: item.effective_status };
    Object.assign(item, { status: nextStatus, configured_status: nextStatus, effective_status: nextStatus });
    renderAllCampaignUi();
    try {
      await graph.post(`/${item.id}`, { status: nextStatus });
      toast(t('ads.statusUpdated', { status: nextStatus }), 'ok', 1800);
      await loadAccountData();
    } catch (err) {
      Object.assign(item, prev);
      renderAllCampaignUi();
      toast(err.message, 'error');
    }
  }

  async function reviewAd(adId, result, reason) {
    try {
      await api.adsReview(adId, result, reason);
      toast(t(result === 'approved' ? 'ads.review.approved' : 'ads.review.rejected'), 'ok');
      await loadAccountData();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function advanceClock(hours) {
    try {
      const res = await api.adsAdvance(hours);
      if (res?.nowIso) {
        const parsed = Date.parse(res.nowIso);
        if (Number.isFinite(parsed)) state.clockMs = parsed;
      }
      renderToolbar();
      toast(t('ads.advanced', { h: hours }), 'ok');
      await Promise.all([loadAccountData(), refreshClock()]);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function backToNow() {
    try {
      const res = await resetClockToNow();
      if (res && Number.isFinite(res.nowMs)) state.clockMs = res.nowMs;
      renderToolbar();
      toast(t('ads.clockResetDone'), 'ok');
      await loadAccountData();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function openForm(mode, level, existing = null, parentId = '') {
    if (!state.account) return;
    document.querySelector('.k-menu')?.remove();
    openAdsEntityModal({
      mode, level, existing, parentId, state,
      onSubmit: async (payload, validateOnly) => {
        const edge = level === 'campaign' ? 'campaigns' : level === 'adset' ? 'adsets' : 'ads';
        const res = mode === 'edit' && existing
          ? await graph.post(`/${existing.id}`, payload)
          : await graph.post(`/${state.account.id}/${edge}`, payload);
        if (!validateOnly) await loadAccountData();
        return res;
      },
    });
  }

  root.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && state.selected && !document.querySelector('.k-scrim,.k-menu')) {
      closeDetail();
    }
  });

  renderHeader();
  renderToolbar();
  renderKpis();

  return {
    el: root,
    mount() {
      renderHeader();
      if (state.tab === 'campaigns') void loadAccounts();
      else if (state.tab === 'leads') void leadsTab.load();
      else void convTab.load();
    },
    handleEvent(ev) {
      if (ev.type === 'ads.changed' && state.tab === 'campaigns') void loadAccountData();
      else if (ev.type === 'leads.submitted') leadsTab.handleEvent(ev);
      else if (ev.type === 'conversions.event') convTab.handleEvent(ev);
      else if (ev.type === '_reconnected') {
        if (state.tab === 'campaigns') void loadAccounts();
      }
    },
    refreshLabels() {
      renderHeader();
      renderToolbar();
      renderAllCampaignUi();
      leadsTab.refreshLabels();
      convTab.refreshLabels();
    },
  };
}
