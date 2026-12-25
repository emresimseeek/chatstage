// Lightweight built-in emoji picker popover and quick reaction strip.
import { el } from '../lib/dom.js';

export const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

const EMOJIS = [
  '😀', '😃', '😄', '😁', '😊', '🙂', '😉', '😍',
  '🥰', '😘', '😎', '🤔', '🤨', '😐', '😑', '🙄',
  '😮', '😢', '😭', '😤', '😡', '🥳', '🤩', '🤗',
  '👍', '👎', '👏', '🙌', '🙏', '🤝', '💪', '✌️',
  '❤️', '🧡', '💛', '💚', '💙', '💜', '✨', '🔥',
  '🎉', '✅', '❌', '⚠️', '📍', '📞', '📎', '📷',
  '🎙️', '🎬', '📄', '📦', '🛒', '💳', '⏰', '☕',
];

export function buildEmojiPopover(onPick) {
  const grid = el('div', { class: 'emoji-grid', role: 'listbox' });
  for (const ch of EMOJIS) {
    grid.appendChild(el('button', {
      type: 'button',
      class: 'emoji-btn',
      role: 'option',
      'aria-label': ch,
      onClick: () => onPick(ch),
    }, ch));
  }
  return el('div', { class: 'popover' }, grid);
}
