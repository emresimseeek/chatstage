// Template detail panel (right side of list), library page, and send-to-customer page.
import { api } from '../../lib/api.js';
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { graphErrorBox } from '../../components/controls.js';
import { icon } from '../../components/icons.js';
import { button, copyValue, emptyState, head, iconButton, panel, toast } from '../../components/kit.js';
import {
  buildSelect, extractTemplateVars, openConfirmModal,
  QUALITY_LEVELS, rawJsonFold, REJECTION_REASONS, statusInline, waCtrl,
} from './helpers.js';
import { formatShortDate, waLabel, waLanguageLabel, waQualityLabel } from './labels.js';
import { renderTemplateChartSection } from './template-chart.js';
import { createEmptyState } from './template-editor-payload.js';
import { renderTemplatePreview } from './template-preview.js';

export function renderTemplateDetailPanel({
  wabaId, template, siblings = [], stats,
  onSelectLang, onClose, onSend, onEdit, onAddLang, onChanged, onDeleted,
}) {
  const detail = panel({ className: 'wa-tpl-detail wa-fill' });
  const scroll = el('div', { class: 'wa-detail-scroll' });
  const errHost = el('div', { class: 'wa-err-slot', hidden: true });
  detail.append(
    head({
      title: template.name,
      ruled: true,
      actions: [iconButton({ icon: icon.close(16), label: t('wa.tpl.closeDetail'), ghost: true, onClick: onClose })],
    }),
    scroll,
  );

  const run = async (fn, toastKey) => {
    clear(errHost); errHost.hidden = true;
    try { await fn(); toast(t(toastKey), 'ok'); await onChanged(); }
    catch (err) { errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
  };

  const langBar = siblings.length > 1
    ? el('div', { class: 'wa-lang-switch' }, ...siblings.map((s) => el('button', {
      type: 'button',
      class: `wa-lang-pill${s.id === template.id ? ' k-on' : ''}`,
      onClick: () => onSelectLang?.(s),
    }, s.language)))
    : null;

  const st = stats || { sent: 0, delivered: 0, read: 0, clicked: 0 };
  const rejectRow = el('div', { class: 'wa-inline', hidden: true });
  const appealRow = el('div', { class: 'wa-inline', hidden: true });
  const reasonSel = buildSelect(REJECTION_REASONS, template.rejected_reason && template.rejected_reason !== 'NONE' ? template.rejected_reason : 'INVALID_FORMAT', null, (r) => waLabel(r));
  const appealNoteIn = el('input', { type: 'text', class: 'k-input wa-grow', placeholder: t('wa.tpl.appealHint') });
  const isUnrated = (template.quality_score?.score || 'UNKNOWN') === 'UNKNOWN' && template.status !== 'APPROVED';
  const qualSel = buildSelect(QUALITY_LEVELS, template.quality_score?.score || 'UNKNOWN', null, waQualityLabel);
  qualSel.addEventListener('change', () => void run(() => api.updateTemplateQuality(template.id, qualSel.value), 'wa.saved.tplQuality'));
  const catSel = buildSelect(['UTILITY', 'MARKETING', 'AUTHENTICATION'], template.category || 'UTILITY', null, waLabel);
  const impChk = el('input', { type: 'checkbox' });
  const delayIn = el('input', { type: 'number', min: 1, max: 60, class: 'k-input k-num wa-sec-input', value: '3' });

  rejectRow.append(
    reasonSel,
    button({ label: t('wa.tpl.confirmReject'), variant: 'danger', size: 'sm', onClick: () => void run(() => api.reviewTemplate(template.id, 'REJECTED', reasonSel.value), 'wa.saved.tplRejected') }),
    button({ label: t('chat.cancel'), variant: 'quiet', size: 'sm', onClick: () => { rejectRow.hidden = true; } }),
  );
  appealRow.append(
    appealNoteIn,
    button({ label: t('wa.tpl.submitAppeal'), variant: 'main', size: 'sm', onClick: () => void run(() => api.reviewTemplate(template.id, 'IN_APPEAL', template.rejected_reason || 'NONE'), 'wa.saved.tplAppealed') }),
    button({ label: t('chat.cancel'), variant: 'quiet', size: 'sm', onClick: () => { appealRow.hidden = true; } }),
  );

  const isInAppeal = template.status === 'IN_APPEAL';
  const reviewActions = isInAppeal
    ? el('div', { class: 'wa-inline' },
      button({ label: t('wa.tpl.approveAppeal'), variant: 'quiet', size: 'sm', onClick: () => void run(() => api.reviewTemplate(template.id, 'APPROVED', 'NONE'), 'wa.saved.tplApproved') }),
      button({ label: t('wa.tpl.denyAppeal'), variant: 'danger', size: 'sm', onClick: () => { rejectRow.hidden = false; } }),
    )
    : el('div', { class: 'wa-inline' },
      button({ label: t('wa.tpl.approve'), variant: 'quiet', size: 'sm', onClick: () => void run(() => api.reviewTemplate(template.id, 'APPROVED', 'NONE'), 'wa.saved.tplApproved') }),
      button({ label: t('wa.tpl.reject'), variant: 'danger', size: 'sm', onClick: () => { rejectRow.hidden = false; appealRow.hidden = true; } }),
      button({ label: t('wa.tpl.pause'), variant: 'quiet', size: 'sm', onClick: () => void run(() => api.reviewTemplate(template.id, 'PAUSED', 'NONE'), 'wa.saved.tplPaused') }),
      button({ label: t('wa.tpl.disable'), variant: 'quiet', size: 'sm', onClick: () => void run(() => api.reviewTemplate(template.id, 'DISABLED', 'NONE'), 'wa.saved.tplDisabled') }),
      template.status === 'REJECTED'
        ? button({ label: t('wa.tpl.appeal'), variant: 'quiet', size: 'sm', onClick: () => { appealRow.hidden = false; rejectRow.hidden = true; } })
        : null,
    );

  const confirmDelete = () => openConfirmModal({
    title: t('wa.tpl.deleteOne'),
    body: t('wa.tpl.deleteOneWarn', { name: template.name, lang: template.language }),
    danger: true,
    onConfirm: async () => {
      try {
        await graph.del(`/${wabaId}/message_templates`, { name: template.name, hsm_id: template.id });
        toast(t('wa.deleted.tpl'), 'ok');
        await onDeleted?.();
      } catch (err) {
        clear(errHost); errHost.hidden = false; errHost.appendChild(graphErrorBox(err));
      }
    },
  });

  const duplicateTpl = async () => {
    clear(errHost); errHost.hidden = true;
    try {
      await waCtrl.duplicateTemplate(template.id, { name: `${template.name}_copy` });
      toast(t('wa.saved.tplDuplicated'), 'ok');
      await onChanged();
    } catch (err) {
      errHost.hidden = false; errHost.appendChild(graphErrorBox(err));
    }
  };

  scroll.append(el('div', { class: 'wa-stack-lg', style: { paddingTop: '16px' } },
    errHost,
    el('div', { class: 'wa-stack-sm' },
      el('div', { class: 'wa-inline', style: { justifyContent: 'space-between' } },
        statusInline(template.status, waLabel(template.status)),
        el('span', { class: 'wa-hint' }, `${waLabel(template.category)} · ${waLanguageLabel(template.language)}`),
      ),
      langBar,
      copyValue(template.id),
    ),
    renderTemplatePreview(createEmptyState(template), template, { showFold: false }),
    el('div', { class: 'wa-inline' },
      button({ label: t('wa.tpl.send'), variant: 'quiet', size: 'sm', onClick: onSend }),
      button({ label: t('wa.tpl.edit'), variant: 'quiet', size: 'sm', onClick: onEdit }),
      button({ label: t('wa.tpl.addLang'), variant: 'quiet', size: 'sm', onClick: onAddLang }),
      button({ label: t('wa.tpl.duplicate'), variant: 'quiet', size: 'sm', onClick: () => void duplicateTpl() }),
      button({ label: t('chat.delete'), variant: 'danger', size: 'sm', onClick: confirmDelete }),
    ),
    el('div', { class: 'wa-section' },
      el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.tpl.reviewAsMeta'))),
      template.rejected_reason && template.rejected_reason !== 'NONE'
        ? el('div', { class: 'wa-hint', style: { color: 'var(--bad)' } }, `${t('wa.tpl.reason')}: ${waLabel(template.rejected_reason)}`)
        : null,
      reviewActions,
      rejectRow,
      appealRow,
      el('div', { class: 'wa-inline' },
        el('span', { class: 'wa-hint' }, t('wa.tpl.quality')),
        qualSel,
        isUnrated ? el('span', { class: 'wa-hint' }, '—') : null,
      ),
      el('div', { class: 'wa-auto-sentence' },
        el('span', {}, t('wa.tpl.autoSentence')),
        delayIn,
        el('span', {}, t('wa.tpl.seconds')),
        button({ label: t('wa.tpl.scheduleBtn'), variant: 'quiet', size: 'sm', onClick: () => void run(() => waCtrl.scheduleReview(template.id, Number(delayIn.value) * 1000), 'wa.tpl.scheduled') }),
      ),
      el('div', { class: 'wa-stack-sm' },
        el('div', { class: 'wa-inline', style: { flexWrap: 'nowrap' } },
          catSel,
          button({ label: t('wa.tpl.changeCategory'), variant: 'quiet', size: 'sm', onClick: () => void run(async () => {
            await fetch(`/_sim/whatsapp/templates/${encodeURIComponent(template.id)}/category`, {
              method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ category: catSel.value, impending: impChk.checked }),
            });
          }, 'wa.saved.tplCategory') }),
        ),
        el('label', { class: 'wa-check-row', style: { fontSize: '13px' } }, impChk, el('span', {}, t('wa.tpl.impending'))),
      ),
    ),
    el('div', { class: 'wa-section' },
      el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.tpl.figures'))),
      el('div', { class: 'wa-figures-line' },
        el('span', { class: 'wa-figure-item' }, el('span', { class: 'wa-figure-val' }, String(st.sent)), t('wa.tpl.col.sent').toLowerCase()),
        el('span', { class: 'wa-figure-item' }, el('span', { class: 'wa-figure-val' }, String(st.delivered)), t('wa.tpl.col.delivered').toLowerCase()),
        el('span', { class: 'wa-figure-item' }, el('span', { class: 'wa-figure-val' }, String(st.read)), t('wa.tpl.col.read').toLowerCase()),
        el('span', { class: 'wa-figure-item' }, el('span', { class: 'wa-figure-val' }, String(st.clicked)), t('wa.tpl.col.clicked').toLowerCase()),
      ),
      renderTemplateChartSection({ wabaId, templateId: template.id }),
    ),
    el('div', { class: 'wa-section' },
      el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.tpl.history'))),
      el('div', { class: 'wa-hint' }, `${t('wa.tpl.lastUpdated')}: ${formatShortDate(template.last_updated_time)}`),
      el('div', { class: 'wa-hint' }, `${t('wa.tpl.paramFormat')}: ${waLabel(template.parameter_format || 'POSITIONAL')}`),
      rawJsonFold(t('wa.rawJson'), template, false),
    ),
  ));

  return detail;
}

export function renderTemplateLibrary({ onBack, onUse }) {
  const wrap = panel({ className: 'wa-fill' });
  const scroll = el('div', { class: 'wa-scroll' });
  const listHost = el('div', { class: 'wa-grid-2' });
  const errHost = el('div', { class: 'wa-err-slot', hidden: true });
  let items = [];
  let q = '';

  const searchIn = el('input', {
    type: 'search', class: 'k-input', placeholder: t('wa.tpl.libSearch'), style: { width: '240px', minHeight: '36px' },
    onInput: () => { q = searchIn.value.trim().toLowerCase(); draw(); },
  });

  wrap.append(
    head({
      title: t('wa.tpl.library'),
      ruled: true,
      actions: [searchIn, button({ label: t('wa.back'), variant: 'quiet', onClick: onBack })],
    }),
    scroll,
  );
  scroll.append(el('div', { class: 'wa-detail-inner wa-wide' }, errHost, listHost));

  const draw = () => {
    clear(listHost);
    const filtered = items.filter((it) => !q || `${it.name} ${it.body} ${it.topic}`.toLowerCase().includes(q));
    if (filtered.length === 0) {
      listHost.appendChild(emptyState({ message: t('wa.tpl.libEmpty') }));
      return;
    }
    for (const it of filtered) {
      listHost.appendChild(el('div', { class: 'wa-btn-card' },
        el('div', { class: 'wa-btn-card-head' },
          el('strong', {}, it.name),
          el('span', { class: 'wa-hint' }, `${waLabel(it.category)} · ${waLanguageLabel(it.language)}`),
        ),
        el('div', { style: { fontSize: '13.5px', color: 'var(--ink2)', whiteSpace: 'pre-wrap' } }, it.body || ''),
        el('div', { class: 'wa-btn-card-head' },
          el('span', { class: 'wa-hint' }, it.topic.replace(/_/g, ' ').toLowerCase()),
          button({
            label: t('wa.tpl.libUse'),
            variant: 'main',
            size: 'sm',
            onClick: () => onUse({
              name: it.name, category: it.category, language: it.language,
              components: [
                { type: 'BODY', text: it.body },
                ...(Array.isArray(it.buttons) && it.buttons.length > 0 ? [{ type: 'BUTTONS', buttons: it.buttons }] : []),
              ],
            }),
          }),
        ),
      ));
    }
  };

  void graph.get('/message_template_library').then((res) => {
    items = Array.isArray(res?.data) ? res.data : []; draw();
  }).catch((err) => { clear(errHost); errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); });
  return wrap;
}

export function renderSendTemplatePage({ template, phones, contacts, onBack }) {
  const root = el('div', { class: 'wa-editor-split' });
  const formPanel = panel({ className: 'wa-fill' });
  const previewPanel = panel({ className: 'wa-fill' });
  const formScroll = el('div', { class: 'wa-detail-scroll' });
  const previewScroll = el('div', { class: 'wa-scroll' });
  root.append(formPanel, previewPanel);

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
    clear(previewScroll);
    previewScroll.appendChild(renderTemplatePreview({ ...state, bodyExamples: bodyValues, headerExamples: headerValues }, buildSendPayload()));
  };
  const doSend = async () => {
    clear(errHost); errHost.hidden = true;
    try { await graph.post(`/${selectedPhone}/messages`, buildSendPayload()); toast(t('wa.tpl.sentOk'), 'ok', 3500); }
    catch (err) { errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
  };

  const phoneSel = el('select', { class: 'k-select', onChange: (ev) => { selectedPhone = ev.target.value; refreshPreview(); } },
    phones.map((p) => el('option', { value: p.id, selected: p.id === selectedPhone }, `${p.fields?.display_phone_number || p.id} — ${p.fields?.verified_name || ''}`)),
  );
  const toIn = el('input', { type: 'text', class: 'k-input k-mono', value: selectedTo, onInput: (ev) => { selectedTo = ev.target.value.trim(); refreshPreview(); } });
  const contactPick = contacts.length > 0
    ? el('select', { class: 'k-select', onChange: (ev) => { selectedTo = ev.target.value; toIn.value = selectedTo; refreshPreview(); } },
      contacts.map((c) => el('option', { value: c.wa_id || c.id }, `${c.name} (${c.handle || c.id})`)),
    ) : null;

  formScroll.append(el('div', { class: 'wa-stack-lg', style: { paddingTop: '16px' } },
    errHost,
    el('div', { class: 'wa-section' },
      el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.tpl.sendPhone')), phoneSel),
      el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.tpl.sendTo')), el('div', { class: 'wa-grid-2' }, contactPick, toIn)),
    ),
    ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(state.headerFormat) ? el('div', { class: 'wa-section' },
      el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.tpl.sendHeaderUrl')), el('input', { type: 'text', class: 'k-input k-mono', placeholder: 'https://... or media_id', onInput: (ev) => { headerMediaRef = ev.target.value; refreshPreview(); } })),
    ) : null,
    headerVars.length > 0 ? el('div', { class: 'wa-section' },
      el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.tpl.header'))),
      el('div', { class: 'wa-grid-2' }, headerVars.map((v) => el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, `{{${v}}}`), el('input', { type: 'text', class: 'k-input', value: headerValues[v] || '', onInput: (ev) => { headerValues[v] = ev.target.value; refreshPreview(); } })))),
    ) : null,
    bodyVars.length > 0 ? el('div', { class: 'wa-section' },
      el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.tpl.sendParams'))),
      el('div', { class: 'wa-grid-2' }, bodyVars.map((v) => el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, `{{${v}}}`), el('input', { type: 'text', class: 'k-input', value: bodyValues[v] || '', onInput: (ev) => { bodyValues[v] = ev.target.value; refreshPreview(); } })))),
    ) : null,
  ));

  formPanel.append(
    head({ title: `${t('wa.tpl.sendTitle')}: ${template.name}`, ruled: true, actions: [button({ label: t('wa.back'), variant: 'quiet', onClick: onBack })] }),
    formScroll,
    el('div', { class: 'wa-form-foot' },
      button({ label: t('chat.cancel'), variant: 'quiet', onClick: onBack }),
      button({ label: t('wa.tpl.sendSubmit'), variant: 'main', disabled: !selectedPhone, onClick: () => void doSend() }),
    ),
  );
  previewPanel.append(head({ title: t('wa.tpl.preview'), ruled: true }), previewScroll);
  refreshPreview();
  return root;
}
