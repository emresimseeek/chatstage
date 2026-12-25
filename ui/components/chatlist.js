// Unified customers list panel: all channels, inline head search, channel/account & sort menus, infinite scroll.
import { clear, el } from '../lib/dom.js';
import { formatListTime, messagePreview } from '../lib/format.js';
import { stripWaFormatting } from '../lib/wa-format.js';
import { getLang, t } from '../i18n/index.js';
import { renderCustomerAvatar } from './avatars.js';
import { icon } from './icons.js';
import { button, emptyState, iconButton, infiniteList, openMenu, panel } from './kit.js';

const CHANNELS = ['whatsapp', 'messenger', 'instagram'];

function rowPreview(row) {
  if (!row.last) return row.contact?.handle || '';
  const msg = {
    type: row.last.type || 'text',
    text: row.last.text || '',
    unsent: false,
  };
  const raw = messagePreview(msg, t);
  return row.channel === 'whatsapp' ? stripWaFormatting(raw) : raw;
}

export function createChatList({
  onChannelFilter,
  onBusinessFilter,
  onSortChange,
  onSearchChange,
  onSelectChat,
  onNewCustomer,
  onLoadMore,
}) {
  const root = panel({ surface: 'list', className: 'cl-panel' });
  const headEl = el('header', { class: 'k-head cl-head' });
  const filtersEl = el('div', { class: 'cl-filters' });
  const list = infiniteList({ onLoadMore: () => onLoadMore?.(), loadingLabel: t('chat.loadOlder') });
  list.el.classList.add('cl-scroll');
  list.content.classList.add('cl-list');
  root.append(headEl, filtersEl, list.el);

  let searchOpen = false;
  let searchQuery = '';
  let lastState = null;

  const searchInput = el('input', {
    type: 'search',
    class: 'k-input cl-search-input',
    placeholder: t('chat.search'),
    'aria-label': t('chat.search'),
  });

  let searchTimer = null;
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => onSearchChange?.(searchQuery.trim()), 180);
  });
  searchInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      closeSearch();
    }
  });

  function openSearch() {
    searchOpen = true;
    if (lastState) renderHead(lastState);
    requestAnimationFrame(() => searchInput.focus());
  }

  function closeSearch() {
    searchOpen = false;
    if (searchQuery !== '') {
      searchQuery = '';
      searchInput.value = '';
      onSearchChange?.('');
    }
    if (lastState) renderHead(lastState);
  }

  function renderHead(state) {
    clear(headEl);
    if (searchOpen) {
      searchInput.placeholder = t('chat.search');
      searchInput.setAttribute('aria-label', t('chat.search'));
      headEl.append(
        el('div', { class: 'cl-search-wrap' },
          el('span', { class: 'cl-search-icon' }, icon.search(15)),
          searchInput,
        ),
        iconButton({ icon: icon.close(15), label: t('chat.close'), onClick: closeSearch }),
      );
      return;
    }
    headEl.append(
      el('h1', { class: 'k-head-title' }, t('nav.customers')),
      el('div', { class: 'k-head-actions' },
        iconButton({ icon: icon.search(16), label: t('chat.search'), onClick: openSearch }),
        iconButton({ icon: icon.plus(16), label: t('chat.new'), onClick: onNewCustomer }),
      ),
    );
    void state;
  }

  function renderFilters(state) {
    clear(filtersEl);
    const chFilter = state.channelFilter || '';
    const chBusinesses = chFilter ? (state.businessesByChannel?.[chFilter] || []) : [];
    const activeBiz = chFilter && state.businessFilter ? chBusinesses.find((b) => b.id === state.businessFilter) : null;
    const chLabel = chFilter
      ? (activeBiz && chBusinesses.length > 1 ? `${t(`ch.${chFilter}`)} · ${activeBiz.name}` : t(`ch.${chFilter}`))
      : t('cl.allChannels');

    const chBtn = el('button', {
      type: 'button',
      class: 'cl-filter-btn cl-filter-main',
      'aria-haspopup': 'menu',
      onClick: () => {
        const items = [
          { label: t('cl.allChannels'), icon: !chFilter ? icon.check(14) : null, onSelect: () => { onChannelFilter(''); onBusinessFilter(''); } },
          { type: 'sep' },
          ...CHANNELS.map((ch) => ({
            label: t(`ch.${ch}`),
            icon: chFilter === ch && !state.businessFilter ? icon.check(14) : null,
            onSelect: () => { onChannelFilter(ch); onBusinessFilter(''); },
          })),
        ];
        if (chFilter && chBusinesses.length > 1) {
          items.push({ type: 'sep' });
          items.push({
            label: t('cl.allAccounts'),
            icon: !state.businessFilter ? icon.check(14) : null,
            onSelect: () => onBusinessFilter(''),
          });
          for (const b of chBusinesses) {
            items.push({
              label: b.name || b.id,
              meta: b.handle && b.handle !== b.name ? b.handle : '',
              icon: state.businessFilter === b.id ? icon.check(14) : null,
              onSelect: () => onBusinessFilter(b.id),
            });
          }
        }
        openMenu(chBtn, items, { align: 'left' });
      },
    }, el('span', { class: 'k-ellipsis' }, chLabel), icon.caretDown(11));

    const sortMode = state.sortMode || 'last';
    const sortLabel = sortMode === 'name' ? t('cl.sort.name') : sortMode === 'unread' ? t('cl.sort.unread') : t('cl.sort.last');
    const sortBtn = el('button', {
      type: 'button',
      class: 'cl-filter-btn cl-filter-sort',
      'aria-haspopup': 'menu',
      onClick: () => {
        openMenu(sortBtn, [
          { label: t('cl.sort.last'), icon: sortMode === 'last' ? icon.check(14) : null, onSelect: () => onSortChange('last') },
          { label: t('cl.sort.name'), icon: sortMode === 'name' ? icon.check(14) : null, onSelect: () => onSortChange('name') },
          { label: t('cl.sort.unread'), icon: sortMode === 'unread' ? icon.check(14) : null, onSelect: () => onSortChange('unread') },
        ], { align: 'right' });
      },
    }, el('span', {}, sortLabel), icon.caretDown(11));

    filtersEl.append(chBtn, sortBtn);
  }

  function renderRows(state) {
    clear(list.content);
    const lang = getLang();
    const now = state.nowMs || Date.now();
    const rows = state.rows || [];
    list.setHasMore(Boolean(state.hasMore));

    if (rows.length === 0) {
      if (state.loading) {
        list.content.appendChild(el('div', { class: 'k-empty' }, t('chat.loadOlder')));
        return;
      }
      list.content.appendChild(emptyState({
        message: searchQuery ? t('cl.noMatch') : t('chat.empty'),
        action: searchQuery
          ? button({ label: t('chat.close'), onClick: closeSearch })
          : button({ label: t('chat.new'), variant: 'main', onClick: onNewCustomer }),
      }));
      return;
    }

    for (const row of rows) {
      const isSelected = row.channel === state.activeChannel
        && row.business?.id === state.activeBusinessId
        && row.contact?.id === state.activeContactId;
      const isUnread = Number(row.unread) > 0;
      const name = row.contact?.name || row.contact?.handle || row.contact?.id || '';
      const preview = rowPreview(row);
      const timeText = row.last?.at ? formatListTime(row.last.at, now, lang) : '';
      const chName = t(`ch.${row.channel}`);
      const rowEl = el('button', {
        type: 'button',
        role: 'listitem',
        class: `cl-row${isSelected ? ' k-on' : ''}${isUnread ? ' k-unread' : ''}`,
        'aria-current': isSelected ? 'true' : undefined,
        onClick: () => onSelectChat(row),
      },
        renderCustomerAvatar(row.contact, row.channel, { size: 36, channelTitle: chName }),
        el('div', { class: 'cl-row-main' },
          el('p', { class: 'cl-row-name' }, name),
          el('p', { class: 'cl-row-sub' }, preview),
        ),
        el('time', { class: 'cl-row-time k-num' }, timeText),
      );
      list.content.appendChild(rowEl);
    }
  }

  return {
    el: root,
    focusSearch: () => openSearch(),
    update(state) {
      lastState = state;
      renderHead(state);
      renderFilters(state);
      renderRows(state);
    },
  };
}
