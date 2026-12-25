// Limits and faults view (#/faults): two tabs, plain-word fault table, preset dialog.
import { api } from '../lib/api.js';
import { clear, el } from '../lib/dom.js';
import { t } from '../i18n/index.js';
import { icon } from '../components/icons.js';
import {
  button, confirm, dialog, emptyState, field, head, iconButton, input,
  openMenu, panel, statusDot, tabs, toast, toggle,
} from '../components/kit.js';
import { createLimitsSection } from './limits-section.js';

// Only fault presets the engine (src/core/faults.ts + src/core/router.ts) really supports.
const PRESETS = [
  { id: 'rate_limit', httpStatus: 429, errorCode: 4, pathPrefix: '/v27.0/', message: 'Application request limit reached' },
  { id: 'token_expired', httpStatus: 401, errorCode: 190, errorSubcode: 463, pathPrefix: '/v27.0/', message: 'Error validating access token: Session has expired.' },
  { id: 'not_on_whatsapp', httpStatus: 400, errorCode: 131026, pathPrefix: '/v27.0/', message: 'Message undeliverable' },
  { id: 'window_closed', httpStatus: 400, errorCode: 131047, pathPrefix: '/v27.0/', message: 'Re-engagement message' },
  { id: 'slow_answer', delayMs: 3000, pathPrefix: '/v27.0/' },
  { id: 'server_500', httpStatus: 500, errorCode: 1, pathPrefix: '/v27.0/', message: 'An unknown error has occurred.' },
  { id: 'webhook_lost', dropWebhook: true, pathPrefix: 'messages' },
  { id: 'restrict_account', kind: 'restricted' },
];

function describeRule(rule) {
  if (rule.dropWebhook) {
    const target = rule.pathPrefix ? rule.pathPrefix : t('faults.allEvents');
    const base = rule.objectId
      ? t('faults.desc.dropObj', { target, obj: rule.objectId })
      : t('faults.desc.drop', { target });
    return rule.remaining !== undefined ? `${base}, ${t('faults.desc.next', { n: rule.remaining })}` : base;
  }
  const scope = rule.objectId
    ? t('faults.desc.scopeObj', { obj: rule.objectId })
    : (rule.pathPrefix && rule.pathPrefix !== '/v27.0/' ? rule.pathPrefix : t('faults.desc.scopeAll'));
  if (rule.delayMs && rule.errorCode === undefined && rule.httpStatus === undefined) {
    const base = t('faults.desc.slow', { scope, ms: rule.delayMs });
    return rule.remaining !== undefined ? `${base}, ${t('faults.desc.next', { n: rule.remaining })}` : base;
  }
  const code = rule.errorCode ?? rule.httpStatus ?? 500;
  const base = rule.delayMs
    ? t('faults.desc.failDelay', { scope, code, ms: rule.delayMs })
    : t('faults.desc.fail', { scope, code });
  return rule.remaining !== undefined ? `${base}, ${t('faults.desc.next', { n: rule.remaining })}` : base;
}

function ruleStateMeta(rule) {
  if (!rule.enabled) return { dot: 'off', label: t('faults.statePaused') };
  if (rule.remaining !== undefined && rule.remaining <= 0) return { dot: 'off', label: t('faults.stateDone') };
  return { dot: 'bad', label: t('faults.stateActive') };
}

export function createFaultsView() {
  const root = el('div', { class: 'tl-page' });
  const mainPanel = panel();
  const headMount = el('div');
  const tabsMount = el('div');
  const faultsBody = el('div', { class: 'tl-tab-body' });
  const faultsScroll = el('div', { class: 'k-table-wrap' });
  faultsBody.appendChild(faultsScroll);

  let activeTab = 'faults';
  let state = { rules: [], restrictedAccountIds: [] };

  const limitsSection = createLimitsSection({
    onStateChange: () => { if (activeTab === 'limits') renderHead(); },
  });

  const tabBar = tabs({
    items: [
      { id: 'faults', label: t('faults.tabFaults') },
      { id: 'limits', label: t('faults.tabLimits') },
    ],
    active: activeTab,
    onChange: (id) => {
      activeTab = id;
      syncTabs();
      renderHead();
    },
  });
  tabsMount.appendChild(tabBar.el);

  mainPanel.append(headMount, tabsMount, faultsBody, limitsSection.el);
  root.appendChild(mainPanel);

  function syncTabs() {
    faultsBody.hidden = activeTab !== 'faults';
    limitsSection.el.hidden = activeTab !== 'limits';
    faultsBody.style.display = activeTab === 'faults' ? 'flex' : 'none';
    limitsSection.el.style.display = activeTab === 'limits' ? 'flex' : 'none';
  }

  async function persist(nextState, okMsg = '') {
    const prev = state;
    state = nextState;
    renderFaults();
    renderHead();
    try {
      state = await api.saveFaults(nextState);
      if (okMsg) toast(okMsg, 'ok', 1600);
      renderFaults();
      renderHead();
      return true;
    } catch (err) {
      state = prev;
      renderFaults();
      renderHead();
      toast(err instanceof Error ? err.message : String(err), 'error');
      return false;
    }
  }

  function openFaultDialog(existing = null, existingIdx = -1) {
    let mode = existing ? 'rule' : 'rule';
    let selectedPreset = existing ? '' : 'rate_limit';
    const initial = existing ? { ...existing } : {
      id: `fault-${Date.now().toString(36)}`,
      enabled: true,
      pathPrefix: '/v27.0/',
      objectId: '',
      httpStatus: 429,
      errorCode: 4,
      errorSubcode: '',
      delayMs: '',
      remaining: 3,
      dropWebhook: false,
      message: 'Application request limit reached',
    };

    const formWrap = el('div', { class: 'tl-form-stack' });
    const presetGrid = el('div', { class: 'tl-preset-grid' });
    const fieldsWrap = el('div', { class: 'tl-form-stack' });

    const pathIn = input({ value: initial.pathPrefix || '', mono: true, placeholder: '/v27.0/ or messages' });
    const objIn = input({ value: initial.objectId || '', mono: true, placeholder: '100000000070' });
    const statusIn = input({ type: 'number', value: initial.httpStatus ?? '', mono: true, placeholder: '500' });
    const codeIn = input({ type: 'number', value: initial.errorCode ?? '', mono: true, placeholder: '1' });
    const subcodeIn = input({ type: 'number', value: initial.errorSubcode ?? '', mono: true, placeholder: '' });
    const delayIn = input({ type: 'number', value: initial.delayMs ?? '', mono: true, placeholder: '0' });
    const remIn = input({ type: 'number', value: initial.remaining ?? '', mono: true, placeholder: '∞' });
    const msgIn = input({ value: initial.message || '', placeholder: '' });
    const acctIn = input({ value: '', mono: true, placeholder: t('faults.accountPlaceholder') });
    let dropWebhook = Boolean(initial.dropWebhook);

    const dropToggle = toggle({
      checked: dropWebhook,
      ariaLabel: t('faults.dropWebhook'),
      onChange: (next) => { dropWebhook = next; },
    });

    function applyPreset(preset) {
      selectedPreset = preset.id;
      mode = preset.kind === 'restricted' ? 'restricted' : 'rule';
      if (mode === 'rule') {
        pathIn.value = preset.pathPrefix ?? '';
        objIn.value = preset.objectId ?? '';
        statusIn.value = preset.httpStatus !== undefined ? String(preset.httpStatus) : '';
        codeIn.value = preset.errorCode !== undefined ? String(preset.errorCode) : '';
        subcodeIn.value = preset.errorSubcode !== undefined ? String(preset.errorSubcode) : '';
        delayIn.value = preset.delayMs !== undefined ? String(preset.delayMs) : '';
        msgIn.value = preset.message ?? '';
        dropWebhook = Boolean(preset.dropWebhook);
        dropToggle.classList.toggle('k-on', dropWebhook);
        dropToggle.setAttribute('aria-checked', dropWebhook ? 'true' : 'false');
      }
      renderDialogContent();
    }

    function renderDialogContent() {
      if (!existing) {
        clear(presetGrid);
        for (const p of PRESETS) {
          presetGrid.appendChild(el('button', {
            type: 'button',
            class: `tl-preset${selectedPreset === p.id ? ' k-on' : ''}`,
            onClick: () => applyPreset(p),
          },
            el('span', { class: 'tl-preset-title' }, t(`faults.preset.${p.id}`)),
            el('span', { class: 'tl-preset-sub' }, t(`faults.presetSub.${p.id}`)),
          ));
        }
      }
      clear(fieldsWrap);
      if (mode === 'restricted') {
        fieldsWrap.appendChild(field({ label: t('faults.accountId'), control: acctIn }));
        return;
      }
      fieldsWrap.append(
        el('div', { class: 'tl-form-grid' },
          field({ label: t('faults.pathPrefix'), control: pathIn }),
          field({ label: t('faults.objectId'), control: objIn }),
          field({ label: t('faults.httpStatus'), control: statusIn }),
          field({ label: t('faults.errorCode'), control: codeIn }),
          field({ label: t('faults.delayMs'), control: delayIn }),
          field({ label: t('faults.remaining'), control: remIn }),
        ),
        el('div', { class: 'tl-form-grid' },
          field({ label: t('faults.errorSubcode'), control: subcodeIn }),
          field({ label: t('faults.message'), control: msgIn }),
        ),
        el('div', { class: 'tl-check-line' }, el('span', {}, t('faults.dropWebhook')), dropToggle),
      );
    }

    renderDialogContent();
    if (!existing) formWrap.append(presetGrid);
    formWrap.append(fieldsWrap);

    const submit = async () => {
      if (mode === 'restricted') {
        const val = acctIn.value.trim();
        if (!val) { toast(t('faults.accountRequired'), 'error'); return; }
        if (state.restrictedAccountIds.includes(val)) { dlg.close(); return; }
        const ok = await persist({ ...state, restrictedAccountIds: [...state.restrictedAccountIds, val] }, t('faults.saved'));
        if (ok) dlg.close();
        return;
      }
      const rule = {
        id: initial.id,
        enabled: existing ? Boolean(existing.enabled) : true,
        ...(pathIn.value.trim() ? { pathPrefix: pathIn.value.trim() } : {}),
        ...(objIn.value.trim() ? { objectId: objIn.value.trim() } : {}),
        ...(statusIn.value !== '' ? { httpStatus: Number(statusIn.value) } : {}),
        ...(codeIn.value !== '' ? { errorCode: Number(codeIn.value) } : {}),
        ...(subcodeIn.value !== '' ? { errorSubcode: Number(subcodeIn.value) } : {}),
        ...(delayIn.value !== '' && Number(delayIn.value) > 0 ? { delayMs: Number(delayIn.value) } : {}),
        ...(remIn.value !== '' ? { remaining: Math.max(0, Number(remIn.value)) } : {}),
        ...(msgIn.value.trim() ? { message: msgIn.value.trim() } : {}),
        dropWebhook,
      };
      const rules = [...state.rules];
      if (existing && existingIdx >= 0) rules[existingIdx] = rule;
      else rules.push(rule);
      const ok = await persist({ ...state, rules }, t('faults.saved'));
      if (ok) dlg.close();
    };

    const dlg = dialog({
      title: existing ? t('faults.editTitle') : t('faults.newTitle'),
      body: formWrap,
      wide: true,
      footer: [
        button({ label: t('chat.cancel'), onClick: () => dlg.close() }),
        button({ label: existing ? t('faults.saveAll') : t('faults.createBtn'), variant: 'main', onClick: () => void submit() }),
      ],
    });
  }

  function renderHead() {
    clear(headMount);
    const actions = [];
    if (activeTab === 'faults') {
      const hasItems = state.rules.length > 0 || state.restrictedAccountIds.length > 0;
      if (hasItems) {
        actions.push(button({
          label: t('faults.newFault'),
          variant: 'main',
          icon: icon.plus(15),
          onClick: () => openFaultDialog(),
        }));
      }
    } else {
      const moreBtn = iconButton({
        icon: icon.dots(18),
        label: t('wh.moreActions'),
        onClick: () => openMenu(moreBtn, [
          { label: t('limits.resetCounters'), onSelect: () => void limitsSection.resetAll({}) },
          { label: t('limits.resetAll'), onSelect: () => void limitsSection.resetAll({ all: true }) },
        ]),
      });
      actions.push(
        el('div', { class: 'tl-head-toggle' },
          el('span', {}, t('limits.enforceLabel')),
          toggle({
            checked: limitsSection.isEnabled(),
            ariaLabel: t('limits.enforceLabel'),
            onChange: (next) => void limitsSection.toggleMaster(next),
          }),
        ),
        moreBtn,
      );
    }
    headMount.appendChild(head({ title: t('faults.pageTitle'), actions }));
  }

  function renderFaults() {
    clear(faultsScroll);
    const hasItems = state.rules.length > 0 || state.restrictedAccountIds.length > 0;
    if (!hasItems) {
      faultsScroll.appendChild(emptyState({
        message: t('faults.emptyRules'),
        action: button({ label: t('faults.newFault'), variant: 'main', icon: icon.plus(15), onClick: () => openFaultDialog() }),
      }));
      return;
    }

    const tbody = el('tbody');
    state.rules.forEach((rule, idx) => {
      const sm = ruleStateMeta(rule);
      const subParts = [];
      if (rule.message) subParts.push(rule.message);
      if (rule.pathPrefix) subParts.push(rule.pathPrefix);
      if (rule.objectId) subParts.push(rule.objectId);
      tbody.appendChild(el('tr', { class: 'k-tr-click', onClick: () => openFaultDialog(rule, idx) },
        el('td', {},
          el('div', { class: 'tl-rule-desc' }, describeRule(rule)),
          subParts.length ? el('div', { class: 'tl-rule-sub k-mono' }, subParts.join(' · ')) : null,
        ),
        el('td', {},
          el('span', { class: `tl-state-inline${sm.dot === 'bad' ? ' k-bad' : ''}` }, statusDot(sm.dot), el('span', {}, sm.label)),
        ),
        el('td', { class: 'k-right' },
          el('div', { class: 'tl-row-actions', onClick: (ev) => ev.stopPropagation() },
            toggle({
              checked: Boolean(rule.enabled),
              ariaLabel: t('faults.enabled'),
              onChange: (next) => {
                const rules = state.rules.map((r, i) => (i === idx ? { ...r, enabled: next } : r));
                void persist({ ...state, rules });
              },
            }),
            iconButton({
              icon: icon.trash(15),
              label: t('chat.delete'),
              ghost: true,
              size: 'sm',
              onClick: async () => {
                const ok = await confirm({
                  title: t('faults.deleteTitle'),
                  message: describeRule(rule),
                  confirmLabel: t('chat.delete'),
                  danger: true,
                });
                if (!ok) return;
                const rules = state.rules.filter((_, i) => i !== idx);
                void persist({ ...state, rules }, t('faults.saved'));
              },
            }),
          ),
        ),
      ));
    });

    for (const acctId of state.restrictedAccountIds) {
      tbody.appendChild(el('tr', {},
        el('td', {},
          el('div', { class: 'tl-rule-desc' }, t('faults.desc.restricted', { id: acctId })),
          el('div', { class: 'tl-rule-sub k-mono' }, acctId),
        ),
        el('td', {},
          el('span', { class: 'tl-state-inline k-bad' }, statusDot('bad'), el('span', {}, t('faults.stateRestricted'))),
        ),
        el('td', { class: 'k-right' },
          iconButton({
            icon: icon.trash(15),
            label: t('chat.delete'),
            ghost: true,
            size: 'sm',
            onClick: () => {
              const restrictedAccountIds = state.restrictedAccountIds.filter((x) => x !== acctId);
              void persist({ ...state, restrictedAccountIds }, t('faults.saved'));
            },
          }),
        ),
      ));
    }

    faultsScroll.appendChild(el('table', { class: 'k-table tl-faults-table' },
      el('thead', {}, el('tr', {},
        el('th', {}, t('faults.colRule')),
        el('th', {}, t('faults.colState')),
        el('th', { class: 'k-right' }, t('faults.colActions')),
      )),
      tbody,
    ));
  }

  async function load() {
    try {
      const next = await api.getFaults();
      state = {
        rules: Array.isArray(next?.rules) ? next.rules : [],
        restrictedAccountIds: Array.isArray(next?.restrictedAccountIds) ? next.restrictedAccountIds : [],
      };
      renderFaults();
      renderHead();
      await limitsSection.load();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  function refreshAll() {
    clear(tabsMount);
    const bar = tabs({
      items: [
        { id: 'faults', label: t('faults.tabFaults') },
        { id: 'limits', label: t('faults.tabLimits') },
      ],
      active: activeTab,
      onChange: (id) => { activeTab = id; syncTabs(); renderHead(); },
    });
    tabsMount.appendChild(bar.el);
    renderHead();
    renderFaults();
    limitsSection.refreshLabels();
  }

  syncTabs();
  renderHead();
  renderFaults();

  return {
    el: root,
    mount() { void load(); },
    handleEvent(ev) { if (ev.type === '_reconnected') void load(); },
    refreshLabels: refreshAll,
  };
}
