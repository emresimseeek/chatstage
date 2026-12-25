// Button list editor and carousel card editor (with media thumbnails, variables & synced card buttons).
import { clear, el, safeUrl } from '../../lib/dom.js';
import { t } from '../../i18n/index.js';
import { button } from '../../components/kit.js';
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
        button({ label: t('wa.tpl.replaceMedia'), variant: 'quiet', size: 'sm', onClick: () => fileIn.click() }),
        button({ label: t('wa.num.remove'), variant: 'quiet', size: 'sm', onClick: onClear }),
      ),
    );
  }
  if (handle && format !== 'IMAGE') {
    return el('div', { class: 'wa-media-thumb-row' },
      fileIn,
      el('div', { class: 'wa-media-thumb-box' }, waLabel(format)),
      el('div', { class: 'wa-inline' },
        button({ label: t('wa.tpl.replaceMedia'), variant: 'quiet', size: 'sm', onClick: () => fileIn.click() }),
        button({ label: t('wa.num.remove'), variant: 'quiet', size: 'sm', onClick: onClear }),
      ),
    );
  }
  return el('div', { class: 'wa-inline' },
    fileIn,
    button({ label: t('wa.tpl.headerUpload'), variant: 'quiet', size: 'sm', onClick: () => fileIn.click() }),
    onHandleInput ? el('input', { type: 'text', class: 'k-input k-mono wa-grow', value: handle || '', placeholder: t('wa.tpl.headerHandleOpt'), onInput: (ev) => onHandleInput(ev.target.value) }) : null,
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
          button({ label: t('wa.tpl.moveUp'), variant: 'quiet', size: 'sm', disabled: idx === 0, onClick: () => swap(-1) }),
          button({ label: t('wa.tpl.moveDown'), variant: 'quiet', size: 'sm', disabled: idx === state.buttons.length - 1, onClick: () => swap(1) }),
          button({ label: t('chat.delete'), variant: 'danger', size: 'sm', onClick: () => { state.buttons.splice(idx, 1); markDirty('buttons'); renderForm(); } }),
        ),
      ),
      b.type === 'COPY_CODE'
        ? el('input', { type: 'text', class: 'k-input', value: b.codeEx || '', placeholder: t('wa.tpl.btnCodeEx'), onInput: (ev) => { b.codeEx = ev.target.value; markDirty('buttons'); } })
        : el('input', { type: 'text', class: 'k-input', value: b.text || '', placeholder: buttonLabelPlaceholder(b.type), onInput: (ev) => { b.text = ev.target.value; markDirty('buttons'); } }),
      b.type === 'URL' ? el('div', { class: 'wa-grid-2' },
        el('input', { type: 'url', class: 'k-input', value: b.url || '', placeholder: t('wa.tpl.btnUrl'), onInput: (ev) => { b.url = ev.target.value; markDirty('buttons'); } }),
        el('input', { type: 'text', class: 'k-input', value: b.urlEx || '', placeholder: t('wa.tpl.btnUrlEx'), onInput: (ev) => { b.urlEx = ev.target.value; markDirty('buttons'); } }),
      ) : null,
      b.type === 'PHONE_NUMBER' ? el('input', { type: 'text', class: 'k-input', value: b.phone_number || '', placeholder: t('wa.tpl.btnPhone'), onInput: (ev) => { b.phone_number = ev.target.value; markDirty('buttons'); } }) : null,
      b.type === 'FLOW' ? el('input', { type: 'text', class: 'k-input', value: b.flow_id || '', placeholder: t('wa.tpl.btnFlowId'), onInput: (ev) => { b.flow_id = ev.target.value; markDirty('buttons'); } }) : null,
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
    examplesHost.appendChild(el('div', { class: 'k-field' },
      el('label', { class: 'k-label' }, `{{${v}}}`),
      el('input', {
        type: 'text', class: 'k-input', value: card.bodyExamples[v] || '',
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
      el('h3', { class: 'wa-section-title' }, t('wa.tpl.carouselCards')),
      button({
        label: t('wa.tpl.addCard'),
        variant: 'quiet',
        size: 'sm',
        disabled: state.cards.length >= 10,
        onClick: () => {
          const btns = firstBtns.map((b) => ({ type: b.type, text: '' }));
          state.cards.push({ headerFormat: 'IMAGE', headerHandle: '', previewUrl: '', body: '', bodyExamples: {}, buttons: btns });
          markDirty(); renderForm();
        },
      }),
    ),
    el('span', { class: 'wa-hint' }, t('wa.tpl.carouselBtnSyncHint')),
  );

  state.cards.forEach((c, idx) => {
    if (!Array.isArray(c.buttons)) c.buttons = [];
    if (!c.bodyExamples) c.bodyExamples = {};
    const bodyIn = el('input', { type: 'text', class: 'k-input wa-grow', value: c.body || '', placeholder: t('wa.tpl.cardBody') });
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
        button({
          label: t('wa.tpl.addButton'),
          variant: 'quiet',
          size: 'sm',
          disabled: c.buttons.length >= 2,
          onClick: () => syncCardButtonTypes(() => {
            for (const card of state.cards) {
              if (!Array.isArray(card.buttons)) card.buttons = [];
              if (card.buttons.length < 2) card.buttons.push({ type: 'QUICK_REPLY', text: '' });
            }
          }),
        }),
      ),
      ...c.buttons.map((b, bIdx) => el('div', { class: 'wa-stack-sm' },
        el('div', { class: 'wa-inline' },
          buildSelect(CAROUSEL_BUTTON_TYPES, b.type || 'QUICK_REPLY', (v) => syncCardButtonTypes(() => {
            for (const card of state.cards) {
              if (card.buttons?.[bIdx]) card.buttons[bIdx] = { type: v, text: '' };
            }
          }), waLabel),
          el('input', {
            type: 'text', class: 'k-input wa-grow',
            value: b.text || '', placeholder: buttonLabelPlaceholder(b.type || 'QUICK_REPLY'),
            onInput: (ev) => { b.text = ev.target.value; markDirty(); },
          }),
          button({
            label: t('wa.num.remove'),
            variant: 'danger',
            size: 'sm',
            onClick: () => syncCardButtonTypes(() => {
              for (const card of state.cards) card.buttons?.splice(bIdx, 1);
            }),
          }),
        ),
        b.type === 'URL' ? el('div', { class: 'wa-grid-2' },
          el('input', { type: 'url', class: 'k-input', value: b.url || '', placeholder: t('wa.tpl.btnUrl'), onInput: (ev) => { b.url = ev.target.value; markDirty(); } }),
          el('input', { type: 'text', class: 'k-input', value: b.urlEx || '', placeholder: t('wa.tpl.btnUrlEx'), onInput: (ev) => { b.urlEx = ev.target.value; markDirty(); } }),
        ) : null,
        b.type === 'PHONE_NUMBER' ? el('input', { type: 'text', class: 'k-input', value: b.phone_number || '', placeholder: t('wa.tpl.btnPhone'), onInput: (ev) => { b.phone_number = ev.target.value; markDirty(); } }) : null,
      )),
    );

    box.appendChild(el('div', { class: 'wa-btn-card' },
      el('div', { class: 'wa-btn-card-head' },
        el('span', { class: 'wa-btn-card-title' }, t('wa.tpl.cardN', { n: idx + 1 })),
        el('div', { class: 'wa-row-actions' },
          buildSelect(['IMAGE', 'VIDEO'], c.headerFormat, (v) => { c.headerFormat = v; c.previewUrl = ''; c.headerHandle = ''; markDirty(); renderForm(); }, waLabel),
          button({ label: t('chat.delete'), variant: 'danger', size: 'sm', disabled: state.cards.length <= 2, onClick: () => { state.cards.splice(idx, 1); markDirty(); renderForm(); } }),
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
        button({
          label: `+ ${t('wa.tpl.insertVar')}`,
          variant: 'quiet',
          size: 'sm',
          onClick: () => {
            const ex = extractTemplateVars(c.body || '', state.paramFormat);
            const tok = state.paramFormat === 'NAMED' ? `{{var_${ex.length + 1}}}` : `{{${ex.length + 1}}}`;
            c.body = `${c.body || ''}${c.body ? ' ' : ''}${tok}`;
            bodyIn.value = c.body;
            renderCardBodyExamples(c, state.paramFormat, exHost, markDirty);
            markDirty();
          },
        }),
      ),
      exHost,
      cardBtns,
    ));
  });
  return box;
}
