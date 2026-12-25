// Webhooks delivery log view: filters, table, payload/answer detail pane, and replay.
import { api } from '../lib/api.js';
import { clear, el } from '../lib/dom.js';
import { formatDateTime, prettyJson } from '../lib/format.js';
import { getLang, t } from '../i18n/index.js';
import { showToast } from '../components/modals.js';

export function createWebhooksView() {
  const root = el('div', { class: 'full-view' });
  const header = el('div', { class: 'pane-header' });
  const toolbar = el('div', { class: 'toolbar' });
  const skippedWrap = el('div', { class: 'wh-skipped-list', hidden: true });
  const split = el('div', { class: 'split-view' });
  const tableWrap = el('div', { class: 'table-scroll' });
  const detail = el('div', { class: 'detail-pane' });
  split.append(tableWrap, detail);
  root.append(header, toolbar, skippedWrap, split);

  let items = [];
  let skipped = [];
  let selectedId = '';
  let filterStatus = 'all';
  let search = '';

  const searchIn = el('input', { type: 'search', class: 'input', onInput: () => { search = searchIn.value.trim().toLowerCase(); renderTable(); } });
  const statusSel = el('select', { class: 'select', onChange: () => { filterStatus = statusSel.value; renderTable(); } });

  function statusBadge(st) {
    const label = t(`wh.status.${st}`);
    if (st === 'delivered') return el('span', { class: 'status-quiet' }, label);
    if (st === 'failed' || st === 'dropped') return el('span', { class: 'pill danger' }, label);
    return el('span', { class: 'pill warn' }, label);
  }

  async function replay(id) {
    try {
      await api.replayWebhook(id);
      showToast(t('wh.replayed'), 'ok');
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  function renderHeaderAndToolbar() {
    clear(header);
    header.append(
      el('h2', { class: 'pane-title' }, t('wh.title')),
      el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void load() }, t('chat.refresh')),
    );
    searchIn.placeholder = t('wh.search');
    clear(statusSel);
    for (const s of ['all', 'delivered', 'pending', 'failed', 'dropped']) {
      statusSel.appendChild(el('option', { value: s, selected: filterStatus === s }, t(`wh.status.${s}`)));
    }
    clear(toolbar);
    toolbar.append(searchIn, statusSel);
  }

  function renderSkipped() {
    clear(skippedWrap);
    if (skipped.length === 0) { skippedWrap.hidden = true; return; }
    skippedWrap.hidden = false;
    skippedWrap.appendChild(el('div', { class: 'wh-skipped-head' }, t('wh.skippedTitle')));
    const grouped = new Map();
    for (const s of skipped) {
      const key = `${s.object}|${s.objectId}|${s.field}|${s.reasonCode}`;
      const existing = grouped.get(key);
      if (existing) existing.count += 1;
      else grouped.set(key, { entry: s, count: 1 });
    }
    const lang = getLang();
    for (const { entry: s, count } of [...grouped.values()].slice(0, 6)) {
      skippedWrap.appendChild(el('div', { class: 'wh-skipped-row' },
        el('span', { class: 'tabular muted' }, formatDateTime(s.at, lang)),
        el('span', { class: 'mono wh-skipped-target' }, `${s.object}/${s.field}`),
        el('span', { class: 'wh-skipped-msg' }, count > 1 ? `${s.message} (×${count})` : s.message),
        s.fixRoute ? el('a', { class: 'setup-fault-link', href: s.fixRoute }, t('wh.fixLink')) : null,
      ));
    }
  }

  function renderTable() {
    clear(tableWrap);
    const filtered = items.filter((w) => {
      if (filterStatus !== 'all' && w.status !== filterStatus) return false;
      if (!search) return true;
      return `${w.object || ''} ${w.field || ''} ${w.callbackUrl || ''}`.toLowerCase().includes(search);
    });
    if (filtered.length === 0) {
      tableWrap.appendChild(el('div', { class: 'empty-state' }, t('wh.empty')));
      return;
    }
    const table = el('table', { class: 'data-table' },
      el('thead', {}, el('tr', {},
        el('th', {}, t('wh.col.time')),
        el('th', {}, t('wh.col.target')),
        el('th', {}, t('wh.col.status')),
        el('th', {}, t('wh.col.http')),
        el('th', {}, t('wh.col.timeMs')),
        el('th', {}, t('wh.col.attempts')),
        el('th', {}, t('wh.col.url')),
        el('th', {}, t('wh.col.action')),
      )),
    );
    const tbody = el('tbody');
    const lang = getLang();
    for (const w of filtered) {
      tbody.appendChild(el('tr', {
        class: `clickable${w.id === selectedId ? ' selected' : ''}`,
        onClick: () => { selectedId = w.id; renderTable(); renderDetail(); },
      },
        el('td', { class: 'tabular' }, formatDateTime(w.createdAt, lang)),
        el('td', {}, `${w.object || ''}/${w.field || ''}`),
        el('td', {}, statusBadge(w.status)),
        el('td', { class: 'tabular' }, w.httpStatus ?? '—'),
        el('td', { class: 'tabular' }, w.responseTimeMs !== null && w.responseTimeMs !== undefined ? `${w.responseTimeMs}` : '—'),
        el('td', { class: 'tabular' }, w.attempt ?? 1),
        el('td', { class: 'muted' }, w.callbackUrl || '—'),
        el('td', {}, el('button', {
          type: 'button', class: 'btn btn-sm',
          onClick: (ev) => { ev.stopPropagation(); void replay(w.id); },
        }, t('wh.replay'))),
      ));
    }
    table.appendChild(tbody);
    tableWrap.appendChild(table);
  }

  function renderDetail() {
    clear(detail);
    const w = items.find((x) => x.id === selectedId);
    if (!w) {
      detail.appendChild(el('div', { class: 'empty-state' }, t('wh.select')));
      return;
    }
    detail.append(
      el('div', { class: 'insp-section' },
        el('div', { class: 'kv-row' },
          el('strong', {}, `${w.object || ''}/${w.field || ''}`),
          el('button', { type: 'button', class: 'btn btn-sm btn-primary', onClick: () => void replay(w.id) }, t('wh.replay')),
        ),
        el('div', { class: 'kv-row' }, el('span', { class: 'muted' }, t('wh.col.status')), statusBadge(w.status)),
        el('div', { class: 'kv-row' }, el('span', { class: 'muted' }, t('wh.col.attempts')), el('span', { class: 'tabular' }, w.attempt ?? 1)),
        w.signature ? el('div', { class: 'insp-section' }, el('div', { class: 'insp-heading' }, t('wh.signature')), el('pre', { class: 'code-block' }, w.signature)) : null,
        w.error ? el('div', { class: 'msg-error-bar' }, `${t('wh.error')}: ${w.error}`) : null,
      ),
      el('div', { class: 'insp-section' },
        el('div', { class: 'insp-heading' }, t('wh.answer')),
        el('div', { class: 'kv-row' }, el('span', { class: 'muted' }, t('wh.col.http')), el('span', { class: 'tabular' }, w.httpStatus ?? '—')),
        el('div', { class: 'kv-row' }, el('span', { class: 'muted' }, t('wh.answerTime')), el('span', { class: 'tabular' }, w.responseTimeMs !== null && w.responseTimeMs !== undefined ? `${w.responseTimeMs} ms` : '—')),
        el('div', { class: 'muted', style: { fontSize: '12px', marginTop: '4px' } }, t('wh.answerBody')),
        el('pre', { class: 'code-block' }, w.responseBody ? w.responseBody : t('wh.answerEmpty')),
      ),
      el('div', { class: 'insp-section' },
        el('div', { class: 'insp-heading' }, t('wh.body')),
        el('pre', { class: 'code-block' }, prettyJson(w.payload)),
      ),
    );
  }

  async function load() {
    try {
      const [res, skipRes] = await Promise.all([api.listWebhooks(200), api.listSkippedWebhooks(25)]);
      items = res?.data || [];
      skipped = skipRes?.data || [];
      if (!selectedId && items.length > 0) selectedId = items[0].id;
      renderSkipped();
      renderTable();
      renderDetail();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  renderHeaderAndToolbar();

  return {
    el: root,
    mount() { renderHeaderAndToolbar(); void load(); },
    handleEvent(ev) { if (ev.type.startsWith('webhook.') || ev.type === '_reconnected') void load(); },
    refreshLabels() { renderHeaderAndToolbar(); renderSkipped(); renderTable(); renderDetail(); },
  };
}
