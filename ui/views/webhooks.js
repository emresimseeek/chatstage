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
  const split = el('div', { class: 'split-view' });
  const tableWrap = el('div', { class: 'table-scroll' });
  const detail = el('div', { class: 'detail-pane' });
  split.append(tableWrap, detail);
  root.append(header, toolbar, split);

  let items = [];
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
        el('div', { class: 'kv-row' }, el('span', { class: 'muted' }, t('wh.col.http')), el('span', { class: 'tabular' }, w.httpStatus ?? '—')),
        el('div', { class: 'kv-row' }, el('span', { class: 'muted' }, t('wh.col.attempts')), el('span', { class: 'tabular' }, w.attempt ?? 1)),
        w.signature ? el('div', { class: 'insp-section' }, el('div', { class: 'insp-heading' }, t('wh.signature')), el('pre', { class: 'code-block' }, w.signature)) : null,
        w.error ? el('div', { class: 'msg-error-bar' }, `${t('wh.error')}: ${w.error}`) : null,
      ),
      el('div', { class: 'insp-section' },
        el('div', { class: 'insp-heading' }, t('wh.body')),
        el('pre', { class: 'code-block' }, prettyJson(w.payload)),
      ),
    );
  }

  async function load() {
    try {
      const res = await api.listWebhooks(200);
      items = res?.data || [];
      if (!selectedId && items.length > 0) selectedId = items[0].id;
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
    refreshLabels() { renderHeaderAndToolbar(); renderTable(); renderDetail(); },
  };
}
