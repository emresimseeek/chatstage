// Button list editor and carousel card editor for the WhatsApp template editor.
import { el } from '../../lib/dom.js';
import { t } from '../../i18n/index.js';
import { buildSelect } from './helpers.js';
import { BUTTON_TYPES, checkButtonLimits } from './template-editor-payload.js';

export function renderButtonsEditor({ state, markDirty, renderForm }) {
  const host = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });
  const warns = checkButtonLimits(state.buttons);
  if (warns.includes('grouping')) host.appendChild(el('div', { class: 'wa-warn-line' }, t('wa.tpl.btnOrderWarn')));
  if (warns.includes('limit')) host.appendChild(el('div', { class: 'wa-warn-line' }, t('wa.tpl.btnMaxWarn')));

  state.buttons.forEach((b, idx) => {
    const swap = (delta) => {
      const next = idx + delta;
      [state.buttons[next], state.buttons[idx]] = [state.buttons[idx], state.buttons[next]];
      markDirty();
      renderForm();
    };
    const card = el('div', { class: 'wa-btn-card' },
      el('div', { class: 'wa-btn-card-head' },
        el('span', { class: 'wa-btn-card-title' }, `${idx + 1}. ${b.type}`),
        el('div', { class: 'wa-row-actions' },
          buildSelect(BUTTON_TYPES, b.type, (v) => { state.buttons[idx] = { type: v, text: b.text || '' }; markDirty(); renderForm(); }),
          el('button', { type: 'button', class: 'btn btn-sm', disabled: idx === 0, onClick: () => swap(-1) }, t('wa.tpl.moveUp')),
          el('button', { type: 'button', class: 'btn btn-sm', disabled: idx === state.buttons.length - 1, onClick: () => swap(1) }, t('wa.tpl.moveDown')),
          el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: () => { state.buttons.splice(idx, 1); markDirty(); renderForm(); } }, t('chat.delete')),
        ),
      ),
      b.type === 'COPY_CODE'
        ? el('input', { type: 'text', class: 'input', value: b.codeEx || '', placeholder: t('wa.tpl.btnCodeEx'), onInput: (ev) => { b.codeEx = ev.target.value; markDirty(); } })
        : el('input', { type: 'text', class: 'input', value: b.text || '', placeholder: t('wa.tpl.btnText'), onInput: (ev) => { b.text = ev.target.value; markDirty(); } }),
      b.type === 'URL' ? el('div', { class: 'wa-grid-2' },
        el('input', { type: 'url', class: 'input', value: b.url || '', placeholder: t('wa.tpl.btnUrl'), onInput: (ev) => { b.url = ev.target.value; markDirty(); } }),
        el('input', { type: 'text', class: 'input', value: b.urlEx || '', placeholder: t('wa.tpl.btnUrlEx'), onInput: (ev) => { b.urlEx = ev.target.value; markDirty(); } }),
      ) : null,
      b.type === 'PHONE_NUMBER' ? el('input', { type: 'text', class: 'input', value: b.phone_number || '', placeholder: t('wa.tpl.btnPhone'), onInput: (ev) => { b.phone_number = ev.target.value; markDirty(); } }) : null,
      b.type === 'FLOW' ? el('input', { type: 'text', class: 'input', value: b.flow_id || '', placeholder: t('wa.tpl.btnFlowId'), onInput: (ev) => { b.flow_id = ev.target.value; markDirty(); } }) : null,
    );
    host.appendChild(card);
  });
  return host;
}

export function renderCarouselEditor({ state, markDirty, renderForm, doUpload }) {
  const box = el('div', { class: 'wa-section' },
    el('div', { class: 'wa-section-head' },
      el('span', {}, t('wa.tpl.carouselCards')),
      el('button', { type: 'button', class: 'btn btn-sm', disabled: state.cards.length >= 10, onClick: () => {
        state.cards.push({ headerFormat: 'IMAGE', headerHandle: '', previewUrl: '', body: '', buttons: [{ type: 'QUICK_REPLY', text: 'Select' }] });
        markDirty(); renderForm();
      } }, t('wa.tpl.addCard')),
    ),
  );
  state.cards.forEach((c, idx) => {
    const fileIn = el('input', { type: 'file', hidden: true, accept: c.headerFormat === 'VIDEO' ? 'video/*' : 'image/*', onChange: (ev) => void doUpload(ev.target.files?.[0], c) });
    const upBtn = el('button', { type: 'button', class: 'btn btn-sm', onClick: () => fileIn.click() }, t('wa.tpl.headerUpload'));
    box.appendChild(el('div', { class: 'wa-btn-card' },
      el('div', { class: 'wa-btn-card-head' },
        el('span', { class: 'wa-btn-card-title' }, `Card ${idx + 1}`),
        el('button', { type: 'button', class: 'btn btn-danger btn-sm', disabled: state.cards.length <= 2, onClick: () => { state.cards.splice(idx, 1); markDirty(); renderForm(); } }, t('chat.delete')),
      ),
      el('div', { class: 'wa-inline' },
        fileIn,
        buildSelect(['IMAGE', 'VIDEO'], c.headerFormat, (v) => { c.headerFormat = v; markDirty(); renderForm(); }),
        upBtn,
      ),
      el('input', { type: 'text', class: 'input', value: c.headerHandle || '', placeholder: t('wa.tpl.headerHandle'), onInput: (ev) => { c.headerHandle = ev.target.value; markDirty(); } }),
      el('input', { type: 'text', class: 'input', value: c.body || '', placeholder: t('wa.tpl.cardBody'), onInput: (ev) => { c.body = ev.target.value; markDirty(); } }),
    ));
  });
  return box;
}
