// Own illustrated geometric portraits (SVG) for invented customers + clean fallback.
import { avatarColor, el, initials, safeUrl } from '../lib/dom.js';
import { icon } from './icons.js';
import { withTooltip } from './kit.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const PORTRAITS = [
  { bg: '#dfe8e6', skin: '#e8be9e', hair: '#2c2520', shirt: '#3a6b65', hairStyle: 'bob', glasses: false },
  { bg: '#e9e2d8', skin: '#c9936d', hair: '#1d1a18', shirt: '#6b5344', hairStyle: 'short', glasses: true },
  { bg: '#e0e3ec', skin: '#f1ccb0', hair: '#6b4226', shirt: '#495a8f', hairStyle: 'wave', glasses: false },
  { bg: '#e9e0df', skin: '#a66e4a', hair: '#181414', shirt: '#7d4c55', hairStyle: 'bun', glasses: false },
  { bg: '#e1e8df', skin: '#e6b895', hair: '#4a3728', shirt: '#4e6f52', hairStyle: 'side', glasses: true },
  { bg: '#eae4d7', skin: '#d8a37c', hair: '#2b241f', shirt: '#8f693e', hairStyle: 'curly', glasses: false },
];

function svgNode(tag, attrs = {}) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

function pickIndex(seed) {
  let h = 0;
  const s = String(seed || '');
  for (let i = 0; i < s.length; i += 1) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return Math.abs(h) % PORTRAITS.length;
}

export function buildPortraitSvg(seed) {
  const p = PORTRAITS[pickIndex(seed)];
  const svg = svgNode('svg', { viewBox: '0 0 64 64', role: 'img', 'aria-hidden': 'true' });
  svg.appendChild(svgNode('rect', { x: 0, y: 0, width: 64, height: 64, fill: p.bg }));

  if (p.hairStyle === 'bun') {
    svg.appendChild(svgNode('circle', { cx: 32, cy: 14, r: 9, fill: p.hair }));
  }
  if (p.hairStyle === 'bob' || p.hairStyle === 'wave') {
    svg.appendChild(svgNode('rect', { x: 17, y: 18, width: 30, height: 28, rx: 14, fill: p.hair }));
  }
  if (p.hairStyle === 'curly') {
    for (const [cx, cy] of [[21, 21], [27, 15], [37, 15], [43, 21], [20, 29], [44, 29]]) {
      svg.appendChild(svgNode('circle', { cx, cy, r: 7, fill: p.hair }));
    }
  }

  // Shoulders / shirt
  svg.appendChild(svgNode('path', {
    d: 'M12 64c2-13 11-18 20-18s18 5 20 18z',
    fill: p.shirt,
  }));
  // Neck
  svg.appendChild(svgNode('rect', { x: 27, y: 39, width: 10, height: 10, rx: 4, fill: p.skin }));
  // Face
  svg.appendChild(svgNode('ellipse', { cx: 32, cy: 29, rx: 11.5, ry: 13.5, fill: p.skin }));

  // Front hair
  if (p.hairStyle === 'short' || p.hairStyle === 'side') {
    svg.appendChild(svgNode('path', {
      d: p.hairStyle === 'side'
        ? 'M20 26c1-11 9-13 13-13 7 0 11 5 11 13-4-4-8-5-13-5-4 0-8 1-11 5z'
        : 'M20 25c1-9 6-12 12-12s11 3 12 12c-3-4-7-5-12-5s-9 1-12 5z',
      fill: p.hair,
    }));
  } else {
    svg.appendChild(svgNode('path', {
      d: 'M20.5 25c1-8 6-11 11.5-11s10.5 3 11.5 11c-3-3-7-4-11.5-4s-8.5 1-11.5 4z',
      fill: p.hair,
    }));
  }

  // Eyes & smile
  svg.appendChild(svgNode('circle', { cx: 28, cy: 29.5, r: 1.4, fill: '#221f1c' }));
  svg.appendChild(svgNode('circle', { cx: 36, cy: 29.5, r: 1.4, fill: '#221f1c' }));
  if (p.glasses) {
    svg.appendChild(svgNode('rect', { x: 23.5, y: 26, width: 7.5, height: 6.5, rx: 2, fill: 'none', stroke: '#2c2925', 'stroke-width': 1.4 }));
    svg.appendChild(svgNode('rect', { x: 33, y: 26, width: 7.5, height: 6.5, rx: 2, fill: 'none', stroke: '#2c2925', 'stroke-width': 1.4 }));
    svg.appendChild(svgNode('line', { x1: 31, y1: 29.2, x2: 33, y2: 29.2, stroke: '#2c2925', 'stroke-width': 1.4 }));
  }
  svg.appendChild(svgNode('path', {
    d: 'M28.5 35c1.2 1.6 2.3 2.1 3.5 2.1s2.3-.5 3.5-2.1',
    fill: 'none', stroke: '#6c4534', 'stroke-width': 1.4, 'stroke-linecap': 'round',
  }));
  return svg;
}

export function renderAvatar(entity, sizeClass = '', usePortrait = true) {
  const cls = `avatar ${sizeClass}`.trim();
  const url = safeUrl(entity?.picture);
  if (url) {
    return el('div', { class: cls }, el('img', { src: url, alt: entity?.name || '' }));
  }
  if (usePortrait) {
    return el('div', { class: cls }, buildPortraitSvg(entity?.id || entity?.name || 'p'));
  }
  return el('div', { class: cls, style: { background: avatarColor(entity?.id || entity?.name) } },
    initials(entity?.name || entity?.handle || '?'));
}

const CHANNEL_MARK_COLOR = {
  whatsapp: 'var(--ch-wa)',
  messenger: 'var(--ch-ms)',
  instagram: 'var(--ch-ig)',
};

function channelMarkIcon(channel) {
  if (channel === 'messenger') return icon.chMessenger(10);
  if (channel === 'instagram') return icon.chInstagram(10);
  return icon.chWhatsapp(10);
}

/** Circular customer portrait with the channel's small round mark and tooltip. */
export function renderCustomerAvatar(entity, channel = 'whatsapp', { size = 36, channelTitle = '' } = {}) {
  const url = safeUrl(entity?.picture);
  const face = el('div', { class: 'fc', style: { width: `${size}px`, height: `${size}px` } },
    url
      ? el('img', { src: url, alt: entity?.name || '' })
      : buildPortraitSvg(entity?.id || entity?.name || 'p'),
  );
  const bg = CHANNEL_MARK_COLOR[channel] || CHANNEL_MARK_COLOR.whatsapp;
  const mark = el('i', {
    class: 'fc-mark',
    style: { background: bg },
    'aria-label': channelTitle || channel,
  }, channelMarkIcon(channel));
  if (channelTitle) withTooltip(mark, channelTitle);
  face.appendChild(mark);
  return face;
}
