// Live WhatsApp phone bubble preview and copyable JSON request pane for template editor.
import { el, safeUrl } from '../../lib/dom.js';
import { prettyJson } from '../../lib/format.js';
import { copyToClipboard } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { showToast } from '../../components/modals.js';
import { renderWaFormattedText, substituteVars } from './helpers.js';

function renderButtons(buttons) {
  if (!Array.isArray(buttons) || buttons.length === 0) return null;
  const visible = buttons.length > 3 ? buttons.slice(0, 2) : buttons;
  const nodes = visible.map((b) => {
    const label = b.text || (b.type === 'COPY_CODE' ? 'Copy code' : b.type === 'OTP' ? 'Copy code' : b.type);
    const prefix = b.type === 'URL' ? '↗ ' : b.type === 'PHONE_NUMBER' ? '☎ ' : b.type === 'COPY_CODE' || b.type === 'OTP' ? '⧉ ' : b.type === 'VOICE_CALL' ? '✆ ' : '';
    return el('div', { class: 'wa-bubble-btn' }, `${prefix}${label}`);
  });
  if (buttons.length > 3) {
    nodes.push(el('div', { class: 'wa-bubble-btn' }, `☰ ${t('wa.tpl.seeAllOptions')}`));
  }
  return el('div', { class: 'wa-bubble-btns' }, nodes);
}

function renderMediaSlot(format, previewUrl) {
  const safe = safeUrl(previewUrl);
  if (format === 'IMAGE' && safe) {
    return el('div', { class: 'wa-bubble-media' }, el('img', { src: safe, alt: 'Header preview' }));
  }
  const label = format === 'LOCATION' ? 'Location map preview' : `${format} header`;
  return el('div', { class: 'wa-bubble-media' }, label);
}

export function renderTemplatePreview(state, jsonPayload) {
  const wrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '16px' } });
  const stage = el('div', { class: 'wa-phone-stage' });
  const bodyWrap = el('div', { class: 'wa-bubble-body-wrap' });
  const bubble = el('div', { class: 'wa-bubble-card' });

  if (state.kind === 'auth') {
    const bodyText = el('div', { class: 'wa-bubble-body' });
    const base = `123456 is your verification code.${state.authSecurity ? ` ${t('wa.tpl.authSecText')}` : ''}`;
    renderWaFormattedText(base, bodyText);
    bodyWrap.appendChild(bodyText);
    if (state.authExpire > 0) {
      bodyWrap.appendChild(el('div', { class: 'wa-bubble-foot' }, t('wa.tpl.authExpText', { m: state.authExpire })));
    }
    bodyWrap.appendChild(el('div', { class: 'wa-bubble-time' }, '12:40'));
    bubble.appendChild(bodyWrap);
    if (state.otpType !== 'ZERO_TAP') {
      bubble.appendChild(renderButtons([{ type: 'OTP', text: state.otpType === 'ONE_TAP' ? 'Autofill' : 'Copy code' }]));
    }
    stage.appendChild(bubble);
  } else if (state.kind === 'carousel') {
    const bodyText = el('div', { class: 'wa-bubble-body' });
    renderWaFormattedText(substituteVars(state.body, state.paramFormat, state.bodyExamples), bodyText);
    bodyWrap.append(bodyText, el('div', { class: 'wa-bubble-time' }, '12:40'));
    bubble.appendChild(bodyWrap);
    stage.appendChild(bubble);
    const row = el('div', { class: 'wa-carousel-row' });
    for (const card of state.cards || []) {
      const cNode = el('div', { class: 'wa-carousel-card' },
        renderMediaSlot(card.headerFormat || 'IMAGE', card.previewUrl || ''),
        card.body ? el('div', { class: 'wa-bubble-body-wrap' }, renderWaFormattedText(card.body, el('div', { class: 'wa-bubble-body' }))) : null,
        renderButtons(card.buttons || []),
      );
      row.appendChild(cNode);
    }
    stage.appendChild(row);
  } else {
    if (state.headerFormat !== 'NONE' && state.headerFormat !== 'TEXT') {
      bubble.appendChild(renderMediaSlot(state.headerFormat, state.headerPreviewUrl || ''));
    }
    if (state.kind === 'lto') {
      bubble.appendChild(el('div', { class: 'wa-bubble-lto' },
        el('span', {}, state.ltoText || 'Limited-time offer'),
        state.ltoHasExp ? el('span', { class: 'mono' }, '23:59:12') : null,
      ));
    }
    if (state.headerFormat === 'TEXT' && state.headerText) {
      const h = el('div', { class: 'wa-bubble-head-text' });
      h.textContent = substituteVars(state.headerText, state.paramFormat, state.headerExamples);
      bodyWrap.appendChild(h);
    }
    const b = el('div', { class: 'wa-bubble-body' });
    renderWaFormattedText(substituteVars(state.body || ' ', state.paramFormat, state.bodyExamples), b);
    bodyWrap.appendChild(b);
    if (state.kind !== 'lto' && state.footer) {
      bodyWrap.appendChild(el('div', { class: 'wa-bubble-foot' }, state.footer));
    }
    bodyWrap.appendChild(el('div', { class: 'wa-bubble-time' }, '12:40'));
    bubble.appendChild(bodyWrap);
    const btnNode = renderButtons(state.buttons);
    if (btnNode) bubble.appendChild(btnNode);
    stage.appendChild(bubble);
  }

  const jsonBox = el('div', { class: 'wa-section' },
    el('div', { class: 'wa-section-head' },
      el('span', {}, t('wa.requestJson')),
      el('button', {
        type: 'button',
        class: 'btn btn-sm',
        onClick: async () => {
          const ok = await copyToClipboard(prettyJson(jsonPayload));
          if (ok) showToast(t('chat.copied'), 'ok', 1500);
        },
      }, t('wa.copyJson')),
    ),
    el('pre', { class: 'code-block', style: { maxHeight: '340px' } }, prettyJson(jsonPayload)),
  );

  wrap.append(
    el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.tpl.preview'))),
    stage,
    jsonBox,
  );
  return wrap;
}
