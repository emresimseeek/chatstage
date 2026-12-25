// Right inspector pane for selected campaign, ad set, or ad: feed preview, review actions, daily SVG chart.
import { clear, el, safeUrl } from '../../lib/dom.js';
import { extractDomain, formatCount, formatMinorBudget, formatMoney } from '../../lib/ads-math.js';
import { t } from '../../i18n/index.js';
import { copyableId, foldableJson, statusPill } from '../../components/controls.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildDailyChart(rows, currency) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return el('div', { class: 'inline-hint' }, t('ads.chart.empty'));
  }
  const sorted = [...rows].sort((a, b) => String(a.date_start || '').localeCompare(String(b.date_start || '')));
  const width = 320;
  const height = 112;
  const padB = 22;
  const maxSpend = Math.max(1, ...sorted.map((r) => Number(r.spend) || 0));
  const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, class: 'chart-svg', role: 'img', 'aria-label': t('ads.chart.heading') });

  for (let i = 0; i <= 2; i += 1) {
    const y = 8 + ((height - padB - 8) * i) / 2;
    svg.appendChild(svgEl('line', { x1: 0, x2: width, y1: y, y2: y, class: 'chart-grid' }));
  }

  const slotW = width / sorted.length;
  const barW = Math.max(6, Math.min(28, slotW * 0.62));
  sorted.forEach((r, idx) => {
    const spend = Number(r.spend) || 0;
    const h = Math.max(2, ((height - padB - 10) * spend) / maxSpend);
    const x = idx * slotW + (slotW - barW) / 2;
    const y = height - padB - h;
    const rect = svgEl('rect', { x: x.toFixed(1), y: y.toFixed(1), width: barW.toFixed(1), height: h.toFixed(1), rx: 3, class: 'chart-bar-spend' });
    const title = svgEl('title', {}, `${r.date_start}: ${formatMoney(spend, currency)} · ${formatCount(r.clicks)} ${t('ads.chart.clicks').toLowerCase()}`);
    rect.appendChild(title);
    svg.appendChild(rect);
    if (sorted.length <= 10 || idx === 0 || idx === sorted.length - 1 || idx === Math.floor(sorted.length / 2)) {
      const label = String(r.date_start || '').slice(5);
      svg.appendChild(svgEl('text', { x: (x + barW / 2).toFixed(1), y: height - 6, 'text-anchor': 'middle', class: 'chart-axis-text' }, label));
    }
  });

  const totalSpend = sorted.reduce((s, r) => s + (Number(r.spend) || 0), 0);
  const totalClicks = sorted.reduce((s, r) => s + (Number(r.clicks) || 0), 0);
  return el('div', { class: 'chart-box' },
    svg,
    el('div', { class: 'chart-legend' },
      el('span', {}, `${t('ads.chart.spend')}: ${formatMoney(totalSpend, currency)}`),
      el('span', {}, `${t('ads.chart.clicks')}: ${formatCount(totalClicks)}`),
    ),
  );
}

function buildFeedPreview(ad, creative, pageName) {
  const oss = creative?.object_story_spec?.link_data || {};
  const body = creative?.body || oss.message || '';
  const title = creative?.title || oss.name || ad.name || 'Ad';
  const domain = extractDomain(oss.link || creative?.link_url);
  const imgSrc = safeUrl(creative?.image_url || creative?.thumbnail_url || '');
  const cta = oss.call_to_action?.type ? String(oss.call_to_action.type).replace(/_/g, ' ') : t('ads.preview.cta');
  const initials = String(pageName || 'P').slice(0, 2).toUpperCase();

  return el('div', { class: 'feed-card' },
    el('div', { class: 'feed-head' },
      el('div', { class: 'avatar avatar-sm', style: { background: 'var(--accent)' } }, initials),
      el('div', { class: 'feed-meta' },
        el('span', { class: 'feed-page' }, pageName || 'Example Retail Page'),
        el('span', { class: 'feed-sponsored' }, t('ads.preview.sponsored')),
      ),
    ),
    body ? el('div', { class: 'feed-body' }, body) : null,
    imgSrc
      ? el('img', { class: 'feed-media', src: imgSrc, alt: title })
      : el('div', { class: 'feed-media-empty' }, title),
    el('div', { class: 'feed-foot' },
      el('div', { class: 'feed-foot-text' },
        el('span', { class: 'feed-domain' }, domain),
        el('span', { class: 'feed-title' }, title),
      ),
      el('span', { class: 'feed-cta' }, cta),
    ),
    el('div', { class: 'feed-actions' },
      el('span', {}, t('ads.preview.like')),
      el('span', {}, t('ads.preview.comment')),
      el('span', {}, t('ads.preview.share')),
    ),
  );
}

export function renderAdsInspector({ container, state, onEdit, onReview, onAddChild }) {
  clear(container);
  const sel = state.selected;
  if (!sel?.item) {
    container.appendChild(el('div', { class: 'empty-state' }, t('ads.selectHint')));
    return;
  }
  const { level, item } = sel;
  const currency = state.account?.currency || 'USD';

  container.appendChild(el('div', { class: 'detail-sec' },
    el('div', { class: 'detail-sec-head' },
      el('span', {}, t(`ads.level.${level}`)),
      el('div', { style: { display: 'flex', gap: '6px' } },
        level === 'campaign' ? el('button', { type: 'button', class: 'btn btn-sm', onClick: () => onAddChild('adset', item.id) }, t('ads.addChildAdSet')) : null,
        level === 'adset' ? el('button', { type: 'button', class: 'btn btn-sm', onClick: () => onAddChild('ad', item.id) }, t('ads.addChildAd')) : null,
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => onEdit(level, item) }, t('ads.edit')),
      ),
    ),
    el('div', { style: { fontWeight: '600', fontSize: 'var(--t-15)' } }, item.name || item.id),
    el('div', { class: 'detail-kv' }, el('span', {}, 'ID'), copyableId(item.id)),
    el('div', { class: 'detail-kv' }, el('span', {}, t('ads.col.delivery')), statusPill(item.effective_status || item.status)),
    item.objective ? el('div', { class: 'detail-kv' }, el('span', {}, t('ads.form.objective')), el('span', { class: 'mono', style: { fontSize: '12px' } }, item.objective)) : null,
    Number(item.daily_budget) > 0 ? el('div', { class: 'detail-kv' }, el('span', {}, t('ads.col.budget')), el('span', { class: 'tabular' }, t('ads.budget.daily', { val: formatMinorBudget(item.daily_budget, currency) }))) : null,
    Number(item.lifetime_budget) > 0 ? el('div', { class: 'detail-kv' }, el('span', {}, t('ads.col.budget')), el('span', { class: 'tabular' }, t('ads.budget.lifetime', { val: formatMinorBudget(item.lifetime_budget, currency) }))) : null,
  ));

  if (level === 'ad') {
    const creativeId = item.creative?.id || item.creative?.creative_id || '';
    const creative = state.creatives.find((c) => c.id === creativeId) || null;
    const pageName = state.pageName || 'Example Retail Page';
    container.appendChild(el('div', { class: 'detail-sec' },
      el('div', { class: 'detail-sec-head' }, t('ads.preview.heading')),
      buildFeedPreview(item, creative, pageName),
    ));

    const reasonIn = el('input', { type: 'text', class: 'input', placeholder: t('ads.review.reasonPlaceholder') });
    const feedback = item.ad_review_feedback?.global ? Object.values(item.ad_review_feedback.global).join('; ') : '';
    container.appendChild(el('div', { class: 'detail-sec' },
      el('div', { class: 'detail-sec-head' },
        el('span', {}, t('ads.review.heading')),
        statusPill(item.review_state || item.effective_status),
      ),
      feedback ? el('div', { class: 'api-error-box' }, feedback) : null,
      el('div', { class: 'review-actions' },
        reasonIn,
        el('div', { class: 'review-btn-row' },
          el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => onReview(item.id, 'approved') }, t('ads.review.approve')),
          el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: () => onReview(item.id, 'rejected', reasonIn.value.trim()) }, t('ads.review.reject')),
        ),
      ),
    ));
  }

  container.appendChild(el('div', { class: 'detail-sec' },
    el('div', { class: 'detail-sec-head' }, t('ads.chart.heading')),
    state.dailyLoading
      ? el('div', { class: 'inline-hint' }, t('ads.loading'))
      : buildDailyChart(state.dailyInsights, currency),
  ));

  container.appendChild(foldableJson(t('ads.rawJson'), item, false));
}
