// Message bubble renderers for all channel types: grouping, WhatsApp tails, media,
// voice player, location/contact cards, finished templates, interactive buttons/lists, ticks.
import { el, safeUrl, svgIcon } from '../lib/dom.js';
import { formatBytes, formatTime, messagePreview } from '../lib/format.js';
import { renderWaRichText, stripWaFormatting } from '../lib/wa-format.js';
import { getLang, t } from '../i18n/index.js';
import { renderAvatar } from './avatars.js';
import { QUICK_REACTIONS } from './emoji.js';
import { icon } from './icons.js';
import { openLightbox } from './modals.js';
import { buildVoicePlayer } from './voice.js';

function waTailSvg(isIn) {
  const path = isIn
    ? 'M0 0 H5.2 C7.0 0 7.7 1.7 6.3 3.1 C3.8 5.6 1.7 8.6 0.6 11.5 C0.4 12.0 0 11.8 0 11.2 Z'
    : 'M8 0 H2.8 C1.0 0 0.3 1.7 1.7 3.1 C4.2 5.6 6.3 8.6 7.4 11.5 C7.6 12.0 8 11.8 8 11.2 Z';
  const svg = svgIcon([{ d: path, fill: 'currentColor', stroke: 'none' }], 8, 0);
  svg.setAttribute('width', '8');
  svg.setAttribute('height', '12');
  svg.setAttribute('viewBox', '0 0 8 12');
  svg.setAttribute('class', 'wa-tail');
  return svg;
}

function renderStatusTick(msg, channel) {
  if (channel !== 'whatsapp' && msg.status !== 'failed') {
    if (msg.direction === 'out') return null;
    return null;
  }
  if (msg.direction === 'in') {
    return channel === 'whatsapp' ? el('span', { class: 'tick', title: t('chat.status.sent') }, icon.checkSingle(13)) : null;
  }
  const st = msg.status || 'accepted';
  if (st === 'failed') return el('span', { class: 'tick failed', title: t('chat.status.failed') }, icon.alert(13));
  if (st === 'read') return el('span', { class: 'tick read', title: t('chat.status.read') }, icon.checkDouble(15));
  if (st === 'delivered') return el('span', { class: 'tick', title: t('chat.status.delivered') }, icon.checkDouble(15));
  return el('span', { class: 'tick', title: t(`chat.status.${st}`) }, icon.checkSingle(14));
}

function buildBodyContent(msg, handlers) {
  if (msg.unsent) return [el('span', {}, t('chat.unsent'))];
  const nodes = [];
  if (msg.type === 'image' && msg.media) {
    const src = safeUrl(msg.media.url);
    if (src) {
      nodes.push(el('img', {
        class: 'media-img', src, alt: msg.media.caption || msg.media.filename || 'Image',
        onClick: (ev) => { ev.stopPropagation(); openLightbox(src, msg.media.caption); },
      }));
    }
    if (msg.media.caption) nodes.push(renderWaRichText(msg.media.caption, 'media-caption'));
  } else if (msg.type === 'sticker' && msg.media) {
    const src = safeUrl(msg.media.url);
    if (src) nodes.push(el('img', { class: 'sticker-img', src, alt: 'Sticker' }));
  } else if (msg.type === 'video' && msg.media) {
    const src = safeUrl(msg.media.url);
    if (src) nodes.push(el('video', { class: 'media-video', src, controls: true, onClick: (ev) => ev.stopPropagation() }));
    if (msg.media.caption) nodes.push(renderWaRichText(msg.media.caption, 'media-caption'));
  } else if (msg.type === 'audio' && msg.media) {
    nodes.push(buildVoicePlayer(msg.media));
  } else if (msg.type === 'document' && msg.media) {
    const src = safeUrl(msg.media.url);
    nodes.push(el('div', { class: 'doc-card' },
      el('div', { class: 'doc-row' },
        el('div', { class: 'doc-icon' }, icon.file(17)),
        el('div', { class: 'doc-info' },
          el('div', { class: 'doc-name' }, msg.media.filename || 'document'),
          el('div', { class: 'doc-sub' }, `${msg.media.mime_type || ''} ${msg.media.size ? formatBytes(msg.media.size) : ''}`.trim()),
        ),
        src ? el('a', { class: 'btn btn-sm', href: src, download: msg.media.filename || '', onClick: (e) => e.stopPropagation() }, t('chat.download')) : null,
      ),
      msg.media.caption ? el('div', { class: 'media-caption' }, msg.media.caption) : null,
    ));
  } else if (msg.type === 'location' && msg.location) {
    nodes.push(el('div', { class: 'loc-card' },
      el('div', { class: 'loc-map' }, icon.pin(24)),
      el('div', { class: 'card-title' }, msg.location.name || 'Location'),
      msg.location.address ? el('div', { class: 'card-sub' }, msg.location.address) : null,
      el('div', { class: 'card-sub tabular' }, `${Number(msg.location.latitude || 0).toFixed(4)}, ${Number(msg.location.longitude || 0).toFixed(4)}`),
    ));
  } else if (msg.type === 'contacts' && Array.isArray(msg.contacts)) {
    for (const c of msg.contacts) {
      const name = c?.name?.formatted_name || c?.name?.first_name || 'Contact';
      const phone = c?.phones?.[0]?.phone || '';
      nodes.push(el('div', { class: 'contact-card' },
        el('div', { class: 'doc-row' },
          el('div', { class: 'doc-icon' }, icon.user(17)),
          el('div', { class: 'doc-info' },
            el('div', { class: 'card-title' }, name),
            phone ? el('div', { class: 'card-sub tabular' }, phone) : null,
          ),
        ),
      ));
    }
  } else if (msg.type === 'template' && msg.template) {
    const tpl = msg.template;
    if (tpl.header?.text) nodes.push(el('div', { class: 'tpl-header' }, tpl.header.text));
    if (tpl.header?.url) {
      const src = safeUrl(tpl.header.url);
      if (src) nodes.push(el('img', { class: 'media-img', src, alt: tpl.name || 'Header' }));
    }
    if (tpl.body) nodes.push(renderWaRichText(tpl.body, 'bubble-text'));
    if (tpl.footer) nodes.push(el('div', { class: 'tpl-footer' }, tpl.footer));
    if (Array.isArray(tpl.buttons) && tpl.buttons.length > 0) {
      const btns = el('div', { class: 'tpl-buttons' });
      for (const b of tpl.buttons) {
        const bType = String(b.type || '').toUpperCase();
        const label = b.text || b.title || b.type || 'Button';
        const sign = bType === 'URL' ? icon.link(13)
          : (bType === 'PHONE_NUMBER' || bType === 'VOICE_CALL') ? icon.call(13)
            : (bType === 'COPY_CODE' || bType === 'OTP') ? icon.copy(13)
              : bType === 'FLOW' ? icon.flow(13)
                : bType === 'QUICK_REPLY' ? icon.reply(13)
                  : null;
        btns.appendChild(el('button', {
          type: 'button',
          class: 'tpl-btn',
          onClick: (ev) => {
            ev.stopPropagation();
            if (bType === 'URL' && b.url) {
              handlers.onInfo?.(b.url);
            } else {
              handlers.onTemplateButton?.(msg, b, label);
            }
          },
        }, sign, label));
      }
      nodes.push(btns);
    }
  } else if (msg.type === 'interactive' && msg.interactive) {
    const inter = msg.interactive;
    if (inter.header?.text) nodes.push(el('div', { class: 'tpl-header' }, inter.header.text));
    if (inter.body?.text) nodes.push(renderWaRichText(inter.body.text, 'bubble-text'));
    if (inter.footer?.text) nodes.push(el('div', { class: 'tpl-footer' }, inter.footer.text));
    const action = inter.action || {};
    if (Array.isArray(action.buttons) && action.buttons.length > 0) {
      const btns = el('div', { class: 'tpl-buttons' });
      for (const b of action.buttons) {
        const reply = b.reply || b;
        btns.appendChild(el('button', {
          type: 'button',
          class: 'tpl-btn',
          onClick: (ev) => { ev.stopPropagation(); handlers.onButtonReply?.(msg, reply); },
        }, reply.title || reply.id));
      }
      nodes.push(btns);
    } else if (Array.isArray(action.sections) && action.sections.length > 0) {
      nodes.push(el('div', { class: 'tpl-buttons' },
        el('button', {
          type: 'button',
          class: 'tpl-btn',
          onClick: (ev) => { ev.stopPropagation(); handlers.onOpenList?.(msg, action); },
        }, action.button || t('chat.openList')),
      ));
    }
  } else if (msg.type === 'unsupported') {
    nodes.push(el('span', { class: 'muted' }, t('chat.unsupported')));
  } else {
    nodes.push(renderWaRichText(msg.text || msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title || '', 'bubble-text'));
  }
  return nodes;
}

export function buildMessageRow({ entry, channel, business, byId, selectedId, showSeen, isNew, handlers }) {
  const { msg, isFirst, isLast, isMid } = entry;
  const hasBtns = Boolean(
    (msg.type === 'template' && Array.isArray(msg.template?.buttons) && msg.template.buttons.length > 0)
    || (msg.type === 'interactive' && (Array.isArray(msg.interactive?.action?.buttons) || Array.isArray(msg.interactive?.action?.sections))),
  );
  const cls = [
    'msg-row', msg.direction,
    isFirst ? 'grp-first' : 'grp-cont',
    isLast ? 'grp-last' : '',
    isMid ? 'grp-mid' : '',
    hasBtns ? 'has-buttons' : '',
    channel === 'whatsapp' && isFirst && msg.type !== 'sticker' ? 'has-tail' : '',
    selectedId === msg.id ? 'selected' : '',
    isNew ? 'animate-in' : '',
  ].filter(Boolean).join(' ');

  const isMedia = msg.type === 'image' || msg.type === 'video';
  const hasCaption = Boolean(isMedia && msg.media?.caption);
  const bubble = el('div', {
    class: `bubble${isMedia ? ' has-media' : ''}${hasCaption ? ' has-caption' : ''}${msg.type === 'sticker' ? ' sticker' : ''}${msg.unsent ? ' unsent' : ''}`,
    onClick: () => handlers.onSelect(msg),
  });

  if (channel === 'whatsapp' && isFirst && msg.type !== 'sticker') {
    bubble.appendChild(waTailSvg(msg.direction === 'in'));
  }
  if (msg.reply_to && byId.has(msg.reply_to)) {
    const target = byId.get(msg.reply_to);
    bubble.appendChild(el('button', {
      type: 'button',
      class: 'quote-box',
      onClick: (ev) => { ev.stopPropagation(); handlers.onJumpTo(msg.reply_to); },
    },
      el('span', { class: 'quote-author' }, target.direction === 'in' ? t('chat.you') : (business?.name || 'Business')),
      el('span', { class: 'quote-text' }, stripWaFormatting(messagePreview(target, t))),
    ));
  }
  for (const n of buildBodyContent(msg, handlers)) bubble.appendChild(n);

  const isRich = msg.type === 'template' || msg.type === 'interactive';
  const meta = el('span', { class: `bubble-meta${isRich ? ' block' : ''}` },
    msg.edited && !msg.unsent ? el('span', {}, t('chat.edited')) : null,
    el('span', {}, formatTime(msg.at, getLang())),
    renderStatusTick(msg, channel),
  );
  if (!isRich) bubble.appendChild(meta);
  else {
    const btns = bubble.querySelector('.tpl-buttons');
    if (btns) bubble.insertBefore(meta, btns);
    else bubble.appendChild(meta);
  }

  if (msg.direction === 'out' && msg.status === 'failed' && msg.error) {
    bubble.appendChild(el('div', { class: 'msg-error-bar' },
      icon.alert(13),
      el('span', {}, `${msg.error.code || ''} ${msg.error.title || t('chat.failed')}`.trim()),
    ));
  }

  const actions = el('div', { class: 'bubble-actions' },
    el('button', { type: 'button', class: 'bubble-act-btn', title: t('chat.react'), onClick: (e) => { e.stopPropagation(); handlers.onToggleReact(msg, e.currentTarget); } }, '☺'),
    el('button', { type: 'button', class: 'bubble-act-btn', title: t('chat.reply'), onClick: (e) => { e.stopPropagation(); handlers.onReply(msg); } }, icon.reply(12)),
    msg.direction === 'in' && !msg.unsent && msg.type === 'text'
      ? el('button', { type: 'button', class: 'bubble-act-btn', title: t('chat.edit'), onClick: (e) => { e.stopPropagation(); handlers.onEdit(msg); } }, icon.edit(12))
      : null,
    msg.direction === 'in' && !msg.unsent
      ? el('button', { type: 'button', class: 'bubble-act-btn', title: t('chat.unsend'), onClick: (e) => { e.stopPropagation(); handlers.onUnsend(msg); } }, icon.trash(12))
      : null,
  );

  const peerSlot = channel !== 'whatsapp' && msg.direction === 'out'
    ? el('div', { class: 'msg-peer-avatar-slot' }, isLast ? renderAvatar(business, 'avatar-xs', false) : null)
    : null;

  const wrap = el('div', { class: 'bubble-wrap' }, peerSlot, bubble, actions);
  const row = el('div', { class: cls, dataset: { msgId: msg.id } }, wrap);

  if (Array.isArray(msg.reactions) && msg.reactions.length > 0) {
    const reactRow = el('div', { class: 'reactions-row' });
    for (const r of msg.reactions) {
      if (!r?.emoji) continue;
      reactRow.appendChild(el('button', {
        type: 'button',
        class: 'reaction-pill',
        title: r.by || '',
        onClick: (e) => { e.stopPropagation(); handlers.onReact(msg, r.emoji); },
      }, r.emoji));
    }
    if (reactRow.childNodes.length > 0) row.appendChild(reactRow);
  }

  if (showSeen && msg.direction === 'in') {
    row.appendChild(channel === 'messenger'
      ? el('div', { class: 'seen-line' }, renderAvatar(business, 'avatar-seen', false))
      : el('div', { class: 'seen-line' }, t('chat.seen')));
  }
  return row;
}

export function buildReactionBar(msg, onPick) {
  return el('div', { class: 'popover', style: { position: 'static', display: 'flex', gap: '4px', padding: '4px 6px' } },
    QUICK_REACTIONS.map((emoji) => el('button', {
      type: 'button',
      class: 'emoji-btn',
      onClick: (e) => { e.stopPropagation(); onPick(msg, emoji); },
    }, emoji)),
  );
}
