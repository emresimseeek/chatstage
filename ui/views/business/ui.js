// Shared UI kit helpers and control/Graph request wrappers for Business Manager.
import { ApiError } from '../../lib/api.js';
import { clear, el } from '../../lib/dom.js';
import { icon } from '../../components/icons.js';
import {
  codeBlock,
  confirm,
  field,
  iconButton,
  openMenu,
  statusDot,
  toast,
} from '../../components/kit.js';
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
    (title || headExtra) ? el('div', { class: 'bm-section-head' },
      el('h3', { class: 'bm-section-title' }, title || ''),
      headExtra || null,
    ) : null,
    el('div', { class: 'bm-section-body' }, ...(Array.isArray(body) ? body : [body])),
  );
}

export function fieldRow(label, control, errorText) {
  return field({ label, control, error: errorText || '' });
}

export function errorSlot() {
  const box = el('div', { class: 'bm-error-box', role: 'alert', hidden: true });
  return {
    el: box,
    clear() { clear(box); box.hidden = true; },
    show(err) {
      clear(box);
      if (!err) { box.hidden = true; return; }
      box.textContent = err instanceof Error ? err.message : String(err);
      box.hidden = false;
    },
  };
}

export function editorSplit(formChildren, previewTitle, previewBody) {
  return el('div', { class: 'bm-editor-split' },
    el('div', { class: 'bm-editor-main' }, ...(Array.isArray(formChildren) ? formChildren : [formChildren])),
    el('aside', { class: 'bm-editor-preview' },
      el('div', { class: 'bm-preview-label' }, previewTitle || bt('common.preview')),
      previewBody,
    ),
  );
}

export async function confirmDelete(itemName, warningText, onConfirm) {
  const ok = await confirm({
    title: bt('common.confirmTitle'),
    message: warningText || itemName,
    confirmLabel: bt('common.confirmDeleteBtn'),
    cancelLabel: bt('common.cancel'),
    danger: true,
  });
  if (!ok) return;
  try {
    await onConfirm();
  } catch (err) {
    toastErr(err);
  }
}

export function statusCell(state, label) {
  const normalized = state === 'ok' || state === 'ACTIVE' || state === 'LIVE' || state === 'APPROVED' || state === 'approved' || state === 'verified' || state === 'live' || state === 'accepted' || state === 'AVAILABLE'
    ? 'ok'
    : state === 'bad' || state === 'FAILED' || state === 'RESTRICTED' || state === 'REVOKED' || state === 'rejected' || state === 'failed' || state === 'revoked' || state === 'expired'
      ? 'bad'
      : state === 'warn' || state === 'PENDING' || state === 'LIMITED' || state === 'in_review' || state === 'pending' || state === 'duplicate' || state === 'pending_need_more_info' || state === 'pending_submission'
        ? 'warn'
        : 'off';
  return el('span', { class: 'bm-status-cell' },
    statusDot(normalized),
    el('span', { class: normalized === 'bad' ? 'k-bad' : '' }, label || String(state || '—')),
  );
}

export function rowMoreButton(items) {
  const btn = iconButton({
    icon: icon.dots(16),
    label: bt('common.more'),
    ghost: true,
    size: 'sm',
    onClick: (ev) => {
      ev.stopPropagation();
      openMenu(ev.currentTarget, items, { align: 'right', placement: 'bottom' });
    },
  });
  return el('div', { class: 'bm-row-more', onClick: (ev) => ev.stopPropagation() }, btn);
}

export function foldedJson(label, data) {
  const det = el('details', { class: 'bm-fold' });
  const sum = el('summary', {}, label || bt('common.rawJson'));
  det.append(sum, codeBlock(data));
  return det;
}

export function toastOk(msg) {
  toast(msg || bt('common.saved'), 'ok', 2200);
}

export function toastErr(err) {
  toast(err instanceof Error ? err.message : String(err), 'error', 4000);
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

export function detailHead({ title, onBack, actions = [] }) {
  const backBtn = onBack ? iconButton({ icon: icon.arrowLeft(16), label: bt('common.back'), ghost: true, onClick: onBack }) : null;
  return el('header', { class: 'k-head k-ruled' },
    el('div', { class: 'bm-head-left' }, backBtn, el('h2', { class: 'k-head-title' }, title || '')),
    actions.length > 0 ? el('div', { class: 'k-head-actions' }, ...actions) : null,
  );
}
