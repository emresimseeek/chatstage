// Full-height dark WhatsApp call overlay with WebRTC peer management, pulse rings, mute & timer.
import { clear, el } from '../lib/dom.js';
import { formatDuration } from '../lib/format.js';
import { mapMicError } from '../lib/media.js';
import { CallPeer } from '../lib/webrtc.js';
import { api } from '../lib/api.js';
import { t } from '../i18n/index.js';
import { renderAvatar } from './avatars.js';
import { icon } from './icons.js';

export function createCallOverlay() {
  const root = el('div', { class: 'call-overlay', hidden: true });
  const audioEl = el('audio', { autoplay: true, playsinline: true });
  root.appendChild(audioEl);

  let peer = null;
  let call = null;
  let business = null;
  let errorMsg = '';
  let timerId = null;

  function stopTimer() {
    if (timerId) { clearInterval(timerId); timerId = null; }
  }

  function releasePeer() {
    stopTimer();
    if (peer) { peer.close(); peer = null; }
  }

  function render() {
    clear(root);
    root.appendChild(audioEl);
    if (!call) { root.hidden = true; return; }
    root.hidden = false;

    const isRinging = call.state === 'ringing' || call.state === 'connecting';
    const isIncoming = call.direction === 'out' && call.state === 'ringing';
    const stateLabel = errorMsg
      ? t('call.ended')
      : isIncoming
        ? t('call.incoming')
        : call.state === 'connecting'
          ? t('call.connecting')
          : call.state === 'active'
            ? t('call.active')
            : call.state === 'ended'
              ? t('call.ended')
              : t('call.ringing');

    const avatarWrap = el('div', { class: 'call-avatar-wrap' },
      isRinging ? el('span', { class: 'call-pulse' }) : null,
      isRinging ? el('span', { class: 'call-pulse delay' }) : null,
      el('div', { class: 'call-avatar' }, renderAvatar(business, '', false).firstChild || (business?.name || '?').slice(0, 2)),
    );

    const timerNode = el('div', { class: 'call-timer' },
      call.state === 'active' && call.answered_at
        ? formatDuration((Date.now() - call.answered_at) / 1000)
        : call.duration_s ? formatDuration(call.duration_s) : '',
    );

    const top = el('div', { class: 'call-top' },
      avatarWrap,
      el('div', { class: 'call-name' }, business?.name || business?.handle || call.business),
      el('div', { class: 'call-state' }, stateLabel),
      timerNode,
      errorMsg ? el('div', { class: 'call-error' }, errorMsg) : null,
    );

    const controls = el('div', { class: 'call-controls' });
    if (isIncoming && !errorMsg) {
      controls.append(
        el('div', { class: 'call-btn-wrap' },
          el('button', { type: 'button', class: 'call-btn decline', 'aria-label': t('call.decline'), onClick: () => void decline() }, icon.hangup(24)),
          el('span', {}, t('call.decline')),
        ),
        el('div', { class: 'call-btn-wrap' },
          el('button', { type: 'button', class: 'call-btn accept', 'aria-label': t('call.answer'), onClick: () => void answer() }, icon.call(22)),
          el('span', {}, t('call.answer')),
        ),
      );
    } else if (call.state === 'ended' || errorMsg) {
      controls.append(
        el('div', { class: 'call-btn-wrap' },
          el('button', { type: 'button', class: 'call-btn', 'aria-label': t('call.dismiss'), onClick: dismiss }, icon.close(22)),
          el('span', {}, t('call.dismiss')),
        ),
      );
    } else {
      const muted = Boolean(peer?.muted);
      controls.append(
        el('div', { class: 'call-btn-wrap' },
          el('button', {
            type: 'button',
            class: `call-btn${muted ? ' active' : ''}`,
            'aria-label': muted ? t('call.unmute') : t('call.mute'),
            onClick: toggleMute,
          }, muted ? icon.micOff(22) : icon.mic(22)),
          el('span', {}, muted ? t('call.unmute') : t('call.mute')),
        ),
        el('div', { class: 'call-btn-wrap' },
          el('button', { type: 'button', class: 'call-btn decline', 'aria-label': t('call.hangup'), onClick: () => void hangup() }, icon.hangup(24)),
          el('span', {}, t('call.hangup')),
        ),
      );
    }

    root.append(top, controls);
    stopTimer();
    if (call.state === 'active' && call.answered_at) {
      timerId = setInterval(() => {
        timerNode.textContent = formatDuration((Date.now() - call.answered_at) / 1000);
      }, 500);
    }
  }

  function showError(err) {
    if (err && err.code === 'rtc_unsupported') {
      errorMsg = t('call.rtcUnsupported');
    } else {
      errorMsg = t('call.micError', { reason: mapMicError(err, t) });
    }
    releasePeer();
    render();
  }

  async function startOutgoing(biz, contactId) {
    business = biz;
    errorMsg = '';
    call = { id: '', business: biz.id, contact: contactId, direction: 'in', state: 'ringing' };
    render();
    try {
      peer = new CallPeer(audioEl);
      const sdp = await peer.createOfferSdp();
      const created = await api.startCall(biz.id, contactId, sdp);
      call = created;
      render();
    } catch (err) {
      showError(err);
    }
  }

  async function answer() {
    if (!call?.id || !call.sdp_offer) return;
    errorMsg = '';
    try {
      peer = new CallPeer(audioEl);
      const sdp = await peer.createAnswerSdp(call.sdp_offer);
      call = await api.answerCall(call.id, sdp);
      render();
    } catch (err) {
      showError(err);
    }
  }

  async function decline() {
    const id = call?.id;
    releasePeer();
    if (id) {
      try { await api.declineCall(id); } catch { /* ignore */ }
    }
    call = null; errorMsg = ''; render();
  }

  async function hangup() {
    const id = call?.id;
    releasePeer();
    if (id) {
      try { await api.hangupCall(id); } catch { /* ignore */ }
    }
    call = null; errorMsg = ''; render();
  }

  function toggleMute() {
    if (!peer) return;
    peer.setMuted(!peer.muted);
    render();
  }

  function dismiss() {
    releasePeer();
    call = null; errorMsg = ''; render();
  }

  function handleCallEvent(nextCall, biz) {
    if (!nextCall) return;
    if (biz) business = biz;
    if (!call && nextCall.direction === 'out' && nextCall.state === 'ringing') {
      call = nextCall; errorMsg = ''; render(); return;
    }
    if (call && (!call.id || call.id === nextCall.id)) {
      call = nextCall;
      if (nextCall.sdp_answer && peer) {
        void peer.applyRemoteAnswer(nextCall.sdp_answer);
      }
      if (nextCall.state === 'ended') {
        releasePeer();
      }
      render();
    }
  }

  return { el: root, startOutgoing, handleCallEvent, dismiss, isActive: () => Boolean(call), showCall: (c, biz) => { call = c; business = biz; errorMsg = ''; render(); } };
}
