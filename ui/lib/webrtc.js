// WebRTC peer helper for WhatsApp calls: complete ICE gathering (no trickle), Opus audio.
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

export class CallPeer {
  constructor(audioEl, onStateChange) {
    this.audioEl = audioEl;
    this.onStateChange = onStateChange;
    this.pc = null;
    this.localStream = null;
    this.muted = false;
  }

  async #preparePeer() {
    if (typeof RTCPeerConnection !== 'function') {
      throw Object.assign(new Error('WebRTC unavailable'), { code: 'rtc_unsupported' });
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      throw Object.assign(new Error('Microphone unavailable'), { name: 'NotFoundError' });
    }
    this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    const iceServers = Array.isArray(globalThis.__CHATSTAGE_ICE_SERVERS) ? globalThis.__CHATSTAGE_ICE_SERVERS : [];
    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;
    for (const track of this.localStream.getTracks()) {
      pc.addTrack(track, this.localStream);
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

  close() {
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) track.stop();
      this.localStream = null;
    }
    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }
    if (this.audioEl) {
      this.audioEl.srcObject = null;
    }
    this.muted = false;
  }
}
