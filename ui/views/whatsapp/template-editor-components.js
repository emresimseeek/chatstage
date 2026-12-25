// Button list editor and carousel card editor (with media thumbnails, variables & synced card buttons).
import { clear, el, safeUrl } from '../../lib/dom.js';
import { t } from '../../i18n/index.js';
import { buildSelect, extractTemplateVars } from './helpers.js';
import { waLabel } from './labels.js';
import { BUTTON_TYPES, CAROUSEL_BUTTON_TYPES, checkButtonLimits } from './template-editor-payload.js';

function buttonLabelPlaceholder(type) {
  return t(`wa.tpl.btnPh.${type}`) || t('wa.tpl.btnText');
}

export function renderMediaUploadSlot({ format, handle, previewUrl, onPickFile, onClear, onHandleInput }) {
  const fileIn = el('input', {
    type: 'file', hidden: true, accept: format === 'VIDEO' ? 'video/*' : format === 'IMAGE' ? 'image/*' : undefined,
    onChange: (ev) => onPickFile(ev.target.files?.[0]),
  });
  const src = safeUrl(previewUrl || '');
  if (src && format === 'IMAGE') {
    return el('div', { class: 'wa-media-thumb-row' },
      fileIn,
      el('img', { class: 'wa-media-thumb', src, alt: waLabel(format) }),
      el('div', { class: 'wa-inline' },
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => fileIn.click() }, t('wa.tpl.replaceMedia')),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: onClear }, t('wa.num.remove')),
      ),
    );
  }
  if (handle && format !== 'IMAGE') {
    return el('div', { class: 'wa-media-thumb-row' },
      fileIn,
      el('div', { class: 'wa-media-thumb-box' }, waLabel(format)),
      el('div', { class: 'wa-inline' },
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => fileIn.click() }, t('wa.tpl.replaceMedia')),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: onClear }, t('wa.num.remove')),
      ),
    );
  }
  return el('div', { class: 'wa-inline' },
    fileIn,
    el('button', { type: 'button', class: 'btn btn-sm', onClick: () => fileIn.click() }, t('wa.tpl.headerUpload')),
    onHandleInput ? el('input', { type: 'text', class: 'input mono', style: { flex: '1', minWidth: '150px' }, value: handle || '', placeholder: t('wa.tpl.headerHandleOpt'), onInput: (ev) => onHandleInput(ev.target.value) }) : null,
  );
}

export function renderButtonsEditor({ state, markDirty, renderForm }) {
  const host = el('div', { class: 'wa-stack-md' });
  const warns = checkButtonLimits(state.buttons);
  if (warns.includes('grouping')) host.appendChild(el('div', { class: 'wa-warn-line' }, t('wa.tpl.btnOrderWarn')));
  if (warns.includes('limit')) host.appendChild(el('div', { class: 'wa-warn-line' }, t('wa.tpl.btnMaxWarn')));

  state.buttons.forEach((b, idx) => {
    const swap = (delta) => {
      const next = idx + delta;
      [state.buttons[next], state.buttons[idx]] = [state.buttons[idx], state.buttons[next]];
      markDirty('buttons'); renderForm();
    };
    const card = el('div', { class: 'wa-btn-card' },
      el('div', { class: 'wa-btn-card-head' },
        el('span', { class: 'wa-btn-card-title' }, `${idx + 1}. ${waLabel(b.type)}`),
        el('div', { class: 'wa-row-actions' },
          buildSelect(BUTTON_TYPES, b.type, (v) => {
            state.buttons[idx] = { type: v, text: '' };
            markDirty('buttons'); renderForm();
          }, waLabel),
          el('button', { type: 'button', class: 'btn btn-sm', disabled: idx === 0, onClick: () => swap(-1) }, t('wa.tpl.moveUp')),
          el('button', { type: 'button', class: 'btn btn-sm', disabled: idx === state.buttons.length - 1, onClick: () => swap(1) }, t('wa.tpl.moveDown')),
          el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: () => { state.buttons.splice(idx, 1); markDirty('buttons'); renderForm(); } }, t('chat.delete')),
        ),
      ),
      b.type === 'COPY_CODE'
        ? el('input', { type: 'text', class: 'input', value: b.codeEx || '', placeholder: t('wa.tpl.btnCodeEx'), onInput: (ev) => { b.codeEx = ev.target.value; markDirty('buttons'); } })
        : el('input', { type: 'text', class: 'input', value: b.text || '', placeholder: buttonLabelPlaceholder(b.type), onInput: (ev) => { b.text = ev.target.value; markDirty('buttons'); } }),
      b.type === 'URL' ? el('div', { class: 'wa-grid-2' },
        el('input', { type: 'url', class: 'input', value: b.url || '', placeholder: t('wa.tpl.btnUrl'), onInput: (ev) => { b.url = ev.target.value; markDirty('buttons'); } }),
        el('input', { type: 'text', class: 'input', value: b.urlEx || '', placeholder: t('wa.tpl.btnUrlEx'), onInput: (ev) => { b.urlEx = ev.target.value; markDirty('buttons'); } }),
      ) : null,
      b.type === 'PHONE_NUMBER' ? el('input', { type: 'text', class: 'input', value: b.phone_number || '', placeholder: t('wa.tpl.btnPhone'), onInput: (ev) => { b.phone_number = ev.target.value; markDirty('buttons'); } }) : null,
      b.type === 'FLOW' ? el('input', { type: 'text', class: 'input', value: b.flow_id || '', placeholder: t('wa.tpl.btnFlowId'), onInput: (ev) => { b.flow_id = ev.target.value; markDirty('buttons'); } }) : null,
    );
    host.appendChild(card);
  });
  return host;
}

function renderCardBodyExamples(card, paramFormat, examplesHost, markDirty) {
  clear(examplesHost);
  const vars = extractTemplateVars(card.body || '', paramFormat);
  if (vars.length === 0) { examplesHost.hidden = true; return; }
  examplesHost.hidden = false;
  if (!card.bodyExamples) card.bodyExamples = {};
  examplesHost.appendChild(el('div', { class: 'wa-examples-title' }, t('wa.tpl.examples')));
  for (const v of vars) {
    examplesHost.appendChild(el('label', { class: 'field-label' }, `{{${v}}}`,
      el('input', {
        type: 'text', class: 'input', value: card.bodyExamples[v] || '',
        placeholder: t('wa.tpl.examplePlaceholder', { name: v }),
        onInput: (ev) => { card.bodyExamples[v] = ev.target.value; markDirty(); },
      }),
    ));
  }
}

export function renderCarouselEditor({ state, markDirty, renderForm, doUpload }) {
  const firstBtns = Array.isArray(state.cards[0]?.buttons) ? state.cards[0].buttons : [];
  const syncCardButtonTypes = (mutate) => {
    mutate();
    markDirty(); renderForm();
  };

  const box = el('div', { class: 'wa-section' },
    el('div', { class: 'wa-section-head' },
      el('span', {}, t('wa.tpl.carouselCards')),
      el('button', { type: 'button', class: 'btn btn-sm', disabled: state.cards.length >= 10, onClick: () => {
        const btns = firstBtns.map((b) => ({ type: b.type, text: '' }));
        state.cards.push({ headerFormat: 'IMAGE', headerHandle: '', previewUrl: '', body: '', bodyExamples: {}, buttons: btns });
        markDirty(); renderForm();
      } }, t('wa.tpl.addCard')),
    ),
    el('span', { class: 'inline-hint' }, t('wa.tpl.carouselBtnSyncHint')),
  );

  state.cards.forEach((c, idx) => {
    if (!Array.isArray(c.buttons)) c.buttons = [];
    if (!c.bodyExamples) c.bodyExamples = {};
    const bodyIn = el('input', { type: 'text', class: 'input', value: c.body || '', placeholder: t('wa.tpl.cardBody') });
    const exHost = el('div', { class: 'wa-examples-col' });
    bodyIn.addEventListener('input', () => {
      c.body = bodyIn.value;
      markDirty();
      renderCardBodyExamples(c, state.paramFormat, exHost, markDirty);
    });
    renderCardBodyExamples(c, state.paramFormat, exHost, markDirty);

    const cardBtns = el('div', { class: 'wa-card-btns' },
      el('div', { class: 'wa-btn-card-head' },
        el('span', { class: 'wa-examples-title' }, t('wa.tpl.buttons')),
        el('button', {
          type: 'button', class: 'btn btn-sm', disabled: c.buttons.length >= 2,
          onClick: () => syncCardButtonTypes(() => {
            for (const card of state.cards) {
              if (!Array.isArray(card.buttons)) card.buttons = [];
              if (card.buttons.length < 2) card.buttons.push({ type: 'QUICK_REPLY', text: '' });
            }
          }),
        }, t('wa.tpl.addButton')),
      ),
      ...c.buttons.map((b, bIdx) => el('div', { class: 'wa-stack-md', style: { gap: '6px' } },
        el('div', { class: 'wa-inline' },
          buildSelect(CAROUSEL_BUTTON_TYPES, b.type || 'QUICK_REPLY', (v) => syncCardButtonTypes(() => {
            for (const card of state.cards) {
              if (card.buttons?.[bIdx]) card.buttons[bIdx] = { type: v, text: '' };
            }
          }), waLabel),
          el('input', {
            type: 'text', class: 'input', style: { flex: '1', minWidth: '120px' },
            value: b.text || '', placeholder: buttonLabelPlaceholder(b.type || 'QUICK_REPLY'),
            onInput: (ev) => { b.text = ev.target.value; markDirty(); },
          }),
          el('button', {
            type: 'button', class: 'btn btn-danger btn-sm',
            onClick: () => syncCardButtonTypes(() => {
              for (const card of state.cards) card.buttons?.splice(bIdx, 1);
            }),
          }, t('wa.num.remove')),
        ),
        b.type === 'URL' ? el('div', { class: 'wa-grid-2' },
          el('input', { type: 'url', class: 'input', value: b.url || '', placeholder: t('wa.tpl.btnUrl'), onInput: (ev) => { b.url = ev.target.value; markDirty(); } }),
          el('input', { type: 'text', class: 'input', value: b.urlEx || '', placeholder: t('wa.tpl.btnUrlEx'), onInput: (ev) => { b.urlEx = ev.target.value; markDirty(); } }),
        ) : null,
        b.type === 'PHONE_NUMBER' ? el('input', { type: 'text', class: 'input', value: b.phone_number || '', placeholder: t('wa.tpl.btnPhone'), onInput: (ev) => { b.phone_number = ev.target.value; markDirty(); } }) : null,
      )),
    );

    box.appendChild(el('div', { class: 'wa-btn-card' },
      el('div', { class: 'wa-btn-card-head' },
        el('span', { class: 'wa-btn-card-title' }, t('wa.tpl.cardN', { n: idx + 1 })),
        el('div', { class: 'wa-row-actions' },
          buildSelect(['IMAGE', 'VIDEO'], c.headerFormat, (v) => { c.headerFormat = v; c.previewUrl = ''; c.headerHandle = ''; markDirty(); renderForm(); }, waLabel),
          el('button', { type: 'button', class: 'btn btn-danger btn-sm', disabled: state.cards.length <= 2, onClick: () => { state.cards.splice(idx, 1); markDirty(); renderForm(); } }, t('chat.delete')),
        ),
      ),
      renderMediaUploadSlot({
        format: c.headerFormat,
        handle: c.headerHandle,
        previewUrl: c.previewUrl,
        onPickFile: (f) => void doUpload(f, c),
        onClear: () => { c.headerHandle = ''; c.previewUrl = ''; markDirty(); renderForm(); },
        onHandleInput: (v) => { c.headerHandle = v; markDirty(); },
      }),
      el('div', { class: 'wa-inline' },
        bodyIn,
        el('button', {
          type: 'button', class: 'btn btn-sm',
          onClick: () => {
            const ex = extractTemplateVars(c.body || '', state.paramFormat);
            const tok = state.paramFormat === 'NAMED' ? `{{var_${ex.length + 1}}}` : `{{${ex.length + 1}}}`;
            c.body = `${c.body || ''}${c.body ? ' ' : ''}${tok}`;
            bodyIn.value = c.body;
            renderCardBodyExamples(c, state.paramFormat, exHost, markDirty);
            markDirty();
          },
        }, `+ ${t('wa.tpl.insertVar')}`),
      ),
      exHost,
      cardBtns,
    ));
  });
  return box;
}
