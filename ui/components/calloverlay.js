// Full-height dark WhatsApp call overlay with WebRTC peer management, pulse rings, mute & timer.
import { clear, el } from '../lib/dom.js';
import { formatDuration } from '../lib/format.js';
import { CallPeer } from '../lib/webrtc.js';
import { SipAudioBridge, supportsWebCodecsAudio } from '../lib/sip-audio.js';
import { api } from '../lib/api.js';
import { t } from '../i18n/index.js';
import { renderAvatar } from './avatars.js';
import { icon } from './icons.js';

const DEFAULT_RING_TIMEOUT_MS = 45_000;

export function createCallOverlay() {
  const root = el('div', { class: 'call-overlay', hidden: true });
  const audioEl = el('audio', { autoplay: true, playsinline: true });
  root.appendChild(audioEl);

  let peer = null;
  let sipAudio = null;
  let call = null;
  let business = null;
  let errorMsg = '';
  let actionLink = null;
  let silentNotice = false;
  let audioUnsupportedNotice = false;
  let timerId = null;
  let ringTimerId = null;

  function stopTimer() {
    if (timerId) { clearInterval(timerId); timerId = null; }
  }

  function stopRingTimer() {
    if (ringTimerId) { clearTimeout(ringTimerId); ringTimerId = null; }
  }

  function releasePeer() {
    stopTimer();
    stopRingTimer();
    silentNotice = false;
    audioUnsupportedNotice = false;
    if (peer) { peer.close(); peer = null; }
    if (sipAudio) { sipAudio.close(); sipAudio = null; }
  }

  function isSdesCall(c) {
    return Boolean(c && (c.key_exchange === 'SDES' || c.media_ws));
  }

  async function ensureSipAudio(c) {
    if (!c?.id || sipAudio) return;
    if (!supportsWebCodecsAudio()) {
      audioUnsupportedNotice = true;
      render();
      return;
    }
    try {
      const bridge = new SipAudioBridge(c.id);
      sipAudio = bridge;
      await bridge.start();
      silentNotice = Boolean(bridge.usingSilentAudio);
      render();
    } catch (err) {
      if (sipAudio) { sipAudio.close(); sipAudio = null; }
      if (err && err.code === 'webcodecs_unsupported') {
        audioUnsupportedNotice = true;
        render();
      }
    }
  }

  function scheduleRingTimeout() {
    stopRingTimer();
    if (!call?.id || (call.state !== 'ringing' && call.state !== 'connecting')) return;
    const timeoutMs = typeof call.ring_timeout_ms === 'number' && call.ring_timeout_ms > 0
      ? call.ring_timeout_ms
      : DEFAULT_RING_TIMEOUT_MS;
    const deadline = (call.started_at || Date.now()) + timeoutMs;
    const waitMs = Math.max(250, deadline - Date.now());
    ringTimerId = setTimeout(async () => {
      ringTimerId = null;
      if (!call?.id || (call.state !== 'ringing' && call.state !== 'connecting')) return;
      try {
        const res = await api.tickCalls();
        const expired = (res?.expired || []).find((c) => c.id === call?.id);
        if (expired) {
          handleCallEvent(expired, business);
        }
      } catch {
        // Keep UI responsive even if tick fails.
      }
    }, waitMs);
  }

  function endMessageFor(c) {
    if (c.end_reason === 'no_answer') {
      if (c.direction === 'in' && (c.webhook_accepted === false || c.webhook_status === 'skipped' || c.webhook_status === 'failed' || c.webhook_status === 'dropped')) {
        return t('call.noAnswerWebhook');
      }
      return t('call.noAnswer');
    }
    if (c.end_reason === 'rejected') return t('call.declined');
    if (c.end_reason === 'busy') return t('call.busy');
    return '';
  }

  function render() {
    clear(root);
    root.appendChild(audioEl);
    if (!call) { root.hidden = true; return; }
    root.hidden = false;

    const isRinging = !errorMsg && (call.state === 'ringing' || call.state === 'connecting');
    const isIncoming = call.direction === 'out' && call.state === 'ringing';
    const endedDetail = !errorMsg && call.state === 'ended' ? endMessageFor(call) : '';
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
      silentNotice && !errorMsg && call.state !== 'ended'
        ? el('div', { class: 'call-notice' }, t('call.noMicSilent'))
        : null,
      audioUnsupportedNotice && !errorMsg && call.state !== 'ended'
        ? el('div', { class: 'call-notice' }, t('call.webcodecsUnsupported'))
        : null,
      !errorMsg && endedDetail
        ? el('div', { class: 'call-notice' }, endedDetail)
        : null,
      errorMsg ? el('div', { class: 'call-error' }, errorMsg) : null,
      actionLink
        ? el('a', {
            class: 'call-action-link',
            href: actionLink.href,
            onClick: () => dismiss(),
          }, actionLink.label)
        : null,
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
      const muted = Boolean(peer?.muted || sipAudio?.muted);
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
    actionLink = null;
    const code = err && typeof err.code === 'string' ? err.code : '';
    if (code === 'rtc_unsupported') {
      errorMsg = t('call.rtcUnsupported');
    } else if (code === 'err_138000') {
      errorMsg = t('call.disabledHint');
      if (business?.id) {
        const waba = business.waba_id ? `&waba=${encodeURIComponent(business.waba_id)}` : '';
        actionLink = {
          href: `#/whatsapp/numbers/${encodeURIComponent(business.id)}?tab=calling${waba}`,
          label: t('call.openSettings'),
        };
      }
    } else if (code === 'err_138004') {
      errorMsg = t('call.outsideHours');
    } else if (code === 'err_138014') {
      errorMsg = t('call.restricted');
    } else if (code === 'err_138003') {
      errorMsg = t('call.duplicate');
    } else if (code === 'err_131055') {
      errorMsg = t('call.sipEnabled');
    } else if (err instanceof Error && err.message) {
      errorMsg = err.message;
    } else {
      errorMsg = t('call.failed');
    }
    releasePeer();
    render();
  }

  async function startOutgoing(biz, contactId) {
    business = biz;
    errorMsg = '';
    actionLink = null;
    silentNotice = false;
    call = { id: '', business: biz.id, contact: contactId, direction: 'in', state: 'ringing' };
    render();
    try {
      peer = new CallPeer(audioEl);
      const sdp = await peer.createOfferSdp();
      silentNotice = Boolean(peer.usingSilentAudio);
      render();
      const created = await api.startCall(biz.id, contactId, sdp);
      call = created;
      scheduleRingTimeout();
      render();
    } catch (err) {
      showError(err);
    }
  }

  async function answer() {
    if (!call?.id) return;
    errorMsg = '';
    actionLink = null;
    try {
      if (isSdesCall(call)) {
        call = await api.answerCall(call.id, '');
        stopRingTimer();
        void ensureSipAudio(call);
        render();
        return;
      }
      if (!call.sdp_offer) return;
      peer = new CallPeer(audioEl);
      const sdp = await peer.createAnswerSdp(call.sdp_offer);
      silentNotice = Boolean(peer.usingSilentAudio);
      call = await api.answerCall(call.id, sdp);
      stopRingTimer();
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
    call = null; errorMsg = ''; actionLink = null; render();
  }

  async function hangup() {
    const id = call?.id;
    releasePeer();
    if (id) {
      try { await api.hangupCall(id); } catch { /* ignore */ }
    }
    call = null; errorMsg = ''; actionLink = null; render();
  }

  function toggleMute() {
    if (peer) {
      peer.setMuted(!peer.muted);
      render();
    } else if (sipAudio) {
      sipAudio.setMuted(!sipAudio.muted);
      render();
    }
  }

  function dismiss() {
    releasePeer();
    call = null; errorMsg = ''; actionLink = null; render();
  }

  function handleCallEvent(nextCall, biz) {
    if (!nextCall) return;
    if (biz) business = biz;
    if (!call && nextCall.direction === 'out' && nextCall.state === 'ringing') {
      call = nextCall; errorMsg = ''; actionLink = null; silentNotice = false;
      scheduleRingTimeout();
      render();
      return;
    }
    if (call && (!call.id || call.id === nextCall.id)) {
      call = nextCall;
      if (isSdesCall(nextCall)) {
        if (peer) { peer.close(); peer = null; }
      } else if (nextCall.sdp_answer && peer) {
        void peer.applyRemoteAnswer(nextCall.sdp_answer);
      }
      if (nextCall.state === 'ended') {
        releasePeer();
      } else if (nextCall.state === 'active') {
        stopRingTimer();
        if (isSdesCall(nextCall)) void ensureSipAudio(nextCall);
      } else {
        scheduleRingTimeout();
      }
      render();
    }
  }

  return {
    el: root,
    startOutgoing,
    handleCallEvent,
    dismiss,
    isActive: () => Boolean(call),
    showCall: (c, biz) => { call = c; business = biz; errorMsg = ''; actionLink = null; scheduleRingTimeout(); render(); },
  };
}
