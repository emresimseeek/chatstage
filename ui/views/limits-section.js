// Limits section embedded inside the Faults view (/_sim/limits).
import { api } from '../lib/api.js';
import { clear, el } from '../lib/dom.js';
import { getLang, t } from '../i18n/index.js';
import { showToast } from '../components/modals.js';

const GROUPS = ['graph', 'whatsapp', 'messenger', 'instagram', 'ads', 'catalog'];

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

export function createLimitsSection() {
  const root = el('div', { class: 'limits-section' });
  let data = { enabled: true, rules: [], counters: [] };
  let activeGroup = 'all';

  async function load() {
    try {
      data = await api.getLimits();
      render();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function toggleMaster(next) {
    try {
      data = await api.saveLimits({ enabled: next });
      showToast(t('limits.saved'), 'ok', 1400);
      render();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function toggleRule(ruleKey, next) {
    try {
      data = await api.saveLimits({ rules: { [ruleKey]: { enabled: next } } });
      render();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function exhaust(ruleKey, bucketKey) {
    try {
      const res = await api.exhaustLimit(ruleKey, bucketKey);
      data = res.snapshot;
      showToast(t('limits.exhausted'), 'ok', 1600);
      render();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function reset(opts) {
    try {
      const res = await api.resetLimits(opts);
      data = res.snapshot;
      showToast(t('limits.resetDone'), 'ok', 1400);
      render();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  function renderCounterRow(c) {
    const tone = c.blocked ? 'danger' : c.pct >= 80 ? 'warn' : '';
    return el('tr', {},
      el('td', {},
        el('div', { class: 'limits-cell-title' }, ruleLabel(c)),
        el('div', { class: 'mono muted', style: { fontSize: '11px' } }, c.key),
      ),
      el('td', { class: 'tabular' },
        el('div', { class: 'limits-usage-line' },
          el('span', { class: 'mono' }, `${c.used} / ${c.limit}`),
          el('span', { class: tone ? `pill ${tone}` : 'status-quiet' }, `${c.pct}%`),
        ),
        el('div', { class: 'limits-bar' },
          el('div', { class: `limits-bar-fill${tone ? ` ${tone}` : ''}`, style: { width: `${Math.min(100, c.pct)}%` } }),
        ),
      ),
      el('td', { class: 'mono tabular', style: { whiteSpace: 'nowrap' } }, c.blocked ? formatRetry(c.retryAfterMs) : t('limits.ready')),
      el('td', { class: 'limits-actions-col' },
        el('div', { class: 'limits-actions-cell' },
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void reset({ bucketKey: c.key }) }, t('limits.reset')),
        ),
      ),
    );
  }

  function renderRuleRow(rule) {
    const matched = data.counters.filter((c) => c.ruleKey === rule.key);
    const worst = matched[0] || null;
    const usedText = rule.switchOnly
      ? (rule.enabled ? t('limits.switchOn') : t('limits.switchOff'))
      : `${worst ? worst.used : 0} / ${rule.limit} (${formatWindow(rule.windowMs)})`;
    const freeText = worst?.blocked ? formatRetry(worst.retryAfterMs) : t('limits.ready');
    const codeText = rule.subcode ? `${rule.code} / ${rule.subcode}` : String(rule.code);
    return el('tr', {},
      el('td', {},
        el('label', { class: 'check-row' },
          el('input', {
            type: 'checkbox',
            checked: Boolean(rule.enabled),
            disabled: !data.enabled,
            onChange: (e) => void toggleRule(rule.key, e.target.checked),
          }),
          el('span', { class: 'limits-cell-title' }, ruleLabel(rule)),
        ),
        el('div', { class: 'limits-sub-line' },
          el('span', { class: 'mono muted' }, rule.key),
          el('span', { class: 'status-quiet' }, `HTTP ${rule.httpStatus} · #${codeText}`),
          !rule.published ? el('span', { class: 'pill warn' }, t('limits.unpublished')) : null,
        ),
      ),
      el('td', { class: 'mono tabular', style: { whiteSpace: 'nowrap' } }, usedText),
      el('td', { class: 'mono tabular', style: { whiteSpace: 'nowrap' } }, worst?.blocked ? el('span', { class: 'pill danger' }, freeText) : el('span', { class: 'status-quiet' }, freeText)),
      el('td', { class: 'limits-actions-col' },
        el('div', { class: 'limits-actions-cell' },
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void exhaust(rule.key) }, t('limits.exhaust')),
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void reset({ ruleKey: rule.key }) }, t('limits.reset')),
        ),
      ),
    );
  }

  function render() {
    clear(root);
    const filterKeys = ['all', ...GROUPS];
    const filteredRules = activeGroup === 'all' ? data.rules : data.rules.filter((r) => r.group === activeGroup);

    const head = el('div', { class: 'limits-header' },
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '12px' } },
        el('h3', { class: 'limits-title' }, t('limits.title')),
        el('label', { class: 'check-row' },
          el('input', { type: 'checkbox', checked: Boolean(data.enabled), onChange: (e) => void toggleMaster(e.target.checked) }),
          el('span', {}, data.enabled ? t('limits.masterOn') : t('limits.masterOff')),
        ),
      ),
      el('div', { class: 'limits-toolbar-actions' },
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void load() }, t('limits.refresh')),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void reset({}) }, t('limits.resetCounters')),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void reset({ all: true }) }, t('limits.resetAll')),
      ),
    );

    const activeCounters = data.counters.filter((c) => c.used > 0 || c.blocked);
    const countersBlock = el('div', { class: 'limits-subblock' },
      el('div', { class: 'panel-section-head' },
        el('span', {}, t('limits.activeCounters')),
        el('span', { class: 'status-quiet tabular' }, `${activeCounters.length}`),
      ),
      activeCounters.length === 0
        ? el('div', { class: 'empty-state limits-empty' }, t('limits.noActiveCounters'))
        : el('div', { class: 'limits-table-wrap' },
            el('table', { class: 'data-table limits-table' },
              el('thead', {}, el('tr', {},
                el('th', {}, t('limits.colCounter')),
                el('th', {}, t('limits.colUsage')),
                el('th', {}, t('limits.colReset')),
                el('th', { class: 'limits-actions-col' }, t('limits.colActions')),
              )),
              el('tbody', {}, activeCounters.map(renderCounterRow)),
            ),
          ),
    );

    const groupTabs = el('div', { class: 'limits-group-tabs' },
      filterKeys.map((g) => el('button', {
        type: 'button',
        class: `btn btn-sm${activeGroup === g ? ' btn-primary' : ''}`,
        onClick: () => { activeGroup = g; render(); },
      }, t(`limits.group.${g}`))),
    );

    const rulesBlock = el('div', { class: 'limits-subblock' },
      el('div', { class: 'panel-section-head' },
        el('span', {}, t('limits.rulesHeading')),
        groupTabs,
      ),
      el('div', { class: 'limits-table-wrap' },
        el('table', { class: 'data-table limits-table' },
          el('thead', {}, el('tr', {},
            el('th', {}, t('limits.colRule')),
            el('th', {}, t('limits.colUsage')),
            el('th', {}, t('limits.colReset')),
            el('th', { class: 'limits-actions-col' }, t('limits.colActions')),
          )),
          el('tbody', {}, filteredRules.map(renderRuleRow)),
        ),
      ),
    );

    root.append(head, countersBlock, rulesBlock);
  }

  render();
  return { el: root, load, refreshLabels: render };
}
