// Ads view orchestrator: Campaigns / Lead forms / Conversions tabs, account & time range, optimistic toggles.
import { api } from '../lib/api.js';
import { clear, el } from '../lib/dom.js';
import { aggregateInsightRows, formatCount, formatMoney, indexInsightsBy } from '../lib/ads-math.js';
import { graph, loadWorld } from '../lib/graph.js';
import { t } from '../i18n/index.js';
import { graphErrorBox } from '../components/controls.js';
import { showToast } from '../components/modals.js';
import { bindScrollVisibility } from '../components/stream.js';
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

export function createAdsView() {
  const root = el('div', { class: 'full-view' });
  const header = el('div', { class: 'pane-header' });
  const campaignsPane = el('div', { class: 'full-view' });
  const toolbar = el('div', { class: 'ads-toolbar' });
  const kpiStrip = el('div', { class: 'kpi-strip' });
  const split = el('div', { class: 'ads-split' });
  const tableWrap = el('div', { class: 'table-scroll' });
  const inspector = el('div', { class: 'detail-pane' });
  bindScrollVisibility(inspector);
  split.append(tableWrap, inspector);
  campaignsPane.append(toolbar, kpiStrip, split);

  const leadsTab = createLeadsTab();
  const convTab = createConversionsTab();
  root.append(header, campaignsPane);

  const state = {
    tab: 'campaigns', accounts: [], account: null, pageId: '', pageName: 'Example Retail Page',
    preset: 'last_7d', since: '', until: '', loading: false, error: null,
    campaigns: [], adsets: [], ads: [], creatives: [],
    expandedCampaignId: '', expandedAdsetId: '',
    metrics: { campaign: new Map(), adset: new Map(), ad: new Map() },
    totals: { spend: 0, impressions: 0, clicks: 0, results: 0, resultType: '' },
    selected: null, dailyInsights: [], dailyLoading: false,
  };

  function dateQuery() {
    if (state.preset === 'custom' && state.since && state.until) return { time_range: { since: state.since, until: state.until } };
    return { date_preset: state.preset === 'custom' ? 'last_7d' : state.preset };
  }

  function renderHeader() {
    clear(header);
    const tabs = el('div', { class: 'view-tabs', role: 'tablist' });
    for (const key of ['campaigns', 'leads', 'conversions']) {
      tabs.appendChild(el('button', {
        type: 'button', role: 'tab', 'aria-selected': state.tab === key ? 'true' : 'false',
        class: `view-tab${state.tab === key ? ' active' : ''}`,
        onClick: () => switchTab(key),
      }, t(`ads.tab.${key}`)));
    }
    const right = el('div', { class: 'header-right' });
    if (state.tab === 'campaigns') {
      right.append(
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void loadAccountData() }, t('chat.refresh')),
        el('button', { type: 'button', class: 'btn btn-sm btn-primary', disabled: !state.account, onClick: () => openForm('create', 'campaign') }, t('ads.createCampaign')),
      );
    }
    header.append(el('div', { class: 'header-left' }, el('h2', { class: 'pane-title' }, t('ads.title')), tabs), right);
  }

  function switchTab(next) {
    state.tab = next;
    renderHeader();
    for (const pane of [campaignsPane, leadsTab.el, convTab.el]) pane.remove();
    if (next === 'campaigns') { root.appendChild(campaignsPane); void loadAccountData(); }
    else if (next === 'leads') { root.appendChild(leadsTab.el); void leadsTab.load(); }
    else { root.appendChild(convTab.el); void convTab.load(); }
  }

  function renderToolbar() {
    clear(toolbar);
    const acctSel = el('select', { class: 'select', 'aria-label': t('ads.account'), onChange: () => {
      state.account = state.accounts.find((a) => a.id === acctSel.value) || null;
      state.selected = null; state.expandedCampaignId = ''; state.expandedAdsetId = '';
      void loadAccountData();
    } }, state.accounts.map((a) => el('option', { value: a.id, selected: a.id === state.account?.id }, `${a.name || a.id} (${a.currency || 'USD'})`)));

    const presetSel = el('select', { class: 'select', 'aria-label': t('ads.dateRange'), onChange: () => {
      state.preset = presetSel.value; renderToolbar(); if (state.preset !== 'custom' || (state.since && state.until)) void loadInsightsOnly();
    } }, PRESETS.map((p) => el('option', { value: p, selected: p === state.preset }, t(`ads.preset.${p}`))));

    const left = el('div', { class: 'ads-toolbar-group' }, acctSel, presetSel);
    if (state.preset === 'custom') {
      const sIn = el('input', { type: 'date', class: 'input', value: state.since, 'aria-label': t('ads.since'), onChange: () => { state.since = sIn.value; if (state.since && state.until) void loadInsightsOnly(); } });
      const uIn = el('input', { type: 'date', class: 'input', value: state.until, 'aria-label': t('ads.until'), onChange: () => { state.until = uIn.value; if (state.since && state.until) void loadInsightsOnly(); } });
      left.append(sIn, uIn);
    }
    const right = el('div', { class: 'ads-toolbar-group' },
      el('span', { class: 'inline-hint' }, t('ads.advance')),
      ...[1, 6, 24].map((h) => el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void advanceClock(h) }, t('ads.advanceHours', { h }))),
      el('span', { class: 'inline-hint' }, t('ads.advanceNote')),
    );
    toolbar.append(left, right);
  }

  function renderKpis() {
    clear(kpiStrip);
    const tot = state.totals;
    const cur = state.account?.currency || 'USD';
    const cpr = tot.results > 0 ? formatMoney(tot.spend / tot.results, cur) : '—';
    const ctr = tot.impressions > 0 ? `${((tot.clicks / tot.impressions) * 100).toFixed(2)}%` : '—';
    const cells = [
      ['ads.kpi.spend', formatMoney(tot.spend, cur)],
      ['ads.kpi.impressions', formatCount(tot.impressions)],
      ['ads.kpi.clicks', formatCount(tot.clicks)],
      ['ads.kpi.results', tot.results > 0 ? `${formatCount(tot.results)} ${t(`ads.result.${tot.resultType}`)}` : '—'],
      ['ads.kpi.cpr', cpr],
      ['ads.kpi.ctr', ctr],
    ];
    for (const [k, v] of cells) {
      kpiStrip.appendChild(el('div', { class: 'kpi-cell' }, el('span', { class: 'kpi-label' }, t(k)), el('span', { class: 'kpi-val' }, v)));
    }
  }

  function renderAllCampaignUi() {
    renderKpis();
    if (state.error) { clear(tableWrap); tableWrap.appendChild(el('div', { style: { padding: '16px' } }, graphErrorBox(state.error))); }
    else renderAdsTable({ container: tableWrap, state, onSelect: selectEntity, onToggleExpand: toggleExpand, onToggleStatus: toggleStatus, onAddChild: (lvl, pid) => openForm('create', lvl, null, pid) });
    renderAdsInspector({ container: inspector, state, onEdit: (lvl, item) => openForm('edit', lvl, item), onReview: reviewAd, onAddChild: (lvl, pid) => openForm('create', lvl, null, pid) });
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
      await loadAccountData();
    } catch (err) { state.error = err; renderAllCampaignUi(); }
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
      state.campaigns = cRes?.data || []; state.adsets = asRes?.data || []; state.ads = aRes?.data || []; state.creatives = crRes?.data || [];
      applyInsightRows(insRes?.data || []);
      if (!state.expandedCampaignId && state.campaigns[0]) state.expandedCampaignId = state.campaigns[0].id;
      if (!state.expandedAdsetId && state.adsets[0]?.campaign_id === state.expandedCampaignId) state.expandedAdsetId = state.adsets[0].id;
      refreshSelectedRef();
      if (!state.selected && state.ads[0]) selectEntity('ad', state.ads[0]);
      else if (state.selected) void loadDailyInsights(state.selected.id);
    } catch (err) { state.error = err; } finally { state.loading = false; renderAllCampaignUi(); }
  }

  function applyInsightRows(rows) {
    state.metrics = { campaign: indexInsightsBy(rows, 'campaign_id'), adset: indexInsightsBy(rows, 'adset_id'), ad: indexInsightsBy(rows, 'ad_id') };
    state.totals = aggregateInsightRows(rows);
  }

  async function loadInsightsOnly() {
    if (!state.account) return;
    try {
      const ins = await graph.get(`/${state.account.id}/insights`, { level: 'ad', fields: INSIGHT_FIELDS, limit: 200, ...dateQuery() });
      applyInsightRows(ins?.data || []); renderAllCampaignUi();
      if (state.selected) void loadDailyInsights(state.selected.id);
    } catch (err) { showToast(err.message, 'error'); }
  }

  async function loadDailyInsights(id) {
    state.dailyLoading = true; renderAdsInspector({ container: inspector, state, onEdit: (lvl, item) => openForm('edit', lvl, item), onReview: reviewAd, onAddChild: (lvl, pid) => openForm('create', lvl, null, pid) });
    try {
      const res = await graph.get(`/${id}/insights`, { time_increment: 1, fields: 'impressions,spend,clicks,date_start,date_stop', limit: 90, ...dateQuery() });
      state.dailyInsights = res?.data || [];
    } catch { state.dailyInsights = []; }
    finally { state.dailyLoading = false; renderAdsInspector({ container: inspector, state, onEdit: (lvl, item) => openForm('edit', lvl, item), onReview: reviewAd, onAddChild: (lvl, pid) => openForm('create', lvl, null, pid) }); }
  }

  function refreshSelectedRef() {
    if (!state.selected) return;
    const pool = state.selected.level === 'campaign' ? state.campaigns : state.selected.level === 'adset' ? state.adsets : state.ads;
    const found = pool.find((x) => x.id === state.selected.id);
    state.selected = found ? { level: state.selected.level, id: found.id, item: found } : null;
  }

  function selectEntity(level, item) { state.selected = { level, id: item.id, item }; renderAllCampaignUi(); void loadDailyInsights(item.id); }

  function toggleExpand(level, id) {
    if (level === 'campaign') { state.expandedCampaignId = state.expandedCampaignId === id ? '' : id; state.expandedAdsetId = ''; }
    else if (level === 'adset') state.expandedAdsetId = state.expandedAdsetId === id ? '' : id;
    renderAllCampaignUi();
  }

  async function toggleStatus(level, item, nextStatus) {
    const prev = { status: item.status, configured_status: item.configured_status, effective_status: item.effective_status };
    Object.assign(item, { status: nextStatus, configured_status: nextStatus, effective_status: nextStatus });
    renderAllCampaignUi();
    try {
      await graph.post(`/${item.id}`, { status: nextStatus });
      showToast(t('ads.statusUpdated', { status: nextStatus }), 'ok', 1800);
      await loadAccountData();
    } catch (err) { Object.assign(item, prev); renderAllCampaignUi(); showToast(err.message, 'error'); }
  }

  async function reviewAd(adId, result, reason) {
    try {
      await api.adsReview(adId, result, reason);
      showToast(t(result === 'approved' ? 'ads.review.approved' : 'ads.review.rejected'), 'ok');
      await loadAccountData();
    } catch (err) { showToast(err.message, 'error'); }
  }

  async function advanceClock(hours) {
    try {
      await api.adsAdvance(hours);
      showToast(t('ads.advanced', { h: hours }), 'ok');
      await loadAccountData();
    } catch (err) { showToast(err.message, 'error'); }
  }

  function openForm(mode, level, existing = null, parentId = '') {
    if (!state.account) return;
    openAdsEntityModal({
      mode, level, existing, parentId, state,
      onSubmit: async (payload, validateOnly) => {
        const edge = level === 'campaign' ? 'campaigns' : level === 'adset' ? 'adsets' : 'ads';
        const res = mode === 'edit' && existing ? await graph.post(`/${existing.id}`, payload) : await graph.post(`/${state.account.id}/${edge}`, payload);
        if (!validateOnly) await loadAccountData();
        return res;
      },
    });
  }

  renderHeader(); renderToolbar();
  return {
    el: root,
    mount() { renderHeader(); if (state.tab === 'campaigns') void loadAccounts(); else if (state.tab === 'leads') void leadsTab.load(); else void convTab.load(); },
    handleEvent(ev) {
      if (ev.type === 'ads.changed' && state.tab === 'campaigns') void loadAccountData();
      else if (ev.type === 'leads.submitted') leadsTab.handleEvent(ev);
      else if (ev.type === 'conversions.event') convTab.handleEvent(ev);
      else if (ev.type === '_reconnected') { if (state.tab === 'campaigns') void loadAccounts(); }
    },
    refreshLabels() { renderHeader(); renderToolbar(); renderAllCampaignUi(); leadsTab.refreshLabels(); convTab.refreshLabels(); },
  };
}
