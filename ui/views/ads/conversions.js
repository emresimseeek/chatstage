// Conversions tab: list panel on the left (infinite scroll), detail panel on the right.
import { api } from '../../lib/api.js';
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { getLang, t } from '../../i18n/index.js';
import { codeBlock, copyValue, emptyState, head, infiniteList, keyValue, listRow, panel, searchBox, select, split, statusDot } from '../../components/kit.js';

function verdictState(verdict) {
  const v = String(verdict || '').toLowerCase();
  if (v === 'accepted') return 'ok';
  if (v === 'rejected') return 'bad';
  return 'warn';
}

export function createConversionsTab() {
  const filterBar = el('div', { class: 'ads-filter-bar' });
  const list = infiniteList({
    loadingLabel: t('ads.loading'),
    onLoadMore: () => (nextCursor ? load(false) : undefined),
  });
  const listPanel = panel({ surface: 'list', className: 'ads-sub-list' }, filterBar, list.el);
  const detailPanel = panel({ className: 'ads-sub-detail' });
  const root = split(listPanel, detailPanel, { className: 'ads-sub-split' });

  let events = [];
  let nextCursor = null;
  let selectedId = '';
  let verdictFilter = 'all';
  let pixelFilter = '';
  let loading = false;

  function renderFilterBar() {
    clear(filterBar);
    const search = searchBox({
      placeholder: t('conv.allPixels'),
      value: pixelFilter,
      onInput: (val) => {
        pixelFilter = val.trim();
        void load(true);
      },
    });
    const verdictSel = select({
      ariaLabel: t('conv.col.verdict'),
      value: verdictFilter,
      options: [
        { value: 'all', label: t('conv.allVerdicts') },
        { value: 'accepted', label: t('conv.verdict.accepted') },
        { value: 'duplicate', label: t('conv.verdict.duplicate') },
        { value: 'rejected', label: t('conv.verdict.rejected') },
      ],
      onChange: () => {
        verdictFilter = verdictSel.value;
        renderList();
      },
    });
    filterBar.append(search.el, verdictSel);
  }

  async function load(reset = false) {
    if (loading || (!reset && !nextCursor)) return;
    loading = true;
    if (reset) {
      events = [];
      nextCursor = null;
      list.setHasMore(false);
      renderList();
    }
    try {
      const res = await api.listConversionEvents(reset ? undefined : nextCursor, pixelFilter || undefined, 40);
      const batch = res?.data || [];
      events = reset ? batch : [...events, ...batch];
      nextCursor = res?.next || null;
      list.setHasMore(Boolean(nextCursor));
      if (!selectedId && events[0]?.id) selectedId = events[0].id;
    } finally {
      loading = false;
      renderList();
      renderDetail();
    }
  }

  function renderList() {
    clear(list.content);
    const filtered = verdictFilter === 'all' ? events : events.filter((e) => e.verdict === verdictFilter);
    if (loading && events.length === 0) {
      list.content.appendChild(emptyState({ message: t('ads.loading') }));
      return;
    }
    if (filtered.length === 0) {
      list.content.appendChild(emptyState({ message: t('conv.empty') }));
      return;
    }
    const lang = getLang();
    for (const ev of filtered) {
      const valText = ev.value !== undefined ? `${ev.value} ${ev.currency || ''}`.trim() : '';
      const subParts = [ev.action_source || '', valText, formatDateTime(ev.received_at, lang)].filter(Boolean);
      const meta = el('span', { class: 'ads-status' },
        statusDot(verdictState(ev.verdict)),
        el('span', {}, t(`conv.verdict.${ev.verdict}`)),
      );
      list.content.appendChild(listRow({
        title: ev.event_name || '—',
        subtitle: subParts.join(' · '),
        meta,
        active: ev.id === selectedId,
        onClick: () => {
          selectedId = ev.id;
          renderList();
          renderDetail();
        },
      }));
    }
  }

  function renderDetail() {
    clear(detailPanel);
    const ev = events.find((e) => e.id === selectedId);
    if (!ev) {
      detailPanel.appendChild(emptyState({ message: t('conv.select') }));
      return;
    }
    const lang = getLang();
    const keys = Array.isArray(ev.match_keys) ? ev.match_keys : [];
    const valText = ev.value !== undefined ? `${ev.value} ${ev.currency || ''}`.trim() : '—';

    const kvItems = [
      { key: 'ID', value: copyValue(ev.id) },
      { key: t('conv.col.pixel'), value: copyValue(ev.pixel_id) },
      { key: t('conv.col.time'), value: formatDateTime(ev.received_at, lang) },
      { key: t('conv.col.source'), value: ev.action_source || '—' },
      { key: t('conv.col.value'), value: valText },
    ];
    if (ev.event_id) kvItems.splice(1, 0, { key: 'event_id', value: copyValue(ev.event_id) });
    if (ev.test_event_code) kvItems.push({ key: t('conv.testCode'), value: ev.test_event_code, mono: true });

    const header = head({
      title: ev.event_name || '—',
      actions: [el('span', { class: 'ads-status' }, statusDot(verdictState(ev.verdict)), el('span', {}, t(`conv.verdict.${ev.verdict}`)))],
      ruled: true,
    });

    const body = el('div', { class: 'k-panel-body ads-detail-body' },
      keyValue(kvItems),
      ev.had_pii ? el('div', { class: 'ads-error-text' }, t('conv.hadPii')) : null,
      ev.reason ? el('div', { class: 'ads-error-text' }, `${t('conv.reason')}: ${ev.reason}`) : null,
      el('div', { class: 'ads-detail-sec' },
        el('div', { class: 'ads-detail-sec-head' }, t('conv.matchKeys')),
        keys.length > 0
          ? el('div', { class: 'ads-key-list k-mono' }, keys.join(', '))
          : el('div', { class: 'ads-note k-muted' }, '—'),
      ),
      el('details', { class: 'ads-fold' },
        el('summary', { class: 'ads-fold-head' }, t('ads.rawJson')),
        el('div', { class: 'ads-fold-body' }, codeBlock(ev)),
      ),
    );

    detailPanel.append(header, body);
  }

  renderFilterBar();

  return {
    el: root,
    load: () => load(true),
    refreshLabels() { renderFilterBar(); renderList(); renderDetail(); },
    handleEvent(ev) { if (ev.type === 'conversions.event') void load(true); },
  };
}
