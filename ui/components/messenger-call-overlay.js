// Messenger voice & video call overlay: ringing, connecting, connected timer,
// mute, camera on/off, DTMF dialpad, video PiP, incoming accept/decline, and
// single-tab auto-answering of pending Graph SDP requests.
import { api } from '../lib/api.js';
import { clear, el } from '../lib/dom.js';
import { formatDuration } from '../lib/format.js';
import { DTMF_KEYS, messengerEndReasonKey } from '../lib/messenger-call-helpers.js';
import { MessengerCallPeer, TabRequestArbiter } from '../lib/messenger-webrtc.js';
import { t } from '../i18n/index.js';
import { renderAvatar } from './avatars.js';
import { icon } from './icons.js';

const DEFAULT_RING_TIMEOUT_MS = 60_000;

export function createMessengerCallOverlay({ onCallEnded } = {}) {
  const root = el('div', { class: 'mcall-overlay', hidden: true });
  const remoteAudioEl = el('audio', { autoplay: true, playsinline: true });
  const remoteVideoEl = el('video', { class: 'mcall-remote-video', autoplay: true, playsinline: true });
  const localVideoEl = el('video', { class: 'mcall-local-video', autoplay: true, muted: true, playsinline: true });
  const arbiter = new TabRequestArbiter();

  let peer = null;
  let call = null;
  let business = null;
  let errorMsg = '';
  let noticeMsg = '';
  let showDialpad = false;
  let timerId = null;
  let ringTimerId = null;
  let answeringReqId = '';

  function stopTimer() {
    if (timerId) { clearInterval(timerId); timerId = null; }
  }

  function stopRingTimer() {
    if (ringTimerId) { clearTimeout(ringTimerId); ringTimerId = null; }
  }

  function releasePeer() {
    stopTimer();
    stopRingTimer();
    showDialpad = false;
    answeringReqId = '';
    if (peer) { peer.close(); peer = null; }
  }

  function ensurePeer() {
    if (!peer) {
      peer = new MessengerCallPeer({
        remoteVideoEl,
        localVideoEl,
        remoteAudioEl,
        onStateChange: () => { /* visual state follows control API events */ },
      });
    }
    return peer;
  }

  function scheduleRingTimeout() {
    stopRingTimer();
    if (!call?.id || (call.state !== 'ringing' && call.state !== 'connecting')) return;
    const timeoutMs = typeof call.ring_timeout_ms === 'number' && call.ring_timeout_ms > 0
      ? call.ring_timeout_ms
      : DEFAULT_RING_TIMEOUT_MS;
    const waitMs = Math.max(250, (call.started_at || Date.now()) + timeoutMs - Date.now());
    ringTimerId = setTimeout(async () => {
      ringTimerId = null;
      if (!call?.id || (call.state !== 'ringing' && call.state !== 'connecting')) return;
      try {
        await api.tickMessengerCalls();
      } catch { /* keep UI responsive */ }
    }, waitMs);
  }

  function statusText() {
    if (errorMsg) return t('mcall.ended');
    if (call.state === 'ended') return t(messengerEndReasonKey(call));
    if (call.state === 'active') return t('mcall.connected');
    if (call.state === 'connecting') return t('mcall.connecting');
    if (call.direction === 'out') {
      return t(call.video ? 'mcall.incomingVideo' : 'mcall.incomingVoice');
    }
    return t('mcall.ringing');
  }

  function buildDialpad() {
    const pad = el('div', { class: 'mcall-dialpad', role: 'group', 'aria-label': t('mcall.dialpad') });
    for (const key of DTMF_KEYS) {
      pad.appendChild(el('button', {
        type: 'button',
        class: 'mcall-dtmf-btn',
        onClick: () => {
          const ok = peer?.sendDtmf(key);
          if (ok) {
            noticeMsg = t('mcall.dtmfSent', { tone: key });
            render();
          }
        },
      }, key));
    }
    return pad;
  }

  function buildControls(isIncoming) {
    const controls = el('div', { class: 'mcall-controls' });
    if (isIncoming && !errorMsg) {
      controls.append(
        el('div', { class: 'mcall-btn-wrap' },
          el('button', { type: 'button', class: 'mcall-btn decline', 'aria-label': t('mcall.decline'), onClick: () => void decline() }, icon.hangup(22)),
          el('span', {}, t('mcall.decline')),
        ),
        el('div', { class: 'mcall-btn-wrap' },
          el('button', { type: 'button', class: 'mcall-btn accept', 'aria-label': t('mcall.accept'), onClick: () => void accept() }, icon.call(22)),
          el('span', {}, t('mcall.accept')),
        ),
      );
      return controls;
    }
    if (call.state === 'ended' || errorMsg) {
      controls.append(
        el('div', { class: 'mcall-btn-wrap' },
          el('button', { type: 'button', class: 'mcall-btn', 'aria-label': t('mcall.dismiss'), onClick: dismiss }, icon.close(20)),
          el('span', {}, t('mcall.dismiss')),
        ),
      );
      return controls;
    }
    const muted = Boolean(peer?.muted);
    const camOn = Boolean(peer?.videoEnabled);
    controls.append(
      el('div', { class: 'mcall-btn-wrap' },
        el('button', {
          type: 'button',
          class: `mcall-btn${muted ? ' active' : ''}`,
          'aria-label': muted ? t('mcall.unmute') : t('mcall.mute'),
          onClick: () => void toggleMute(),
        }, muted ? icon.micOff(20) : icon.mic(20)),
        el('span', {}, muted ? t('mcall.unmute') : t('mcall.mute')),
      ),
      el('div', { class: 'mcall-btn-wrap' },
        el('button', {
          type: 'button',
          class: `mcall-btn${camOn ? ' active' : ''}`,
          'aria-label': camOn ? t('mcall.cameraOff') : t('mcall.cameraOn'),
          onClick: () => void toggleCamera(),
        }, camOn ? icon.video(20) : icon.videoOff(20)),
        el('span', {}, camOn ? t('mcall.cameraOff') : t('mcall.cameraOn')),
      ),
      el('div', { class: 'mcall-btn-wrap' },
        el('button', {
          type: 'button',
          class: `mcall-btn${showDialpad ? ' active' : ''}`,
          'aria-label': showDialpad ? t('mcall.hideDialpad') : t('mcall.dialpad'),
          onClick: () => { showDialpad = !showDialpad; render(); },
        }, icon.keypad(20)),
        el('span', {}, t('mcall.dialpad')),
      ),
      el('div', { class: 'mcall-btn-wrap' },
        el('button', { type: 'button', class: 'mcall-btn decline', 'aria-label': t('mcall.hangup'), onClick: () => void hangup() }, icon.hangup(22)),
        el('span', {}, t('mcall.hangup')),
      ),
    );
    return controls;
  }

  function render() {
    clear(root);
    root.appendChild(remoteAudioEl);
    if (!call) { root.hidden = true; return; }
    root.hidden = false;

    const isVideoMode = Boolean(call.video || peer?.videoEnabled);
    root.classList.toggle('is-video', isVideoMode);
    if (isVideoMode) {
      root.appendChild(el('div', { class: 'mcall-video-stage' }, remoteVideoEl, el('div', { class: 'mcall-video-scrim' })));
      root.appendChild(el('div', { class: 'mcall-local-pip' },
        localVideoEl,
        !peer?.videoEnabled ? el('div', { class: 'mcall-local-off' }, t('mcall.cameraOffPreview')) : null,
      ));
      if (remoteVideoEl.srcObject) remoteVideoEl.play?.().catch(() => {});
      if (localVideoEl.srcObject) localVideoEl.play?.().catch(() => {});
    }

    const isRinging = !errorMsg && (call.state === 'ringing' || call.state === 'connecting');
    const isIncoming = call.direction === 'out' && call.state === 'ringing';
    const timerNode = el('div', { class: 'mcall-timer' },
      call.state === 'active' && call.answered_at
        ? formatDuration((Date.now() - call.answered_at) / 1000)
        : call.duration_s ? formatDuration(call.duration_s) : '',
    );

    const top = el('div', { class: 'mcall-top' },
      !isVideoMode ? el('div', { class: 'mcall-avatar-wrap' },
        isRinging ? el('span', { class: 'mcall-pulse' }) : null,
        isRinging ? el('span', { class: 'mcall-pulse delay' }) : null,
        el('div', { class: 'mcall-avatar' }, renderAvatar(business, '', false).firstChild || (business?.name || '?').slice(0, 2)),
      ) : null,
      el('div', { class: 'mcall-name' }, business?.name || business?.handle || call.business),
      el('div', { class: 'mcall-state' }, statusText()),
      timerNode,
      noticeMsg && !errorMsg ? el('div', { class: 'mcall-notice' }, noticeMsg) : null,
      call.state !== 'ended' && call.media === false && call.answered_at !== null && !errorMsg
        ? el('div', { class: 'mcall-notice' }, t('mcall.noMedia'))
        : null,
      errorMsg ? el('div', { class: 'mcall-error' }, errorMsg) : null,
    );

    root.append(top);
    if (showDialpad && call.state !== 'ended' && !errorMsg && !isIncoming) {
      root.appendChild(buildDialpad());
    }
    root.appendChild(buildControls(isIncoming));

    stopTimer();
    if (call.state === 'active' && call.answered_at) {
      timerId = setInterval(() => {
        timerNode.textContent = formatDuration((Date.now() - call.answered_at) / 1000);
      }, 500);
    }
  }

  async function answerPendingSdp(nextCall) {
    const pending = nextCall?.pending;
    if (!pending?.request_id || !pending.sdp_offer) return;
    if (answeringReqId === pending.request_id) return;
    const claimed = await arbiter.claim(pending.request_id);
    if (!claimed) return;
    answeringReqId = pending.request_id;
    try {
      const p = ensurePeer();
      const sdp = await p.answerOffer(pending.sdp_offer, {
        reserveVideo: Boolean(nextCall.video || pending.kind === 'connect'),
      });
      let renegSdp;
      if (pending.kind === 'connect' || pending.kind === 'accept') {
        renegSdp = await p.buildRenegotiationOffer({ offerToReceiveVideo: Boolean(nextCall.video || p.videoEnabled) });
      }
      await api.answerMessengerCallSdp(nextCall.id, pending.request_id, sdp, renegSdp || undefined);
    } catch (err) {
      if (err && typeof err === 'object' && err.code === 'rtc_unsupported') {
        errorMsg = t('mcall.rtcUnsupported');
        render();
      } else {
        noticeMsg = err instanceof Error ? err.message : String(err);
        render();
      }
    } finally {
      if (answeringReqId === pending.request_id) answeringReqId = '';
    }
  }

  async function startOutgoing(biz, contactId, video = false) {
    business = biz;
    errorMsg = '';
    noticeMsg = '';
    showDialpad = false;
    call = {
      id: '',
      business: biz.id,
      contact: contactId,
      direction: 'in',
      state: 'ringing',
      video: Boolean(video),
      media: false,
      started_at: Date.now(),
    };
    render();
    try {
      const created = await api.startMessengerCall(biz.id, contactId, Boolean(video));
      call = created;
      scheduleRingTimeout();
      if (video) {
        const camOk = await ensurePeer().setCameraEnabled(true);
        if (!camOk) noticeMsg = t('mcall.noCamera');
      }
      render();
      if (created?.pending) void answerPendingSdp(created);
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : t('mcall.end.failed');
      releasePeer();
      render();
    }
  }

  async function accept() {
    if (!call?.id) return;
    errorMsg = '';
    try {
      const p = ensurePeer();
      const micOk = await p.enableMicrophone();
      if (!micOk) noticeMsg = t('mcall.noMicSilent');
      if (call.video) {
        const camOk = await p.setCameraEnabled(true);
        if (!camOk && !noticeMsg) noticeMsg = t('mcall.noCamera');
      }
      const reneg = await p.buildRenegotiationOffer({ offerToReceiveVideo: Boolean(call.video || p.videoEnabled) });
      call = await api.acceptMessengerCall(call.id, reneg || undefined, Boolean(call.video || p.videoEnabled));
      if (reneg && p.videoEnabled && !p.videoNegotiated) {
        await p.applyLocalOfferWithDerivedAnswer(reneg);
      }
      stopRingTimer();
      render();
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : t('mcall.end.failed');
      releasePeer();
      render();
    }
  }

  async function decline() {
    const id = call?.id;
    releasePeer();
    if (id) {
      try { await api.declineMessengerCall(id); } catch { /* ignore */ }
    }
    call = null; errorMsg = ''; noticeMsg = ''; render();
  }

  async function hangup() {
    const id = call?.id;
    releasePeer();
    if (id) {
      try { await api.hangupMessengerCall(id); } catch { /* ignore */ }
    }
    call = null; errorMsg = ''; noticeMsg = ''; render();
  }

  async function sendMediaUpdate() {
    if (!call?.id || !peer?.pc || call.state === 'ended') return;
    try {
      const reneg = await peer.buildRenegotiationOffer({ offerToReceiveVideo: Boolean(peer.hasVideoLine || peer.videoEnabled) });
      if (reneg) {
        call = await api.updateMessengerCallMedia(call.id, reneg, Boolean(peer.videoEnabled), Boolean(peer.muted));
        if (peer.videoEnabled && !peer.videoNegotiated) {
          await peer.applyLocalOfferWithDerivedAnswer(reneg);
        }
      }
    } catch { /* keep local UI responsive */ }
  }

  async function toggleMute() {
    if (!peer) return;
    await peer.setMuted(!peer.muted);
    render();
    void sendMediaUpdate();
  }

  async function toggleCamera() {
    const p = ensurePeer();
    const ok = await p.setCameraEnabled(!p.videoEnabled);
    if (!ok) noticeMsg = t('mcall.noCamera');
    else { noticeMsg = ''; showDialpad = false; }
    if (call) call = { ...call, video: Boolean(p.videoEnabled) };
    render();
    void sendMediaUpdate();
  }

  function dismiss() {
    releasePeer();
    call = null; errorMsg = ''; noticeMsg = ''; render();
  }

  async function handleCallEvent(nextCall, biz) {
    if (!nextCall) return;
    if (biz) business = biz;

    if (nextCall.pending) {
      void answerPendingSdp(nextCall);
    }

    if (!call && nextCall.direction === 'out' && nextCall.state === 'ringing') {
      call = nextCall; errorMsg = ''; noticeMsg = '';
      scheduleRingTimeout();
      render();
      return;
    }

    if (call && (!call.id || call.id === nextCall.id)) {
      const prevState = call.state;
      call = nextCall;
      if (nextCall.state === 'active' && prevState !== 'active' && nextCall.direction === 'in') {
        const micOk = await ensurePeer().enableMicrophone();
        if (!micOk) noticeMsg = t('mcall.noMicSilent');
      }
      if (nextCall.state === 'ended') {
        releasePeer();
        onCallEnded?.(nextCall);
      } else if (nextCall.state === 'active') {
        stopRingTimer();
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
    destroy: () => { releasePeer(); arbiter.release(); },
    isActive: () => Boolean(call),
  };
}
