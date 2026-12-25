// Hand-drawn SVG daily line chart for GET /{waba}/template_analytics (zero external libraries).
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { buildSelect } from './helpers.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const SERIES = [
  { key: 'sent', color: 'var(--accent)', labelKey: 'wa.tpl.col.sent' },
  { key: 'delivered', color: 'var(--msg-accent)', labelKey: 'wa.tpl.col.delivered' },
  { key: 'read', color: 'var(--warn)', labelKey: 'wa.tpl.col.read' },
];

function svgNode(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function buildDailySeries(points, rangeDays, endSec) {
  const daySec = 86400;
  const endDay = Math.floor(endSec / daySec) * daySec;
  const byDay = new Map();
  for (const dp of points || []) {
    const day = Math.floor(Number(dp.start || 0) / daySec) * daySec;
    byDay.set(day, {
      sent: (byDay.get(day)?.sent || 0) + (Number(dp.sent) || 0),
      delivered: (byDay.get(day)?.delivered || 0) + (Number(dp.delivered) || 0),
      read: (byDay.get(day)?.read || 0) + (Number(dp.read) || 0),
    });
  }
  const out = [];
  for (let i = rangeDays - 1; i >= 0; i -= 1) {
    const ts = endDay - i * daySec;
    const hit = byDay.get(ts) || { sent: 0, delivered: 0, read: 0 };
    const d = new Date(ts * 1000);
    const label = `${d.getUTCDate()}/${d.getUTCMonth() + 1}`;
    out.push({ ts, label, ...hit });
  }
  return out;
}

function drawChartSvg(days) {
  const w = 520;
  const h = 150;
  const padL = 34;
  const padR = 12;
  const padT = 12;
  const padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxVal = Math.max(1, ...days.flatMap((d) => [d.sent, d.delivered, d.read]));
  const yTicks = [0, Math.ceil(maxVal / 2), maxVal];
  const xAt = (idx) => padL + (days.length <= 1 ? plotW / 2 : (idx / (days.length - 1)) * plotW);
  const yAt = (val) => padT + plotH - (val / maxVal) * plotH;

  const svg = svgNode('svg', { viewBox: `0 0 ${w} ${h}`, class: 'wa-chart-svg', role: 'img', 'aria-label': t('wa.tpl.chartTitle') });
  for (const val of [...new Set(yTicks)]) {
    const y = yAt(val);
    svg.appendChild(svgNode('line', { x1: padL, y1: y, x2: w - padR, y2: y, stroke: 'var(--border)', 'stroke-width': 1 }));
    const lbl = svgNode('text', { x: padL - 6, y: y + 4, 'text-anchor': 'end', fill: 'var(--text-muted)', 'font-size': 10 });
    lbl.textContent = String(val);
    svg.appendChild(lbl);
  }
  const step = Math.max(1, Math.ceil(days.length / 6));
  days.forEach((d, idx) => {
    if (idx === 0 || idx === days.length - 1 || idx % step === 0) {
      const lbl = svgNode('text', { x: xAt(idx), y: h - 6, 'text-anchor': 'middle', fill: 'var(--text-muted)', 'font-size': 10 });
      lbl.textContent = d.label;
      svg.appendChild(lbl);
    }
  });
  for (const s of SERIES) {
    const pathD = days.map((d, idx) => `${idx === 0 ? 'M' : 'L'}${xAt(idx).toFixed(1)},${yAt(d[s.key]).toFixed(1)}`).join(' ');
    svg.appendChild(svgNode('path', { d: pathD, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    days.forEach((d, idx) => {
      if (d[s.key] <= 0 && days.length > 14) return;
      const dot = svgNode('circle', { cx: xAt(idx).toFixed(1), cy: yAt(d[s.key]).toFixed(1), r: 2.6, fill: s.color });
      const title = svgNode('title');
      title.textContent = `${d.label} · ${t(s.labelKey)}: ${d[s.key]}`;
      dot.appendChild(title);
      svg.appendChild(dot);
    });
  }
  return svg;
}

export function renderTemplateChartSection({ wabaId, templateId }) {
  let rangeDays = 7;
  const chartHost = el('div', { class: 'wa-chart-box' });
  const rangeSel = buildSelect(['7', '30', '90'], String(rangeDays), (v) => { rangeDays = Number(v); void load(); }, (d) => t('wa.acc.days', { d }));
  const legend = el('div', { class: 'wa-chart-legend' }, SERIES.map((s) =>
    el('span', {}, el('span', { class: 'wa-chart-dot', style: { background: s.color } }), t(s.labelKey)),
  ));

  const load = async () => {
    clear(chartHost);
    if (!wabaId) { chartHost.appendChild(el('div', { class: 'wa-chart-empty' }, t('wa.tpl.chartEmpty'))); return; }
    const end = Math.floor(Date.now() / 1000);
    const start = end - (rangeDays - 1) * 86400;
    try {
      const res = await graph.get(`/${wabaId}/template_analytics`, {
        start, end, granularity: 'DAILY',
        template_ids: JSON.stringify([templateId]),
        metric_types: JSON.stringify(['SENT', 'DELIVERED', 'READ']),
      });
      const points = res?.data?.[0]?.data_points || [];
      const days = buildDailySeries(points, rangeDays, end);
      const hasData = days.some((d) => d.sent > 0 || d.delivered > 0 || d.read > 0);
      if (!hasData) {
        chartHost.appendChild(el('div', { class: 'wa-chart-empty' }, t('wa.tpl.chartEmpty')));
        return;
      }
      chartHost.append(drawChartSvg(days), legend);
    } catch {
      chartHost.appendChild(el('div', { class: 'wa-chart-empty' }, t('wa.tpl.chartEmpty')));
    }
  };

  void load();
  return el('div', { class: 'wa-chart-wrap wa-stack-md' },
    el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.tpl.chartTitle')), rangeSel),
    chartHost,
  );
}
