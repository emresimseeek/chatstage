// Right detail panel for selected campaign, ad set, or ad: preview, review, daily figures.
import { clear, el, safeUrl } from '../../lib/dom.js';
import { extractDomain, formatCount, formatMinorBudget, formatMoney } from '../../lib/ads-math.js';
import { t } from '../../i18n/index.js';
import { button, codeBlock, copyValue, head, iconButton, input, keyValue, statusDot } from '../../components/kit.js';
import { icon } from '../../components/icons.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (text !== undefined) node.textContent = text;
  return node;
}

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

function statusLine(status) {
  return el('span', { class: 'ads-status' }, statusDot(statusState(status)), el('span', {}, statusLabel(status)));
}

function buildDailyChart(rows, currency) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return el('div', { class: 'ads-note k-muted' }, t('ads.chart.empty'));
  }
  const sorted = [...rows].sort((a, b) => String(a.date_start || '').localeCompare(String(b.date_start || '')));
  const width = 320;
  const height = 112;
  const padB = 22;
  const maxSpend = Math.max(1, ...sorted.map((r) => Number(r.spend) || 0));
  const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, class: 'ads-chart-svg', role: 'img', 'aria-label': t('ads.chart.heading') });

  for (let i = 0; i <= 2; i += 1) {
    const y = 8 + ((height - padB - 8) * i) / 2;
    svg.appendChild(svgEl('line', { x1: 0, x2: width, y1: y, y2: y, class: 'ads-chart-grid' }));
  }

  const slotW = width / sorted.length;
  const barW = Math.max(6, Math.min(28, slotW * 0.62));
  sorted.forEach((r, idx) => {
    const spend = Number(r.spend) || 0;
    const h = Math.max(2, ((height - padB - 10) * spend) / maxSpend);
    const x = idx * slotW + (slotW - barW) / 2;
    const y = height - padB - h;
    const rect = svgEl('rect', { x: x.toFixed(1), y: y.toFixed(1), width: barW.toFixed(1), height: h.toFixed(1), rx: 3, class: 'ads-chart-bar' });
    rect.appendChild(svgEl('title', {}, `${r.date_start}: ${formatMoney(spend, currency)} · ${formatCount(r.clicks)} ${t('ads.chart.clicks').toLowerCase()}`));
    svg.appendChild(rect);
    if (sorted.length <= 10 || idx === 0 || idx === sorted.length - 1 || idx === Math.floor(sorted.length / 2)) {
      const label = String(r.date_start || '').slice(5);
      svg.appendChild(svgEl('text', { x: (x + barW / 2).toFixed(1), y: height - 6, 'text-anchor': 'middle', class: 'ads-chart-axis' }, label));
    }
  });

  const totalSpend = sorted.reduce((s, r) => s + (Number(r.spend) || 0), 0);
  const totalClicks = sorted.reduce((s, r) => s + (Number(r.clicks) || 0), 0);
  return el('div', { class: 'ads-chart' },
    svg,
    el('div', { class: 'ads-chart-legend k-num' },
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

  return el('div', { class: 'ads-feed' },
    el('div', { class: 'ads-feed-head' },
      el('div', { class: 'ads-feed-avatar' }, initials),
      el('div', { class: 'ads-feed-meta' },
        el('span', { class: 'ads-feed-page' }, pageName || 'Example Retail Page'),
        el('span', { class: 'ads-feed-sponsored' }, t('ads.preview.sponsored')),
      ),
    ),
    body ? el('div', { class: 'ads-feed-body' }, body) : null,
    imgSrc
      ? el('img', { class: 'ads-feed-media', src: imgSrc, alt: title })
      : el('div', { class: 'ads-feed-media-empty' }, title),
    el('div', { class: 'ads-feed-foot' },
      el('div', { class: 'ads-feed-foot-text' },
        el('span', { class: 'ads-feed-domain' }, domain),
        el('span', { class: 'ads-feed-title k-ellipsis' }, title),
      ),
      el('span', { class: 'ads-feed-cta' }, cta),
    ),
    el('div', { class: 'ads-feed-actions' },
      el('span', {}, t('ads.preview.like')),
      el('span', {}, t('ads.preview.comment')),
      el('span', {}, t('ads.preview.share')),
    ),
  );
}

export function renderAdsInspector({ container, state, onEdit, onReview, onAddChild, onClose }) {
  clear(container);
  const sel = state.selected;
  if (!sel?.item) return;

  const { level, item } = sel;
  const currency = state.account?.currency || 'USD';

  const actions = [
    level === 'campaign' ? button({ label: t('ads.addChildAdSet'), size: 'sm', onClick: () => onAddChild('adset', item.id) }) : null,
    level === 'adset' ? button({ label: t('ads.addChildAd'), size: 'sm', onClick: () => onAddChild('ad', item.id) }) : null,
    button({ label: t('ads.edit'), size: 'sm', onClick: () => onEdit(level, item) }),
    iconButton({ icon: icon.close(16), label: t('chat.close'), ghost: true, size: 'sm', onClick: onClose }),
  ].filter(Boolean);

  const header = head({ title: item.name || item.id, actions, ruled: true });

  const kvEntries = [
    { key: 'ID', value: copyValue(item.id) },
    { key: t('ads.col.delivery'), value: statusLine(item.effective_status || item.status) },
  ];
  if (item.objective) kvEntries.push({ key: t('ads.form.objective'), value: item.objective, mono: true });
  if (Number(item.daily_budget) > 0) kvEntries.push({ key: t('ads.col.budget'), value: t('ads.budget.daily', { val: formatMinorBudget(item.daily_budget, currency) }) });
  if (Number(item.lifetime_budget) > 0) kvEntries.push({ key: t('ads.col.budget'), value: t('ads.budget.lifetime', { val: formatMinorBudget(item.lifetime_budget, currency) }) });

  const body = el('div', { class: 'k-panel-body ads-detail-body' },
    el('div', { class: 'ads-detail-sec' },
      el('div', { class: 'ads-detail-label' }, t(`ads.level.${level}`)),
      keyValue(kvEntries),
    ),
  );

  if (level === 'ad') {
    const creativeId = item.creative?.id || item.creative?.creative_id || '';
    const creative = state.creatives.find((c) => c.id === creativeId) || null;
    body.appendChild(el('div', { class: 'ads-detail-sec' },
      el('div', { class: 'ads-detail-sec-head' }, t('ads.preview.heading')),
      buildFeedPreview(item, creative, state.pageName || 'Example Retail Page'),
    ));

    const reasonIn = input({ placeholder: t('ads.review.reasonPlaceholder') });
    const feedback = item.ad_review_feedback?.global ? Object.values(item.ad_review_feedback.global).join('; ') : '';
    body.appendChild(el('div', { class: 'ads-detail-sec' },
      el('div', { class: 'ads-detail-sec-head' },
        el('span', {}, t('ads.review.heading')),
        statusLine(item.review_state || item.effective_status),
      ),
      feedback ? el('div', { class: 'ads-error-text' }, feedback) : null,
      reasonIn,
      el('div', { class: 'ads-review-row' },
        button({ label: t('ads.review.approve'), variant: 'quiet', onClick: () => onReview(item.id, 'approved') }),
        button({ label: t('ads.review.reject'), variant: 'danger', onClick: () => onReview(item.id, 'rejected', reasonIn.value.trim()) }),
      ),
    ));
  }

  body.appendChild(el('div', { class: 'ads-detail-sec' },
    el('div', { class: 'ads-detail-sec-head' }, t('ads.chart.heading')),
    state.dailyLoading
      ? el('div', { class: 'ads-note k-muted' }, t('ads.loading'))
      : buildDailyChart(state.dailyInsights, currency),
  ));

  body.appendChild(el('details', { class: 'ads-fold' },
    el('summary', { class: 'ads-fold-head' }, t('ads.rawJson')),
    el('div', { class: 'ads-fold-body' }, codeBlock(item)),
  ));

  container.append(header, body);
}
