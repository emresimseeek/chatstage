// Expandable Campaigns -> Ad Sets -> Ads table with right-aligned metrics and keyboard nav.
import { clear, el } from '../../lib/dom.js';
import { formatCount, formatMinorBudget, formatMoney } from '../../lib/ads-math.js';
import { t } from '../../i18n/index.js';
import { chevronIcon, statusPill, toggleSwitch } from '../../components/controls.js';

function metricCells(m, currency) {
  const resText = m.results > 0 ? `${formatCount(m.results)} ${t(`ads.result.${m.resultType}`)}` : '—';
  const cpr = m.results > 0 ? formatMoney(m.spend / m.results, currency) : '—';
  return [
    el('td', { class: 'num' }, resText),
    el('td', { class: 'num' }, formatMoney(m.spend, currency)),
    el('td', { class: 'num' }, formatCount(m.impressions)),
    el('td', { class: 'num' }, formatCount(m.clicks)),
    el('td', { class: 'num' }, cpr),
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
  return t('ads.budget.none');
}

function makeEmptyMetrics() {
  return { spend: 0, impressions: 0, clicks: 0, results: 0, resultType: '' };
}

export function renderAdsTable({
  container,
  state,
  onSelect,
  onToggleExpand,
  onToggleStatus,
  onAddChild,
}) {
  clear(container);
  const currency = state.account?.currency || 'USD';
  if (state.loading) {
    container.appendChild(el('div', { class: 'empty-state' }, t('ads.loading')));
    return;
  }
  if (!state.campaigns.length) {
    container.appendChild(el('div', { class: 'empty-state' }, t('ads.empty')));
    return;
  }

  const flatRows = [];
  const table = el('table', { class: 'data-table', role: 'treegrid' },
    el('thead', {}, el('tr', {},
      el('th', { class: 'sw-col' }, t('ads.col.onOff')),
      el('th', {}, t('ads.col.name')),
      el('th', {}, t('ads.col.delivery')),
      el('th', { class: 'num' }, t('ads.col.budget')),
      el('th', { class: 'num' }, t('ads.col.results')),
      el('th', { class: 'num' }, t('ads.col.spend')),
      el('th', { class: 'num' }, t('ads.col.impressions')),
      el('th', { class: 'num' }, t('ads.col.clicks')),
      el('th', { class: 'num' }, t('ads.col.cpr')),
    )),
  );
  const tbody = el('tbody');

  function makeRow(item, level, depth, isExpanded, hasExpand, parentCampaign) {
    const isSel = state.selected?.level === level && state.selected?.id === item.id;
    const isOn = (item.configured_status || item.status) === 'ACTIVE';
    const metricsMap = level === 'campaign' ? state.metrics.campaign : level === 'adset' ? state.metrics.adset : state.metrics.ad;
    const m = metricsMap.get(item.id) || makeEmptyMetrics();

    const expandBtn = hasExpand
      ? el('button', {
        type: 'button',
        class: `expand-btn${isExpanded ? ' open' : ''}`,
        'aria-label': t(isExpanded ? 'ads.collapse' : 'ads.expand'),
        'aria-expanded': isExpanded ? 'true' : 'false',
        onClick: (ev) => { ev.stopPropagation(); onToggleExpand(level, item.id); },
      }, chevronIcon(13))
      : el('span', { class: 'expand-spacer' });

    const tr = el('tr', {
      class: `clickable ads-level-${depth}${isSel ? ' selected' : ''}`,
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
          const next = flatRows[idx + (ev.key === 'ArrowDown' ? 1 : -1)];
          next?.focus();
        }
      },
    },
      el('td', { class: 'sw-col' }, toggleSwitch(isOn, (next) => onToggleStatus(level, item, next ? 'ACTIVE' : 'PAUSED'), item.name)),
      el('td', {},
        el('div', { class: 'ads-name-cell' },
          expandBtn,
          el('span', { class: 'ads-name-text', title: item.name || item.id }, item.name || item.id),
          el('span', { class: 'ads-level-tag' }, t(`ads.level.${level}`)),
        ),
      ),
      el('td', {}, statusPill(item.effective_status || item.status)),
      el('td', { class: 'num' }, budgetText(item, level, currency, parentCampaign)),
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
        el('td', { colspan: '9', style: { paddingLeft: '52px' } },
          el('span', {}, t('ads.emptyAdSets')), ' ',
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => onAddChild('adset', camp.id) }, t('ads.addChildAdSet')),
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
          el('td', { colspan: '9', style: { paddingLeft: '76px' } },
            el('span', {}, t('ads.emptyAds')), ' ',
            el('button', { type: 'button', class: 'btn btn-sm', onClick: () => onAddChild('ad', adset.id) }, t('ads.addChildAd')),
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
  tbody.appendChild(el('tr', { class: 'ads-totals-row' },
    el('td', {}),
    el('td', {}, t('ads.total')),
    el('td', {}),
    el('td', { class: 'num' }, '—'),
    ...metricCells(tot, currency),
  ));

  table.appendChild(tbody);
  container.appendChild(table);
}
