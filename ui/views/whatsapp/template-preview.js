// Live WhatsApp phone bubble preview reusing ui/components/bubbles.js + folded JSON request.
import { el, safeUrl } from '../../lib/dom.js';
import { prettyJson } from '../../lib/format.js';
import { copyToClipboard } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { buildMessageRow } from '../../components/bubbles.js';
import { icon } from '../../components/icons.js';
import { showToast } from '../../components/modals.js';
import { substituteVars } from './helpers.js';
import { waLabel } from './labels.js';

const NOOP_HANDLERS = {
  onSelect: () => {}, onJumpTo: () => {}, onReply: () => {}, onEdit: () => {},
  onUnsend: () => {}, onToggleReact: () => {}, onReact: () => {},
  onTemplateButton: () => {}, onButtonReply: () => {}, onOpenList: () => {}, onInfo: () => {},
};

function buildPreviewBubble(msg) {
  const entry = { msg, isFirst: true, isLast: true, isMid: false, showDay: false };
  return buildMessageRow({
    entry,
    channel: 'whatsapp',
    business: { id: 'preview', name: 'Business' },
    byId: new Map(),
    selectedId: '',
    showSeen: false,
    isNew: false,
    handlers: NOOP_HANDLERS,
  });
}

function buttonSignIcon(type) {
  const k = String(type || '').toUpperCase();
  if (k === 'URL') return icon.link(13);
  if (k === 'PHONE_NUMBER' || k === 'VOICE_CALL') return icon.call(13);
  if (k === 'COPY_CODE' || k === 'OTP') return icon.copy(13);
  if (k === 'FLOW') return icon.flow(13);
  if (k === 'QUICK_REPLY') return icon.reply(13);
  return null;
}

function buttonFallbackText(b) {
  const k = String(b.type || '').toUpperCase();
  if (b.text && String(b.text).trim()) return b.text;
  if (k === 'COPY_CODE' || k === 'OTP') return waLabel('COPY_CODE');
  return waLabel(k);
}

function normalizeButtons(buttons) {
  if (!Array.isArray(buttons)) return [];
  const visible = buttons.length > 3 ? buttons.slice(0, 2) : buttons;
  const out = visible.map((b) => ({ ...b, text: buttonFallbackText(b) }));
  if (buttons.length > 3) out.push({ type: 'QUICK_REPLY', text: t('wa.tpl.seeAllOptions') });
  return out;
}

export function renderTemplatePreview(state, jsonPayload) {
  const wrap = el('div', { class: 'wa-preview-col' });
  const stage = el('div', { class: 'phone-frame wa-phone-preview', dataset: { channel: 'whatsapp' } });
  const stream = el('div', { class: 'msg-stream wa-preview-stream' });
  stage.appendChild(stream);

  const now = Date.now();
  if (state.kind === 'auth') {
    const body = `123456 is your verification code.${state.authSecurity ? ` ${t('wa.tpl.authSecText')}` : ''}`;
    stream.appendChild(buildPreviewBubble({
      id: 'preview_auth', direction: 'out', type: 'template', at: now,
      template: {
        name: state.name || 'auth_otp',
        body,
        footer: state.authExpire > 0 ? t('wa.tpl.authExpText', { m: state.authExpire }) : '',
        buttons: state.otpType === 'ZERO_TAP' ? [] : [{ type: 'OTP', text: state.otpType === 'ONE_TAP' ? 'Autofill' : waLabel('COPY_CODE') }],
      },
    }));
  } else {
    const header = {};
    if (state.headerFormat === 'TEXT' && state.headerText) {
      header.text = substituteVars(state.headerText, state.paramFormat, state.headerExamples);
    } else if (state.headerFormat === 'IMAGE' && safeUrl(state.headerPreviewUrl)) {
      header.url = state.headerPreviewUrl;
    } else if (state.headerFormat && state.headerFormat !== 'NONE' && state.headerFormat !== 'TEXT') {
      header.text = `[${waLabel(state.headerFormat)}]`;
    }
    const rawBody = (state.body || '').trim();
    const ltoPrefix = state.kind === 'lto' ? `⏰ *${state.ltoText || 'Limited-time offer'}*${state.ltoHasExp ? ' · 23:59:12' : ''}${rawBody ? '\n\n' : ''}` : '';
    const bodyText = rawBody ? substituteVars(rawBody, state.paramFormat, state.bodyExamples) : '';
    const footerText = state.kind === 'lto' || state.kind === 'carousel' ? '' : (state.footer || '').trim();
    const buttons = state.kind === 'carousel' ? [] : normalizeButtons(state.buttons);
    const hasMainBubble = Boolean(Object.keys(header).length > 0 || ltoPrefix || bodyText || footerText || buttons.length > 0);
    if (hasMainBubble) {
      stream.appendChild(buildPreviewBubble({
        id: 'preview_main', direction: 'out', type: 'template', at: now,
        template: {
          name: state.name || 'template',
          header: Object.keys(header).length > 0 ? header : undefined,
          body: `${ltoPrefix}${bodyText}`,
          footer: footerText,
          buttons,
        },
      }));
    }

    if (state.kind === 'carousel' && Array.isArray(state.cards) && state.cards.length > 0) {
      const row = el('div', { class: 'wa-carousel-row' });
      for (const card of state.cards) {
        const src = safeUrl(card.previewUrl || '');
        const cBody = card.body ? substituteVars(card.body, state.paramFormat, card.bodyExamples || {}) : '';
        row.appendChild(el('div', { class: 'wa-carousel-card' },
          src
            ? el('div', { class: 'wa-bubble-media' }, el('img', { src, alt: waLabel(card.headerFormat || 'IMAGE') }))
            : el('div', { class: 'wa-bubble-media' }, waLabel(card.headerFormat || 'IMAGE')),
          cBody ? el('div', { class: 'wa-bubble-body-wrap' }, el('div', { class: 'wa-bubble-body' }, cBody)) : null,
          Array.isArray(card.buttons) && card.buttons.length > 0
            ? el('div', { class: 'wa-bubble-btns' }, card.buttons.map((b) => el('div', { class: 'wa-bubble-btn' }, buttonSignIcon(b.type), buttonFallbackText(b))))
            : null,
        ));
      }
      stream.appendChild(row);
    }
  }

  const copyBtn = el('button', {
    type: 'button', class: 'btn btn-sm',
    onClick: async (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      if (await copyToClipboard(prettyJson(jsonPayload))) showToast(t('chat.copied'), 'ok', 1500);
    },
  }, t('wa.copyJson'));

  const fold = el('details', { class: 'fold-json', open: false },
    el('summary', { class: 'fold-json-head' }, el('span', {}, t('wa.requestJson'))),
    el('div', { class: 'wa-fold-json-actions' }, copyBtn),
    el('pre', { class: 'code-block', style: { maxHeight: '320px' } }, prettyJson(jsonPayload)),
  );

  wrap.append(
    el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.tpl.preview'))),
    stage,
    fold,
  );
  return wrap;
}
