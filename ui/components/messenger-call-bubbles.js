// Chat bubble renderers for Messenger call lines, calling_optin, call_prompt, and audio_call buttons.
import { el } from '../lib/dom.js';
import { formatDuration } from '../lib/format.js';
import {
  callLineLabelKey,
  isAudioCallButtonExpired,
  isCallLineDeclined,
  isCallPromptExpired,
} from '../lib/messenger-call-helpers.js';
import { t } from '../i18n/index.js';
import { icon } from './icons.js';

export function renderMessengerCallLine(msg, handlers) {
  const info = msg.call || {};
  const video = Boolean(info.video);
  const missed = Boolean(info.missed) || isCallLineDeclined(info);
  const title = t(callLineLabelKey(info));
  const subParts = [];
  if (info.duration > 0) subParts.push(formatDuration(info.duration));
  else if (info.end_reason && !missed) subParts.push(String(info.end_reason));

  const card = el('div', { class: 'call-line-card' },
    el('div', { class: `call-line-icon${missed ? ' missed' : ''}` }, video ? icon.video(16) : icon.call(16)),
    el('div', { class: 'call-line-body' },
      el('div', { class: 'call-line-title' }, title),
      subParts.length > 0 ? el('div', { class: 'call-line-sub' }, subParts.join(' · ')) : null,
      el('button', {
        type: 'button',
        class: 'call-line-back',
        onClick: (ev) => {
          ev.stopPropagation();
          handlers.onCallBusiness?.(video);
        },
      }, t(video ? 'mcall.videoCallBack' : 'mcall.callBack')),
    ),
  );
  return [card];
}

export function renderCallingOptinTemplate(msg, tpl, handlers) {
  return [
    el('div', { class: 'tpl-header' }, tpl.title || t('mcall.optin.title')),
    el('div', { class: 'bubble-text' }, tpl.body || tpl.text || t('mcall.optin.body')),
    el('div', { class: 'tpl-buttons' },
      el('button', {
        type: 'button',
        class: 'tpl-btn',
        onClick: (ev) => { ev.stopPropagation(); handlers.onCallPermissionReply?.(msg, 'permanent'); },
      }, icon.call(13), t('mcall.optin.allow')),
      el('button', {
        type: 'button',
        class: 'tpl-btn',
        onClick: (ev) => { ev.stopPropagation(); handlers.onCallPermissionReply?.(msg, 'temporary'); },
      }, t('mcall.optin.allowTemp')),
      el('button', {
        type: 'button',
        class: 'tpl-btn',
        onClick: (ev) => { ev.stopPropagation(); handlers.onCallPermissionReply?.(msg, 'declined'); },
      }, t('mcall.optin.decline')),
    ),
  ];
}

export function renderCallPromptTemplate(msg, tpl, handlers, nowMs = Date.now()) {
  const expired = isCallPromptExpired(tpl, msg.at, nowMs);
  return [
    el('div', { class: 'tpl-header' }, tpl.title || t('mcall.prompt.title')),
    el('div', { class: 'bubble-text' }, tpl.body || tpl.text || t('mcall.prompt.body')),
    el('div', { class: 'tpl-buttons' },
      el('button', {
        type: 'button',
        class: 'tpl-btn',
        disabled: expired,
        title: expired ? t('mcall.prompt.expired') : t('mcall.prompt.start'),
        onClick: (ev) => {
          ev.stopPropagation();
          if (!expired) handlers.onCallBusiness?.(false);
        },
      }, icon.call(13), expired ? t('mcall.prompt.expired') : (tpl.button_title || t('mcall.prompt.start'))),
    ),
  ];
}

export function isMessengerAudioCallButton(btn) {
  return String(btn?.type || '').toLowerCase() === 'audio_call';
}

export function getAudioCallButtonState(msg, btn, nowMs = Date.now()) {
  const expired = isAudioCallButtonExpired(btn, msg.at, nowMs);
  const label = btn?.title || btn?.text || t('mcall.voiceCall');
  return {
    expired,
    label: expired ? `${label} (${t('mcall.button.expired')})` : label,
    title: expired ? t('mcall.prompt.expired') : label,
  };
}
