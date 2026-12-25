// Shared error box helper for views.
import { el } from '../lib/dom.js';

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
