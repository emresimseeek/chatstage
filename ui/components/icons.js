// Own icon family (single 1.8 stroke width, clean geometry, zero external assets).
import { svgIcon } from '../lib/dom.js';

export const icon = {
  brand: (size = 24) => svgIcon([
    { d: 'M6.7 3h10.6a4.2 4.2 0 0 1 4.2 4.2v6.1a4.2 4.2 0 0 1-4.2 4.2h-5.8L6 21.2l1.3-3.7h-.6a4.2 4.2 0 0 1-4.2-4.2V7.2A4.2 4.2 0 0 1 6.7 3z' },
    { d: 'M7 8.3h10M7 12.2h6.5' },
  ], size),
  phone: (size = 18) => svgIcon([
    { tag: 'rect', x: 6, y: 2.5, width: 12, height: 19, rx: 2.5 },
    { d: 'M10.5 18.5h3' },
  ], size),
  chat: (size = 18) => svgIcon([
    { d: 'M20 11.5a7.5 7.5 0 0 1-11.2 6.5L4 19.5l1.5-4.6A7.5 7.5 0 1 1 20 11.5z' },
    { d: 'M8.5 11.5h7M8.5 8.5h4.5' },
  ], size),
  webhooks: (size = 18) => svgIcon([
    { d: 'M4 12h4l2.5-6 3 12 2.5-6H20' },
  ], size),
  faults: (size = 18) => svgIcon([
    { d: 'M13 2L4.5 13.5H11L10 22l9.5-11.5H13L13 2z' },
  ], size),
  business: (size = 18) => svgIcon([
    { tag: 'rect', x: 4, y: 4, width: 10, height: 16, rx: 1.5 },
    { d: 'M14 9h5a1 1 0 0 1 1 1v10H14' },
    { d: 'M7.5 8h3M7.5 12h3M7.5 16h3' },
  ], size),
  ads: (size = 18) => svgIcon([
    { d: 'M4 19V9' }, { d: 'M10 19V5' }, { d: 'M16 19v-7' }, { d: 'M20 19V11' },
  ], size),
  call: (size = 18) => svgIcon([
    { d: 'M5.5 4h3l1.5 4-2 1.8a11 11 0 0 0 6.2 6.2l1.8-2 4 1.5v3a1.5 1.5 0 0 1-1.6 1.5A15.5 15.5 0 0 1 4 5.6 1.5 1.5 0 0 1 5.5 4z' },
  ], size),
  hangup: (size = 20) => svgIcon([
    { d: 'M3.5 14.5c4.8-3.8 12.2-3.8 17 0l-1.8 3.2-3.7-1.1-.8-2.6a10 10 0 0 0-4.4 0l-.8 2.6-3.7 1.1-1.8-3.2z' },
  ], size),
  mic: (size = 18) => svgIcon([
    { tag: 'rect', x: 9, y: 3, width: 6, height: 10.5, rx: 3 },
    { d: 'M5.5 11.5a6.5 6.5 0 0 0 13 0' },
    { d: 'M12 18v3' },
  ], size),
  micOff: (size = 18) => svgIcon([
    { tag: 'rect', x: 9, y: 3, width: 6, height: 10.5, rx: 3 },
    { d: 'M5.5 11.5a6.5 6.5 0 0 0 11 4.6' },
    { d: 'M4 4l16 16' },
  ], size),
  video: (size = 18) => svgIcon([
    { tag: 'rect', x: 3, y: 6.5, width: 13, height: 11, rx: 2 },
    { d: 'M16 10l5-3v10l-5-3z' },
  ], size),
  videoOff: (size = 18) => svgIcon([
    { tag: 'rect', x: 3, y: 6.5, width: 13, height: 11, rx: 2 },
    { d: 'M16 10l5-3v10l-5-3z' },
    { d: 'M3 3l18 18' },
  ], size),
  keypad: (size = 18) => svgIcon([
    { tag: 'circle', cx: 7, cy: 6, r: 1.2, fill: 'currentColor', stroke: 'none' },
    { tag: 'circle', cx: 12, cy: 6, r: 1.2, fill: 'currentColor', stroke: 'none' },
    { tag: 'circle', cx: 17, cy: 6, r: 1.2, fill: 'currentColor', stroke: 'none' },
    { tag: 'circle', cx: 7, cy: 11.5, r: 1.2, fill: 'currentColor', stroke: 'none' },
    { tag: 'circle', cx: 12, cy: 11.5, r: 1.2, fill: 'currentColor', stroke: 'none' },
    { tag: 'circle', cx: 17, cy: 11.5, r: 1.2, fill: 'currentColor', stroke: 'none' },
    { tag: 'circle', cx: 7, cy: 17, r: 1.2, fill: 'currentColor', stroke: 'none' },
    { tag: 'circle', cx: 12, cy: 17, r: 1.2, fill: 'currentColor', stroke: 'none' },
    { tag: 'circle', cx: 17, cy: 17, r: 1.2, fill: 'currentColor', stroke: 'none' },
  ], size),
  send: (size = 18) => svgIcon([
    { d: 'M4 12l16-7-4 14-3.5-5L4 12z' },
  ], size),
  smile: (size = 18) => svgIcon([
    { tag: 'circle', cx: 12, cy: 12, r: 9 },
    { d: 'M8.5 14.5c1 1.6 2.2 2.2 3.5 2.2s2.5-.6 3.5-2.2' },
    { d: 'M9 9.5h.01M15 9.5h.01' },
  ], size),
  clip: (size = 18) => svgIcon([
    { d: 'M16.5 8.5l-6.8 6.8a2.2 2.2 0 1 1-3.1-3.1l7.4-7.4a3.8 3.8 0 0 1 5.4 5.4l-7.5 7.5a5.4 5.4 0 0 1-7.6-7.6l6.8-6.8' },
  ], size),
  reply: (size = 14) => svgIcon([
    { d: 'M9 14L4 9l5-5' },
    { d: 'M20 20v-6a5 5 0 0 0-5-5H4' },
  ], size),
  edit: (size = 14) => svgIcon([
    { d: 'M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z' },
  ], size),
  trash: (size = 14) => svgIcon([
    { d: 'M4 7h16' }, { d: 'M9 7V4h6v3' }, { d: 'M6 7l1 13h10l1-13' },
  ], size),
  close: (size = 16) => svgIcon([
    { d: 'M6 6l12 12M18 6L6 18' },
  ], size),
  panel: (size = 18) => svgIcon([
    { tag: 'rect', x: 3, y: 4, width: 18, height: 16, rx: 2 },
    { d: 'M15 4v16' },
  ], size),
  plus: (size = 16) => svgIcon([
    { d: 'M12 5v14M5 12h14' },
  ], size),
  file: (size = 18) => svgIcon([
    { d: 'M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z' },
    { d: 'M14 3v5h5' },
  ], size),
  pin: (size = 20) => svgIcon([
    { d: 'M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 1 1 13 0c0 4.8-6.5 11-6.5 11z' },
    { tag: 'circle', cx: 12, cy: 10, r: 2.3 },
  ], size),
  user: (size = 18) => svgIcon([
    { tag: 'circle', cx: 12, cy: 8.5, r: 3.5 },
    { d: 'M5 19.5c.8-3.6 3.5-5.5 7-5.5s6.2 1.9 7 5.5' },
  ], size),
  play: (size = 14) => svgIcon([
    { d: 'M7 5l12 7-12 7V5z', fill: 'currentColor', stroke: 'none' },
  ], size),
  pause: (size = 14) => svgIcon([
    { tag: 'rect', x: 6, y: 5, width: 4, height: 14, rx: 1, fill: 'currentColor', stroke: 'none' },
    { tag: 'rect', x: 14, y: 5, width: 4, height: 14, rx: 1, fill: 'currentColor', stroke: 'none' },
  ], size),
  sun: (size = 16) => svgIcon([
    { tag: 'circle', cx: 12, cy: 12, r: 4 },
    { d: 'M12 3v2M12 19v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M3 12h2M19 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4' },
  ], size),
  moon: (size = 16) => svgIcon([
    { d: 'M20 14.5A8.5 8.5 0 1 1 9.5 4a6.8 6.8 0 0 0 10.5 10.5z' },
  ], size),
  server: (size = 16) => svgIcon([
    { tag: 'rect', x: 3.5, y: 4, width: 17, height: 6.5, rx: 1.5 },
    { tag: 'rect', x: 3.5, y: 13.5, width: 17, height: 6.5, rx: 1.5 },
    { d: 'M7 7.25h.01M7 16.75h.01' },
  ], size),
  checkSingle: (size = 14) => svgIcon([
    { d: 'M5 12.5l4.2 4.2L19 7' },
  ], size, 2.0),
  checkDouble: (size = 15) => svgIcon([
    { d: 'M2 12.5l4.2 4.2L14 9' },
    { d: 'M9 12.5l4.2 4.2L22 7.8' },
  ], size, 1.9),
  alert: (size = 14) => svgIcon([
    { tag: 'circle', cx: 12, cy: 12, r: 9 },
    { d: 'M12 8v5M12 16h.01' },
  ], size),
  statusSignal: () => svgIcon([
    { tag: 'rect', x: 2, y: 15, width: 3.2, height: 5, rx: 1, fill: 'currentColor', stroke: 'none' },
    { tag: 'rect', x: 7.4, y: 11.5, width: 3.2, height: 8.5, rx: 1, fill: 'currentColor', stroke: 'none' },
    { tag: 'rect', x: 12.8, y: 8, width: 3.2, height: 12, rx: 1, fill: 'currentColor', stroke: 'none' },
    { tag: 'rect', x: 18.2, y: 4.5, width: 3.2, height: 15.5, rx: 1, fill: 'currentColor', stroke: 'none' },
  ], 13),
  statusWifi: () => svgIcon([
    { d: 'M3 9a13 13 0 0 1 18 0' },
    { d: 'M6.5 12.8a8 8 0 0 1 11 0' },
    { d: 'M10 16.5a3 3 0 0 1 4 0' },
    { tag: 'circle', cx: 12, cy: 19, r: 1.2, fill: 'currentColor', stroke: 'none' },
  ], 13, 2.0),
  statusBattery: () => svgIcon([
    { tag: 'rect', x: 2, y: 6.5, width: 17.5, height: 11, rx: 2.5 },
    { tag: 'rect', x: 4, y: 8.5, width: 12.5, height: 7, rx: 1.2, fill: 'currentColor', stroke: 'none' },
    { d: 'M21.5 10v4' },
  ], 18, 1.5),
  link: (size = 13) => svgIcon([
    { d: 'M14 4h6v6' },
    { d: 'M10 14L20 4' },
    { d: 'M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5' },
  ], size),
  copy: (size = 13) => svgIcon([
    { tag: 'rect', x: 9, y: 9, width: 11, height: 11, rx: 2 },
    { d: 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1' },
  ], size),
  flow: (size = 13) => svgIcon([
    { tag: 'rect', x: 4, y: 3.5, width: 16, height: 17, rx: 2 },
    { d: 'M8 8.5h8M8 12.5h8M8 16.5h5' },
  ], size),
};
