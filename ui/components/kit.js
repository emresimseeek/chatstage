// Shared UI kit: calm plain-DOM primitives returning elements (zero innerHTML).
import { clear, el } from '../lib/dom.js';
import { copyToClipboard } from '../lib/graph.js';
import { maskSecret } from '../lib/ads-math.js';
import { prettyJson } from '../lib/format.js';
import { t } from '../i18n/index.js';
import { icon } from './icons.js';

let activeTip = null;
let toastTimer = null;
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function hideTip() {
  if (activeTip) { activeTip.remove(); activeTip = null; }
}

function showTip(anchor, text) {
  hideTip();
  if (!text || !anchor?.isConnected) return;
  const tip = el('div', { class: 'k-tip', role: 'tooltip' }, text);
  document.body.appendChild(tip);
  activeTip = tip;
  const r = anchor.getBoundingClientRect();
  const tr = tip.getBoundingClientRect();
  let left = r.right + 8;
  let top = r.top + (r.height - tr.height) / 2;
  if (left + tr.width > window.innerWidth - 8) left = r.left - tr.width - 8;
  if (left < 8) { left = Math.max(8, Math.min(window.innerWidth - tr.width - 8, r.left + (r.width - tr.width) / 2)); top = r.top - tr.height - 8; }
  if (top < 8) top = r.bottom + 8;
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

/** Attaches a hover/focus tooltip to any element and returns the element. */
export function withTooltip(node, text) {
  if (!node || !text) return node;
  node.addEventListener('mouseenter', () => showTip(node, text));
  node.addEventListener('mouseleave', hideTip);
  node.addEventListener('focus', () => showTip(node, text));
  node.addEventListener('blur', hideTip);
  node.addEventListener('pointerdown', hideTip);
  return node;
}

/** White rounded panel (`surface: 'list'` for warm list surface). */
export function panel({ surface = 'panel', className = '' } = {}, ...children) {
  const cls = `k-panel${surface === 'list' ? ' k-list-surface' : ''}${className ? ` ${className}` : ''}`;
  return el('section', { class: cls }, ...children);
}

/** 64px panel header with title on the left and actions on the right. */
export function head({ title, actions = [], ruled = false, tag = 'h2' } = {}) {
  return el('header', { class: `k-head${ruled ? ' k-ruled' : ''}` },
    el(tag, { class: 'k-head-title' }, title || ''),
    actions.length > 0 ? el('div', { class: 'k-head-actions' }, ...actions) : null,
  );
}

/** Two-panel split layout: list panel on the left, detail panel on the right. */
export function split(listPanel, detailPanel, { className = '' } = {}) {
  return el('div', { class: `k-split${className ? ` ${className}` : ''}` }, listPanel, detailPanel);
}

/** Clickable list row with optional leading mark, title, subtitle, and right meta/time. */
export function listRow({ lead = null, title = '', subtitle = '', meta = '', active = false, unread = false, onClick } = {}) {
  const cls = `k-row${lead ? ' k-has-lead' : ' k-no-lead'}${active ? ' k-on' : ''}${unread ? ' k-unread' : ''}`;
  return el('button', { type: 'button', class: cls, onClick, 'aria-current': active ? 'true' : undefined },
    lead || null,
    el('div', { class: 'k-row-main' },
      el('div', { class: 'k-row-title' }, title),
      subtitle ? el('div', { class: 'k-row-sub' }, subtitle) : null,
    ),
    meta !== '' && meta !== null && meta !== undefined ? el('div', { class: 'k-row-meta' }, meta) : null,
  );
}

/** Data table with sticky header, whole-row click, and right-aligned last column. */
export function table({ columns = [], rows = [], selectedId = null, rowId = (r) => r?.id, onRowClick, empty = null } = {}) {
  if (!rows.length && empty) return empty;
  const thead = el('thead', {}, el('tr', {}, ...columns.map((c, i) =>
    el('th', { class: c.align === 'right' || i === columns.length - 1 ? 'k-right' : '' }, c.label || ''),
  )));
  const tbody = el('tbody', {}, ...rows.map((row) => {
    const id = rowId(row);
    const active = selectedId !== null && selectedId !== undefined && id === selectedId;
    return el('tr', {
      class: `${onRowClick ? 'k-tr-click' : ''}${active ? ' k-tr-on' : ''}`.trim(),
      tabindex: onRowClick ? 0 : undefined,
      onClick: onRowClick ? () => onRowClick(row) : undefined,
      onKeydown: onRowClick ? (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onRowClick(row); } } : undefined,
    }, ...columns.map((c, i) => {
      const val = typeof c.render === 'function' ? c.render(row) : (row?.[c.key] ?? '—');
      return el('td', { class: c.align === 'right' || i === columns.length - 1 ? 'k-right' : '' }, val);
    }));
  }));
  return el('div', { class: 'k-table-wrap' }, el('table', { class: 'k-table' }, thead, tbody));
}

/** Horizontal underline tab bar returning `{ el, setActive }`. */
export function tabs({ items = [], active = '', onChange } = {}) {
  const btns = new Map();
  const root = el('div', { class: 'k-tabs', role: 'tablist' });
  const setActive = (id) => {
    for (const [key, b] of btns) {
      const on = key === id;
      b.classList.toggle('k-on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    }
  };
  for (const item of items) {
    const b = el('button', {
      type: 'button',
      role: 'tab',
      class: `k-tab${item.id === active ? ' k-on' : ''}`,
      'aria-selected': item.id === active ? 'true' : 'false',
      onClick: () => { setActive(item.id); onChange?.(item.id); },
    }, item.label);
    btns.set(item.id, b);
    root.appendChild(b);
  }
  return { el: root, setActive };
}

/** Labeled form field wrapper with optional inline error text. */
export function field({ label = '', htmlFor, error = '', control } = {}) {
  const errNode = error ? el('div', { class: 'k-field-err', role: 'alert' }, error) : null;
  return el('div', { class: 'k-field' },
    label ? el('label', { class: 'k-label', for: htmlFor }, label) : null,
    control || null,
    errNode,
  );
}

/** Styled text/password/number input element. */
export function input({ type = 'text', value = '', placeholder = '', id, name, mono = false, disabled = false, autocomplete, required = false, onInput, onChange } = {}) {
  return el('input', {
    class: `k-input${mono ? ' k-mono' : ''}`,
    type, value, placeholder, id, name, disabled, autocomplete, required, onInput, onChange,
  });
}

/** Styled select dropdown element. */
export function select({ options = [], value = '', id, name, disabled = false, ariaLabel, onChange } = {}) {
  const node = el('select', { class: 'k-select', id, name, disabled, 'aria-label': ariaLabel, onChange });
  for (const opt of options) {
    const item = typeof opt === 'object' ? opt : { value: String(opt), label: String(opt) };
    node.appendChild(el('option', { value: item.value, selected: String(item.value) === String(value) }, item.label));
  }
  return node;
}

/** Pill toggle switch (`role="switch"`). */
export function toggle({ checked = false, onChange, ariaLabel = 'Toggle', disabled = false } = {}) {
  let state = Boolean(checked);
  const btn = el('button', {
    type: 'button',
    role: 'switch',
    'aria-checked': state ? 'true' : 'false',
    'aria-label': ariaLabel,
    class: `k-toggle${state ? ' k-on' : ''}`,
    disabled,
    onClick: (ev) => {
      ev.stopPropagation();
      state = !state;
      btn.classList.toggle('k-on', state);
      btn.setAttribute('aria-checked', state ? 'true' : 'false');
      onChange?.(state);
    },
  });
  return btn;
}

/** Segmented control switching between mutually exclusive options. */
export function segmented({ items = [], active = '', onChange, ariaLabel } = {}) {
  const btns = new Map();
  const root = el('div', { class: 'k-seg', role: 'radiogroup', 'aria-label': ariaLabel });
  const setActive = (id) => {
    for (const [k, b] of btns) {
      const on = k === id;
      b.classList.toggle('k-on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    }
  };
  for (const item of items) {
    const b = el('button', {
      type: 'button',
      role: 'radio',
      class: `k-seg-btn${item.id === active ? ' k-on' : ''}`,
      'aria-checked': item.id === active ? 'true' : 'false',
      onClick: () => { setActive(item.id); onChange?.(item.id); },
    }, item.label);
    btns.set(item.id, b);
    root.appendChild(b);
  }
  return root;
}

/** Button in `main`, `quiet`, `danger`, or `ghost` variant. */
export function button({ label = '', variant = 'quiet', size = 'md', icon: ic = null, type = 'button', disabled = false, onClick, ariaLabel } = {}) {
  const vCls = variant === 'main' ? ' k-main' : variant === 'danger' ? ' k-danger' : variant === 'ghost' ? ' k-ghost' : '';
  const sCls = size === 'sm' ? ' k-sm' : '';
  return el('button', { type, class: `k-btn${vCls}${sCls}`, disabled, 'aria-label': ariaLabel || label, onClick }, ic || null, label || null);
}

/** Square icon button with tooltip and accessible name. */
export function iconButton({ icon: ic = null, label = '', ghost = false, size = 'md', disabled = false, onClick } = {}) {
  const btn = el('button', {
    type: 'button',
    class: `k-ibtn${ghost ? ' k-ghost' : ''}${size === 'sm' ? ' k-sm' : ''}`,
    'aria-label': label,
    disabled,
    onClick,
  }, ic);
  return withTooltip(btn, label);
}

/** Floating popover menu anchored to a trigger element; closes on outside click or Escape. */
export function openMenu(anchor, items = [], { align = 'right', placement = 'bottom' } = {}) {
  document.querySelector('.k-menu')?.remove();
  const prevFocus = document.activeElement;
  const menuEl = el('div', { class: 'k-menu', role: 'menu' });
  const close = () => {
    menuEl.remove();
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    if (prevFocus instanceof HTMLElement && prevFocus.isConnected) prevFocus.focus();
  };
  const onOutside = (ev) => {
    if (!menuEl.contains(ev.target) && !anchor?.contains(ev.target)) close();
  };
  const onKey = (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); close(); }
  };

  for (const item of items) {
    if (!item) continue;
    if (item.type === 'sep') { menuEl.appendChild(el('div', { class: 'k-menu-sep', role: 'separator' })); continue; }
    if (item.type === 'status') {
      menuEl.appendChild(el('div', { class: 'k-menu-status' }, statusDot(item.state || 'ok'), el('span', {}, item.label)));
      continue;
    }
    menuEl.appendChild(el('button', {
      type: 'button',
      role: 'menuitem',
      class: `k-menu-item${item.danger ? ' k-danger' : ''}`,
      disabled: Boolean(item.disabled),
      onClick: () => { close(); item.onSelect?.(); },
    }, item.icon || null, el('span', {}, item.label), item.meta ? el('span', { class: 'k-menu-item-meta' }, item.meta) : null));
  }

  document.body.appendChild(menuEl);
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    const mr = menuEl.getBoundingClientRect();
    let left = align === 'left' ? r.left : r.right - mr.width;
    let top = placement === 'top' ? r.top - mr.height - 6 : r.bottom + 6;
    if (top < 8) top = r.bottom + 6;
    if (top + mr.height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - mr.height - 8);
    if (left + mr.width > window.innerWidth - 8) left = window.innerWidth - mr.width - 8;
    if (left < 8) left = 8;
    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.top = `${Math.round(top)}px`;
  }
  const first = menuEl.querySelector('button:not([disabled])');
  if (first instanceof HTMLElement) first.focus();
  setTimeout(() => {
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
  }, 0);
  return { close };
}

function trapFocus(container, onClose) {
  const prev = document.activeElement;
  const onKey = (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); onClose(); return; }
    if (ev.key !== 'Tab') return;
    const nodes = [...container.querySelectorAll(FOCUSABLE)].filter((n) => n.offsetParent !== null);
    if (!nodes.length) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
    else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', onKey, true);
  const target = container.querySelector(FOCUSABLE);
  if (target instanceof HTMLElement) target.focus();
  return () => {
    document.removeEventListener('keydown', onKey, true);
    if (prev instanceof HTMLElement && prev.isConnected) prev.focus();
  };
}

function openOverlay(panelNode, { scrimClass = 'k-scrim', onClose } = {}) {
  const root = document.getElementById('modal-root') || document.body;
  clear(root);
  let release = () => {};
  const close = () => {
    release();
    backdrop.remove();
    onClose?.();
  };
  const backdrop = el('div', { class: scrimClass, onClick: (ev) => { if (ev.target === backdrop) close(); } }, panelNode);
  root.appendChild(backdrop);
  release = trapFocus(panelNode, close);
  return { close };
}

/** Modal dialog with focus trap, Escape close, and focus restoration. */
export function dialog({ title = '', body = null, footer = null, wide = false, onClose } = {}) {
  let api = { close: () => {} };
  const node = el('section', { class: `k-dialog${wide ? ' k-wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    title ? el('div', { class: 'k-dialog-head' },
      el('h2', { class: 'k-dialog-title' }, title),
      iconButton({ icon: icon.close(16), label: t('chat.close'), ghost: true, onClick: () => api.close() }),
    ) : null,
    body ? el('div', { class: 'k-dialog-body' }, body) : null,
    footer ? el('div', { class: 'k-dialog-foot' }, footer) : null,
  );
  api = openOverlay(node, { scrimClass: 'k-scrim', onClose });
  return api;
}

/** Slide-over sheet (right side on desktop, bottom drawer on phones). */
export function sheet({ title = '', body = null, footer = null, onClose } = {}) {
  let api = { close: () => {} };
  const node = el('section', { class: 'k-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    el('div', { class: 'k-dialog-head' },
      el('h2', { class: 'k-dialog-title' }, title),
      iconButton({ icon: icon.close(16), label: t('chat.close'), ghost: true, onClick: () => api.close() }),
    ),
    body ? el('div', { class: 'k-dialog-body' }, body) : null,
    footer ? el('div', { class: 'k-dialog-foot' }, footer) : null,
  );
  api = openOverlay(node, { scrimClass: 'k-scrim k-sheet-scrim', onClose });
  return api;
}

/** Promise-based confirmation dialog with Cancel and confirm action button. */
export function confirm({ title = '', message = '', confirmLabel = t('chat.create'), cancelLabel = t('chat.cancel'), danger = false } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => { if (!settled) { settled = true; dlg.close(); resolve(ok); } };
    const dlg = dialog({
      title,
      body: message ? el('p', { class: 'k-muted', style: { margin: '0' } }, message) : null,
      footer: [
        button({ label: cancelLabel, variant: 'quiet', onClick: () => finish(false) }),
        button({ label: confirmLabel, variant: danger ? 'danger' : 'main', onClick: () => finish(true) }),
      ],
      onClose: () => { if (!settled) { settled = true; resolve(false); } },
    });
  });
}

/** Transient toast message in the bottom corner. */
export function toast(message, kind = 'info', durationMs = 2800) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
  clear(root);
  const node = el('div', {
    class: `toast${kind === 'error' ? ' error' : kind === 'ok' ? ' ok' : ''}`,
    role: kind === 'error' ? 'alert' : 'status',
  }, message);
  root.appendChild(node);
  toastTimer = setTimeout(() => { node.remove(); toastTimer = null; }, durationMs);
}

/** Centered empty state with one short sentence and optional primary action. */
export function emptyState({ message = '', action = null } = {}) {
  return el('div', { class: 'k-empty' }, el('p', { style: { margin: '0', maxWidth: '340px' } }, message), action || null);
}

/** Small semantic status dot: `ok`, `bad`, `warn`, or `off`. */
export function statusDot(state = 'ok', title = '') {
  const cls = state === 'bad' || state === 'lost' ? ' k-bad' : state === 'warn' || state === 'connecting' ? ' k-warn' : state === 'off' || state === 'no' ? ' k-no' : '';
  return el('span', { class: `k-dot${cls}`, title: title || undefined, 'aria-hidden': title ? undefined : 'true' });
}

/** Monospace copyable value; pass `secret: true` to mask with an eye reveal button. */
export function copyValue(value, { secret = false, copyLabel = t('chat.copy') } = {}) {
  const str = String(value ?? '');
  let shown = !secret;
  const textEl = el('span', { class: 'k-copy-text' }, shown ? str : maskSecret(str));
  const wrap = el('span', { class: 'k-copy' }, textEl);
  if (secret) {
    const eyeBtn = el('button', {
      type: 'button',
      class: 'k-copy-btn',
      'aria-label': t('biz.reveal'),
      onClick: (ev) => {
        ev.stopPropagation();
        shown = !shown;
        textEl.textContent = shown ? str : maskSecret(str);
        clear(eyeBtn);
        eyeBtn.appendChild(shown ? icon.eyeOff(16) : icon.eye(16));
        eyeBtn.setAttribute('aria-label', shown ? t('biz.hide') : t('biz.reveal'));
      },
    }, icon.eye(16));
    wrap.appendChild(withTooltip(eyeBtn, t('biz.reveal')));
  }
  const copyBtn = el('button', {
    type: 'button',
    class: 'k-copy-btn',
    'aria-label': copyLabel,
    onClick: async (ev) => {
      ev.stopPropagation();
      if (await copyToClipboard(str)) toast(t('chat.copied'), 'ok', 1600);
    },
  }, icon.copy(16));
  wrap.appendChild(withTooltip(copyBtn, copyLabel));
  return wrap;
}

/** Bordered key-value group; pass `entries` as `[{ key, value, mono?, secret?, copy? }]`. */
export function keyValue(entries = []) {
  return el('div', { class: 'k-kv-group' }, ...entries.map((item) => {
    let valNode = item.value;
    if (!(valNode instanceof Node)) {
      if (item.copy || item.secret) valNode = copyValue(item.value, { secret: Boolean(item.secret) });
      else valNode = el('span', { class: `k-kv-val${item.mono ? ' k-mono' : ''}` }, item.value ?? '—');
    }
    return el('div', { class: 'k-kv' }, el('span', { class: 'k-kv-key' }, item.key), valNode instanceof Node ? el('div', { class: 'k-kv-val', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, valNode) : valNode);
  }));
}

/** Pretty JSON code block with copy button and optional extra footer actions. */
export function codeBlock(data, { actions = [] } = {}) {
  const text = typeof data === 'string' ? data : prettyJson(data);
  const copyBtn = button({
    label: t('chat.copy'),
    icon: icon.copy(15),
    onClick: async () => { if (await copyToClipboard(text)) toast(t('chat.copied'), 'ok', 1600); },
  });
  return el('div', { class: 'k-code' },
    el('pre', {}, text),
    el('div', { class: 'k-code-foot' }, ...actions, copyBtn),
  );
}

/** Search input with leading magnifying glass icon and clear button. */
export function searchBox({ placeholder = '', value = '', onInput, ariaLabel } = {}) {
  const inp = el('input', { type: 'search', class: 'k-input', placeholder, value, 'aria-label': ariaLabel || placeholder });
  const clr = el('button', { type: 'button', class: 'k-search-clear', hidden: !value, 'aria-label': t('chat.close') }, icon.close(13));
  const fire = () => { clr.hidden = !inp.value; onInput?.(inp.value); };
  inp.addEventListener('input', fire);
  clr.addEventListener('click', () => { inp.value = ''; fire(); inp.focus(); });
  return { el: el('div', { class: 'k-search' }, el('span', { class: 'k-search-icon' }, icon.search(16)), inp, clr), input: inp };
}

/** Scrollable list container that calls `onLoadMore()` automatically when reaching the bottom. */
export function infiniteList({ onLoadMore, loadingLabel = '' } = {}) {
  const content = el('div', { class: 'k-list' });
  const sentinel = el('div', { class: 'k-sentinel', hidden: true }, loadingLabel);
  const wrap = el('div', { class: 'k-infinite' }, content, sentinel);
  let busy = false;
  let hasMore = false;
  const trigger = async () => {
    if (busy || !hasMore || typeof onLoadMore !== 'function') return;
    busy = true;
    sentinel.hidden = false;
    try { await onLoadMore(); } finally { busy = false; sentinel.hidden = !hasMore; }
  };
  const io = typeof IntersectionObserver !== 'undefined'
    ? new IntersectionObserver((ents) => { if (ents.some((e) => e.isIntersecting)) void trigger(); }, { root: wrap, rootMargin: '120px' })
    : null;
  if (io) io.observe(sentinel);
  return {
    el: wrap,
    content,
    setHasMore(next) { hasMore = Boolean(next); sentinel.hidden = !hasMore; },
    disconnect() { io?.disconnect(); },
  };
}

/** Loading skeleton bar or vertical stack of placeholder bars. */
export function skeleton(lines = 3) {
  if (lines <= 1) return el('span', { class: 'k-skel', 'aria-hidden': 'true' });
  return el('div', { class: 'k-skel-stack', 'aria-hidden': 'true' },
    ...Array.from({ length: lines }, (_, i) => el('span', { class: 'k-skel', style: { width: i === lines - 1 ? '62%' : '100%' } })),
  );
}

export function closeKitModal() {
  const root = document.getElementById('modal-root');
  if (root) clear(root);
}
