// Thin compatibility wrapper over kit.js for views not yet migrated.
import { el } from '../lib/dom.js';
import { formatStatusLabel, statusTone } from '../lib/ads-math.js';
import { copyValue, codeBlock, toggle } from './kit.js';
import { icon } from './icons.js';

export function copyIcon(size = 13) {
  return icon.copy(size);
}

export function chevronIcon(size = 13) {
  return icon.caretRight(size);
}

export function copyableId(id, label) {
  const val = String(id || '');
  if (!val) return el('span', { class: 'muted' }, '—');
  return label ? el('span', { class: 'k-copy' }, el('span', { class: 'k-copy-text' }, label), copyValue(val).lastChild) : copyValue(val);
}

export function statusPill(value, customLabel, opts = {}) {
  const tone = statusTone(value);
  if (opts.hideWhenOk && tone === '') return null;
  const text = customLabel || formatStatusLabel(value);
  if (tone === '') return el('span', { class: 'status-quiet' }, text);
  return el('span', { class: `pill ${tone}` }, text);
}

export function toggleSwitch(checked, onToggle, ariaLabel, disabled = false) {
  return toggle({ checked, onChange: onToggle, ariaLabel, disabled });
}

export function foldableJson(title, data, defaultOpen = false) {
  return el('details', { class: 'fold-json', open: defaultOpen },
    el('summary', { class: 'fold-json-head' }, title),
    codeBlock(data),
  );
}

export function secretField(label, value) {
  return el('div', { class: 'k-kv' },
    label ? el('span', { class: 'k-kv-key' }, label) : null,
    copyValue(value, { secret: true }),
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
