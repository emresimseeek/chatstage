// Template library browser, send-to-customer page, and review/state/figures page.
import { api } from '../../lib/api.js';
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { copyableId, foldableJson, graphErrorBox } from '../../components/controls.js';
import { showToast } from '../../components/modals.js';
import { buildSelect, extractTemplateVars, kvRow, QUALITY_LEVELS, REJECTION_REASONS, waCtrl } from './helpers.js';
import { waLabel, waLanguageLabel, waQualityLabel, waStatusTone } from './labels.js';
import { createEmptyState } from './template-editor-payload.js';
import { renderTemplateChartSection } from './template-chart.js';
import { renderTemplatePreview } from './template-preview.js';

function statusTag(status) {
  const tone = waStatusTone(status);
  return el('span', { class: tone ? `pill ${tone}` : 'status-quiet' }, waLabel(status));
}

export function renderTemplateLibrary({ onBack, onUse }) {
  const root = el('div', { class: 'wa-scroll' });
  const page = el('div', { class: 'wa-page' });
  const listHost = el('div', { class: 'wa-grid-2' });
  const errHost = el('div', { class: 'wa-err-slot', hidden: true });
  let items = [];
  let q = '';
  const searchIn = el('input', {
    type: 'search', class: 'input', placeholder: t('wa.tpl.libSearch'), style: { maxWidth: '280px' },
    onInput: () => { q = searchIn.value.trim().toLowerCase(); draw(); },
  });

  const draw = () => {
    clear(listHost);
    const filtered = items.filter((it) => !q || `${it.name} ${it.body} ${it.topic}`.toLowerCase().includes(q));
    if (filtered.length === 0) { listHost.appendChild(el('div', { class: 'empty-state' }, t('wa.tpl.libEmpty'))); return; }
    for (const it of filtered) {
      listHost.appendChild(el('div', { class: 'wa-btn-card' },
        el('div', { class: 'wa-btn-card-head' },
          el('strong', {}, it.name),
          el('span', { class: 'status-quiet' }, `${waLabel(it.category)} · ${waLanguageLabel(it.language)}`),
        ),
        el('div', { style: { fontSize: '13px', color: 'var(--text-secondary)', whiteSpace: 'pre-wrap' } }, it.body || ''),
        el('div', { class: 'wa-btn-card-head' },
          el('span', { class: 'muted', style: { fontSize: '11.5px' } }, it.topic.replace(/_/g, ' ').toLowerCase()),
          el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => onUse({
            name: it.name, category: it.category, language: it.language,
            components: [
              { type: 'BODY', text: it.body },
              ...(Array.isArray(it.buttons) && it.buttons.length > 0 ? [{ type: 'BUTTONS', buttons: it.buttons }] : []),
            ],
          }) }, t('wa.tpl.libUse')),
        ),
      ));
    }
  };

  page.append(
    el('div', { class: 'wa-page-head' },
      el('div', { class: 'wa-page-title-wrap' },
        el('button', { type: 'button', class: 'btn btn-sm', onClick: onBack }, t('wa.back')),
        el('h3', { class: 'wa-page-title' }, t('wa.tpl.library')),
      ),
      searchIn,
    ),
    errHost,
    listHost,
  );
  root.appendChild(page);
  void graph.get('/message_template_library').then((res) => {
    items = Array.isArray(res?.data) ? res.data : []; draw();
  }).catch((err) => { clear(errHost); errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); });
  return root;
}

export function renderSendTemplatePage({ template, phones, contacts, onBack }) {
  const root = el('div', { class: 'wa-editor-split' });
  const formPane = el('div', { class: 'wa-editor-form-pane' });
  const previewPane = el('div', { class: 'wa-editor-preview-pane' });
  root.append(formPane, previewPane);

  const state = createEmptyState(template);
  const bodyVars = extractTemplateVars(state.body, state.paramFormat);
  const headerVars = state.headerFormat === 'TEXT' ? extractTemplateVars(state.headerText, state.paramFormat) : [];
  let selectedPhone = phones[0]?.id || '';
  let selectedTo = contacts[0]?.wa_id || contacts[0]?.id || '';
  let headerMediaRef = '';
  const bodyValues = { ...state.bodyExamples };
  const headerValues = { ...state.headerExamples };
  const errHost = el('div', { class: 'wa-err-slot', hidden: true });

  const buildSendPayload = () => {
    const components = [];
    if (headerVars.length > 0) {
      components.push({ type: 'header', parameters: headerVars.map((v) => ({ type: 'text', ...(state.paramFormat === 'NAMED' ? { parameter_name: v } : {}), text: headerValues[v] || '' })) });
    } else if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(state.headerFormat) && headerMediaRef.trim()) {
      const kind = state.headerFormat.toLowerCase();
      const ref = headerMediaRef.trim();
      components.push({ type: 'header', parameters: [{ type: kind, [kind]: /^https?:\/\//i.test(ref) ? { link: ref } : { id: ref } }] });
    }
    if (bodyVars.length > 0) {
      components.push({ type: 'body', parameters: bodyVars.map((v) => ({ type: 'text', ...(state.paramFormat === 'NAMED' ? { parameter_name: v } : {}), text: bodyValues[v] || '' })) });
    }
    return { messaging_product: 'whatsapp', to: selectedTo, type: 'template', template: { name: template.name, language: { code: template.language }, components } };
  };

  const refreshPreview = () => {
    clear(previewPane);
    previewPane.appendChild(renderTemplatePreview({ ...state, bodyExamples: bodyValues, headerExamples: headerValues }, buildSendPayload()));
  };
  const doSend = async () => {
    clear(errHost); errHost.hidden = true;
    try { await graph.post(`/${selectedPhone}/messages`, buildSendPayload()); showToast(t('wa.tpl.sentOk'), 'ok', 3500); }
    catch (err) { errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
  };

  const phoneSel = el('select', { class: 'select', onChange: (ev) => { selectedPhone = ev.target.value; refreshPreview(); } },
    phones.map((p) => el('option', { value: p.id, selected: p.id === selectedPhone }, `${p.fields?.display_phone_number || p.id} — ${p.fields?.verified_name || ''}`)),
  );
  const toIn = el('input', { type: 'text', class: 'input mono', value: selectedTo, onInput: (ev) => { selectedTo = ev.target.value.trim(); refreshPreview(); } });
  const contactPick = contacts.length > 0
    ? el('select', { class: 'select', onChange: (ev) => { selectedTo = ev.target.value; toIn.value = selectedTo; refreshPreview(); } },
      contacts.map((c) => el('option', { value: c.wa_id || c.id }, `${c.name} (${c.handle || c.id})`)),
    ) : null;

  formPane.append(...[
    el('div', { class: 'wa-page-head' },
      el('div', { class: 'wa-page-title-wrap' },
        el('button', { type: 'button', class: 'btn btn-sm', onClick: onBack }, t('wa.back')),
        el('h3', { class: 'wa-page-title' }, `${t('wa.tpl.sendTitle')}: ${template.name}`),
      ),
      el('button', { type: 'button', class: 'btn btn-primary btn-sm', disabled: !selectedPhone, onClick: () => void doSend() }, t('wa.tpl.sendSubmit')),
    ),
    errHost,
    el('div', { class: 'wa-section' },
      el('label', { class: 'field-label' }, t('wa.tpl.sendPhone'), phoneSel),
      el('label', { class: 'field-label' }, t('wa.tpl.sendTo'), el('div', { class: 'wa-grid-2' }, contactPick, toIn)),
    ),
    ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(state.headerFormat) ? el('div', { class: 'wa-section' },
      el('label', { class: 'field-label' }, t('wa.tpl.sendHeaderUrl'), el('input', { type: 'text', class: 'input mono', placeholder: 'https://... or media_id', onInput: (ev) => { headerMediaRef = ev.target.value; refreshPreview(); } })),
    ) : null,
    headerVars.length > 0 ? el('div', { class: 'wa-section' },
      el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.tpl.header'))),
      el('div', { class: 'wa-grid-2' }, headerVars.map((v) => el('label', { class: 'field-label' }, `{{${v}}}`, el('input', { type: 'text', class: 'input', value: headerValues[v] || '', onInput: (ev) => { headerValues[v] = ev.target.value; refreshPreview(); } })))),
    ) : null,
    bodyVars.length > 0 ? el('div', { class: 'wa-section' },
      el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.tpl.sendParams'))),
      el('div', { class: 'wa-grid-2' }, bodyVars.map((v) => el('label', { class: 'field-label' }, `{{${v}}}`, el('input', { type: 'text', class: 'input', value: bodyValues[v] || '', onInput: (ev) => { bodyValues[v] = ev.target.value; refreshPreview(); } })))),
    ) : null,
  ].filter(Boolean));
  refreshPreview();
  return root;
}

export function renderTemplateReviewPage({ wabaId, template, stats, onBack, onChanged }) {
  const root = el('div', { class: 'wa-editor-split' });
  const formPane = el('div', { class: 'wa-editor-form-pane' });
  const previewPane = el('div', { class: 'wa-editor-preview-pane' });
  root.append(formPane, previewPane);

  const errHost = el('div', { class: 'wa-err-slot', hidden: true });
  const rejectRow = el('div', { class: 'wa-inline', hidden: true });
  const appealRow = el('div', { class: 'wa-inline', hidden: true });
  const appealNoteIn = el('input', { type: 'text', class: 'input', style: { minWidth: '220px', flex: '1' }, placeholder: t('wa.tpl.appealHint') });
  const reasonSel = buildSelect(REJECTION_REASONS, template.rejected_reason && template.rejected_reason !== 'NONE' ? template.rejected_reason : 'INVALID_FORMAT', null, (r) => `${waLabel(r)} (${r})`);
  const isUnrated = (template.quality_score?.score || 'UNKNOWN') === 'UNKNOWN' && template.status !== 'APPROVED';
  const qualSel = buildSelect(QUALITY_LEVELS, template.quality_score?.score || 'UNKNOWN', null, waQualityLabel);
  const catSel = buildSelect(['UTILITY', 'MARKETING', 'AUTHENTICATION'], template.category || 'UTILITY', null, waLabel);
  const impChk = el('input', { type: 'checkbox' });
  const delayIn = el('input', { type: 'number', min: 1, max: 60, class: 'input tabular wa-sec-input', value: '3' });

  const run = async (fn, toastKey) => {
    clear(errHost); errHost.hidden = true;
    try { await fn(); showToast(t(toastKey), 'ok'); await onChanged(); }
    catch (err) { errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
  };
  qualSel.addEventListener('change', () => void run(() => api.updateTemplateQuality(template.id, qualSel.value), 'wa.saved.tplQuality'));

  const isInAppeal = template.status === 'IN_APPEAL';
  rejectRow.append(
    el('span', { class: 'muted', style: { fontSize: '12px' } }, t('wa.tpl.reason')),
    reasonSel,
    el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: () => void run(() => api.reviewTemplate(template.id, 'REJECTED', reasonSel.value), 'wa.saved.tplRejected') }, t('wa.tpl.confirmReject')),
    el('button', { type: 'button', class: 'btn btn-sm', onClick: () => { rejectRow.hidden = true; } }, t('chat.cancel')),
  );
  appealRow.append(
    appealNoteIn,
    el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void run(() => api.reviewTemplate(template.id, 'IN_APPEAL', template.rejected_reason || 'NONE'), 'wa.saved.tplAppealed') }, t('wa.tpl.submitAppeal')),
    el('button', { type: 'button', class: 'btn btn-sm', onClick: () => { appealRow.hidden = true; } }, t('chat.cancel')),
  );

  const st = stats || { sent: 0, delivered: 0, read: 0, clicked: 0 };
  const reviewBtns = isInAppeal
    ? el('div', { class: 'wa-inline' },
      el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void run(() => api.reviewTemplate(template.id, 'APPROVED', 'NONE'), 'wa.saved.tplApproved') }, t('wa.tpl.approveAppeal')),
      el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: () => { rejectRow.hidden = false; } }, t('wa.tpl.denyAppeal')),
    )
    : el('div', { class: 'wa-inline' },
      el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void run(() => api.reviewTemplate(template.id, 'APPROVED', 'NONE'), 'wa.saved.tplApproved') }, t('wa.tpl.approve')),
      el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: () => { rejectRow.hidden = false; appealRow.hidden = true; } }, t('wa.tpl.reject')),
      template.status === 'REJECTED' ? el('button', { type: 'button', class: 'btn btn-sm', onClick: () => { appealRow.hidden = false; rejectRow.hidden = true; } }, t('wa.tpl.appeal')) : null,
      el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void run(() => api.reviewTemplate(template.id, 'PAUSED', 'NONE'), 'wa.saved.tplPaused') }, t('wa.tpl.pause')),
      el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void run(() => api.reviewTemplate(template.id, 'DISABLED', 'NONE'), 'wa.saved.tplDisabled') }, t('wa.tpl.disable')),
    );

  formPane.append(
    el('div', { class: 'wa-page-head' },
      el('div', { class: 'wa-page-title-wrap' },
        el('button', { type: 'button', class: 'btn btn-sm', onClick: onBack }, t('wa.back')),
        el('h3', { class: 'wa-page-title' }, `${template.name} (${waLanguageLabel(template.language)})`),
        copyableId(template.id),
      ),
      statusTag(template.status),
    ),
    errHost,
    el('div', { class: 'wa-section' },
      el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.tpl.figures'))),
      el('div', { class: 'wa-kpi-row' },
        el('div', { class: 'wa-kpi' }, el('span', { class: 'wa-kpi-label' }, t('wa.tpl.col.sent')), el('span', { class: 'wa-kpi-val' }, String(st.sent))),
        el('div', { class: 'wa-kpi' }, el('span', { class: 'wa-kpi-label' }, t('wa.tpl.col.delivered')), el('span', { class: 'wa-kpi-val' }, String(st.delivered))),
        el('div', { class: 'wa-kpi' }, el('span', { class: 'wa-kpi-label' }, t('wa.tpl.col.read')), el('span', { class: 'wa-kpi-val' }, String(st.read))),
        el('div', { class: 'wa-kpi' }, el('span', { class: 'wa-kpi-label' }, t('wa.tpl.col.clicked')), el('span', { class: 'wa-kpi-val' }, String(st.clicked))),
      ),
      renderTemplateChartSection({ wabaId, templateId: template.id }),
    ),
    el('div', { class: 'wa-section' },
      el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.tpl.reviewTitle'))),
      el('div', { class: 'wa-kv-grid' },
        kvRow(t('wa.tpl.status'), statusTag(template.status)),
        kvRow(t('wa.tpl.quality'), isUnrated ? el('span', { class: 'muted' }, '—') : qualSel),
        template.rejected_reason && template.rejected_reason !== 'NONE'
          ? kvRow(t('wa.tpl.reason'), el('span', { class: 'pill danger' }, waLabel(template.rejected_reason)))
          : null,
      ),
      isUnrated ? el('div', { class: 'wa-inline' }, el('span', { class: 'muted', style: { fontSize: '12px' } }, t('wa.tpl.setQualityOverride')), qualSel) : null,
      reviewBtns,
      appealRow,
      rejectRow,
      el('div', { class: 'wa-auto-sentence' },
        el('span', {}, t('wa.tpl.autoSentence')),
        delayIn,
        el('span', {}, t('wa.tpl.seconds')),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void run(() => waCtrl.scheduleReview(template.id, Number(delayIn.value) * 1000), 'wa.tpl.scheduled') }, t('wa.tpl.scheduleBtn')),
      ),
    ),
    el('div', { class: 'wa-section' },
      el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.tpl.category'))),
      el('div', { class: 'wa-inline' },
        catSel,
        el('label', { class: 'check-row' }, impChk, el('span', {}, t('wa.tpl.impending'))),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void run(async () => {
          await fetch(`/_sim/whatsapp/templates/${encodeURIComponent(template.id)}/category`, {
            method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ category: catSel.value, impending: impChk.checked }),
          });
        }, 'wa.saved.tplCategory') }, t('wa.tpl.changeCategory')),
      ),
    ),
    foldableJson(t('wa.rawJson'), template, false),
  );
  previewPane.appendChild(renderTemplatePreview(createEmptyState(template), template));
  return root;
}
