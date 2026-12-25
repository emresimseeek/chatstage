// Full-page WhatsApp template editor with field-scoped errors, emoji popover,
// one-line language chips, side-by-side variable examples, and real phone bubble preview.
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { graphErrorBox } from '../../components/controls.js';
import { buildEmojiPopover } from '../../components/emoji.js';
import { showToast } from '../../components/modals.js';
import { buildSelect, extractTemplateVars, uploadResumableMedia, WA_LANGUAGES } from './helpers.js';
import { waLabel, waLanguageLabel } from './labels.js';
import { attachPopover, createLanguagePicker } from './pickers.js';
import { renderButtonsEditor, renderCarouselEditor, renderMediaUploadSlot } from './template-editor-components.js';
import { buildRequestPayload, createEmptyState, mapApiErrorField } from './template-editor-payload.js';
import { renderTemplatePreview } from './template-preview.js';

export function createTemplateEditor({ mode, template, wabaId, appId, onBack, onSaved, setDirty }) {
  const state = createEmptyState(template);
  if (mode === 'addLang' && template) {
    state.languages = [WA_LANGUAGES.find((l) => l !== template.language) || 'tr'];
  }
  const fieldErrors = {};
  let generalError = null;
  let saving = false;

  const root = el('div', { class: 'wa-editor-split' });
  const formPane = el('div', { class: 'wa-editor-form-pane' });
  const previewPane = el('div', { class: 'wa-editor-preview-pane' });
  root.append(formPane, previewPane);

  const errHost = el('div', { class: 'wa-err-slot', hidden: true });
  const fieldErrNodes = {};
  const clearFieldError = (f) => {
    if (!fieldErrors[f]) return;
    delete fieldErrors[f];
    if (fieldErrNodes[f]) { fieldErrNodes[f].textContent = ''; fieldErrNodes[f].hidden = true; }
  };
  const errLine = (f) => (fieldErrNodes[f] = el('div', { class: 'wa-field-err', role: 'alert', hidden: !fieldErrors[f] }, fieldErrors[f] || ''));
  const renderGeneralError = () => { clear(errHost); errHost.hidden = !generalError; if (generalError) errHost.appendChild(graphErrorBox(generalError)); };
  const markDirty = (f) => { if (f) clearFieldError(f); setDirty(true); refreshPreview(); };

  const bodyArea = el('textarea', { class: 'textarea', rows: 5, value: state.body });
  const charCount = el('span', { class: 'wa-char-count' });
  const examplesHost = el('div', { class: 'wa-examples-col' });
  const updateCharCount = () => {
    const max = state.kind === 'lto' ? 600 : 1024;
    charCount.textContent = `${state.body.length} / ${max}`;
    charCount.classList.toggle('over', state.body.length > max);
  };
  const refreshPreview = () => {
    clear(previewPane);
    previewPane.appendChild(renderTemplatePreview(state, buildRequestPayload(state, mode === 'edit' ? 'edit' : 'create')));
  };
  const renderExampleInputs = () => {
    clear(examplesHost);
    const vars = extractTemplateVars(state.body, state.paramFormat);
    if (vars.length === 0) {
      examplesHost.hidden = true;
      return;
    }
    examplesHost.hidden = false;
    examplesHost.appendChild(el('div', { class: 'wa-examples-title' }, t('wa.tpl.examples')));
    for (const v of vars) {
      examplesHost.appendChild(el('label', { class: 'field-label' }, `{{${v}}}`,
        el('input', {
          type: 'text', class: 'input',
          value: state.bodyExamples[v] || '',
          placeholder: t('wa.tpl.examplePlaceholder', { name: v }),
          onInput: (ev) => { state.bodyExamples[v] = ev.target.value; markDirty('body'); },
        }),
      ));
    }
  };
  bodyArea.addEventListener('input', () => {
    state.body = bodyArea.value;
    markDirty('body');
    updateCharCount();
    renderExampleInputs();
  });

  const wrapSel = (left, right) => {
    const s = bodyArea.selectionStart ?? bodyArea.value.length;
    const e = bodyArea.selectionEnd ?? s;
    const mid = bodyArea.value.slice(s, e) || 'text';
    bodyArea.value = bodyArea.value.slice(0, s) + left + mid + right + bodyArea.value.slice(e);
    state.body = bodyArea.value;
    markDirty('body'); updateCharCount(); bodyArea.focus();
  };
  const insertAt = (snippet) => {
    const s = bodyArea.selectionStart ?? bodyArea.value.length;
    bodyArea.value = bodyArea.value.slice(0, s) + snippet + bodyArea.value.slice(s);
    state.body = bodyArea.value;
    markDirty('body'); updateCharCount(); renderExampleInputs(); bodyArea.focus();
  };

  async function doUpload(file, target) {
    if (!file || !appId) return;
    try {
      const handle = await uploadResumableMedia(appId, file);
      target.headerHandle = handle;
      if (file.type.startsWith('image/')) target.previewUrl = URL.createObjectURL(file);
      showToast(t('wa.saved.headerUploaded'), 'ok', 1500);
      markDirty('header'); renderForm();
    } catch (err) {
      fieldErrors.header = err instanceof Error ? err.message : String(err);
      renderForm();
    }
  }

  async function submit() {
    if (saving) return;
    saving = true;
    generalError = null;
    Object.keys(fieldErrors).forEach((k) => delete fieldErrors[k]);
    renderGeneralError();
    try {
      if (mode === 'edit' && template?.id) {
        await graph.post(`/${template.id}`, buildRequestPayload(state, 'edit'));
        showToast(t('wa.saved.tplUpdated'), 'ok');
      } else {
        let ok = 0;
        for (const lang of state.languages) {
          await graph.post(`/${wabaId}/message_templates`, buildRequestPayload(state, 'create', lang));
          ok += 1;
        }
        showToast(t('wa.tpl.createdCount', { ok, total: state.languages.length }), 'ok');
      }
      setDirty(false);
      await onSaved();
    } catch (err) {
      const field = mapApiErrorField(err);
      const msg = err?.userMessage || err?.message || String(err);
      if (field === 'general') { generalError = err; }
      else { fieldErrors[field] = `${err?.userTitle ? `${err.userTitle}: ` : ''}${msg}`; }
      renderForm();
    } finally { saving = false; }
  }

  function renderForm() {
    clear(formPane);
    const title = mode === 'edit' ? t('wa.tpl.editTitle')
      : mode === 'addLang' ? t('wa.tpl.addLangTitle', { name: template?.name || '' })
        : t('wa.tpl.createTitle');
    formPane.append(
      el('div', { class: 'wa-page-head' },
        el('div', { class: 'wa-page-title-wrap' },
          el('button', { type: 'button', class: 'btn btn-sm', onClick: onBack }, t('wa.back')),
          el('h3', { class: 'wa-page-title' }, title),
        ),
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void submit() }, mode === 'edit' ? t('wa.tpl.saveChanges') : t('wa.tpl.submit')),
      ),
    );
    renderGeneralError();
    if (generalError) formPane.appendChild(errHost);
    if (mode === 'edit' && template?.status === 'APPROVED') {
      formPane.appendChild(el('div', { class: 'wa-warn-line' }, t('wa.tpl.editLimitNote')));
    }

    formPane.appendChild(el('div', { class: 'wa-section' },
      el('div', { class: 'wa-grid-3' },
        el('label', { class: 'field-label' }, t('wa.tpl.kind'), buildSelect(['standard', 'auth', 'carousel', 'lto'], state.kind, (v) => {
          state.kind = v;
          if (v === 'auth') state.category = 'AUTHENTICATION';
          else if (v === 'carousel' || v === 'lto') state.category = 'MARKETING';
          else if (state.category === 'AUTHENTICATION') state.category = 'UTILITY';
          markDirty(); renderForm();
        }, (v) => t(`wa.tpl.kind.${v}`))),
        el('label', { class: 'field-label' }, t('wa.tpl.category'), buildSelect(['UTILITY', 'MARKETING', 'AUTHENTICATION'], state.category, (v) => {
          state.category = v; if (v === 'AUTHENTICATION') state.kind = 'auth'; markDirty(); renderForm();
        }, waLabel)),
        el('label', { class: 'field-label' }, t('wa.tpl.paramFormat'), buildSelect(['POSITIONAL', 'NAMED'], state.paramFormat, (v) => {
          state.paramFormat = v; markDirty('body'); renderExampleInputs();
        }, waLabel)),
      ),
      el('label', { class: 'field-label' }, t('wa.tpl.name'),
        el('input', {
          type: 'text', class: 'input mono', value: state.name,
          disabled: mode === 'edit' || mode === 'addLang', placeholder: 'order_update',
          onInput: (ev) => { state.name = ev.target.value; markDirty('name'); },
        }),
        el('span', { class: 'inline-hint' }, t('wa.tpl.nameHint')),
        errLine('name'),
      ),
      mode !== 'edit' ? el('div', { class: 'field-label' }, t('wa.tpl.languages'),
        el('div', { class: 'wa-lang-inline-bar' },
          state.languages.map((code) => el('span', { class: 'wa-lang-tag' },
            `${waLanguageLabel(code)} (${code})`,
            state.languages.length > 1 ? el('button', { type: 'button', ariaLabel: 'Remove', onClick: () => { state.languages = state.languages.filter((x) => x !== code); markDirty('languages'); renderForm(); } }, '×') : null,
          )),
          createLanguagePicker({
            exclude: state.languages,
            onSelect: (code) => { state.languages.push(code); markDirty('languages'); renderForm(); },
          }),
        ),
        errLine('languages'),
      ) : null,
    ));

    if (state.kind === 'auth') {
      formPane.appendChild(el('div', { class: 'wa-section' },
        el('label', { class: 'check-row' }, el('input', { type: 'checkbox', checked: state.authSecurity, onChange: (ev) => { state.authSecurity = ev.target.checked; markDirty(); } }), el('span', {}, t('wa.tpl.authSecurity'))),
        el('div', { class: 'wa-grid-2' },
          el('label', { class: 'field-label' }, t('wa.tpl.authExpire'), el('input', { type: 'number', min: 1, max: 90, class: 'input tabular', value: state.authExpire, onInput: (ev) => { state.authExpire = Number(ev.target.value) || 0; markDirty(); } })),
          el('label', { class: 'field-label' }, t('wa.tpl.btnOtpType'), buildSelect(['COPY_CODE', 'ONE_TAP', 'ZERO_TAP'], state.otpType, (v) => { state.otpType = v; markDirty(); renderForm(); }, waLabel)),
        ),
        state.otpType !== 'COPY_CODE' ? el('div', { class: 'wa-grid-2' },
          el('label', { class: 'field-label' }, t('wa.tpl.btnPkg'), el('input', { type: 'text', class: 'input mono', value: state.pkgName, onInput: (ev) => { state.pkgName = ev.target.value; markDirty(); } })),
          el('label', { class: 'field-label' }, t('wa.tpl.btnHash'), el('input', { type: 'text', class: 'input mono', value: state.sigHash, onInput: (ev) => { state.sigHash = ev.target.value; markDirty(); } })),
        ) : null,
      ));
      refreshPreview(); return;
    }

    if (state.kind !== 'carousel') {
      const hSec = el('div', { class: 'wa-section' },
        el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.tpl.header'))),
        buildSelect(['NONE', 'TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT', 'LOCATION'], state.headerFormat, (v) => { state.headerFormat = v; markDirty('header'); renderForm(); }, (v) => (v === 'NONE' ? t('wa.tpl.headerNone') : waLabel(v))),
      );
      if (state.headerFormat === 'TEXT') {
        hSec.appendChild(el('input', { type: 'text', class: 'input', maxlength: 60, value: state.headerText, placeholder: t('wa.tpl.headerText'), onInput: (ev) => { state.headerText = ev.target.value; markDirty('header'); } }));
      } else if (state.headerFormat === 'LOCATION') {
        hSec.appendChild(el('span', { class: 'inline-hint' }, t('wa.tpl.headerLocationHint')));
      } else if (state.headerFormat !== 'NONE') {
        const target = { get headerHandle() { return state.headerHandle; }, set headerHandle(v) { state.headerHandle = v; }, get previewUrl() { return state.headerPreviewUrl; }, set previewUrl(v) { state.headerPreviewUrl = v; } };
        hSec.appendChild(renderMediaUploadSlot({
          format: state.headerFormat,
          handle: state.headerHandle,
          previewUrl: state.headerPreviewUrl,
          onPickFile: (f) => void doUpload(f, target),
          onClear: () => { state.headerHandle = ''; state.headerPreviewUrl = ''; markDirty('header'); renderForm(); },
          onHandleInput: (v) => { state.headerHandle = v; markDirty('header'); },
        }));
      }
      hSec.appendChild(errLine('header'));
      formPane.appendChild(hSec);
    }

    if (state.kind === 'lto') {
      formPane.appendChild(el('div', { class: 'wa-section' },
        el('div', { class: 'wa-grid-2' },
          el('label', { class: 'field-label' }, t('wa.tpl.ltoText'), el('input', { type: 'text', class: 'input', maxlength: 16, value: state.ltoText, onInput: (ev) => { state.ltoText = ev.target.value; markDirty(); } })),
          el('label', { class: 'check-row', style: { marginTop: '20px' } }, el('input', { type: 'checkbox', checked: state.ltoHasExp, onChange: (ev) => { state.ltoHasExp = ev.target.checked; markDirty(); } }), el('span', {}, t('wa.tpl.ltoExp'))),
        ),
      ));
    }

    const emojiBtn = el('button', {
      type: 'button', class: 'wa-fmt-btn', title: t('wa.tpl.emojiBtn'),
      onClick: (ev) => { ev.stopPropagation(); attachPopover(emojiBtn, (close) => buildEmojiPopover((ch) => { insertAt(ch); close(); })); },
    }, `☺ ${t('wa.tpl.emojiBtn')}`);

    formPane.appendChild(el('div', { class: 'wa-section' },
      el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.tpl.body')), charCount),
      el('div', { class: 'wa-body-grid' },
        el('div', {},
          el('div', { class: 'wa-format-bar' },
            el('button', { type: 'button', class: 'wa-fmt-btn', onClick: () => wrapSel('*', '*') }, 'B'),
            el('button', { type: 'button', class: 'wa-fmt-btn', onClick: () => wrapSel('_', '_') }, 'I'),
            el('button', { type: 'button', class: 'wa-fmt-btn', onClick: () => wrapSel('~', '~') }, 'S'),
            el('button', { type: 'button', class: 'wa-fmt-btn mono', onClick: () => wrapSel('`', '`') }, '</>'),
            el('button', { type: 'button', class: 'wa-fmt-btn', onClick: () => {
              const ex = extractTemplateVars(state.body, state.paramFormat);
              insertAt(state.paramFormat === 'NAMED' ? `{{var_${ex.length + 1}}}` : `{{${ex.length + 1}}}`);
            } }, `+ ${t('wa.tpl.insertVar')}`),
            emojiBtn,
          ),
          bodyArea,
        ),
        examplesHost,
      ),
      errLine('body'),
    ));

    if (state.kind === 'carousel') {
      formPane.appendChild(renderCarouselEditor({ state, markDirty, renderForm, doUpload }));
    } else {
      if (state.kind !== 'lto') {
        formPane.appendChild(el('div', { class: 'wa-section' },
          el('label', { class: 'field-label' }, t('wa.tpl.footer'),
            el('input', { type: 'text', class: 'input', maxlength: 60, value: state.footer, placeholder: t('wa.tpl.footerHint'), onInput: (ev) => { state.footer = ev.target.value; markDirty('footer'); } }),
            errLine('footer'),
          ),
        ));
      }
      formPane.appendChild(el('div', { class: 'wa-section' },
        el('div', { class: 'wa-section-head' },
          el('span', {}, t('wa.tpl.buttons')),
          el('button', { type: 'button', class: 'btn btn-sm', disabled: state.buttons.length >= 10, onClick: () => { state.buttons.push({ type: 'QUICK_REPLY', text: '' }); markDirty('buttons'); renderForm(); } }, t('wa.tpl.addButton')),
        ),
        renderButtonsEditor({ state, markDirty, renderForm }),
        errLine('buttons'),
      ));
    }
    updateCharCount();
    renderExampleInputs();
    refreshPreview();
  }

  renderForm();
  return root;
}
