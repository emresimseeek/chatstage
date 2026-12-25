// Full-page WhatsApp template editor (create, edit, add language) with live phone preview & JSON.
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { graphErrorBox } from '../../components/controls.js';
import { showToast } from '../../components/modals.js';
import { buildSelect, extractTemplateVars, uploadResumableMedia, WA_LANGUAGES } from './helpers.js';
import { renderButtonsEditor, renderCarouselEditor } from './template-editor-components.js';
import { buildRequestPayload, createEmptyState } from './template-editor-payload.js';
import { renderTemplatePreview } from './template-preview.js';

const QUICK_EMOJIS = ['👋', '✅', '🎉', '📦', '⏰', '💡', '🔥', '❤️'];

export function createTemplateEditor({ mode, template, wabaId, appId, onBack, onSaved, setDirty }) {
  const state = createEmptyState(template);
  if (mode === 'addLang' && template) {
    const unused = WA_LANGUAGES.find((l) => l !== template.language) || 'tr';
    state.languages = [unused];
  }
  let apiError = null;
  let saving = false;

  const root = el('div', { class: 'wa-editor-split' });
  const formPane = el('div', { class: 'wa-editor-form-pane' });
  const previewPane = el('div', { class: 'wa-editor-preview-pane' });
  root.append(formPane, previewPane);

  const markDirty = () => { setDirty(true); refreshPreview(); };
  const bodyArea = el('textarea', { class: 'textarea', rows: 4, value: state.body });
  bodyArea.addEventListener('input', () => {
    state.body = bodyArea.value;
    markDirty();
    updateCharCount();
    renderExampleInputs();
  });
  const charCount = el('span', { class: 'wa-char-count' });
  const examplesHost = el('div', { class: 'wa-grid-2' });
  const errHost = el('div', {});

  function updateCharCount() {
    const max = state.kind === 'lto' ? 600 : 1024;
    charCount.textContent = `${state.body.length} / ${max}`;
    charCount.classList.toggle('over', state.body.length > max);
  }

  function refreshPreview() {
    clear(previewPane);
    previewPane.appendChild(renderTemplatePreview(state, buildRequestPayload(state, mode === 'edit' ? 'edit' : 'create')));
  }

  function wrapSelection(left, right) {
    const s = bodyArea.selectionStart ?? bodyArea.value.length;
    const e = bodyArea.selectionEnd ?? s;
    const mid = bodyArea.value.slice(s, e) || 'text';
    bodyArea.value = bodyArea.value.slice(0, s) + left + mid + right + bodyArea.value.slice(e);
    state.body = bodyArea.value;
    markDirty();
    updateCharCount();
    bodyArea.focus();
  }

  function insertText(snippet) {
    const s = bodyArea.selectionStart ?? bodyArea.value.length;
    bodyArea.value = bodyArea.value.slice(0, s) + snippet + bodyArea.value.slice(s);
    state.body = bodyArea.value;
    markDirty();
    updateCharCount();
    renderExampleInputs();
    bodyArea.focus();
  }

  function renderExampleInputs() {
    clear(examplesHost);
    const vars = extractTemplateVars(state.body, state.paramFormat);
    for (const v of vars) {
      const inp = el('input', {
        type: 'text', class: 'input',
        value: state.bodyExamples[v] || '',
        placeholder: t('wa.tpl.examplePlaceholder', { name: v }),
        onInput: (ev) => { state.bodyExamples[v] = ev.target.value; markDirty(); },
      });
      examplesHost.appendChild(el('label', { class: 'field-label' }, `{{${v}}}`, inp));
    }
  }

  async function doUpload(file, target) {
    if (!file || !appId) return;
    try {
      const handle = await uploadResumableMedia(appId, file);
      target.headerHandle = handle;
      if (file.type.startsWith('image/')) target.previewUrl = URL.createObjectURL(file);
      showToast(t('wa.saved'), 'ok', 1500);
      markDirty();
      renderForm();
    } catch (err) {
      apiError = err;
      renderError();
    }
  }

  function renderError() {
    clear(errHost);
    if (apiError) errHost.appendChild(graphErrorBox(apiError));
  }

  async function submit() {
    if (saving) return;
    saving = true; apiError = null; renderError();
    try {
      if (mode === 'edit' && template?.id) {
        await graph.post(`/${template.id}`, buildRequestPayload(state, 'edit'));
        showToast(t('wa.saved'), 'ok');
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
      apiError = err;
      renderError();
    } finally { saving = false; }
  }

  function renderForm() {
    clear(formPane);
    const title = mode === 'edit' ? t('wa.tpl.editTitle') : mode === 'addLang' ? t('wa.tpl.addLangTitle', { name: template?.name || '' }) : t('wa.tpl.createTitle');
    formPane.append(
      el('div', { class: 'wa-page-head' },
        el('div', { class: 'wa-page-title-wrap' },
          el('button', { type: 'button', class: 'btn btn-sm', onClick: onBack }, t('wa.back')),
          el('h3', { class: 'wa-page-title' }, title),
        ),
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void submit() }, mode === 'edit' ? t('wa.tpl.saveChanges') : t('wa.tpl.submit')),
      ),
      errHost,
    );
    if (mode === 'edit' && template?.status === 'APPROVED') {
      formPane.appendChild(el('div', { class: 'wa-warn-line' }, t('wa.tpl.editLimitNote')));
    }

    const langPick = buildSelect(WA_LANGUAGES, WA_LANGUAGES[0]);
    const metaSec = el('div', { class: 'wa-section' },
      el('div', { class: 'wa-grid-3' },
        el('label', { class: 'field-label' }, t('wa.tpl.kind'), buildSelect(['standard', 'auth', 'carousel', 'lto'], state.kind, (v) => {
          state.kind = v;
          if (v === 'auth') state.category = 'AUTHENTICATION';
          else if (v === 'carousel' || v === 'lto') state.category = 'MARKETING';
          else if (state.category === 'AUTHENTICATION') state.category = 'UTILITY';
          markDirty(); renderForm();
        }, (v) => t(`wa.tpl.kind.${v}`))),
        el('label', { class: 'field-label' }, t('wa.tpl.category'), buildSelect(['UTILITY', 'MARKETING', 'AUTHENTICATION'], state.category, (v) => {
          state.category = v;
          if (v === 'AUTHENTICATION') state.kind = 'auth';
          markDirty(); renderForm();
        })),
        el('label', { class: 'field-label' }, t('wa.tpl.paramFormat'), buildSelect(['POSITIONAL', 'NAMED'], state.paramFormat, (v) => { state.paramFormat = v; markDirty(); renderExampleInputs(); })),
      ),
      el('label', { class: 'field-label' }, t('wa.tpl.name'),
        el('input', { type: 'text', class: 'input mono', value: state.name, disabled: mode === 'edit' || mode === 'addLang', placeholder: 'order_update', onInput: (ev) => { state.name = ev.target.value; markDirty(); } }),
        el('span', { class: 'inline-hint' }, t('wa.tpl.nameHint')),
      ),
      mode !== 'edit' ? el('div', { class: 'field-label' }, t('wa.tpl.languages'),
        el('div', { class: 'wa-lang-select-row' },
          state.languages.map((code) => el('span', { class: 'wa-lang-tag' }, code,
            state.languages.length > 1 ? el('button', { type: 'button', onClick: () => { state.languages = state.languages.filter((x) => x !== code); markDirty(); renderForm(); } }, '×') : null,
          )),
          langPick,
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => { if (!state.languages.includes(langPick.value)) { state.languages.push(langPick.value); markDirty(); renderForm(); } } }, t('wa.tpl.addLangChip')),
        ),
      ) : null,
    );
    formPane.appendChild(metaSec);

    if (state.kind === 'auth') {
      formPane.appendChild(el('div', { class: 'wa-section' },
        el('label', { class: 'check-row' }, el('input', { type: 'checkbox', checked: state.authSecurity, onChange: (ev) => { state.authSecurity = ev.target.checked; markDirty(); } }), el('span', {}, t('wa.tpl.authSecurity'))),
        el('div', { class: 'wa-grid-2' },
          el('label', { class: 'field-label' }, t('wa.tpl.authExpire'), el('input', { type: 'number', min: 1, max: 90, class: 'input tabular', value: state.authExpire, onInput: (ev) => { state.authExpire = Number(ev.target.value) || 0; markDirty(); } })),
          el('label', { class: 'field-label' }, t('wa.tpl.btnOtpType'), buildSelect(['COPY_CODE', 'ONE_TAP', 'ZERO_TAP'], state.otpType, (v) => { state.otpType = v; markDirty(); renderForm(); })),
        ),
        state.otpType !== 'COPY_CODE' ? el('div', { class: 'wa-grid-2' },
          el('label', { class: 'field-label' }, t('wa.tpl.btnPkg'), el('input', { type: 'text', class: 'input mono', value: state.pkgName, onInput: (ev) => { state.pkgName = ev.target.value; markDirty(); } })),
          el('label', { class: 'field-label' }, t('wa.tpl.btnHash'), el('input', { type: 'text', class: 'input mono', value: state.sigHash, onInput: (ev) => { state.sigHash = ev.target.value; markDirty(); } })),
        ) : null,
      ));
      refreshPreview();
      return;
    }

    if (state.kind !== 'carousel') {
      const hSec = el('div', { class: 'wa-section' },
        el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.tpl.header'))),
        buildSelect(['NONE', 'TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT', 'LOCATION'], state.headerFormat, (v) => { state.headerFormat = v; markDirty(); renderForm(); }),
      );
      if (state.headerFormat === 'TEXT') {
        hSec.appendChild(el('input', { type: 'text', class: 'input', maxlength: 60, value: state.headerText, placeholder: t('wa.tpl.headerText'), onInput: (ev) => { state.headerText = ev.target.value; markDirty(); } }));
      } else if (state.headerFormat === 'LOCATION') {
        hSec.appendChild(el('span', { class: 'inline-hint' }, t('wa.tpl.headerLocationHint')));
      } else if (state.headerFormat !== 'NONE') {
        const up = el('input', { type: 'file', onChange: (ev) => void doUpload(ev.target.files?.[0], { get headerHandle() { return state.headerHandle; }, set headerHandle(v) { state.headerHandle = v; }, get previewUrl() { return state.headerPreviewUrl; }, set previewUrl(v) { state.headerPreviewUrl = v; } }) });
        hSec.append(el('div', { class: 'wa-grid-2' }, up, el('input', { type: 'text', class: 'input mono', value: state.headerHandle, placeholder: t('wa.tpl.headerHandle'), onInput: (ev) => { state.headerHandle = ev.target.value; markDirty(); } })));
      }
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

    formPane.appendChild(el('div', { class: 'wa-section' },
      el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.tpl.body')), charCount),
      el('div', {},
        el('div', { class: 'wa-format-bar' },
          el('button', { type: 'button', class: 'wa-fmt-btn', onClick: () => wrapSelection('*', '*') }, 'B'),
          el('button', { type: 'button', class: 'wa-fmt-btn', onClick: () => wrapSelection('_', '_') }, 'I'),
          el('button', { type: 'button', class: 'wa-fmt-btn', onClick: () => wrapSelection('~', '~') }, 'S'),
          el('button', { type: 'button', class: 'wa-fmt-btn mono', onClick: () => wrapSelection('`', '`') }, '</>'),
          el('button', { type: 'button', class: 'wa-fmt-btn', onClick: () => {
            const existing = extractTemplateVars(state.body, state.paramFormat);
            insertText(state.paramFormat === 'NAMED' ? `{{var_${existing.length + 1}}}` : `{{${existing.length + 1}}}`);
          } }, `+ ${t('wa.tpl.insertVar')}`),
          ...QUICK_EMOJIS.map((em) => el('button', { type: 'button', class: 'wa-fmt-btn', onClick: () => insertText(em) }, em)),
        ),
        bodyArea,
      ),
      examplesHost,
    ));

    if (state.kind === 'carousel') {
      formPane.appendChild(renderCarouselEditor({ state, markDirty, renderForm, doUpload }));
    } else {
      if (state.kind !== 'lto') {
        formPane.appendChild(el('div', { class: 'wa-section' },
          el('label', { class: 'field-label' }, t('wa.tpl.footer'),
            el('input', { type: 'text', class: 'input', maxlength: 60, value: state.footer, placeholder: t('wa.tpl.footerHint'), onInput: (ev) => { state.footer = ev.target.value; markDirty(); } }),
          ),
        ));
      }
      formPane.appendChild(el('div', { class: 'wa-section' },
        el('div', { class: 'wa-section-head' },
          el('span', {}, t('wa.tpl.buttons')),
          el('button', { type: 'button', class: 'btn btn-sm', disabled: state.buttons.length >= 10, onClick: () => { state.buttons.push({ type: 'QUICK_REPLY', text: 'Reply' }); markDirty(); renderForm(); } }, t('wa.tpl.addButton')),
        ),
        renderButtonsEditor({ state, markDirty, renderForm }),
      ));
    }
    updateCharCount();
    renderExampleInputs();
    refreshPreview();
  }

  renderForm();
  return root;
}
