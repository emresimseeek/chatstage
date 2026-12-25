// Reusable calm UI primitives shared by Ads and Business views.
// Never parses received strings as HTML.
import { el, svgIcon } from '../lib/dom.js';
import { formatStatusLabel, maskSecret, statusTone } from '../lib/ads-math.js';
import { prettyJson } from '../lib/format.js';
import { copyToClipboard } from '../lib/graph.js';
import { t } from '../i18n/index.js';
import { showToast } from './modals.js';

export function copyIcon(size = 13) {
  return svgIcon([
    { tag: 'rect', x: 9, y: 9, width: 11, height: 11, rx: 2 },
    { d: 'M5 15V6a2 2 0 0 1 2-2h9' },
  ], size, 1.7);
}

export function chevronIcon(size = 13) {
  return svgIcon([{ d: 'M9 6l6 6-6 6' }], size, 2.0);
}

export function copyableId(id, label) {
  const val = String(id || '');
  if (!val) return el('span', { class: 'muted' }, '—');
  return el('button', {
    type: 'button',
    class: 'copy-id mono',
    title: t('chat.copy'),
    onClick: async (ev) => {
      ev.stopPropagation();
      const ok = await copyToClipboard(val);
      if (ok) showToast(`${t('chat.copied')}: ${val}`, 'ok', 1800);
    },
  }, el('span', {}, label || val), copyIcon(12));
}

export function statusPill(value, customLabel, opts = {}) {
  const tone = statusTone(value);
  if (opts.hideWhenOk && tone === '') return null;
  const text = customLabel || formatStatusLabel(value);
  if (tone === '') return el('span', { class: 'status-quiet' }, text);
  return el('span', { class: `pill ${tone}` }, text);
}

export function toggleSwitch(checked, onToggle, ariaLabel, disabled = false) {
  return el('button', {
    type: 'button',
    role: 'switch',
    'aria-checked': checked ? 'true' : 'false',
    'aria-label': ariaLabel || 'Toggle',
    class: `sw${checked ? ' on' : ''}`,
    disabled,
    onClick: (ev) => {
      ev.stopPropagation();
      onToggle(!checked);
    },
  }, el('span', { class: 'sw-knob' }));
}

export function foldableJson(title, data, defaultOpen = false) {
  return el('details', { class: 'fold-json', open: defaultOpen },
    el('summary', { class: 'fold-json-head' }, title),
    el('pre', { class: 'code-block' }, prettyJson(data)),
  );
}

export function secretField(label, value) {
  let revealed = false;
  const textEl = el('span', { class: 'mono ctrl-secret-val' }, maskSecret(value));
  const toggleBtn = el('button', {
    type: 'button',
    class: 'btn btn-sm',
    onClick: () => {
      revealed = !revealed;
      textEl.textContent = revealed ? String(value || '') : maskSecret(value);
      toggleBtn.textContent = revealed ? t('biz.hide') : t('biz.reveal');
    },
  }, t('biz.reveal'));
  const copyBtn = el('button', {
    type: 'button',
    class: 'btn btn-sm',
    onClick: async () => {
      const ok = await copyToClipboard(value);
      if (ok) showToast(t('chat.copied'), 'ok', 1800);
    },
  }, t('chat.copy'));

  return el('div', { class: 'ctrl-secret-row' },
    label ? el('span', { class: 'ctrl-secret-label muted' }, label) : null,
    textEl,
    el('div', { class: 'ctrl-secret-actions' }, toggleBtn, copyBtn),
  );
}

export function graphErrorBox(err) {
  if (!err) return null;
  const codeLine = err.code !== undefined
    ? `(#${err.code}${err.subcode !== undefined ? ` / ${err.subcode}` : ''}) `
    : '';
  const detail = err.userMessage && err.userMessage !== err.message ? err.userMessage : '';
  return el('div', { class: 'api-error-box', role: 'alert' },
    err.userTitle ? el('strong', { class: 'api-error-title' }, err.userTitle) : null,
    el('div', { class: 'api-error-msg' }, `${codeLine}${err.message || String(err)}`),
    detail ? el('div', { class: 'api-error-detail' }, detail) : null,
  );
}
