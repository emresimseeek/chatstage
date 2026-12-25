// Limits tab content inside Limits and faults (#/faults).
import { api } from '../lib/api.js';
import { clear, el } from '../lib/dom.js';
import { getLang, t } from '../i18n/index.js';
import { icon } from '../components/icons.js';
import {
  button, emptyState, field, input, keyValue, select, sheet, statusDot, toast, toggle,
} from '../components/kit.js';

const GROUPS = ['all', 'graph', 'whatsapp', 'messenger', 'instagram', 'ads', 'catalog'];

function formatWindow(ms) {
  if (!ms || ms <= 0) return '—';
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)}h`;
  return `${Math.round(ms / 86_400_000)}d`;
}

function formatRetry(ms) {
  if (!ms || ms <= 0) return t('limits.ready');
  if (ms < 1000) return `${Math.ceil(ms)}ms`;
  const totalSec = Math.ceil(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  if (m < 60) return s > 0 ? `${m}m ${s}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
}

function ruleLabel(rule) {
  return getLang() === 'tr' ? (rule.labelTr || rule.label) : rule.label;
}

export function createLimitsSection({ onStateChange } = {}) {
  const root = el('div', { class: 'tl-tab-body' });
  const toolbar = el('div', { class: 'tl-toolbar' });
  const scrollWrap = el('div', { class: 'k-table-wrap' });
  root.append(toolbar, scrollWrap);

  let data = { enabled: true, rules: [], counters: [] };
  let activeGroup = 'all';
  let showAll = false;
  let openSheet = null;
  let openRuleKey = '';

  function worstCounter(ruleKey) {
    const matched = data.counters.filter((c) => c.ruleKey === ruleKey);
    if (!matched.length) return null;
    matched.sort((a, b) => (b.blocked ? 1 : 0) - (a.blocked ? 1 : 0) || (b.pct - a.pct) || (b.used - a.used));
    return matched[0];
  }

  function isRuleRelevant(rule) {
    const worst = worstCounter(rule.key);
    if (worst && (worst.used > 0 || worst.blocked)) return true;
    if (rule.switchOnly && rule.enabled) return true;
    if (!rule.switchOnly && !rule.enabled) return true;
    if (rule.overridden || rule.customized) return true;
    return false;
  }

  async function load() {
    try {
      data = await api.getLimits();
      onStateChange?.(data);
      render();
      if (openSheet && openRuleKey) {
        const nextRule = data.rules.find((r) => r.key === openRuleKey);
        if (nextRule) showRuleSheet(nextRule);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function toggleMaster(next) {
    const prev = data.enabled;
    data = { ...data, enabled: next };
    onStateChange?.(data);
    try {
      data = await api.saveLimits({ enabled: next });
      onStateChange?.(data);
      toast(t('limits.saved'), 'ok', 1400);
      render();
    } catch (err) {
      data = { ...data, enabled: prev };
      onStateChange?.(data);
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function saveRulePatch(ruleKey, patch) {
    try {
      data = await api.saveLimits({ rules: { [ruleKey]: patch } });
      onStateChange?.(data);
      toast(t('limits.saved'), 'ok', 1400);
      render();
      if (openSheet && openRuleKey === ruleKey) {
        const updated = data.rules.find((r) => r.key === ruleKey);
        if (updated) showRuleSheet(updated);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function exhaust(ruleKey, bucketKey) {
    try {
      const res = await api.exhaustLimit(ruleKey, bucketKey);
      data = res.snapshot;
      onStateChange?.(data);
      toast(t('limits.exhausted'), 'ok', 1800);
      render();
      if (openSheet && openRuleKey === ruleKey) {
        const updated = data.rules.find((r) => r.key === ruleKey);
        if (updated) showRuleSheet(updated);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function reset(opts = {}) {
    try {
      const res = await api.resetLimits(opts);
      data = res.snapshot;
      onStateChange?.(data);
      toast(t('limits.resetDone'), 'ok', 1400);
      render();
      if (openSheet && openRuleKey) {
        const updated = data.rules.find((r) => r.key === openRuleKey);
        if (updated) showRuleSheet(updated);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  function showRuleSheet(rule) {
    if (openSheet) openSheet.close();
    openRuleKey = rule.key;
    const worst = worstCounter(rule.key);
    const codeText = rule.subcode ? `${rule.code} / ${rule.subcode}` : String(rule.code);
    const limitIn = input({
      type: 'number',
      value: rule.limit ?? '',
      mono: true,
      disabled: Boolean(rule.switchOnly),
    });
    const enabledToggle = toggle({
      checked: Boolean(rule.enabled),
      disabled: !data.enabled,
      ariaLabel: t('limits.ruleEnabled'),
      onChange: (next) => void saveRulePatch(rule.key, { enabled: next }),
    });

    const body = el('div', { class: 'tl-sheet-stack' },
      el('div', { class: 'tl-check-line' },
        el('span', {}, rule.switchOnly ? t('limits.switchRule') : t('limits.ruleEnabled')),
        enabledToggle,
      ),
      keyValue([
        { key: t('limits.techName'), value: rule.key, copy: true },
        { key: t('limits.errorCode'), value: `HTTP ${rule.httpStatus} · #${codeText}`, mono: true },
        { key: t('limits.publishedLabel'), value: rule.published ? t('limits.publishedYes') : t('limits.unpublished') },
        { key: t('limits.windowLabel'), value: rule.switchOnly ? '—' : formatWindow(rule.windowMs), mono: true },
        {
          key: t('limits.colReset'),
          value: worst?.blocked ? formatRetry(worst.retryAfterMs) : t('limits.ready'),
        },
      ]),
      !rule.switchOnly
        ? field({
            label: t('limits.limitValue'),
            control: el('div', { style: { display: 'flex', gap: '8px' } },
              limitIn,
              button({
                label: t('limits.saveValue'),
                variant: 'main',
                onClick: () => {
                  const num = Number(limitIn.value);
                  if (!Number.isFinite(num) || num < 0) return;
                  void saveRulePatch(rule.key, { limit: Math.floor(num) });
                },
              }),
            ),
          })
        : null,
      worst && (worst.used > 0 || worst.blocked)
        ? keyValue([{ key: t('limits.activeBucket'), value: `${worst.used} / ${worst.limit} (${worst.pct}%)`, mono: true }])
        : null,
    );

    const footer = el('div', { class: 'tl-sheet-actions' },
      button({ label: t('limits.exhaust'), onClick: () => void exhaust(rule.key) }),
      button({ label: t('limits.reset'), onClick: () => void reset({ ruleKey: rule.key }) }),
    );

    openSheet = sheet({
      title: ruleLabel(rule),
      body,
      footer,
      onClose: () => { openSheet = null; openRuleKey = ''; },
    });
  }

  function renderToolbar(hiddenCount) {
    clear(toolbar);
    const groupSel = select({
      ariaLabel: t('limits.filterChannel'),
      options: GROUPS.map((g) => ({ value: g, label: t(`limits.group.${g}`) })),
      value: activeGroup,
      onChange: () => { activeGroup = groupSel.value; render(); },
    });
    groupSel.classList.add('tl-toolbar-select');

    const countText = hiddenCount > 0 && !showAll
      ? t('limits.hiddenCount', { n: hiddenCount })
      : '';

    toolbar.append(
      el('div', { class: 'tl-toolbar-left' },
        groupSel,
        countText ? el('span', { class: 'k-muted', style: { fontSize: '13px' } }, countText) : null,
      ),
      button({
        label: showAll ? t('limits.showActiveOnly') : t('limits.showAll'),
        size: 'sm',
        icon: icon.caretDown(11),
        onClick: () => { showAll = !showAll; render(); },
      }),
    );
  }

  function renderRuleRow(rule) {
    const worst = worstCounter(rule.key);
    const used = worst ? worst.used : 0;
    const cap = rule.limit || 0;
    const pct = rule.switchOnly ? (rule.enabled ? 100 : 0) : (worst ? Math.min(100, worst.pct) : (cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0));
    const barTone = worst?.blocked ? ' k-bad' : pct >= 80 ? ' k-warn' : '';
    const usageText = rule.switchOnly
      ? (rule.enabled ? t('limits.switchOn') : t('limits.switchOff'))
      : `${used} / ${cap}`;
    const freeText = worst?.blocked ? formatRetry(worst.retryAfterMs) : t('limits.ready');

    return el('tr', {
      class: 'k-tr-click',
      tabindex: 0,
      onClick: () => showRuleSheet(rule),
      onKeydown: (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); showRuleSheet(rule); } },
    },
      el('td', {},
        el('div', { class: 'tl-rule-desc' }, ruleLabel(rule)),
        !rule.enabled && !rule.switchOnly
          ? el('div', { class: 'tl-rule-sub' }, t('limits.disabledRule'))
          : null,
      ),
      el('td', {},
        el('div', { class: 'tl-usage-cell' },
          el('span', { class: 'tl-usage-num' }, usageText),
          rule.switchOnly
            ? null
            : el('div', { class: 'tl-bar' }, el('div', { class: `tl-bar-fill${barTone}`, style: { width: `${pct}%` } })),
        ),
      ),
      el('td', { class: 'k-right' },
        worst?.blocked
          ? el('span', { class: 'tl-state-inline k-bad' }, statusDot('bad'), el('span', { class: 'k-num' }, freeText))
          : el('span', { class: 'k-muted k-num' }, freeText),
      ),
    );
  }

  function render() {
    clear(scrollWrap);
    const byGroup = activeGroup === 'all' ? data.rules : data.rules.filter((r) => r.group === activeGroup);
    const relevant = byGroup.filter(isRuleRelevant);
    const visible = showAll ? byGroup : relevant;
    const hiddenCount = Math.max(0, byGroup.length - relevant.length);

    renderToolbar(hiddenCount);

    if (visible.length === 0) {
      scrollWrap.appendChild(emptyState({
        message: t('limits.noActiveCounters'),
        action: hiddenCount > 0
          ? button({ label: t('limits.showAll'), onClick: () => { showAll = true; render(); } })
          : null,
      }));
      return;
    }

    const tbody = el('tbody');
    const groupOrder = GROUPS.filter((g) => g !== 'all');
    const presentGroups = groupOrder.filter((g) => visible.some((r) => r.group === g));
    const showGroupHeaders = activeGroup === 'all' && presentGroups.length > 0;

    for (const g of showGroupHeaders ? presentGroups : [activeGroup]) {
      const items = showGroupHeaders ? visible.filter((r) => r.group === g) : visible;
      if (showGroupHeaders) {
        tbody.appendChild(el('tr', { class: 'tl-limit-group-row' },
          el('td', { colspan: 3 }, t(`limits.group.${g}`)),
        ));
      }
      for (const rule of items) tbody.appendChild(renderRuleRow(rule));
    }

    scrollWrap.appendChild(el('table', { class: 'k-table' },
      el('thead', {}, el('tr', {},
        el('th', {}, t('limits.colRule')),
        el('th', {}, t('limits.colUsage')),
        el('th', { class: 'k-right' }, t('limits.colReset')),
      )),
      tbody,
    ));
  }

  render();

  return {
    el: root,
    load,
    isEnabled: () => Boolean(data.enabled),
    toggleMaster,
    resetAll: (opts) => reset(opts),
    refreshLabels: render,
  };
}
