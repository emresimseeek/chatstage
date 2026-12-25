// Shared flat-section UI helpers and control/Graph request wrappers for Business Manager.
import { ApiError } from '../../lib/api.js';
import { clear, el } from '../../lib/dom.js';
import { graphErrorBox, statusPill } from '../../components/controls.js';
import { closeModal, showToast } from '../../components/modals.js';
import { bt } from './text.js';

export async function ctrlReq(method, path, body) {
  const opts = { method, credentials: 'same-origin', headers: { Accept: 'application/json' } };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  const text = await res.text();
  let json = null;
  if (text) {
    try { json = JSON.parse(text); } catch { json = null; }
  }
  if (!res.ok) {
    if (res.status === 401 && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('chatstage:unauthorized'));
    }
    const e = json?.error || {};
    throw new ApiError(res.status, e.code || `http_${res.status}`, e.message || `Request failed (${res.status})`);
  }
  return json;
}

export function section(title, body, headExtra) {
  return el('section', { class: 'bm-section' },
    el('div', { class: 'bm-section-head' }, el('h3', { class: 'bm-section-title' }, title), headExtra || null),
    el('div', { class: 'bm-section-body' }, body),
  );
}

export function kv(label, valueNode) {
  return el('div', { class: 'bm-kv' }, el('span', { class: 'bm-kv-label' }, label), el('div', { class: 'bm-kv-val' }, valueNode));
}

export function fieldRow(label, control, hint) {
  return el('label', { class: 'bm-field' },
    el('span', { class: 'bm-field-label' }, label),
    control,
    hint ? el('span', { class: 'inline-hint' }, hint) : null,
  );
}

export function pageHead(title, subtitleNode, actions = []) {
  return el('div', { class: 'bm-page-head' },
    el('div', { class: 'bm-page-head-text' },
      el('h2', { class: 'bm-page-title' }, title),
      subtitleNode ? el('div', { class: 'bm-page-sub' }, subtitleNode) : null,
    ),
    actions.length > 0 ? el('div', { class: 'bm-page-actions' }, actions) : null,
  );
}

export function subTabs(items, activeKey, onSelect) {
  return el('div', { class: 'bm-tabs', role: 'tablist' },
    items.map((it) => el('button', {
      type: 'button',
      role: 'tab',
      'aria-selected': it.key === activeKey ? 'true' : 'false',
      class: `bm-tab${it.key === activeKey ? ' active' : ''}`,
      onClick: () => onSelect(it.key),
    }, it.label)),
  );
}

export function errorSlot() {
  const box = el('div', { class: 'bm-error-slot', hidden: true });
  return {
    el: box,
    clear() { clear(box); box.hidden = true; },
    show(err) {
      clear(box);
      if (!err) { box.hidden = true; return; }
      box.appendChild(graphErrorBox(err));
      box.hidden = false;
    },
  };
}

export function editorSplit(formChildren, previewTitle, previewBody) {
  return el('div', { class: 'bm-editor-split' },
    el('div', { class: 'bm-editor-main' }, formChildren),
    el('aside', { class: 'bm-editor-preview' },
      el('div', { class: 'bm-preview-label' }, previewTitle || bt('common.preview')),
      previewBody,
    ),
  );
}

export function confirmDelete(itemName, warningText, onConfirm) {
  const root = document.getElementById('modal-root');
  if (!root) return;
  clear(root);
  const busyErr = errorSlot();
  const confirmBtn = el('button', {
    type: 'button',
    class: 'btn btn-danger',
    onClick: async () => {
      confirmBtn.disabled = true;
      busyErr.clear();
      try {
        await onConfirm();
        closeModal();
      } catch (err) {
        confirmBtn.disabled = false;
        busyErr.show(err);
      }
    },
  }, bt('common.confirmDeleteBtn'));
  const panel = el('div', { class: 'modal-panel', role: 'alertdialog', 'aria-modal': 'true' },
    el('div', { class: 'modal-header' },
      el('h3', { class: 'modal-title' }, bt('common.confirmTitle')),
      el('button', { type: 'button', class: 'btn btn-sm', onClick: closeModal }, bt('common.cancel')),
    ),
    el('div', { class: 'modal-body' },
      el('p', { class: 'bm-confirm-text' }, warningText || itemName),
      busyErr.el,
    ),
    el('div', { class: 'modal-footer' },
      el('button', { type: 'button', class: 'btn', onClick: closeModal }, bt('common.cancel')),
      confirmBtn,
    ),
  );
  const backdrop = el('div', { class: 'modal-backdrop', onClick: (ev) => { if (ev.target === backdrop) closeModal(); } }, panel);
  root.appendChild(backdrop);
  confirmBtn.focus();
}

export function makeDataTable(columns, rows, onRowClick) {
  if (rows.length === 0) return el('div', { class: 'empty-state' }, bt('common.empty'));
  return el('div', { class: 'bm-table-wrap' },
    el('table', { class: 'biz-table' },
      el('thead', {}, el('tr', {}, columns.map((c) => el('th', { class: c.num ? 'num' : '' }, c.label)))),
      el('tbody', {}, rows.map((row) => el('tr', {
        class: onRowClick ? 'bm-row-click' : '',
        tabIndex: onRowClick ? 0 : undefined,
        onClick: onRowClick ? () => onRowClick(row) : undefined,
        onKeydown: onRowClick ? (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onRowClick(row); } } : undefined,
      }, columns.map((c) => el('td', { class: c.num ? 'num' : '' }, c.render(row)))))),
    ),
  );
}

export function quietStatus(value, label) {
  return statusPill(value, label, { hideWhenOk: false });
}

export function toastOk(msg) {
  showToast(msg || bt('common.saved'), 'ok', 2200);
}

export function toastErr(err) {
  showToast(err instanceof Error ? err.message : String(err), 'error', 4000);
}

export function findPageToken(world, pageId) {
  const tokens = Array.isArray(world?.tokens) ? world.tokens : [];
  const exact = tokens.find((tk) => tk.type === 'page' && tk.pageId === pageId && tk.isValid !== false);
  if (exact) return exact.token;
  const pageObj = (world?.objects || []).find((o) => o.type === 'Page' && o.id === pageId);
  if (typeof pageObj?.fields?.access_token === 'string') return pageObj.fields.access_token;
  return '';
}

export function findAppToken(app) {
  return app?.id && app?.secret ? `${app.id}|${app.secret}` : '';
}

export function parseLines(text) {
  return String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

export function parsePairLines(text, leftKey, rightKey) {
  return parseLines(text).map((line) => {
    const idx = line.indexOf('|');
    if (idx === -1) return { [leftKey]: line.trim(), [rightKey]: line.trim() };
    return { [leftKey]: line.slice(0, idx).trim(), [rightKey]: line.slice(idx + 1).trim() };
  });
}
