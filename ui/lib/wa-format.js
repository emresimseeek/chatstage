// Pure DOM WhatsApp text formatter (never parses HTML) and plain-text stripper for chat list previews.
// Supports *bold*, _italic_, ~strike~, `inline code`, ```code block```, > quote, bullet and numbered lists.
import { el } from './dom.js';

const INLINE_SOURCE = '(`[^`\\n]+`|\\*(?=\\S)[^*\\n]*(?<=\\S)\\*|_(?=\\S)[^_\\n]*(?<=\\S)_|~(?=\\S)[^~\\n]*(?<=\\S)~)';

export function appendWaInline(parent, text) {
  const s = String(text || '');
  const re = new RegExp(INLINE_SOURCE, 'g');
  let last = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (m.index > last) parent.appendChild(document.createTextNode(s.slice(last, m.index)));
    const tok = m[0];
    const inner = tok.slice(1, -1);
    if (tok.startsWith('`')) {
      parent.appendChild(el('code', { class: 'wa-inline-code' }, inner));
    } else if (tok.startsWith('*')) {
      const b = el('strong', {});
      appendWaInline(b, inner);
      parent.appendChild(b);
    } else if (tok.startsWith('_')) {
      const em = el('em', {});
      appendWaInline(em, inner);
      parent.appendChild(em);
    } else {
      const del = el('s', {});
      appendWaInline(del, inner);
      parent.appendChild(del);
    }
    last = m.index + tok.length;
  }
  if (last < s.length) parent.appendChild(document.createTextNode(s.slice(last)));
}

function appendWaLines(container, chunk) {
  const lines = chunk.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^>\s?/.test(line)) {
      const bq = el('blockquote', { class: 'wa-bq' });
      const items = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        items.push(lines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      items.forEach((txt, idx) => {
        if (idx > 0) bq.appendChild(el('br', {}));
        appendWaInline(bq, txt);
      });
      container.appendChild(bq);
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      const ul = el('ul', { class: 'wa-list' });
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        const li = el('li', {});
        appendWaInline(li, lines[i].replace(/^[-*]\s+/, ''));
        ul.appendChild(li);
        i += 1;
      }
      container.appendChild(ul);
      continue;
    }
    if (/^\d+\.\s+/.test(line)) {
      const ol = el('ol', { class: 'wa-list' });
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        const li = el('li', {});
        appendWaInline(li, lines[i].replace(/^\d+\.\s+/, ''));
        ol.appendChild(li);
        i += 1;
      }
      container.appendChild(ol);
      continue;
    }
    appendWaInline(container, line);
    if (i < lines.length - 1) container.appendChild(el('br', {}));
    i += 1;
  }
}

export function renderWaRichText(raw, className = 'bubble-text') {
  const text = String(raw ?? '');
  const root = el('span', { class: className });
  const parts = text.split(/(```[\s\S]*?```)/g);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith('```') && part.endsWith('```') && part.length >= 6) {
      const code = part.slice(3, -3).replace(/^\n/, '').replace(/\n$/, '');
      root.appendChild(el('pre', { class: 'wa-code-block' }, el('code', {}, code)));
    } else {
      appendWaLines(root, part);
    }
  }
  return root;
}

export function stripWaFormatting(raw) {
  let s = String(raw || '');
  s = s.replace(/```([\s\S]*?)```/g, (_, inner) => inner.trim());
  s = s.replace(/`([^`\n]+)`/g, '$1');
  s = s.replace(/\*(?=\S)([^*\n]*\S)\*/g, '$1');
  s = s.replace(/\*(?=\S)(\S)\*/g, '$1');
  s = s.replace(/_(?=\S)([^_\n]*\S)_/g, '$1');
  s = s.replace(/_(?=\S)(\S)_/g, '$1');
  s = s.replace(/~(?=\S)([^~\n]*\S)~/g, '$1');
  s = s.replace(/~(?=\S)(\S)~/g, '$1');
  s = s.replace(/^[>\-*]\s+/gm, '');
  s = s.replace(/^\d+\.\s+/gm, '');
  return s.replace(/\s+/g, ' ').trim();
}
