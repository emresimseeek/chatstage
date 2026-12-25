// WebRTC peer helper for WhatsApp calls: complete ICE gathering (no trickle), Opus audio.
// Falls back to a silent WebAudio track when no microphone or permission is available.
// docs: business-messaging/whatsapp/calling/reference

export function waitForIceComplete(pc, timeoutMs = 4000) {
  if (pc.iceGatheringState === 'complete') {
    return Promise.resolve(pc.localDescription?.sdp || '');
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      pc.removeEventListener('icegatheringstatechange', onState);
      clearTimeout(timer);
      resolve(pc.localDescription?.sdp || '');
    };
    const onState = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onState);
  });
}

export function createSilentAudioStream() {
  const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (typeof AudioCtx !== 'function') return null;
  const ctx = new AudioCtx();
  const dest = ctx.createMediaStreamDestination();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  gain.gain.value = 0;
  osc.connect(gain);
  gain.connect(dest);
  osc.start();
  if (typeof ctx.resume === 'function' && ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
  return {
    stream: dest.stream,
    cleanup: () => {
      try { osc.stop(); } catch { /* ignore */ }
      try { osc.disconnect(); gain.disconnect(); dest.disconnect(); } catch { /* ignore */ }
      try { ctx.close?.(); } catch { /* ignore */ }
    },
  };
}

export class CallPeer {
  constructor(audioEl, onStateChange) {
    this.audioEl = audioEl;
    this.onStateChange = onStateChange;
    this.pc = null;
    this.localStream = null;
    this.silentCleanup = null;
    this.usingSilentAudio = false;
    this.muted = false;
  }

  async #acquireLocalAudio() {
    if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
      try {
        this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        this.usingSilentAudio = false;
        return;
      } catch {
        // Fall through to silent WebAudio track when mic is missing or blocked.
      }
    }
    const silent = createSilentAudioStream();
    if (silent) {
      this.localStream = silent.stream;
      this.silentCleanup = silent.cleanup;
    }
    this.usingSilentAudio = true;
  }

  async #preparePeer() {
    if (typeof RTCPeerConnection !== 'function') {
      throw Object.assign(new Error('WebRTC unavailable'), { code: 'rtc_unsupported' });
    }
    await this.#acquireLocalAudio();
    const iceServers = Array.isArray(globalThis.__CHATSTAGE_ICE_SERVERS) ? globalThis.__CHATSTAGE_ICE_SERVERS : [];
    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }
    } else if (typeof pc.addTransceiver === 'function') {
      pc.addTransceiver('audio', { direction: 'sendrecv' });
    }
    pc.ontrack = (ev) => {
      const stream = ev.streams?.[0] || new MediaStream([ev.track]);
      if (this.audioEl) {
        this.audioEl.srcObject = stream;
        this.audioEl.play?.().catch(() => {});
      }
    };
    pc.onconnectionstatechange = () => {
      this.onStateChange?.(pc.connectionState);
    };
    return pc;
  }

  async createOfferSdp() {
    const pc = await this.#preparePeer();
    const offer = await pc.createOffer({ offerToReceiveAudio: true });
    await pc.setLocalDescription(offer);
    return waitForIceComplete(pc);
  }

  async createAnswerSdp(remoteOfferSdp) {
    const pc = await this.#preparePeer();
    await pc.setRemoteDescription({ type: 'offer', sdp: remoteOfferSdp });
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    return waitForIceComplete(pc);
  }

  async applyRemoteAnswer(remoteAnswerSdp) {
    if (!this.pc || !remoteAnswerSdp) return;
    if (this.pc.signalingState === 'have-local-offer') {
      await this.pc.setRemoteDescription({ type: 'answer', sdp: remoteAnswerSdp });
    }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) {
        track.enabled = !this.muted;
      }
    }
    return this.muted;
  }

  #getDtmfSender() {
    if (!this.pc || typeof this.pc.getSenders !== 'function') return null;
    for (const sender of this.pc.getSenders()) {
      if (sender?.track?.kind === 'audio' && sender.dtmf) return sender.dtmf;
    }
    return null;
  }

  canSendDtmf() {
    const dtmf = this.#getDtmfSender();
    return Boolean(dtmf && dtmf.canInsertDTMF !== false);
  }

  sendDtmf(digit) {
    const dtmf = this.#getDtmfSender();
    if (!dtmf || dtmf.canInsertDTMF === false) return false;
    dtmf.insertDTMF(String(digit), 100, 70);
    return true;
  }

  close() {
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) track.stop();
      this.localStream = null;
    }
    if (this.silentCleanup) {
      this.silentCleanup();
      this.silentCleanup = null;
    }
    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }
    if (this.audioEl) {
      this.audioEl.srcObject = null;
    }
    this.muted = false;
    this.usingSilentAudio = false;
  }
}
