// Message stream renderer: day dividers, unread divider, grouping, typing bubble, list sheet.
import { clear, el } from '../lib/dom.js';
import { formatDayLabel } from '../lib/format.js';
import { annotateMessageGroups } from '../lib/store.js';
import { getLang, t } from '../i18n/index.js';
import { renderAvatar } from './avatars.js';
import { buildMessageRow, buildReactionBar } from './bubbles.js';
import { icon } from './icons.js';

export function renderMessageStream({
  stream,
  state,
  business,
  nowMs,
  onSelect,
  onReply,
  onEdit,
  onUnsend,
  onReact,
  onTemplateButton,
  onButtonReply,
  onQuickReply,
  onPostback,
  onOpenList,
  onUrlClick,
  onOpenFlow,
  onAddressRequest,
  onLocationRequest,
  onCallPermissionReply,
  onCallBusiness,
  onMoreButtons,
  onInfo,
  onNewCustomer,
  setActiveReactPop,
  getActiveReactPop,
}) {
  clear(stream);
  if (!state.contactId) {
    stream.appendChild(el('div', { class: 'phone-empty-state' },
      el('div', {}, t('chat.selectPrompt')),
      el('button', { type: 'button', class: 'btn btn-sm btn-primary', onClick: onNewCustomer }, t('chat.new')),
    ));
    return;
  }

  if (state.loadingOlder) {
    stream.appendChild(el('div', { class: 'msg-load-more' }, t('chat.loadOlder')));
  } else if (!state.nextCursor && state.messages.length > 0) {
    stream.appendChild(el('div', { class: 'msg-load-more' }, t('chat.allLoaded')));
  }

  const byId = new Map(state.messages.map((m) => [m.id, m]));
  const groups = annotateMessageGroups(state.messages);
  const lang = getLang();
  const unreadStartIdx = state.unreadCount > 0 ? Math.max(0, state.messages.length - state.unreadCount) : -1;
  let lastInIdx = -1;
  for (let i = state.messages.length - 1; i >= 0; i -= 1) {
    if (state.messages[i].direction === 'in') { lastInIdx = i; break; }
  }

  const handlers = {
    onSelect,
    onReply,
    onEdit,
    onUnsend,
    onReact,
    onToggleReact: (msg, anchor) => {
      const prev = getActiveReactPop();
      if (prev) { prev.remove(); setActiveReactPop(null); }
      const next = buildReactionBar(msg, (m, emoji) => {
        const cur = getActiveReactPop();
        if (cur) { cur.remove(); setActiveReactPop(null); }
        void onReact(m, emoji);
      });
      setActiveReactPop(next);
      anchor.closest('.msg-row')?.appendChild(next);
    },
    onJumpTo: (id) => {
      const target = stream.querySelector(`[data-msg-id="${CSS.escape(id)}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('highlight');
        setTimeout(() => target.classList.remove('highlight'), 1100);
      }
    },
    onTemplateButton,
    onButtonReply,
    onQuickReply,
    onPostback,
    onOpenList,
    onUrlClick,
    onOpenFlow,
    onAddressRequest,
    onLocationRequest,
    onCallPermissionReply,
    onCallBusiness,
    onMoreButtons,
    onInfo,
  };

  for (let i = 0; i < groups.length; i += 1) {
    const entry = groups[i];
    if (entry.showDay) {
      stream.appendChild(el('div', { class: 'day-divider' }, formatDayLabel(entry.msg.at, nowMs, t, lang)));
    }
    if (i === unreadStartIdx) {
      stream.appendChild(el('div', { class: 'unread-divider' }, t('chat.unread')));
    }
    const showSeen = state.channel !== 'whatsapp'
      && i === lastInIdx
      && entry.msg.direction === 'in'
      && (entry.msg.status === 'read' || entry.msg.seen);

    stream.appendChild(buildMessageRow({
      entry,
      channel: state.channel,
      business,
      byId,
      selectedId: state.selectedMsgId,
      showSeen,
      isNew: entry.msg.id === state.newestId,
      handlers,
      nowMs,
    }));
  }

  if (state.businessTyping) {
    stream.appendChild(el('div', { class: 'msg-row out animate-in' },
      el('div', { class: 'bubble-wrap' },
        el('div', { class: 'bubble typing-bubble' },
          el('span', { class: 'typing-dot' }),
          el('span', { class: 'typing-dot' }),
          el('span', { class: 'typing-dot' }),
        ),
      ),
    ));
  }
}

export function buildListSheet({ msg, action, onPick, onClose }) {
  const body = el('div', { class: 'sheet-body' });
  for (const sec of action.sections || []) {
    if (sec.title) body.appendChild(el('div', { class: 'sheet-sec' }, sec.title));
    for (const r of sec.rows || []) {
      body.appendChild(el('button', {
        type: 'button',
        class: 'sheet-row',
        onClick: () => {
          onClose();
          onPick(msg, r);
        },
      },
        el('strong', {}, r.title || r.id),
        r.description ? el('span', { class: 'muted' }, r.description) : null,
      ));
    }
  }
  const backdrop = el('div', {
    class: 'sheet-backdrop',
    onClick: (e) => { if (e.target === backdrop) onClose(); },
  },
    el('div', { class: 'sheet-panel' },
      el('div', { class: 'modal-header' },
        el('h3', { class: 'modal-title' }, action.button || t('chat.openList')),
        el('button', { type: 'button', class: 'icon-btn', onClick: onClose }, icon.close(16)),
      ),
      body,
    ),
  );
  return backdrop;
}

export function wireDropZone(frame, dropOverlay, onFile) {
  let dragDepth = 0;
  frame.addEventListener('dragenter', (ev) => {
    if (!ev.dataTransfer?.types?.includes('Files')) return;
    ev.preventDefault();
    dragDepth += 1;
    dropOverlay.hidden = false;
  });
  frame.addEventListener('dragover', (ev) => {
    if (!ev.dataTransfer?.types?.includes('Files')) return;
    ev.preventDefault();
  });
  frame.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.hidden = true;
  });
  frame.addEventListener('drop', (ev) => {
    ev.preventDefault();
    dragDepth = 0;
    dropOverlay.hidden = true;
    const f = ev.dataTransfer?.files?.[0];
    if (f) onFile(f);
  });
}

export function bindScrollVisibility(stream) {
  let timer = null;
  stream.addEventListener('scroll', () => {
    stream.classList.add('scrolling');
    clearTimeout(timer);
    timer = setTimeout(() => stream.classList.remove('scrolling'), 700);
  });
}

export function snapStreamToBottom(stream) {
  stream.scrollTop = stream.scrollHeight;
  requestAnimationFrame(() => { stream.scrollTop = stream.scrollHeight; });
  stream.querySelectorAll('img').forEach((img) => {
    if (!img.complete) img.addEventListener('load', () => { stream.scrollTop = stream.scrollHeight; }, { once: true });
  });
}

export function renderStatusBarContent(statusBar, timeText) {
  clear(statusBar);
  statusBar.append(
    el('span', { class: 'tabular' }, timeText),
    el('span', { class: 'phone-island', 'aria-hidden': 'true' }),
    el('span', { class: 'phone-status-icons' }, icon.statusSignal(), icon.statusWifi(), icon.statusBattery()),
  );
}

export function renderPhoneHeaderContent({
  phoneHeader, biz, channel, sub, canCall, onCall, messengerCallHeader, onMessengerCall, onBack, onOpenActivity,
}) {
  clear(phoneHeader);
  const title = biz?.name || t(`ch.${channel}`);
  const actions = el('div', { class: 'phone-header-actions' });
  if (channel === 'messenger' && messengerCallHeader?.visible) {
    const tip = messengerCallHeader.enabled ? '' : t(messengerCallHeader.reasonKey);
    actions.append(
      el('button', {
        type: 'button',
        class: 'icon-btn',
        disabled: !messengerCallHeader.enabled,
        title: messengerCallHeader.enabled ? t('mcall.voiceCall') : tip,
        'aria-label': t('mcall.voiceCall'),
        onClick: () => { if (messengerCallHeader.enabled) onMessengerCall?.(false); },
      }, icon.call(18)),
      el('button', {
        type: 'button',
        class: 'icon-btn',
        disabled: !messengerCallHeader.enabled,
        title: messengerCallHeader.enabled ? t('mcall.videoCall') : tip,
        'aria-label': t('mcall.videoCall'),
        onClick: () => { if (messengerCallHeader.enabled) onMessengerCall?.(true); },
      }, icon.video(18)),
    );
  } else if (canCall) {
    actions.appendChild(el('button', {
      type: 'button', class: 'icon-btn', title: t('call.start'), 'aria-label': t('call.start'), onClick: onCall,
    }, icon.call(18)));
  }
  if (onOpenActivity) {
    actions.appendChild(el('button', {
      type: 'button', class: 'icon-btn phone-mobile-only', title: t('act.title'), 'aria-label': t('act.title'), onClick: onOpenActivity,
    }, icon.panel(18)));
  }
  phoneHeader.append(
    el('div', { class: 'phone-header-id' },
      onBack ? el('button', {
        type: 'button', class: 'icon-btn phone-mobile-only phone-back-btn', title: t('nav.customers'), 'aria-label': t('nav.customers'), onClick: onBack,
      }, icon.arrowLeft(17)) : null,
      renderAvatar(biz || { id: channel, name: title }, 'avatar-sm', false),
      el('div', { class: 'phone-header-text' },
        el('div', { class: 'phone-header-name' }, title),
        el('div', { class: 'phone-header-sub' }, sub),
      ),
    ),
    actions,
  );
}



