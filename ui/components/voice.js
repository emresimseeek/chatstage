// Custom waveform voice message player (zero external dependencies).
import { el, safeUrl } from '../lib/dom.js';
import { formatDuration } from '../lib/format.js';
import { icon } from './icons.js';

const WAVE_HEIGHTS = [30, 52, 78, 44, 92, 65, 38, 84, 96, 58, 72, 42, 88, 60, 35, 76, 54, 82, 48, 66, 32, 58, 40, 28];

export function buildVoicePlayer(media) {
  const src = safeUrl(media?.url);
  const audio = el('audio', { preload: 'metadata', src });
  const barsWrap = el('div', { class: 'voice-bars', role: 'slider', 'aria-label': 'Audio progress', tabindex: 0 });
  const bars = WAVE_HEIGHTS.map((h) => {
    const b = el('span', { class: 'voice-bar', style: { height: `${Math.max(20, h)}%` } });
    barsWrap.appendChild(b);
    return b;
  });
  const dur = el('span', { class: 'voice-dur' }, '00:00');
  const playBtn = el('button', { type: 'button', class: 'voice-play-btn', 'aria-label': 'Play' }, icon.play(13));

  const setProgress = (ratio) => {
    const cutoff = Math.round(Math.max(0, Math.min(1, ratio)) * bars.length);
    bars.forEach((b, i) => b.classList.toggle('played', i < cutoff));
  };
  const syncPlayIcon = () => playBtn.replaceChildren(audio.paused ? icon.play(13) : icon.pause(13));
  playBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  });
  audio.addEventListener('play', syncPlayIcon);
  audio.addEventListener('pause', syncPlayIcon);
  audio.addEventListener('ended', () => { syncPlayIcon(); setProgress(0); });
  audio.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(audio.duration)) dur.textContent = formatDuration(audio.duration);
  });
  audio.addEventListener('timeupdate', () => {
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      setProgress(audio.currentTime / audio.duration);
      dur.textContent = formatDuration(audio.currentTime);
    }
  });
  barsWrap.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
    const rect = barsWrap.getBoundingClientRect();
    const ratio = (ev.clientX - rect.left) / Math.max(1, rect.width);
    audio.currentTime = Math.max(0, Math.min(1, ratio)) * audio.duration;
    setProgress(ratio);
  });

  return el('div', { class: 'voice-player' }, playBtn, el('div', { class: 'voice-track' }, barsWrap, dur), audio);
}
