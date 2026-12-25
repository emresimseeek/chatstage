// Left desktop-messenger pane: channel switch, business selector, search, chat rows, new customer.
import { clear, el } from '../lib/dom.js';
import { formatListTime, messagePreview } from '../lib/format.js';
import { stripWaFormatting } from '../lib/wa-format.js';
import { getLang, t } from '../i18n/index.js';
import { renderAvatar } from './avatars.js';
import { icon } from './icons.js';

const CHANNELS = ['whatsapp', 'messenger', 'instagram'];

export function createChatList({ onChannelChange, onBusinessChange, onSelectContact, onNewCustomer }) {
  const root = el('aside', { class: 'chatlist-pane' });
  const header = el('div', { class: 'pane-header' });
  const tabs = el('div', { class: 'channel-tabs', role: 'tablist' });
  const controls = el('div', { class: 'chatlist-controls' });
  const scroll = el('div', { class: 'chatlist-scroll', role: 'list' });
  root.append(header, tabs, controls, scroll);

  const searchInput = el('input', {
    type: 'search',
    class: 'input',
    'aria-label': t('chat.search'),
  });
  let searchQuery = '';
  let lastState = null;

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value.trim().toLowerCase();
    if (lastState) renderList(lastState);
  });

  function renderChrome(state) {
    clear(header);
    header.append(
      el('h2', { class: 'pane-title' }, t('chat.title')),
      el('button', {
        type: 'button',
        class: 'icon-btn',
        title: t('chat.new'),
        'aria-label': t('chat.new'),
        onClick: onNewCustomer,
      }, icon.plus(18)),
    );

    clear(tabs);
    for (const ch of CHANNELS) {
      tabs.appendChild(el('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': state.channel === ch ? 'true' : 'false',
        class: `channel-tab${state.channel === ch ? ' active' : ''}`,
        onClick: () => onChannelChange(ch),
      }, t(`ch.${ch}`)));
    }

    clear(controls);
    if (state.businesses.length > 1) {
      const bizSelect = el('select', {
        class: 'select',
        'aria-label': t('chat.business'),
        onChange: (ev) => onBusinessChange(ev.target.value),
      });
      for (const b of state.businesses) {
        bizSelect.appendChild(el('option', {
          value: b.id,
          selected: b.id === state.businessId,
        }, `${b.name} (${b.handle || b.id})`));
      }
      controls.appendChild(el('div', { class: 'business-bar' }, bizSelect));
    }
    searchInput.placeholder = t('chat.search');
    searchInput.setAttribute('aria-label', t('chat.search'));
    controls.appendChild(searchInput);
  }

  function renderList(state) {
    clear(scroll);
    const lang = getLang();
    const now = state.nowMs || Date.now();
    if (state.businesses.length === 0) {
      scroll.appendChild(el('div', { class: 'chatlist-empty' }, t('chat.noBusinesses')));
      return;
    }
    const filtered = state.rows.filter((row) => {
      if (!searchQuery) return true;
      const preview = messagePreview(row.lastMessage, t).toLowerCase();
      return (
        (row.contact.name || '').toLowerCase().includes(searchQuery) ||
        (row.contact.handle || '').toLowerCase().includes(searchQuery) ||
        preview.includes(searchQuery)
      );
    });
    if (filtered.length === 0) {
      scroll.appendChild(el('div', { class: 'chatlist-empty' },
        el('div', {}, t('chat.empty')),
        el('button', { type: 'button', class: 'btn btn-sm btn-primary', onClick: onNewCustomer }, t('chat.new')),
      ));
      return;
    }
    for (const row of filtered) {
      const isSelected = row.contact.id === state.contactId;
      const rawPreview = row.lastMessage ? messagePreview(row.lastMessage, t) : (row.contact.handle || '');
      const preview = row.lastMessage && state.channel === 'whatsapp' ? stripWaFormatting(rawPreview) : rawPreview;
      const timeText = row.lastMessage ? formatListTime(row.lastMessage.at, now, lang) : '';
      scroll.appendChild(el('button', {
        type: 'button',
        role: 'listitem',
        class: `chat-row${isSelected ? ' active' : ''}`,
        onClick: () => onSelectContact(row.contact.id),
      },
        renderAvatar(row.contact, '', true),
        el('div', { class: 'chat-row-body' },
          el('div', { class: 'chat-row-top' },
            el('span', { class: 'chat-row-name' }, row.contact.name || row.contact.handle || row.contact.id),
            el('span', { class: 'chat-row-time' }, timeText),
          ),
          el('div', { class: 'chat-row-bottom' },
            el('span', { class: 'chat-row-preview' }, preview),
            row.unread > 0 ? el('span', { class: 'unread-badge' }, row.unread) : null,
          ),
        ),
      ));
    }
  }

  return {
    el: root,
    focusSearch: () => searchInput.focus(),
    update(state) {
      lastState = state;
      root.dataset.channel = state.channel;
      renderChrome(state);
      renderList(state);
    },
  };
}
