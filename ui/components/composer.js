// Phone composer: Enter sends, Shift+Enter newline, typing emitter, reply/edit strip,
// round mic-to-send morph button, emoji popover, attach menu, file/paste/drop preview.
import { clear, el } from '../lib/dom.js';
import { formatDuration, messagePreview } from '../lib/format.js';
import { createVoiceRecorder, extractClipboardImage, mapMicError } from '../lib/media.js';
import { t } from '../i18n/index.js';
import { buildEmojiPopover } from './emoji.js';
import { icon } from './icons.js';
import { openContactModal, openLocationModal, showToast } from './modals.js';

export function createComposer({ channel = 'whatsapp', onSendText, onSendFile, onSendLocation, onSendContact, onSendUnsupported, onEditSave, onTyping }) {
  const root = el('div', { class: 'composer-wrap' });
  const strip = el('div', { class: 'composer-strip', hidden: true });
  const row = el('div', { class: 'composer-row' });
  const fileInput = el('input', { type: 'file', hidden: true });
  root.append(strip, row, fileInput);

  let currentChannel = channel;
  let mode = null; // { kind: 'reply', msg } | { kind: 'edit', msg } | { kind: 'file', file }
  let popoverEl = null;
  let popoverKind = '';
  let recorder = null;
  let recTimer = null;
  let typingTimer = null;
  let isTypingSent = false;

  const input = el('textarea', {
    class: 'composer-input',
    rows: 1,
    placeholder: t('chat.msgPlaceholder'),
    'aria-label': t('chat.msgPlaceholder'),
  });
  const roundBtn = el('button', { type: 'button', class: 'composer-round-btn' });

  function closePopover() {
    if (popoverEl) {
      popoverEl.remove();
      popoverEl = null;
      popoverKind = '';
    }
  }

  function hasPayload() {
    return input.value.trim().length > 0 || mode?.kind === 'file';
  }

  function syncRoundButton() {
    clear(roundBtn);
    const sendMode = hasPayload() || mode?.kind === 'edit';
    roundBtn.setAttribute('aria-label', sendMode ? t('chat.send') : t('chat.voice'));
    roundBtn.title = sendMode ? t('chat.send') : t('chat.voice');
    roundBtn.appendChild(sendMode ? icon.send(17) : icon.mic(18));
  }

  function renderStrip() {
    clear(strip);
    if (!mode) { strip.hidden = true; return; }
    strip.hidden = false;
    let label = '';
    if (mode.kind === 'reply') label = `${t('chat.replyTo')}: ${messagePreview(mode.msg, t)}`;
    else if (mode.kind === 'edit') label = `${t('chat.editing')}: ${messagePreview(mode.msg, t)}`;
    else if (mode.kind === 'file') label = mode.file.name || 'attachment';
    strip.append(
      el('span', { class: 'composer-strip-text' }, label),
      el('button', {
        type: 'button', class: 'icon-btn', 'aria-label': t('chat.cancel'),
        onClick: () => { mode = null; input.value = ''; renderStrip(); syncRoundButton(); },
      }, icon.close(14)),
    );
  }

  function emitTyping(on) {
    if (on === isTypingSent) return;
    isTypingSent = on;
    onTyping?.(on);
  }

  function renderNormalRow() {
    clear(row);
    const pill = el('div', { class: 'composer-pill' },
      el('button', {
        type: 'button', class: 'icon-btn', title: t('chat.emoji'), 'aria-label': t('chat.emoji'),
        onClick: () => togglePopover('emoji'),
      }, icon.smile(19)),
      input,
      el('button', {
        type: 'button', class: 'icon-btn', title: t('chat.attach'), 'aria-label': t('chat.attach'),
        onClick: () => togglePopover('attach'),
      }, icon.clip(18)),
    );
    row.append(pill, roundBtn);
    syncRoundButton();
  }

  function renderRecordingRow() {
    clear(row);
    const timeEl = el('span', { class: 'tabular' }, '00:00');
    const bar = el('div', { class: 'rec-bar' }, el('span', { class: 'rec-dot' }), t('chat.voiceRec'), timeEl);
    row.append(
      el('button', { type: 'button', class: 'icon-btn', title: t('chat.voiceCancel'), onClick: cancelRecording }, icon.trash(16)),
      bar,
      el('button', { type: 'button', class: 'composer-round-btn', title: t('chat.voiceStop'), onClick: finishRecording }, icon.send(17)),
    );
    const started = recorder.startedAt;
    recTimer = setInterval(() => {
      timeEl.textContent = formatDuration((Date.now() - started) / 1000);
    }, 500);
  }

  function togglePopover(kind) {
    if (popoverKind === kind) { closePopover(); return; }
    closePopover();
    popoverKind = kind;
    if (kind === 'emoji') {
      popoverEl = buildEmojiPopover((ch) => {
        input.value += ch;
        input.focus();
        syncRoundButton();
      });
    } else {
      const items = [
        el('button', { type: 'button', class: 'attach-item', onClick: () => { closePopover(); fileInput.click(); } }, icon.clip(16), t('chat.attach.file')),
      ];
      if (currentChannel === 'whatsapp') {
        items.push(
          el('button', { type: 'button', class: 'attach-item', onClick: () => { closePopover(); openLocationModal(onSendLocation); } }, icon.pin(16), t('chat.attach.location')),
          el('button', { type: 'button', class: 'attach-item', onClick: () => { closePopover(); openContactModal(onSendContact); } }, icon.user(16), t('chat.attach.contact')),
        );
      } else if (currentChannel === 'instagram') {
        items.push(
          el('button', { type: 'button', class: 'attach-item', onClick: () => { closePopover(); onSendUnsupported?.(); } }, icon.alert(16), t('chat.attach.unsupported')),
        );
      }
      popoverEl = el('div', { class: 'popover' },
        el('div', { class: 'attach-menu' }, items),
      );
    }
    root.appendChild(popoverEl);
  }

  async function submit() {
    closePopover();
    const text = input.value.trim();
    if (mode?.kind === 'edit') {
      if (!text) return;
      const msg = mode.msg;
      mode = null; input.value = ''; renderStrip(); syncRoundButton();
      await onEditSave(msg, text);
      return;
    }
    if (mode?.kind === 'file') {
      const file = mode.file;
      mode = null; input.value = ''; renderStrip(); syncRoundButton();
      await onSendFile(file, text, false);
      return;
    }
    if (!text) return;
    const replyTo = mode?.kind === 'reply' ? mode.msg.id : undefined;
    mode = null; input.value = ''; renderStrip(); autoGrow(); syncRoundButton();
    if (typingTimer) clearTimeout(typingTimer);
    emitTyping(false);
    await onSendText(text, replyTo);
  }

  async function startRecording() {
    try {
      recorder = await createVoiceRecorder();
      renderRecordingRow();
    } catch (err) {
      showToast(mapMicError(err, t), 'error', 4200);
    }
  }

  function cancelRecording() {
    if (recTimer) { clearInterval(recTimer); recTimer = null; }
    if (recorder) { recorder.cancel(); recorder = null; }
    renderNormalRow();
  }

  async function finishRecording() {
    if (recTimer) { clearInterval(recTimer); recTimer = null; }
    const active = recorder;
    recorder = null;
    renderNormalRow();
    if (!active) return;
    try {
      const file = await active.stop();
      await onSendFile(file, '', true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('chat.micFailed'), 'error');
    }
  }

  function autoGrow() {
    input.style.height = '22px';
    const next = Math.min(110, input.scrollHeight);
    input.style.height = `${next}px`;
    input.style.overflowY = input.scrollHeight > 110 ? 'auto' : 'hidden';
  }

  roundBtn.addEventListener('click', () => {
    if (hasPayload() || mode?.kind === 'edit') void submit();
    else void startRecording();
  });

  input.addEventListener('input', () => {
    autoGrow();
    syncRoundButton();
    if (input.value.trim()) {
      emitTyping(true);
      if (typingTimer) clearTimeout(typingTimer);
      typingTimer = setTimeout(() => emitTyping(false), 2500);
    } else {
      emitTyping(false);
    }
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      void submit();
    } else if (ev.key === 'Escape') {
      closePopover();
    }
  });
  input.addEventListener('paste', (ev) => {
    const img = extractClipboardImage(ev);
    if (img) {
      ev.preventDefault();
      mode = { kind: 'file', file: img };
      renderStrip();
      syncRoundButton();
    }
  });
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    mode = { kind: 'file', file };
    renderStrip();
    syncRoundButton();
    input.focus();
  });

  renderNormalRow();

  return {
    el: root,
    setChannel(ch) { currentChannel = ch || 'whatsapp'; closePopover(); },
    setReply(msg) { mode = { kind: 'reply', msg }; renderStrip(); syncRoundButton(); input.focus(); },
    setEdit(msg) { mode = { kind: 'edit', msg }; input.value = msg.text || ''; autoGrow(); renderStrip(); syncRoundButton(); input.focus(); },
    attachFile(file) { mode = { kind: 'file', file }; renderStrip(); syncRoundButton(); input.focus(); },
    closePopover,
    refreshLabels() {
      input.placeholder = t('chat.msgPlaceholder');
      input.setAttribute('aria-label', t('chat.msgPlaceholder'));
      renderStrip();
      syncRoundButton();
    },
  };
}
