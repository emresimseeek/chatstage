// Message bubble renderers for all channel types: grouping, WhatsApp tails, media,
// voice player, location/contact cards, finished templates, interactive buttons/lists, ticks.
import { el, safeUrl, svgIcon } from '../lib/dom.js';
import { formatBytes, formatTime, messagePreview } from '../lib/format.js';
import { renderWaRichText, stripWaFormatting } from '../lib/wa-format.js';
import { getLang, t } from '../i18n/index.js';
import { renderAvatar } from './avatars.js';
import {
  extractQuickReplies,
  isChannelTemplate,
  renderChannelTemplate,
  renderQuickRepliesRow,
  renderStoryBanner,
} from './bubbles-rich.js';
import { QUICK_REACTIONS } from './emoji.js';
import { icon } from './icons.js';
import { renderMessengerCallLine } from './messenger-call-bubbles.js';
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

function renderTemplateBtnIcon(bType) {
  if (bType === 'URL') return icon.link(13);
  if (bType === 'PHONE_NUMBER' || bType === 'VOICE_CALL') return icon.call(13);
  if (bType === 'COPY_CODE' || bType === 'OTP') return icon.copy(13);
  if (bType === 'FLOW') return icon.flow(13);
  if (bType === 'QUICK_REPLY') return icon.reply(13);
  return null;
}

function handleTemplateButtonTap(msg, b, handlers) {
  const bType = String(b.type || '').toUpperCase();
  const label = b.text || b.title || b.type || 'Button';
  if (bType === 'URL' && b.url) {
    // No webhook is sent on URL tap; only click counting occurs.
    handlers.onUrlClick?.(msg, b.url);
  } else if (bType === 'PHONE_NUMBER' && b.phone_number) {
    // No webhook is sent on phone number tap.
    handlers.onInfo?.(t('chat.phoneInfo', { phone: b.phone_number }));
  } else if (bType === 'COPY_CODE' || bType === 'OTP') {
    const code = b.coupon_code || b.otp_code || b.example || '';
    if (code && navigator.clipboard?.writeText) void navigator.clipboard.writeText(String(code)).catch(() => {});
    handlers.onInfo?.(t('chat.copiedCode', { code: code || label }));
  } else if (bType === 'VOICE_CALL') {
    handlers.onCallBusiness?.();
  } else if (bType === 'FLOW') {
    handlers.onOpenFlow?.(msg, { ...b, flow_cta: label });
  } else {
    handlers.onTemplateButton?.(msg, b, label);
  }
}

function renderTemplateButtonNodes(msg, buttons, handlers) {
  const wrap = el('div', { class: 'tpl-buttons' });
  const visible = buttons.length > 3 ? buttons.slice(0, 2) : buttons;
  for (const b of visible) {
    const bType = String(b.type || '').toUpperCase();
    const label = b.text || b.title || (bType === 'COPY_CODE' ? t('chat.copy') : b.type) || 'Button';
    wrap.appendChild(el('button', {
      type: 'button', class: 'tpl-btn',
      onClick: (ev) => { ev.stopPropagation(); handleTemplateButtonTap(msg, b, handlers); },
    }, renderTemplateBtnIcon(bType), label));
  }
  if (buttons.length > 3) {
    wrap.appendChild(el('button', {
      type: 'button', class: 'tpl-btn',
      onClick: (ev) => { ev.stopPropagation(); handlers.onMoreButtons?.(msg, buttons); },
    }, t('chat.seeAllOptions')));
  }
  return wrap;
}

function renderCallPermissionButtons(msg, handlers) {
  return el('div', { class: 'tpl-buttons' },
    el('button', { type: 'button', class: 'tpl-btn', onClick: (ev) => { ev.stopPropagation(); handlers.onCallPermissionReply?.(msg, 'permanent'); } }, icon.call(13), t('chat.callAllow')),
    el('button', { type: 'button', class: 'tpl-btn', onClick: (ev) => { ev.stopPropagation(); handlers.onCallPermissionReply?.(msg, 'temporary'); } }, t('chat.callAllowTemp')),
    el('button', { type: 'button', class: 'tpl-btn', onClick: (ev) => { ev.stopPropagation(); handlers.onCallPermissionReply?.(msg, 'decline'); } }, t('chat.callDecline')),
  );
}

function renderTemplateContent(msg, handlers, nowMs) {
  const tpl = msg.template;
  if (isChannelTemplate(tpl)) return renderChannelTemplate(msg, tpl, handlers, nowMs);
  const nodes = [];
  if (tpl.header?.text) nodes.push(el('div', { class: 'tpl-header' }, tpl.header.text));
  if (tpl.header?.location) {
    const loc = tpl.header.location;
    nodes.push(el('div', { class: 'loc-card' },
      el('div', { class: 'loc-map' }, icon.pin(22)),
      el('div', { class: 'card-title' }, loc.name || t('chat.locationHeader')),
      loc.address ? el('div', { class: 'card-sub' }, loc.address) : null,
    ));
  }
  if (tpl.header?.url) {
    const src = safeUrl(tpl.header.url);
    if (src) nodes.push(el('img', { class: 'media-img', src, alt: tpl.name || 'Header' }));
  }
  if (tpl.limited_time_offer?.text) {
    const exp = tpl.limited_time_offer.expiration_time_ms ? ` · ${new Date(tpl.limited_time_offer.expiration_time_ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
    nodes.push(el('div', { class: 'tpl-header' }, `${tpl.limited_time_offer.text}${exp}`));
  }
  if (tpl.body) nodes.push(renderWaRichText(tpl.body, 'bubble-text'));
  if (tpl.footer) nodes.push(el('div', { class: 'tpl-footer' }, tpl.footer));
  if (tpl.call_permission_request) {
    nodes.push(renderCallPermissionButtons(msg, handlers));
  } else if (Array.isArray(tpl.buttons) && tpl.buttons.length > 0) {
    nodes.push(renderTemplateButtonNodes(msg, tpl.buttons, handlers));
  }
  if (Array.isArray(tpl.cards) && tpl.cards.length > 0) {
    const row = el('div', { class: 'tpl-carousel-row' });
    for (const card of tpl.cards) {
      const cardNodes = [];
      const src = safeUrl(card.header?.url || '');
      if (src) cardNodes.push(el('img', { class: 'media-img', src, alt: 'Card' }));
      if (card.body) cardNodes.push(renderWaRichText(card.body, 'bubble-text'));
      if (Array.isArray(card.buttons) && card.buttons.length > 0) cardNodes.push(renderTemplateButtonNodes(msg, card.buttons, handlers));
      row.appendChild(el('div', { class: 'tpl-carousel-card' }, cardNodes));
    }
    nodes.push(row);
  }
  return nodes;
}

function renderInteractiveContent(msg, handlers, nowMs) {
  const inter = msg.interactive;
  if (isChannelTemplate(inter)) return renderChannelTemplate(msg, inter, handlers, nowMs);
  const nodes = [];
  if (inter.header?.text) nodes.push(el('div', { class: 'tpl-header' }, inter.header.text));
  if (inter.body?.text) nodes.push(renderWaRichText(inter.body.text, 'bubble-text'));
  else if (msg.text) nodes.push(renderWaRichText(msg.text, 'bubble-text'));
  if (inter.footer?.text) nodes.push(el('div', { class: 'tpl-footer' }, inter.footer.text));
  const itype = String(inter.type || '').toLowerCase();
  const action = inter.action || {};
  const params = action.parameters || {};
  if (itype === 'call_permission_request') {
    nodes.push(renderCallPermissionButtons(msg, handlers));
  } else if (itype === 'location_request_message') {
    nodes.push(el('div', { class: 'tpl-buttons' },
      el('button', { type: 'button', class: 'tpl-btn', onClick: (ev) => { ev.stopPropagation(); handlers.onLocationRequest?.(msg); } }, icon.pin(13), t('chat.sendLocation')),
    ));
  } else if (itype === 'address_message') {
    nodes.push(el('div', { class: 'tpl-buttons' },
      el('button', { type: 'button', class: 'tpl-btn', onClick: (ev) => { ev.stopPropagation(); handlers.onAddressRequest?.(msg, action); } }, icon.pin(13), t('chat.provideAddress')),
    ));
  } else if (itype === 'flow') {
    nodes.push(el('div', { class: 'tpl-buttons' },
      el('button', { type: 'button', class: 'tpl-btn', onClick: (ev) => { ev.stopPropagation(); handlers.onOpenFlow?.(msg, params); } }, icon.flow(13), params.flow_cta || t('chat.openFlow')),
    ));
  } else if (itype === 'cta_url') {
    nodes.push(el('div', { class: 'tpl-buttons' },
      el('button', { type: 'button', class: 'tpl-btn', onClick: (ev) => { ev.stopPropagation(); handlers.onUrlClick?.(msg, params.url || ''); } }, icon.link(13), params.display_text || params.url || 'Open link'),
    ));
  } else if (Array.isArray(action.buttons) && action.buttons.length > 0) {
    const btns = el('div', { class: 'tpl-buttons' });
    for (const b of action.buttons) {
      const reply = b.reply || b;
      btns.appendChild(el('button', { type: 'button', class: 'tpl-btn', onClick: (ev) => { ev.stopPropagation(); handlers.onButtonReply?.(msg, reply); } }, reply.title || reply.id));
    }
    nodes.push(btns);
  } else if (Array.isArray(action.sections) && action.sections.length > 0) {
    nodes.push(el('div', { class: 'tpl-buttons' },
      el('button', { type: 'button', class: 'tpl-btn', onClick: (ev) => { ev.stopPropagation(); handlers.onOpenList?.(msg, action); } }, action.button || t('chat.openList')),
    ));
  }
  return nodes;
}

function renderMessageText(raw, className, channel) {
  if (channel === 'whatsapp') return renderWaRichText(raw, className);
  return el('span', { class: className }, String(raw ?? ''));
}

function buildBodyContent(msg, handlers, channel, nowMs) {
  if (msg.unsent) return [el('span', {}, t('chat.unsent'))];
  if (msg.type === 'call') return renderMessengerCallLine(msg, handlers);
  const nodes = [];
  if (msg.story) {
    const sb = renderStoryBanner(msg.story);
    if (sb) nodes.push(sb);
  }
  const multiImages = Array.isArray(msg.attachments) ? msg.attachments.filter((a) => a?.type === 'image' && a?.payload?.url) : [];
  if (msg.type === 'image' && multiImages.length > 1) {
    const row = el('div', { class: 'tpl-carousel-row' });
    for (const img of multiImages) {
      const src = safeUrl(img.payload.url);
      if (src) row.appendChild(el('img', { class: 'media-img', src, alt: 'Image', style: { maxWidth: '180px' }, onClick: (ev) => { ev.stopPropagation(); openLightbox(src, msg.media?.caption); } }));
    }
    nodes.push(row);
    if (msg.media?.caption) nodes.push(renderMessageText(msg.media.caption, 'media-caption', channel));
  } else if (msg.type === 'image' && msg.media) {
    const src = safeUrl(msg.media.url);
    if (src) {
      nodes.push(el('img', {
        class: 'media-img', src, alt: msg.media.caption || msg.media.filename || 'Image',
        onClick: (ev) => { ev.stopPropagation(); openLightbox(src, msg.media.caption); },
      }));
    }
    if (msg.media.caption) nodes.push(renderMessageText(msg.media.caption, 'media-caption', channel));
  } else if (msg.type === 'sticker') {
    const stickerAtt = Array.isArray(msg.attachments) ? msg.attachments.find((a) => a?.payload?.url) : null;
    const src = safeUrl(msg.media?.url || stickerAtt?.payload?.url || '');
    if (src) nodes.push(el('img', { class: 'sticker-img', src, alt: 'Sticker' }));
    else nodes.push(el('span', { class: 'muted' }, '[Sticker]'));
  } else if (msg.type === 'video' && msg.media) {
    const src = safeUrl(msg.media.url);
    if (src) nodes.push(el('video', { class: 'media-video', src, controls: true, onClick: (ev) => ev.stopPropagation() }));
    if (msg.media.caption) nodes.push(renderMessageText(msg.media.caption, 'media-caption', channel));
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
  } else if (msg.type === 'template' && (msg.template || msg.interactive)) {
    nodes.push(...renderTemplateContent(msg.template ? msg : { ...msg, template: msg.interactive }, handlers, nowMs));
  } else if (msg.type === 'interactive' && msg.interactive) {
    nodes.push(...renderInteractiveContent(msg, handlers, nowMs));
  } else if (msg.share) {
    nodes.push(el('div', { class: 'card-sub' }, `[${msg.share.kind || 'share'}]`));
    if (msg.share.url) nodes.push(el('div', { class: 'bubble-text' }, msg.share.url));
  } else if (msg.type === 'unsupported') {
    nodes.push(el('span', { class: 'bubble-text', style: { opacity: '0.9', fontStyle: 'italic' } }, t('chat.unsupported')));
  } else {
    const fallbackText = msg.text || msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title || '';
    if (fallbackText) nodes.push(renderMessageText(fallbackText, 'bubble-text', channel));
    else nodes.push(el('span', { class: 'bubble-text', style: { opacity: '0.9', fontStyle: 'italic' } }, messagePreview(msg, t)));
  }
  return nodes;
}

export function buildMessageRow({ entry, channel, business, byId, selectedId, showSeen, isNew, handlers, nowMs }) {
  const { msg, isFirst, isLast, isMid } = entry;
  const interType = String(msg.interactive?.type || '').toLowerCase();
  const tplObj = msg.template || (msg.type === 'template' ? msg.interactive : null);
  const quickReplies = extractQuickReplies(msg);
  const hasBtns = Boolean(
    (msg.type === 'template' && (
      (Array.isArray(tplObj?.buttons) && tplObj.buttons.length > 0)
      || tplObj?.call_permission_request
      || isChannelTemplate(tplObj)
    ))
    || (msg.type === 'interactive' && (
      Array.isArray(msg.interactive?.action?.buttons)
      || Array.isArray(msg.interactive?.action?.sections)
      || isChannelTemplate(msg.interactive)
      || ['cta_url', 'location_request_message', 'address_message', 'flow', 'call_permission_request'].includes(interType)
    ))
    || quickReplies.length > 0,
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
      el('span', { class: 'quote-text' }, channel === 'whatsapp' ? stripWaFormatting(messagePreview(target, t)) : messagePreview(target, t)),
    ));
  }
  for (const n of buildBodyContent(msg, handlers, channel, nowMs)) bubble.appendChild(n);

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
    // docs: business-messaging/messenger-platform/webhooks/webhook-events.md — Messenger has no unsend/is_deleted webhook.
    channel !== 'messenger' && msg.direction === 'in' && !msg.unsent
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

  if (quickReplies.length > 0 && !msg.unsent) {
    const qrRow = renderQuickRepliesRow(msg, quickReplies, handlers);
    if (qrRow) row.appendChild(qrRow);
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
