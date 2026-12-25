// Reusable searchable comboboxes (languages, timezones) and row action menu popover.
import { clear, el } from '../../lib/dom.js';
import { t } from '../../i18n/index.js';
import { waLanguageLabel, WA_TIMEZONES } from './labels.js';
import { WA_LANGUAGES } from './helpers.js';

let openPopoverCleanup = null;

function closeActivePopover() {
  if (openPopoverCleanup) {
    const fn = openPopoverCleanup;
    openPopoverCleanup = null;
    fn();
  }
}

export function attachPopover(anchorBtn, buildContent) {
  let pop = null;
  const cleanup = () => {
    if (pop) { pop.remove(); pop = null; }
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onKey);
  };
  const onDocClick = (ev) => {
    if (pop && !pop.contains(ev.target) && !anchorBtn.contains(ev.target)) cleanup();
  };
  const onKey = (ev) => {
    if (ev.key === 'Escape') cleanup();
  };
  if (openPopoverCleanup && openPopoverCleanup === cleanup) {
    closeActivePopover();
    return;
  }
  closeActivePopover();
  pop = buildContent(cleanup);
  const rect = anchorBtn.getBoundingClientRect();
  pop.style.position = 'fixed';
  pop.style.zIndex = '80';
  pop.style.top = `${Math.min(rect.bottom + 4, window.innerHeight - 280)}px`;
  pop.style.left = `${Math.max(8, Math.min(rect.right - 220, window.innerWidth - 248))}px`;
  document.body.appendChild(pop);
  openPopoverCleanup = cleanup;
  setTimeout(() => {
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKey);
  }, 0);
}

export function openRowMenu(anchorBtn, items) {
  attachPopover(anchorBtn, (close) => el('div', { class: 'wa-menu-pop', role: 'menu' },
    items.filter(Boolean).map((it) => el('button', {
      type: 'button',
      role: 'menuitem',
      class: `wa-menu-item${it.danger ? ' danger' : ''}`,
      onClick: (ev) => { ev.stopPropagation(); close(); it.onClick(); },
    }, it.label)),
  ));
}

export function createSearchablePicker({ items, value, placeholder, onSelect, buttonLabel }) {
  const wrap = el('button', { type: 'button', class: 'btn btn-sm wa-picker-btn' }, buttonLabel || value || placeholder);
  wrap.addEventListener('click', (ev) => {
    ev.stopPropagation();
    attachPopover(wrap, (close) => {
      const searchIn = el('input', { type: 'search', class: 'input', placeholder: placeholder || 'Search…' });
      const listEl = el('div', { class: 'wa-picker-list', role: 'listbox' });
      const draw = () => {
        clear(listEl);
        const q = searchIn.value.trim().toLowerCase();
        const matches = items.filter((it) => !q || `${it.label} ${it.sub || ''} ${it.value}`.toLowerCase().includes(q)).slice(0, 60);
        if (matches.length === 0) { listEl.appendChild(el('div', { class: 'empty-state', style: { padding: '12px' } }, '—')); return; }
        for (const it of matches) {
          listEl.appendChild(el('button', {
            type: 'button', role: 'option',
            class: `wa-menu-item${String(it.value) === String(value) ? ' active' : ''}`,
            onClick: () => { close(); onSelect(it.value); },
          },
            el('span', {}, it.label),
            it.sub ? el('span', { class: 'muted mono', style: { fontSize: '11px', marginLeft: 'auto' } }, it.sub) : null,
          ));
        }
      };
      searchIn.addEventListener('input', draw);
      draw();
      setTimeout(() => searchIn.focus(), 10);
      return el('div', { class: 'wa-picker-pop' }, searchIn, listEl);
    });
  });
  return wrap;
}

export function createLanguagePicker({ exclude = [], buttonLabel, onSelect }) {
  const items = WA_LANGUAGES.filter((c) => !exclude.includes(c)).map((code) => ({
    value: code,
    label: waLanguageLabel(code),
    sub: code,
  }));
  return createSearchablePicker({
    items,
    value: '',
    placeholder: t('wa.tpl.searchLang'),
    buttonLabel: buttonLabel || `+ ${t('wa.tpl.addLangChip')}`,
    onSelect,
  });
}

export function createTimezonePicker({ value, onSelect }) {
  const items = WA_TIMEZONES.map((z) => ({ value: z.id, label: z.name, sub: z.offset }));
  const cur = items.find((z) => z.value === String(value));
  const btn = createSearchablePicker({
    items,
    value: String(value ?? '0'),
    placeholder: t('wa.acc.searchTz'),
    buttonLabel: cur ? `${cur.label} (${cur.sub})` : String(value ?? '0'),
    onSelect: (id) => {
      const next = items.find((z) => z.value === String(id));
      btn.textContent = next ? `${next.label} (${next.sub})` : String(id);
      onSelect(id);
    },
  });
  btn.className = 'select wa-tz-btn';
  return btn;
}
