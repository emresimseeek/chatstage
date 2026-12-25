// Conversions tab: scrollable log of received CAPI events with verdicts and detail pane.
import { api } from '../../lib/api.js';
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { bindInfiniteScroll } from '../../lib/graph.js';
import { getLang, t } from '../../i18n/index.js';
import { copyableId, foldableJson, statusPill } from '../../components/controls.js';

export function createConversionsTab() {
  const root = el('div', { class: 'full-view' });
  const toolbar = el('div', { class: 'toolbar' });
  const split = el('div', { class: 'sub-split wide-left' });
  const tableWrap = el('div', { class: 'table-scroll' });
  const detail = el('div', { class: 'detail-pane' });
  split.append(tableWrap, detail);
  root.append(toolbar, split);

  let events = [];
  let nextCursor = null;
  let selectedId = '';
  let verdictFilter = 'all';
  let pixelFilter = '';
  let loading = false;

  const pixelIn = el('input', {
    type: 'search', class: 'input',
    onInput: () => { pixelFilter = pixelIn.value.trim(); void load(true); },
  });
  const verdictSel = el('select', {
    class: 'select',
    onChange: () => { verdictFilter = verdictSel.value; renderTable(); },
  });

  function renderToolbar() {
    clear(verdictSel);
    verdictSel.appendChild(el('option', { value: 'all', selected: verdictFilter === 'all' }, t('conv.allVerdicts')));
    for (const v of ['accepted', 'duplicate', 'rejected']) {
      verdictSel.appendChild(el('option', { value: v, selected: verdictFilter === v }, t(`conv.verdict.${v}`)));
    }
    pixelIn.placeholder = t('conv.allPixels');
    clear(toolbar);
    toolbar.append(pixelIn, verdictSel, el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void load(true) }, t('chat.refresh')));
  }

  async function load(reset = false) {
    if (loading || (!reset && !nextCursor)) return;
    loading = true;
    if (reset) { events = []; nextCursor = null; renderTable(); }
    try {
      const res = await api.listConversionEvents(reset ? undefined : nextCursor, pixelFilter || undefined, 40);
      const batch = res?.data || [];
      events = reset ? batch : [...events, ...batch];
      nextCursor = res?.next || null;
      if (!selectedId && events[0]?.id) selectedId = events[0].id;
    } finally {
      loading = false;
      renderTable();
      renderDetail();
    }
  }

  function renderTable() {
    clear(tableWrap);
    const filtered = verdictFilter === 'all' ? events : events.filter((e) => e.verdict === verdictFilter);
    if (loading && events.length === 0) {
      tableWrap.appendChild(el('div', { class: 'empty-state' }, t('ads.loading')));
      return;
    }
    if (filtered.length === 0) {
      tableWrap.appendChild(el('div', { class: 'empty-state' }, t('conv.empty')));
      return;
    }
    const table = el('table', { class: 'data-table' },
      el('thead', {}, el('tr', {},
        el('th', {}, t('conv.col.time')),
        el('th', {}, t('conv.col.event')),
        el('th', {}, t('conv.col.pixel')),
        el('th', {}, t('conv.col.source')),
        el('th', { class: 'num' }, t('conv.col.value')),
        el('th', {}, t('conv.col.verdict')),
      )),
    );
    const tbody = el('tbody');
    const lang = getLang();
    for (const ev of filtered) {
      const valText = ev.value !== undefined ? `${ev.value} ${ev.currency || ''}`.trim() : '—';
      tbody.appendChild(el('tr', {
        class: `clickable${ev.id === selectedId ? ' selected' : ''}`,
        onClick: () => { selectedId = ev.id; renderTable(); renderDetail(); },
      },
        el('td', { class: 'tabular' }, formatDateTime(ev.received_at, lang)),
        el('td', { style: { fontWeight: '500' } }, ev.event_name),
        el('td', { class: 'mono' }, ev.pixel_id),
        el('td', {}, ev.action_source || '—'),
        el('td', { class: 'num' }, valText),
        el('td', {}, statusPill(ev.verdict, t(`conv.verdict.${ev.verdict}`))),
      ));
    }
    table.appendChild(tbody);
    tableWrap.appendChild(table);
  }

  function renderDetail() {
    clear(detail);
    const ev = events.find((e) => e.id === selectedId);
    if (!ev) {
      detail.appendChild(el('div', { class: 'empty-state' }, t('conv.select')));
      return;
    }
    const keys = Array.isArray(ev.match_keys) ? ev.match_keys : [];
    detail.append(
      el('div', { class: 'detail-sec' },
        el('div', { class: 'detail-sec-head' },
          el('span', {}, ev.event_name),
          statusPill(ev.verdict, t(`conv.verdict.${ev.verdict}`)),
        ),
        el('div', { class: 'detail-kv' }, el('span', {}, 'ID'), copyableId(ev.id)),
        ev.event_id ? el('div', { class: 'detail-kv' }, el('span', {}, 'event_id'), copyableId(ev.event_id)) : null,
        el('div', { class: 'detail-kv' }, el('span', {}, t('conv.col.pixel')), copyableId(ev.pixel_id)),
        el('div', { class: 'detail-kv' }, el('span', {}, t('conv.col.source')), el('span', {}, ev.action_source || '—')),
        ev.test_event_code ? el('div', { class: 'detail-kv' }, el('span', {}, t('conv.testCode')), el('span', { class: 'mono' }, ev.test_event_code)) : null,
        ev.had_pii ? el('div', { class: 'api-error-box' }, t('conv.hadPii')) : null,
        ev.reason ? el('div', { class: 'api-error-box' }, `${t('conv.reason')}: ${ev.reason}`) : null,
      ),
      el('div', { class: 'detail-sec' },
        el('div', { class: 'detail-sec-head' }, t('conv.matchKeys')),
        keys.length > 0
          ? el('div', { class: 'chip-list' }, keys.map((k) => el('span', { class: 'chip mono' }, k)))
          : el('span', { class: 'inline-hint' }, '—'),
      ),
      foldableJson(t('ads.rawJson'), ev, false),
    );
  }

  bindInfiniteScroll(tableWrap, () => (nextCursor ? load(false) : undefined));
  renderToolbar();

  return {
    el: root,
    load: () => load(true),
    refreshLabels() { renderToolbar(); renderTable(); renderDetail(); },
    handleEvent(ev) { if (ev.type === 'conversions.event') void load(true); },
  };
}
