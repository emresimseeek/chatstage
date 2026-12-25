// Renderers for Messenger/Instagram templates, quick replies, story cards and multi-image attachments.
import { el, safeUrl } from '../lib/dom.js';
import { t } from '../i18n/index.js';
import { icon } from './icons.js';
import {
  getAudioCallButtonState,
  isMessengerAudioCallButton,
  renderCallingOptinTemplate,
  renderCallPromptTemplate,
} from './messenger-call-bubbles.js';
import { openLightbox } from './modals.js';

function buttonIcon(type) {
  const lower = String(type || '').toLowerCase();
  if (lower === 'web_url' || lower === 'url') return icon.link(13);
  if (lower === 'phone_number' || lower === 'voice_call' || lower === 'audio_call') return icon.call(13);
  if (lower === 'postback') return icon.reply(13);
  return null;
}

export function handleChannelButtonTap(msg, b, handlers, nowMs = Date.now()) {
  const bType = String(b?.type || '').toLowerCase();
  const label = b?.title || b?.text || b?.type || 'Button';
  if (bType === 'audio_call') {
    if (getAudioCallButtonState(msg, b, nowMs).expired) return;
    handlers.onCallBusiness?.(false);
  } else if ((bType === 'web_url' || bType === 'url') && b?.url) {
    handlers.onUrlClick?.(msg, b.url);
  } else if (bType === 'phone_number' && (b?.payload || b?.phone_number)) {
    handlers.onInfo?.(t('chat.phoneInfo', { phone: b.payload || b.phone_number }));
  } else if (bType === 'postback') {
    handlers.onPostback?.(msg, { title: label, payload: String(b?.payload ?? label) });
  } else {
    handlers.onTemplateButton?.(msg, b, label);
  }
}

function renderButtons(msg, buttons, handlers, nowMs = Date.now()) {
  if (!Array.isArray(buttons) || buttons.length === 0) return null;
  const wrap = el('div', { class: 'tpl-buttons' });
  for (const b of buttons) {
    if (isMessengerAudioCallButton(b)) {
      const info = getAudioCallButtonState(msg, b, nowMs);
      wrap.appendChild(el('button', {
        type: 'button',
        class: 'tpl-btn',
        disabled: info.expired,
        title: info.title,
        onClick: (ev) => { ev.stopPropagation(); handleChannelButtonTap(msg, b, handlers, nowMs); },
      }, buttonIcon(b?.type), info.label));
      continue;
    }
    const label = b?.title || b?.text || b?.type || 'Button';
    wrap.appendChild(el('button', {
      type: 'button',
      class: 'tpl-btn',
      onClick: (ev) => { ev.stopPropagation(); handleChannelButtonTap(msg, b, handlers, nowMs); },
    }, buttonIcon(b?.type), label));
  }
  return wrap;
}

function renderGenericCards(msg, elements, handlers, nowMs = Date.now()) {
  const row = el('div', { class: 'tpl-carousel-row' });
  for (const item of elements || []) {
    const cardNodes = [];
    const imgSrc = safeUrl(item?.image_url || '');
    if (imgSrc) {
      cardNodes.push(el('img', {
        class: 'media-img',
        src: imgSrc,
        alt: item?.title || 'Card',
        onClick: (ev) => { ev.stopPropagation(); openLightbox(imgSrc, item?.title); },
      }));
    }
    if (item?.title) cardNodes.push(el('div', { class: 'tpl-header' }, item.title));
    if (item?.subtitle) cardNodes.push(el('div', { class: 'card-sub' }, item.subtitle));
    const btns = renderButtons(msg, item?.buttons, handlers, nowMs);
    if (btns) cardNodes.push(btns);
    row.appendChild(el('div', { class: 'tpl-carousel-card' }, cardNodes));
  }
  return [row];
}

function renderReceipt(tpl) {
  const nodes = [
    el('div', { class: 'tpl-header' }, `Receipt #${tpl.order_number || ''}`),
    tpl.recipient_name ? el('div', { class: 'card-sub' }, tpl.recipient_name) : null,
  ];
  for (const item of Array.isArray(tpl.elements) ? tpl.elements : []) {
    nodes.push(el('div', { class: 'card-sub' }, `${item.quantity ? `${item.quantity}x ` : ''}${item.title || ''} ${item.price !== undefined ? `${item.price} ${tpl.currency || ''}`.trim() : ''}`.trim()));
  }
  if (tpl.summary?.total_cost !== undefined) {
    nodes.push(el('div', { class: 'tpl-header' }, `Total: ${tpl.summary.total_cost} ${tpl.currency || ''}`.trim()));
  }
  return nodes.filter(Boolean);
}

function renderImageGrid(msg, tpl, handlers) {
  const el0 = tpl.elements?.[0] || {};
  const nodes = [];
  if (Array.isArray(el0.images) && el0.images.length > 0) {
    const grid = el('div', { class: 'tpl-carousel-row' });
    for (const img of el0.images) {
      const src = safeUrl(img?.url || '');
      if (src) grid.appendChild(el('img', { class: 'media-img', src, alt: el0.title || 'Image', style: { maxWidth: '120px' } }));
    }
    nodes.push(grid);
  }
  if (el0.title) nodes.push(el('div', { class: 'tpl-header' }, el0.title));
  if (el0.subtitle) nodes.push(el('div', { class: 'card-sub' }, el0.subtitle));
  const btns = renderButtons(msg, el0.buttons, handlers);
  if (btns) nodes.push(btns);
  return nodes;
}

export function isChannelTemplate(tpl) {
  return Boolean(tpl && typeof tpl.template_type === 'string');
}

export function renderChannelTemplate(msg, tpl, handlers, nowMs = Date.now()) {
  const type = String(tpl.template_type || '').toLowerCase();
  if (type === 'calling_optin') return renderCallingOptinTemplate(msg, tpl, handlers);
  if (type === 'call_prompt') return renderCallPromptTemplate(msg, tpl, handlers, nowMs);
  if (type === 'button') {
    const nodes = [];
    if (tpl.text) nodes.push(el('div', { class: 'bubble-text' }, tpl.text));
    const btns = renderButtons(msg, tpl.buttons, handlers, nowMs);
    if (btns) nodes.push(btns);
    return nodes;
  }
  if (type === 'generic') {
    return renderGenericCards(msg, tpl.elements, handlers, nowMs);
  }
  if (type === 'media') {
    const el0 = tpl.elements?.[0] || {};
    const nodes = [];
    const src = safeUrl(el0.url || '');
    if (src) {
      nodes.push(el0.media_type === 'video'
        ? el('video', { class: 'media-video', src, controls: true, onClick: (ev) => ev.stopPropagation() })
        : el('img', { class: 'media-img', src, alt: 'Media' }));
    } else if (el0.attachment_id) {
      nodes.push(el('div', { class: 'card-sub' }, `[${el0.media_type || 'media'} #${el0.attachment_id}]`));
    }
    const btns = renderButtons(msg, el0.buttons, handlers);
    if (btns) nodes.push(btns);
    return nodes;
  }
  if (type === 'receipt') return renderReceipt(tpl);
  if (type === 'coupon') {
    const nodes = [];
    if (tpl.title) nodes.push(el('div', { class: 'tpl-header' }, tpl.title));
    if (tpl.subtitle) nodes.push(el('div', { class: 'card-sub' }, tpl.subtitle));
    if (tpl.coupon_code) {
      nodes.push(el('button', {
        type: 'button',
        class: 'tpl-btn',
        onClick: (ev) => {
          ev.stopPropagation();
          if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(String(tpl.coupon_code)).catch(() => {});
          handlers.onInfo?.(t('chat.copiedCode', { code: tpl.coupon_code }));
        },
      }, icon.copy(13), tpl.coupon_code));
    }
    if (tpl.coupon_url) {
      nodes.push(el('button', {
        type: 'button',
        class: 'tpl-btn',
        onClick: (ev) => { ev.stopPropagation(); handlers.onUrlClick?.(msg, tpl.coupon_url); },
      }, icon.link(13), tpl.coupon_url));
    }
    return nodes;
  }
  if (type === 'image_grid') return renderImageGrid(msg, tpl, handlers);
  if (type === 'product') {
    return (tpl.elements || []).map((p) => el('div', { class: 'card-sub' }, `[Product #${p.id || ''}]`));
  }
  if (type === 'customer_feedback') {
    return [
      tpl.title ? el('div', { class: 'tpl-header' }, tpl.title) : null,
      tpl.subtitle ? el('div', { class: 'card-sub' }, tpl.subtitle) : null,
      tpl.button_title ? el('div', { class: 'tpl-buttons' }, el('button', { type: 'button', class: 'tpl-btn', onClick: (ev) => { ev.stopPropagation(); handlers.onInfo?.(tpl.button_title); } }, tpl.button_title)) : null,
    ].filter(Boolean);
  }
  return [el('div', { class: 'card-sub' }, `[Template: ${type}]`)];
}

export function extractQuickReplies(msg) {
  if (Array.isArray(msg?.quick_replies) && msg.quick_replies.length > 0) return msg.quick_replies;
  if (Array.isArray(msg?.interactive?.quick_replies) && msg.interactive.quick_replies.length > 0) return msg.interactive.quick_replies;
  return [];
}

export function renderQuickRepliesRow(msg, quickReplies, handlers) {
  if (!Array.isArray(quickReplies) || quickReplies.length === 0) return null;
  const row = el('div', { class: 'quick-replies-row' });
  for (const qr of quickReplies) {
    const contentType = String(qr?.content_type || 'text').toLowerCase();
    const label = contentType === 'location'
      ? (qr?.title || t('chat.sendLocation'))
      : contentType === 'user_phone_number'
        ? (qr?.title || 'Share phone')
        : contentType === 'user_email'
          ? (qr?.title || 'Share email')
          : (qr?.title || String(qr?.payload ?? 'Reply'));
    const payload = contentType === 'user_phone_number'
      ? '+15550100999'
      : contentType === 'user_email'
        ? 'customer@example.invalid'
        : String(qr?.payload ?? label);
    row.appendChild(el('button', {
      type: 'button',
      class: 'qr-chip',
      onClick: (ev) => {
        ev.stopPropagation();
        if (contentType === 'location') {
          handlers.onLocationRequest?.(msg);
          return;
        }
        handlers.onQuickReply?.(msg, { title: contentType === 'text' ? label : payload, payload });
      },
    }, label));
  }
  return row;
}

export function renderStoryBanner(story) {
  if (!story) return null;
  const nodes = [el('div', { class: 'card-sub' }, story.kind === 'mention' ? 'Story mention' : 'Story reply')];
  const src = safeUrl(story.url || '');
  if (src) nodes.push(el('img', { class: 'media-img', src, alt: 'Story' }));
  return el('div', { class: 'story-card' }, nodes);
}
