// Lead forms tab: list panel on the left, detail panel on the right.
import { api } from '../../lib/api.js';
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { loadWorld } from '../../lib/graph.js';
import { getLang, t } from '../../i18n/index.js';
import { graphErrorBox } from '../../components/controls.js';
import { button, codeBlock, copyValue, emptyState, field, head, input, keyValue, listRow, panel, split, statusDot, toast } from '../../components/kit.js';

function statusState(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'ACTIVE') return 'ok';
  if (s === 'ARCHIVED' || s === 'DELETED') return 'off';
  return 'warn';
}

function statusLabel(status) {
  const s = String(status || '').toUpperCase();
  if (!s) return '—';
  return s.toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

export function createLeadsTab() {
  const listContent = el('div', { class: 'k-list' });
  const listPanel = panel({ surface: 'list', className: 'ads-sub-list' }, listContent);
  const detailPanel = panel({ className: 'ads-sub-detail' });
  const root = split(listPanel, detailPanel, { className: 'ads-sub-split' });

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
      clear(listContent);
      listContent.appendChild(el('div', { class: 'ads-pad' }, graphErrorBox(err)));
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
    clear(listContent);
    if (loading) {
      listContent.appendChild(emptyState({ message: t('ads.loading') }));
      return;
    }
    if (forms.length === 0) {
      listContent.appendChild(emptyState({
        message: collidedId ? `${t('leads.emptyForms')} ${t('leads.collisionNote')}` : t('leads.emptyForms'),
      }));
      return;
    }
    for (const f of forms) {
      const qs = Array.isArray(f.questions) ? f.questions.length : 0;
      const isInactive = String(f.status || 'ACTIVE').toUpperCase() !== 'ACTIVE';
      listContent.appendChild(listRow({
        title: f.name || f.id,
        subtitle: t('ads.fieldsCount', { n: qs }),
        meta: isInactive ? statusDot(statusState(f.status)) : '',
        active: f.id === selectedId,
        onClick: () => {
          selectedId = f.id;
          renderList();
          void loadSubmissions(f.id);
        },
      }));
    }
  }

  function renderDetail() {
    clear(detailPanel);
    const form = forms.find((f) => f.id === selectedId);
    if (!form) {
      detailPanel.appendChild(emptyState({ message: t('leads.selectForm') }));
      return;
    }
    const questions = Array.isArray(form.questions) ? form.questions : [];
    const inputs = new Map();
    const errHost = el('div');

    const submitForm = el('form', {
      class: 'ads-lead-form',
      onSubmit: async (ev) => {
        ev.preventDefault();
        clear(errHost);
        const answers = questions
          .map((q) => ({ name: q.key || q.type, values: [inputs.get(q.key || q.type)?.value.trim() || ''] }))
          .filter((a) => a.values[0]);
        try {
          await api.submitLead(form.id, answers);
          toast(t('leads.submitted'), 'ok');
          for (const inp of inputs.values()) inp.value = '';
          await loadSubmissions(form.id);
        } catch (err) {
          errHost.appendChild(graphErrorBox(err));
        }
      },
    });
    for (const q of questions) {
      const key = q.key || q.type;
      const inp = input({ placeholder: q.label || key });
      inputs.set(key, inp);
      submitForm.appendChild(field({ label: q.label || key, control: inp }));
    }
    submitForm.append(
      errHost,
      el('div', { class: 'ads-lead-submit' }, button({ label: t('leads.submitBtn'), variant: 'main', type: 'submit' })),
    );

    const fieldsKv = keyValue(
      questions.map((q) => ({ key: q.label || q.key || q.type, value: q.type || 'CUSTOM', mono: true })),
    );

    const leadsHost = el('div', { class: 'ads-lead-list' });
    if (submissions.length === 0) {
      leadsHost.appendChild(el('div', { class: 'ads-note k-muted' }, t('leads.emptyLeads')));
    } else {
      const lang = getLang();
      for (const lead of submissions) {
        const answersGrid = el('div', { class: 'ads-lead-answers' });
        for (const fd of lead.field_data || []) {
          const qDef = questions.find((q) => (q.key || q.type) === fd.name);
          answersGrid.append(
            el('span', { class: 'k-muted' }, qDef?.label || fd.name),
            el('span', { class: 'ads-lead-val' }, (fd.values || []).join(', ') || '—'),
          );
        }
        leadsHost.appendChild(el('div', { class: 'ads-lead-row' },
          el('div', { class: 'ads-lead-row-head' },
            copyValue(lead.id),
            el('div', { class: 'ads-lead-row-meta' },
              el('span', { class: 'k-muted' }, t(lead.is_organic ? 'leads.organic' : 'leads.paid')),
              el('span', { class: 'k-muted k-num' }, formatDateTime(lead.created_at, lang)),
            ),
          ),
          answersGrid,
        ));
      }
    }

    const header = head({
      title: form.name || form.id,
      actions: [el('span', { class: 'ads-status' }, statusDot(statusState(form.status || 'ACTIVE')), el('span', {}, statusLabel(form.status || 'ACTIVE')))],
      ruled: true,
    });

    const body = el('div', { class: 'k-panel-body ads-detail-body' },
      keyValue([{ key: 'ID', value: copyValue(form.id) }]),
      el('div', { class: 'ads-lead-grid' },
        el('div', { class: 'ads-detail-sec' },
          el('div', { class: 'ads-detail-sec-head' }, t('leads.fields')),
          fieldsKv,
        ),
        el('div', { class: 'ads-detail-sec' },
          el('div', { class: 'ads-detail-sec-head' }, t('leads.submitTitle')),
          submitForm,
        ),
      ),
      el('div', { class: 'ads-detail-sec' },
        el('div', { class: 'ads-detail-sec-head' }, t('leads.submissions')),
        leadsHost,
      ),
      el('details', { class: 'ads-fold' },
        el('summary', { class: 'ads-fold-head' }, t('ads.rawJson')),
        el('div', { class: 'ads-fold-body' }, codeBlock(form)),
      ),
    );

    detailPanel.append(header, body);
  }

  return {
    el: root,
    load: loadForms,
    refreshLabels() { renderList(); renderDetail(); },
    handleEvent(ev) { if (ev.type === 'leads.submitted') void (selectedId ? loadSubmissions(selectedId) : loadForms()); },
  };
}
