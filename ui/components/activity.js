// Right "In your application" panel: callback status, activity timeline, expandable request/response, replay & copy.
import { clear, el } from '../lib/dom.js';
import { formatTime, prettyJson } from '../lib/format.js';
import { copyToClipboard } from '../lib/graph.js';
import { getLang, t } from '../i18n/index.js';
import { icon } from './icons.js';
import { button, emptyState, iconButton, infiniteList, panel, statusDot, toast } from './kit.js';

const KIND_LABELS = {
  to_app: {
    message: 'act.in.message',
    voice: 'act.in.voice',
    media: 'act.in.media',
    location: 'act.in.location',
    contacts: 'act.in.contacts',
    reaction: 'act.in.reaction',
    interactive: 'act.in.interactive',
    postback: 'act.in.postback',
    edit: 'act.in.edit',
    unsend: 'act.in.unsend',
    call: 'act.in.call',
    read: 'act.in.read',
    delivered: 'act.in.delivered',
    sent: 'act.in.sent',
    failed: 'act.in.failed',
    template: 'act.in.template',
  },
  from_app: {
    text: 'act.out.text',
    message: 'act.out.text',
    template: 'act.out.template',
    media: 'act.out.media',
    voice: 'act.out.voice',
    location: 'act.out.location',
    contacts: 'act.out.contacts',
    interactive: 'act.out.interactive',
    reaction: 'act.out.reaction',
    mark_read: 'act.out.mark_read',
    typing: 'act.out.typing',
    call: 'act.out.call',
    media_upload: 'act.out.media_upload',
  },
};

const PERSON_KIND_LABELS = {
  message: 'act.in.person.message',
  voice: 'act.in.person.voice',
  media: 'act.in.person.media',
  location: 'act.in.person.location',
  contacts: 'act.in.person.contacts',
  reaction: 'act.in.person.reaction',
  interactive: 'act.in.person.interactive',
  postback: 'act.in.person.postback',
  edit: 'act.in.person.edit',
  unsend: 'act.in.person.unsend',
  read: 'act.in.person.read',
  delivered: 'act.in.person.delivered',
  typing: 'act.in.person.typing',
};

function channelLabel(ch) {
  if (ch === 'messenger') return 'Messenger';
  if (ch === 'instagram') return 'Instagram';
  return 'WhatsApp';
}

function personFromRequest(req) {
  if (!req || typeof req !== 'object') return '';
  const entry = Array.isArray(req.entry) ? req.entry[0] : null;
  const change = entry && Array.isArray(entry.changes) ? entry.changes[0] : null;
  const name = change?.value?.contacts?.[0]?.profile?.name;
  return typeof name === 'string' && name.trim() ? name.trim() : '';
}

function activityTitle(item, contactName) {
  if (item.direction !== 'from_app') {
    const person = personFromRequest(item.request) || (typeof contactName === 'string' ? contactName.trim() : '');
    const personKey = person ? PERSON_KIND_LABELS[item.kind] : '';
    if (personKey) return t(personKey, { name: person });
  }
  const map = item.direction === 'from_app' ? KIND_LABELS.from_app : KIND_LABELS.to_app;
  const key = map[item.kind];
  if (key) return t(key);
  return t(item.direction === 'from_app' ? 'act.out.other' : 'act.in.other');
}

function activitySubtitle(item) {
  if (item.direction === 'from_app') {
    const path = item.path || '';
    const shortPath = path.replace(/^\/v\d+\.\d+\/[^/]+/, '') || path;
    return `${item.method || 'POST'} ${shortPath}`;
  }
  if (item.field === 'messages' && (item.kind === 'read' || item.kind === 'delivered' || item.kind === 'sent' || item.kind === 'failed')) {
    return `statuses: ${item.kind}`;
  }
  return item.field || 'webhook';
}

function activityStatusText(item) {
  if (item.state === 'skipped') return { text: t('act.notConnected'), bad: false };
  if (item.state === 'pending') {
    const tries = item.attempts ? `, ${t('act.attempts', { n: item.attempts })}` : '';
    return { text: `${t('wh.status.pending')}${tries}`, bad: false };
  }
  if (item.state === 'failed') {
    const code = item.http_status ? String(item.http_status) : t('chat.failed');
    const tries = item.attempts && item.attempts > 1 ? `, ${t('act.attempts', { n: item.attempts })}` : '';
    return { text: `${code}${tries}`, bad: true };
  }
  if (item.direction === 'from_app') {
    return { text: item.http_status ? String(item.http_status) : '200', bad: false };
  }
  const parts = [];
  if (item.http_status) parts.push(String(item.http_status));
  if (Number.isFinite(item.duration_ms)) parts.push(`${Math.round(item.duration_ms)} ms`);
  return { text: parts.join(', ') || '200', bad: false };
}

function shortCallbackUrl(rawUrl) {
  if (!rawUrl) return '';
  const trimmed = String(rawUrl).trim();
  return trimmed.replace(/^https?:\/\//i, '');
}

export function findActivityIdForMessage(items, msgId) {
  if (!msgId || !Array.isArray(items)) return '';
  const hit = items.find((item) => {
    if (!item || !item.request) return false;
    const raw = typeof item.request === 'string' ? item.request : JSON.stringify(item.request);
    return raw.includes(msgId);
  });
  return hit?.id || '';
}

export function findMessageIdFromActivity(item) {
  if (!item || !item.request) return '';
  const req = item.request;
  if (typeof req === 'object') {
    const entry = Array.isArray(req.entry) ? req.entry[0] : null;
    const change = entry && Array.isArray(entry.changes) ? entry.changes[0] : null;
    const val = change?.value;
    if (Array.isArray(val?.messages) && val.messages[0]?.id) return String(val.messages[0].id);
    if (Array.isArray(val?.statuses) && val.statuses[0]?.id) return String(val.statuses[0].id);
    const m = entry && Array.isArray(entry.messaging) ? entry.messaging[0] : null;
    if (m?.message?.mid) return String(m.message.mid);
    if (req.message_id) return String(req.message_id);
  }
  if (item.response && typeof item.response === 'object') {
    if (Array.isArray(item.response.messages) && item.response.messages[0]?.id) return String(item.response.messages[0].id);
    if (item.response.message_id) return String(item.response.message_id);
  }
  return '';
}

export function createActivityPanel({ onClose, onOpenSettings, onSelectActivity, onReplay, onLoadMore }) {
  const root = panel({ className: 'act-panel' });
  const headEl = el('header', { class: 'k-head k-ruled act-head' });
  const connEl = el('div', { class: 'act-conn' });
  const list = infiniteList({ onLoadMore: () => onLoadMore?.(), loadingLabel: t('chat.loadOlder') });
  list.el.classList.add('act-scroll');
  list.content.classList.add('act-list');
  root.append(headEl, connEl, list.el);

  let expandedId = '';
  let lastState = null;

  function renderHead() {
    clear(headEl);
    headEl.append(
      el('h2', { class: 'k-head-title' }, t('act.title')),
      el('div', { class: 'k-head-actions' },
        iconButton({ icon: icon.settings(17), label: t('act.settings'), onClick: onOpenSettings }),
        iconButton({ icon: icon.panel(17), label: t('act.fold'), onClick: onClose }),
      ),
    );
  }

  function renderConn(state) {
    clear(connEl);
    const connected = Boolean(state.callbackConnected);
    const fullUrl = state.callbackUrl ? String(state.callbackUrl).trim() : '';
    const url = shortCallbackUrl(fullUrl);
    if (connected && url) {
      if (state.lastDeliveryFailed) {
        connEl.append(
          statusDot('bad', t('chat.failed')),
          el('span', { class: 'k-mono k-ellipsis act-conn-text', title: fullUrl }, url),
          state.lastDeliveryError
            ? el('span', { class: 'act-conn-err k-num' }, state.lastDeliveryError)
            : null,
        );
        return;
      }
      connEl.append(
        statusDot('ok', t('act.connected')),
        el('span', { class: 'k-mono k-ellipsis', title: fullUrl }, url),
      );
      return;
    }
    connEl.append(
      statusDot('off', t('act.notConnected')),
      el('span', { class: 'k-muted act-conn-text' }, t('act.notConnected')),
      el('a', { class: 'act-conn-link', href: '#/connect' }, t('act.connect')),
    );
  }

  function buildExpanded(item) {
    if (item.state === 'skipped') {
      const ch = channelLabel(item.channel || lastState?.channel);
      return el('div', { class: 'act-detail' },
        el('p', { class: 'act-detail-quiet' }, t('act.notConnectedDetail', { channel: ch })),
        el('div', { class: 'act-detail-foot' },
          el('a', { class: 'act-conn-link', href: '#/connect' }, t('act.connect')),
        ),
      );
    }

    const reqText = item.request !== null && item.request !== undefined ? prettyJson(item.request) : '';
    const hasResp = item.direction === 'from_app' && item.response !== null && item.response !== undefined;
    const respText = hasResp ? prettyJson(item.response) : '';
    const copyPayload = hasResp ? `${reqText}\n\n--- Response ---\n${respText}` : reqText;

    const footerActions = [];
    if (item.direction === 'to_app' && item.delivery_id) {
      footerActions.push(button({
        label: t('wh.replay'),
        size: 'sm',
        onClick: async (ev) => {
          ev.stopPropagation();
          try {
            await onReplay?.(item.delivery_id);
            toast(t('wh.replayed'), 'ok');
          } catch (err) {
            toast(err instanceof Error ? err.message : String(err), 'error');
          }
        },
      }));
    }
    if (copyPayload) {
      footerActions.push(button({
        label: t('chat.copy'),
        icon: icon.copy(14),
        size: 'sm',
        onClick: async (ev) => {
          ev.stopPropagation();
          if (await copyToClipboard(copyPayload)) toast(t('chat.copied'), 'ok', 1600);
        },
      }));
    }

    return el('div', { class: 'act-detail' },
      item.error ? el('div', { class: 'act-detail-err' }, item.error) : null,
      reqText ? el('pre', { class: 'k-mono act-pre' }, reqText) : null,
      hasResp ? el('div', { class: 'act-detail-label' }, t('wh.answer')) : null,
      hasResp ? el('pre', { class: 'k-mono act-pre' }, respText) : null,
      footerActions.length > 0 ? el('div', { class: 'act-detail-foot' }, ...footerActions) : null,
    );
  }

  function renderItems(state) {
    clear(list.content);
    const items = state.items || [];
    const lang = getLang();
    list.setHasMore(Boolean(state.hasMore));

    if (!state.hasChat) {
      list.content.appendChild(emptyState({ message: t('act.selectChat') }));
      return;
    }
    if (items.length === 0) {
      list.content.appendChild(emptyState({
        message: state.callbackConnected ? t('act.empty') : t('act.emptyNotConnected'),
        action: !state.callbackConnected
          ? el('a', { class: 'k-btn k-main', href: '#/connect' }, t('act.connect'))
          : null,
      }));
      return;
    }

    for (const item of items) {
      const isOpen = item.id === expandedId;
      const st = activityStatusText(item);
      const wrap = el('div', { class: `act-item${isOpen ? ' k-on' : ''}`, dataset: { actId: item.id } });
      const row = el('button', {
        type: 'button',
        class: 'act-row',
        'aria-expanded': isOpen ? 'true' : 'false',
        onClick: () => {
          expandedId = isOpen ? '' : item.id;
          renderItems(lastState);
          if (!isOpen) onSelectActivity?.(item);
        },
      },
        el('span', { class: 'act-arrow', 'aria-hidden': 'true' },
          item.direction === 'from_app' ? icon.arrowLeft(14) : icon.arrowRight(14),
        ),
        el('div', { class: 'act-main' },
          el('div', { class: 'act-title' }, activityTitle(item, state.contactName)),
          el('div', { class: 'act-sub k-mono' }, activitySubtitle(item)),
        ),
        el('div', { class: 'act-right k-num' },
          el('div', { class: 'act-time' }, formatTime(item.at, lang)),
          el('div', { class: `act-status${st.bad ? ' k-bad' : ''}` }, st.text),
        ),
      );
      wrap.appendChild(row);
      if (isOpen) wrap.appendChild(buildExpanded(item));
      list.content.appendChild(wrap);
    }
  }

  return {
    el: root,
    getExpandedId: () => expandedId,
    expandItem(id) {
      expandedId = id || '';
      if (lastState) renderItems(lastState);
      if (expandedId) {
        requestAnimationFrame(() => {
          const target = list.content.querySelector(`[data-act-id="${CSS.escape(expandedId)}"]`);
          target?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        });
      }
    },
    update(state) {
      lastState = state;
      renderHead();
      renderConn(state);
      renderItems(state);
    },
  };
}
