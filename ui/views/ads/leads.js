// Lead forms tab: displays lead forms, fields, received leads, and customer submission form.
import { api } from '../../lib/api.js';
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { loadWorld } from '../../lib/graph.js';
import { getLang, t } from '../../i18n/index.js';
import { copyableId, foldableJson, graphErrorBox, statusPill } from '../../components/controls.js';
import { showToast } from '../../components/modals.js';

export function createLeadsTab() {
  const root = el('div', { class: 'sub-split' });
  const listPane = el('div', { class: 'list-pane' });
  const detailPane = el('div', { class: 'detail-pane', style: { background: 'var(--bg-surface)' } });
  root.append(listPane, detailPane);

  let forms = [];
  let selectedId = '';
  let submissions = [];
  let collidedId = false;
  let loading = false;

  async function loadForms() {
    loading = true;
    renderList();
    try {
      const world = await loadWorld(true);
      const objs = Array.isArray(world?.objects) ? world.objects : [];
      forms = objs.filter((o) => o.type === 'LeadgenForm').map((o) => o.fields || { id: o.id });
      collidedId = forms.length === 0 && objs.some((o) => o.id === '100000000301' && o.type !== 'LeadgenForm');
      if (!selectedId && forms[0]?.id) selectedId = forms[0].id;
      loading = false;
      renderList();
      if (selectedId) await loadSubmissions(selectedId);
      else renderDetail();
    } catch (err) {
      loading = false;
      clear(listPane);
      listPane.appendChild(el('div', { style: { padding: '12px' } }, graphErrorBox(err)));
    }
  }

  async function loadSubmissions(formId) {
    try {
      const res = await api.listLeadSubmissions(formId, 100);
      submissions = res?.data || [];
    } catch {
      submissions = [];
    }
    renderDetail();
  }

  function renderList() {
    clear(listPane);
    if (loading) {
      listPane.appendChild(el('div', { class: 'empty-state' }, t('ads.loading')));
      return;
    }
    if (forms.length === 0) {
      listPane.appendChild(el('div', { class: 'empty-state' },
        t('leads.emptyForms'),
        collidedId ? el('div', { class: 'inline-hint', style: { marginTop: '8px' } }, t('leads.collisionNote')) : null,
      ));
      return;
    }
    for (const f of forms) {
      const qs = Array.isArray(f.questions) ? f.questions.length : 0;
      listPane.appendChild(el('button', {
        type: 'button',
        class: `list-item${f.id === selectedId ? ' active' : ''}`,
        onClick: () => { selectedId = f.id; renderList(); void loadSubmissions(f.id); },
      },
        el('div', { class: 'list-item-top' },
          el('span', { class: 'list-item-title' }, f.name || f.id),
          statusPill(f.status || 'ACTIVE', undefined, { hideWhenOk: true }),
        ),
        el('div', { class: 'list-item-sub mono' }, `${f.id} · ${qs} fields`),
      ));
    }
  }

  function renderDetail() {
    clear(detailPane);
    const form = forms.find((f) => f.id === selectedId);
    if (!form) {
      detailPane.appendChild(el('div', { class: 'empty-state' }, t('leads.selectForm')));
      return;
    }
    const questions = Array.isArray(form.questions) ? form.questions : [];
    const inputs = new Map();
    const errHost = el('div');

    const submitForm = el('form', {
      class: 'biz-section-body',
      onSubmit: async (ev) => {
        ev.preventDefault();
        clear(errHost);
        const answers = questions.map((q) => ({ name: q.key || q.type, values: [inputs.get(q.key || q.type)?.value.trim() || ''] })).filter((a) => a.values[0]);
        try {
          await api.submitLead(form.id, answers);
          showToast(t('leads.submitted'), 'ok');
          for (const inp of inputs.values()) inp.value = '';
          await loadSubmissions(form.id);
        } catch (err) {
          errHost.appendChild(graphErrorBox(err));
        }
      },
    });
    for (const q of questions) {
      const key = q.key || q.type;
      const inp = el('input', { type: 'text', class: 'input', placeholder: q.label || key });
      inputs.set(key, inp);
      submitForm.appendChild(el('label', { class: 'field-label' }, q.label || key, inp));
    }
    submitForm.append(errHost, el('button', { type: 'submit', class: 'btn btn-primary btn-sm' }, t('leads.submitBtn')));

    const fieldsCard = el('div', { class: 'biz-section' },
      el('div', { class: 'biz-section-head' }, t('leads.fields')),
      el('div', { class: 'biz-section-body' },
        questions.map((q) => el('div', { class: 'detail-kv' },
          el('span', {}, q.label || q.key || q.type),
          el('span', { class: 'chip mono' }, q.type || 'CUSTOM'),
        )),
      ),
    );

    const leadsBody = el('div', { class: 'biz-section-body' });
    if (submissions.length === 0) {
      leadsBody.appendChild(el('div', { class: 'inline-hint' }, t('leads.emptyLeads')));
    } else {
      const lang = getLang();
      for (const lead of submissions) {
        const answersGrid = el('div', { class: 'lead-answers' });
        for (const fd of lead.field_data || []) {
          const qDef = questions.find((q) => (q.key || q.type) === fd.name);
          answersGrid.append(
            el('span', { class: 'lead-answer-label' }, qDef?.label || fd.name),
            el('span', { class: 'lead-answer-val' }, (fd.values || []).join(', ') || '—'),
          );
        }
        leadsBody.appendChild(el('div', { class: 'lead-card-row' },
          el('div', { class: 'detail-kv' },
            copyableId(lead.id),
            el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
              el('span', { class: 'status-quiet' }, t(lead.is_organic ? 'leads.organic' : 'leads.paid')),
              el('span', { class: 'inline-hint tabular' }, formatDateTime(lead.created_at, lang)),
            ),
          ),
          answersGrid,
        ));
      }
    }

    const inner = el('div', { class: 'biz-detail-inner' },
      el('div', { class: 'biz-detail-head' },
        el('div', { class: 'biz-detail-title-wrap' },
          el('h3', { class: 'biz-detail-title' }, form.name || form.id),
          el('div', { class: 'biz-detail-subrow' }, copyableId(form.id), statusPill(form.status || 'ACTIVE')),
        ),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void loadSubmissions(form.id) }, t('chat.refresh')),
      ),
      el('div', { class: 'lead-grid' },
        fieldsCard,
        el('div', { class: 'biz-section' }, el('div', { class: 'biz-section-head' }, t('leads.submitTitle')), submitForm),
      ),
      el('div', { class: 'biz-section' }, el('div', { class: 'biz-section-head' }, t('leads.submissions')), leadsBody),
      foldableJson(t('ads.rawJson'), form, false),
    );
    detailPane.appendChild(inner);
  }

  return {
    el: root,
    load: loadForms,
    refreshLabels() { renderList(); renderDetail(); },
    handleEvent(ev) { if (ev.type === 'leads.submitted') void (selectedId ? loadSubmissions(selectedId) : loadForms()); },
  };
}
