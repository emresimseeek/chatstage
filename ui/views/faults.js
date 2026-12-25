// Faults view: manages /_sim/faults rules and restricted account IDs.
import { api } from '../lib/api.js';
import { clear, el } from '../lib/dom.js';
import { t } from '../i18n/index.js';
import { showToast } from '../components/modals.js';
import { createLimitsSection } from './limits-section.js';

export function createFaultsView() {
  const root = el('div', { class: 'full-view' });
  const header = el('div', { class: 'pane-header' });
  const scroll = el('div', { class: 'faults-scroll' });
  const limitsSection = createLimitsSection();
  root.append(header, scroll);

  let state = { rules: [], restrictedAccountIds: [] };
  let newAccountId = '';

  async function save() {
    try {
      state = await api.saveFaults(state);
      showToast(t('faults.saved'), 'ok');
      render();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  function addRule() {
    state.rules.push({
      id: `fault-${Date.now().toString(36)}`,
      enabled: true,
      pathPrefix: '',
      objectId: '',
      httpStatus: 500,
      errorCode: 1,
      delayMs: 0,
      dropWebhook: false,
      message: '',
    });
    render();
  }

  function renderRuleCard(rule, idx) {
    const updateField = (key, val) => { state.rules[idx] = { ...state.rules[idx], [key]: val }; };
    return el('div', { class: 'panel-section' },
      el('div', { class: 'panel-section-head' },
        el('label', { class: 'check-row' },
          el('input', { type: 'checkbox', checked: Boolean(rule.enabled), onChange: (e) => updateField('enabled', e.target.checked) }),
          el('span', { class: 'mono' }, rule.id || `rule-${idx + 1}`),
        ),
        el('button', {
          type: 'button', class: 'btn btn-sm btn-danger',
          onClick: () => { state.rules.splice(idx, 1); render(); },
        }, t('chat.delete')),
      ),
      el('div', { class: 'panel-section-body' },
        el('div', { class: 'form-grid' },
          el('label', { class: 'field-label' }, t('faults.pathPrefix'),
            el('input', { type: 'text', class: 'input', value: rule.pathPrefix || '', placeholder: '/v27.0/', onInput: (e) => updateField('pathPrefix', e.target.value || undefined) })),
          el('label', { class: 'field-label' }, t('faults.objectId'),
            el('input', { type: 'text', class: 'input', value: rule.objectId || '', onInput: (e) => updateField('objectId', e.target.value || undefined) })),
          el('label', { class: 'field-label' }, t('faults.httpStatus'),
            el('input', { type: 'number', class: 'input tabular', value: rule.httpStatus ?? 500, onInput: (e) => updateField('httpStatus', e.target.value ? Number(e.target.value) : undefined) })),
          el('label', { class: 'field-label' }, t('faults.errorCode'),
            el('input', { type: 'number', class: 'input tabular', value: rule.errorCode ?? 1, onInput: (e) => updateField('errorCode', e.target.value ? Number(e.target.value) : undefined) })),
          el('label', { class: 'field-label' }, t('faults.delayMs'),
            el('input', { type: 'number', min: 0, class: 'input tabular', value: rule.delayMs ?? 0, onInput: (e) => updateField('delayMs', e.target.value ? Number(e.target.value) : undefined) })),
          el('label', { class: 'field-label' }, t('faults.remaining'),
            el('input', { type: 'number', min: 0, class: 'input tabular', value: rule.remaining ?? '', placeholder: '∞', onInput: (e) => updateField('remaining', e.target.value === '' ? undefined : Number(e.target.value)) })),
        ),
        el('label', { class: 'field-label' }, t('faults.message'),
          el('input', { type: 'text', class: 'input', value: rule.message || '', onInput: (e) => updateField('message', e.target.value || undefined) })),
        el('label', { class: 'check-row' },
          el('input', { type: 'checkbox', checked: Boolean(rule.dropWebhook), onChange: (e) => updateField('dropWebhook', e.target.checked) }),
          el('span', {}, t('faults.dropWebhook')),
        ),
      ),
    );
  }

  function render() {
    clear(header);
    header.append(
      el('h2', { class: 'pane-title' }, t('faults.title')),
      el('div', { style: { display: 'flex', gap: '8px' } },
        el('button', { type: 'button', class: 'btn btn-sm', onClick: addRule }, t('faults.addRule')),
        el('button', { type: 'button', class: 'btn btn-sm btn-primary', onClick: () => void save() }, t('faults.saveAll')),
      ),
    );

    clear(scroll);
    const rulesCol = el('div', { class: 'panel-section' },
      el('div', { class: 'panel-section-head' }, t('faults.rules')),
    );
    if (state.rules.length === 0) {
      rulesCol.appendChild(el('div', { class: 'muted' }, t('faults.emptyRules')));
    } else {
      const rulesBody = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } });
      state.rules.forEach((rule, idx) => rulesBody.appendChild(renderRuleCard(rule, idx)));
      rulesCol.appendChild(rulesBody);
    }

    const acctIn = el('input', {
      type: 'text', class: 'input', value: newAccountId, placeholder: t('faults.accountPlaceholder'),
      onInput: (e) => { newAccountId = e.target.value; },
    });
    const list = el('div', { class: 'restricted-list' });
    if (state.restrictedAccountIds.length === 0) {
      list.appendChild(el('div', { class: 'muted' }, t('faults.emptyRestricted')));
    } else {
      for (const id of state.restrictedAccountIds) {
        list.appendChild(el('div', { class: 'restricted-item' },
          el('span', { class: 'mono' }, id),
          el('button', {
            type: 'button', class: 'btn btn-sm',
            onClick: () => { state.restrictedAccountIds = state.restrictedAccountIds.filter((x) => x !== id); render(); },
          }, t('chat.delete')),
        ));
      }
    }

    const restrictedCol = el('div', { class: 'panel-section' },
      el('div', { class: 'panel-section-head' }, t('faults.restricted')),
      el('div', { class: 'panel-section-body' },
        el('form', {
          style: { display: 'flex', gap: '8px' },
          onSubmit: (ev) => {
            ev.preventDefault();
            const val = newAccountId.trim();
            if (!val || state.restrictedAccountIds.includes(val)) return;
            state.restrictedAccountIds.push(val);
            newAccountId = '';
            render();
          },
        }, acctIn, el('button', { type: 'submit', class: 'btn btn-sm' }, t('faults.addAccount'))),
        list,
      ),
    );

    scroll.append(rulesCol, restrictedCol, limitsSection.el);
  }

  async function load() {
    try {
      const next = await api.getFaults();
      state = { rules: Array.isArray(next?.rules) ? next.rules : [], restrictedAccountIds: Array.isArray(next?.restrictedAccountIds) ? next.restrictedAccountIds : [] };
      render();
      await limitsSection.load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  render();

  return {
    el: root,
    mount() { void load(); },
    handleEvent(ev) { if (ev.type === '_reconnected') void load(); },
    refreshLabels() { render(); limitsSection.refreshLabels(); },
  };
}
