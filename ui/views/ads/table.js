// Expandable Campaigns -> Ad Sets -> Ads tree table with kit styling and sticky totals row.
import { clear, el } from '../../lib/dom.js';
import { formatCount, formatMinorBudget, formatMoney } from '../../lib/ads-math.js';
import { t } from '../../i18n/index.js';
import { button, emptyState, statusDot, toggle } from '../../components/kit.js';
import { icon } from '../../components/icons.js';

function statusState(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'ACTIVE' || s === 'APPROVED') return 'ok';
  if (s === 'DISAPPROVED' || s === 'REJECTED' || s === 'WITH_ISSUES' || s === 'ERROR') return 'bad';
  if (s === 'PENDING_REVIEW' || s === 'IN_PROCESS' || s === 'LEARNING') return 'warn';
  return 'off';
}

function statusLabel(status) {
  const s = String(status || '').toUpperCase();
  if (!s) return '—';
  const key = `ads.status.${s}`;
  const val = t(key);
  if (val && val !== key) return val;
  return s.toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

function deliveryCell(status) {
  return el('span', { class: 'ads-status' },
    statusDot(statusState(status)),
    el('span', {}, statusLabel(status)),
  );
}

function metricCells(m, currency) {
  const hasResults = Number(m.results) > 0;
  const resText = hasResults ? `${formatCount(m.results)} ${t(`ads.result.${m.resultType}`)}` : '—';
  const cpr = hasResults ? formatMoney(m.spend / m.results, currency) : '—';
  const spendText = m.spend > 0 || m.impressions > 0 ? formatMoney(m.spend, currency) : '—';
  const impText = m.impressions > 0 ? formatCount(m.impressions) : '—';
  const clkText = m.clicks > 0 ? formatCount(m.clicks) : '—';
  return [
    el('td', { class: 'k-right k-num' }, resText),
    el('td', { class: 'k-right k-num' }, spendText),
    el('td', { class: 'k-right k-num' }, impText),
    el('td', { class: 'k-right k-num' }, clkText),
    el('td', { class: 'k-right k-num' }, cpr),
  ];
}

function budgetText(item, level, currency, parentCampaign) {
  const daily = Number(item.daily_budget) || 0;
  const lifetime = Number(item.lifetime_budget) || 0;
  if (daily > 0) return t('ads.budget.daily', { val: formatMinorBudget(daily, currency) });
  if (lifetime > 0) return t('ads.budget.lifetime', { val: formatMinorBudget(lifetime, currency) });
  if (level === 'adset' && parentCampaign && ((Number(parentCampaign.daily_budget) || 0) > 0 || (Number(parentCampaign.lifetime_budget) || 0) > 0)) {
    return t('ads.budget.cbo');
  }
  return '—';
}

function emptyMetrics() {
  return { spend: 0, impressions: 0, clicks: 0, results: 0, resultType: '' };
}

export function renderAdsTable({
  container,
  state,
  onSelect,
  onToggleExpand,
  onToggleStatus,
  onAddChild,
  onCreateCampaign,
}) {
  clear(container);
  const currency = state.account?.currency || 'USD';

  if (state.loading) {
    container.appendChild(emptyState({ message: t('ads.loading') }));
    return;
  }
  if (!state.campaigns.length) {
    container.appendChild(emptyState({
      message: t('ads.empty'),
      action: state.account && onCreateCampaign
        ? button({ label: t('ads.createCampaign'), variant: 'main', onClick: onCreateCampaign })
        : null,
    }));
    return;
  }

  const flatRows = [];
  const tableEl = el('table', { class: 'k-table ads-tree-table', role: 'treegrid' },
    el('thead', {}, el('tr', {},
      el('th', { class: 'ads-col-toggle' }, ''),
      el('th', {}, t('ads.col.name')),
      el('th', {}, t('ads.col.delivery')),
      el('th', { class: 'k-right' }, t('ads.col.budget')),
      el('th', { class: 'k-right' }, t('ads.col.results')),
      el('th', { class: 'k-right' }, t('ads.col.spend')),
      el('th', { class: 'k-right' }, t('ads.col.impressions')),
      el('th', { class: 'k-right' }, t('ads.col.clicks')),
      el('th', { class: 'k-right' }, t('ads.col.cpr')),
    )),
  );
  const tbody = el('tbody');

  function makeRow(item, level, depth, isExpanded, hasExpand, parentCampaign) {
    const isSel = state.selected?.level === level && state.selected?.id === item.id;
    const isOn = (item.configured_status || item.status) === 'ACTIVE';
    const metricsMap = level === 'campaign' ? state.metrics.campaign : level === 'adset' ? state.metrics.adset : state.metrics.ad;
    const m = metricsMap.get(item.id) || emptyMetrics();

    const expandBtn = hasExpand
      ? el('button', {
        type: 'button',
        class: `ads-expand${isExpanded ? ' is-open' : ''}`,
        'aria-label': t(isExpanded ? 'ads.collapse' : 'ads.expand'),
        'aria-expanded': isExpanded ? 'true' : 'false',
        onClick: (ev) => { ev.stopPropagation(); onToggleExpand(level, item.id); },
      }, icon.caretRight(12))
      : el('span', { class: 'ads-expand-spacer' });

    const tr = el('tr', {
      class: `k-tr-click ads-row ads-depth-${depth}${isSel ? ' k-tr-on' : ''}`,
      tabindex: '0',
      'aria-selected': isSel ? 'true' : 'false',
      onClick: () => onSelect(level, item),
      onKeydown: (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          onSelect(level, item);
        } else if (ev.key === 'ArrowRight' && hasExpand && !isExpanded) {
          ev.preventDefault();
          onToggleExpand(level, item.id);
        } else if (ev.key === 'ArrowLeft' && hasExpand && isExpanded) {
          ev.preventDefault();
          onToggleExpand(level, item.id);
        } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
          ev.preventDefault();
          const idx = flatRows.indexOf(tr);
          flatRows[idx + (ev.key === 'ArrowDown' ? 1 : -1)]?.focus();
        }
      },
    },
      el('td', { class: 'ads-col-toggle' },
        el('div', { class: 'ads-toggle-wrap' },
          toggle({
            checked: isOn,
            ariaLabel: item.name || item.id,
            onChange: (next) => onToggleStatus(level, item, next ? 'ACTIVE' : 'PAUSED'),
          }),
        ),
      ),
      el('td', { class: 'ads-col-name' },
        el('div', { class: 'ads-name-cell' },
          expandBtn,
          el('span', { class: 'ads-name-text k-ellipsis', title: item.name || item.id }, item.name || item.id),
          el('span', { class: 'ads-level-tag' }, t(`ads.level.${level}`)),
        ),
      ),
      el('td', {}, deliveryCell(item.effective_status || item.status)),
      el('td', { class: 'k-right k-num' }, budgetText(item, level, currency, parentCampaign)),
      ...metricCells(m, currency),
    );
    flatRows.push(tr);
    return tr;
  }

  for (const camp of state.campaigns) {
    const campOpen = state.expandedCampaignId === camp.id;
    tbody.appendChild(makeRow(camp, 'campaign', 0, campOpen, true, null));
    if (!campOpen) continue;
    const adsets = state.adsets.filter((a) => a.campaign_id === camp.id);
    if (adsets.length === 0) {
      tbody.appendChild(el('tr', { class: 'ads-empty-row' },
        el('td', { colspan: '9', class: 'ads-empty-indent-1' },
          el('span', { class: 'k-muted' }, t('ads.emptyAdSets')),
          button({ label: t('ads.addChildAdSet'), size: 'sm', onClick: () => onAddChild('adset', camp.id) }),
        ),
      ));
      continue;
    }
    for (const adset of adsets) {
      const adsetOpen = state.expandedAdsetId === adset.id;
      tbody.appendChild(makeRow(adset, 'adset', 1, adsetOpen, true, camp));
      if (!adsetOpen) continue;
      const ads = state.ads.filter((a) => a.adset_id === adset.id);
      if (ads.length === 0) {
        tbody.appendChild(el('tr', { class: 'ads-empty-row' },
          el('td', { colspan: '9', class: 'ads-empty-indent-2' },
            el('span', { class: 'k-muted' }, t('ads.emptyAds')),
            button({ label: t('ads.addChildAd'), size: 'sm', onClick: () => onAddChild('ad', adset.id) }),
          ),
        ));
        continue;
      }
      for (const ad of ads) {
        tbody.appendChild(makeRow(ad, 'ad', 2, false, false, camp));
      }
    }
  }

  const tot = state.totals;
  const tfoot = el('tfoot', {},
    el('tr', { class: 'ads-totals-row' },
      el('td', {}),
      el('td', {}, t('ads.total')),
      el('td', {}),
      el('td', { class: 'k-right k-num' }, '—'),
      ...metricCells(tot, currency),
    ),
  );

  tableEl.append(tbody, tfoot);
  container.appendChild(el('div', { class: 'k-table-wrap' }, tableEl));
}
