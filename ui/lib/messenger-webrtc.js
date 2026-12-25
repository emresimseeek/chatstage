// Messenger WebRTC peer helper:
// - Answers pending Graph SDP offers immediately with a silent sendrecv audio track.
// - Replaces the silent track with the real microphone via replaceTrack when accepted.
// - Generates renegotiation offers via createOffer() WITHOUT calling setLocalDescription,
//   preserving ICE/DTLS credentials and signaling state for mute/unmute/camera toggles.
// - Coordinates single-tab ownership of pending.request_id across open browser tabs.
import {
  DTMF_DURATION_MS,
  DTMF_GAP_MS,
  deriveRemoteAnswerFromOffer,
  isValidDtmfTone,
  pruneTabClaims,
  sdpHasVideoSection,
} from './messenger-call-helpers.js';
import { createSilentAudioStream, waitForIceComplete } from './webrtc.js';

const CLAIM_STORAGE_KEY = 'chatstage.msgrCallClaims';
const CLAIM_CHANNEL_NAME = 'chatstage-msgr-call-claims';
const CLAIM_TTL_MS = 30_000;
const ANSWER_ICE_TIMEOUT_MS = 2500;

function makeTabId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `tab_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export class TabRequestArbiter {
  constructor() {
    this.tabId = makeTabId();
    this.handled = new Set();
    this.bc = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CLAIM_CHANNEL_NAME) : null;
    if (this.bc) {
      this.bc.onmessage = (ev) => {
        if (ev?.data?.requestId && ev.data.tabId !== this.tabId) {
          this.handled.add(ev.data.requestId);
        }
      };
    }
  }

  async claim(requestId) {
    if (!requestId || this.handled.has(requestId)) return false;
    const tryStorage = () => {
      if (this.handled.has(requestId)) return false;
      const now = Date.now();
      let claims = {};
      try {
        claims = pruneTabClaims(JSON.parse(localStorage.getItem(CLAIM_STORAGE_KEY) || '{}'), now, CLAIM_TTL_MS);
      } catch {
        claims = {};
      }
      if (claims[requestId] && claims[requestId].tab !== this.tabId) {
        this.handled.add(requestId);
        return false;
      }
      claims[requestId] = { tab: this.tabId, at: now };
      try {
        localStorage.setItem(CLAIM_STORAGE_KEY, JSON.stringify(claims));
      } catch { /* ignore storage quota */ }
      this.handled.add(requestId);
      this.bc?.postMessage({ requestId, tabId: this.tabId });
      return true;
    };
    if (navigator.locks?.request) {
      return navigator.locks.request(`chatstage:msgr-sdp:${requestId}`, { ifAvailable: true }, async (lock) => {
        if (!lock) {
          this.handled.add(requestId);
          return false;
        }
        return tryStorage();
      });
    }
    return tryStorage();
  }

  release() {
    try { this.bc?.close(); } catch { /* ignore */ }
    this.bc = null;
  }
}

export class MessengerCallPeer {
  constructor({ remoteVideoEl, localVideoEl, remoteAudioEl, onStateChange }) {
    this.remoteVideoEl = remoteVideoEl || null;
    this.localVideoEl = localVideoEl || null;
    this.remoteAudioEl = remoteAudioEl || null;
    this.onStateChange = onStateChange;
    this.pc = null;
    this.audioSender = null;
    this.videoSender = null;
    this.silentBundle = null;
    this.micStream = null;
    this.camStream = null;
    this.remoteStream = null;
    this.usingSilentAudio = true;
    this.muted = false;
    this.videoEnabled = false;
    this.hasVideoLine = false;
    this.lastRemoteOfferSdp = '';
    this.videoNegotiated = false;
  }

  #ensurePeer() {
    if (this.pc) return this.pc;
    if (typeof RTCPeerConnection !== 'function') {
      throw Object.assign(new Error('WebRTC unavailable'), { code: 'rtc_unsupported' });
    }
    const iceServers = Array.isArray(globalThis.__CHATSTAGE_ICE_SERVERS) ? globalThis.__CHATSTAGE_ICE_SERVERS : [];
    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;
    this.remoteStream = new MediaStream();

    pc.ontrack = (ev) => {
      const track = ev.track;
      if (!track) return;
      if (!this.remoteStream.getTracks().some((t) => t.id === track.id)) {
        this.remoteStream.addTrack(track);
      }
      if (track.kind === 'audio' && this.remoteAudioEl) {
        const audioStream = ev.streams?.[0] || this.remoteStream;
        this.remoteAudioEl.srcObject = audioStream;
        this.remoteAudioEl.play?.().catch(() => {});
      }
      if (track.kind === 'video' && this.remoteVideoEl) {
        this.remoteVideoEl.srcObject = this.remoteStream;
        this.remoteVideoEl.play?.().catch(() => {});
      }
    };
    pc.onconnectionstatechange = () => {
      this.onStateChange?.(pc.connectionState);
    };
    return pc;
  }

  #ensureSilentAudio() {
    if (!this.silentBundle) {
      this.silentBundle = createSilentAudioStream();
    }
    return this.silentBundle?.stream?.getAudioTracks?.()[0] || null;
  }

  async answerOffer(remoteOfferSdp, { reserveVideo = false } = {}) {
    const pc = this.#ensurePeer();
    const offerHasVideo = sdpHasVideoSection(remoteOfferSdp);
    this.hasVideoLine = offerHasVideo;
    this.lastRemoteOfferSdp = remoteOfferSdp;

    await pc.setRemoteDescription({ type: 'offer', sdp: remoteOfferSdp });

    const liveMicTrack = this.micStream?.getAudioTracks?.()?.[0] || null;
    const desiredAudioTrack = liveMicTrack || this.#ensureSilentAudio();
    const audioTx = pc.getTransceivers().find((tx) => tx.receiver?.track?.kind === 'audio');
    if (audioTx) {
      if (desiredAudioTrack && audioTx.sender.track !== desiredAudioTrack) {
        await audioTx.sender.replaceTrack(desiredAudioTrack);
      }
      audioTx.direction = 'sendrecv';
      this.audioSender = audioTx.sender;
    } else if (desiredAudioTrack) {
      this.audioSender = pc.addTrack(desiredAudioTrack, liveMicTrack ? this.micStream : this.silentBundle.stream);
    }

    const liveCamTrack = this.camStream?.getVideoTracks?.()?.[0] || null;
    const videoTxs = pc.getTransceivers().filter((tx) => tx.receiver?.track?.kind === 'video');
    const videoTx = videoTxs.find((tx) => tx.mid !== null) || videoTxs[0] || null;
    if (videoTx) {
      if (liveCamTrack && videoTx.sender.track !== liveCamTrack) {
        await videoTx.sender.replaceTrack(liveCamTrack).catch(() => {});
      }
      videoTx.direction = 'sendrecv';
      this.videoSender = videoTx.sender;
      this.hasVideoLine = true;
      this.videoNegotiated = offerHasVideo;
    } else if (offerHasVideo && reserveVideo && typeof pc.addTransceiver === 'function') {
      const added = pc.addTransceiver('video', { direction: 'sendrecv' });
      this.videoSender = added.sender;
      this.hasVideoLine = true;
    }

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    return waitForIceComplete(pc, ANSWER_ICE_TIMEOUT_MS);
  }

  async enableMicrophone() {
    this.#ensurePeer();
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      this.usingSilentAudio = true;
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      const micTrack = stream.getAudioTracks()[0];
      if (!micTrack) {
        this.usingSilentAudio = true;
        return false;
      }
      if (this.micStream) {
        for (const t of this.micStream.getTracks()) t.stop();
      }
      this.micStream = stream;
      micTrack.enabled = !this.muted;
      if (this.audioSender) {
        await this.audioSender.replaceTrack(micTrack);
      } else {
        this.audioSender = this.pc.addTrack(micTrack, stream);
      }
      this.usingSilentAudio = false;
      return true;
    } catch {
      this.usingSilentAudio = true;
      return false;
    }
  }

  async setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.micStream) {
      for (const t of this.micStream.getAudioTracks()) {
        t.enabled = !this.muted;
      }
    }
    return this.muted;
  }

  async setCameraEnabled(enabled) {
    const pc = this.#ensurePeer();
    const want = Boolean(enabled);
    if (!want) {
      if (this.camStream) {
        for (const t of this.camStream.getTracks()) t.stop();
        this.camStream = null;
      }
      if (this.videoSender) {
        await this.videoSender.replaceTrack(null).catch(() => {});
      }
      if (this.localVideoEl) this.localVideoEl.srcObject = null;
      this.videoEnabled = false;
      return true;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      const camTrack = stream.getVideoTracks()[0];
      if (!camTrack) return false;
      if (this.camStream) {
        for (const t of this.camStream.getTracks()) t.stop();
      }
      this.camStream = stream;
      if (this.videoSender) {
        await this.videoSender.replaceTrack(camTrack);
      } else if (typeof pc.addTransceiver === 'function') {
        const tx = typeof pc.getTransceivers === 'function'
          ? pc.getTransceivers().find((x) => x.receiver?.track?.kind === 'video')
          : null;
        if (tx) {
          tx.direction = 'sendrecv';
          await tx.sender.replaceTrack(camTrack);
          this.videoSender = tx.sender;
        } else {
          const added = pc.addTransceiver(camTrack, { direction: 'sendrecv', streams: [stream] });
          this.videoSender = added.sender;
        }
        this.hasVideoLine = true;
      } else {
        this.videoSender = pc.addTrack(camTrack, stream);
        this.hasVideoLine = true;
      }
      if (this.localVideoEl) {
        this.localVideoEl.srcObject = stream;
        this.localVideoEl.play?.().catch(() => {});
      }
      this.videoEnabled = true;
      return true;
    } catch {
      return false;
    }
  }

  // Builds a renegotiation SDP offer WITHOUT calling setLocalDescription,
  // preserving the peer's ICE/DTLS values and signaling state.
  async buildRenegotiationOffer({ offerToReceiveVideo = this.hasVideoLine || this.videoEnabled } = {}) {
    if (!this.pc) return '';
    const offer = await this.pc.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: Boolean(offerToReceiveVideo),
    });
    return offer?.sdp || '';
  }

  // Applies a browser-generated renegotiation offer locally with a derived remote answer
  // so newly added video transceivers start flowing even when the app never returns an answer.
  async applyLocalOfferWithDerivedAnswer(localOfferSdp) {
    if (!this.pc || !localOfferSdp || !this.lastRemoteOfferSdp) return false;
    const derived = deriveRemoteAnswerFromOffer(localOfferSdp, this.lastRemoteOfferSdp);
    if (!derived) return false;
    try {
      await this.pc.setLocalDescription({ type: 'offer', sdp: localOfferSdp });
      await this.pc.setRemoteDescription({ type: 'answer', sdp: derived });
      this.videoNegotiated = sdpHasVideoSection(localOfferSdp);
      return true;
    } catch {
      return false;
    }
  }

  sendDtmf(tone) {
    if (!isValidDtmfTone(tone)) return false;
    const dtmf = this.audioSender?.dtmf;
    if (!dtmf || !dtmf.canInsertDTMF) return false;
    const prefix = dtmf.toneBuffer || '';
    dtmf.insertDTMF(`${prefix}${tone}`, DTMF_DURATION_MS, DTMF_GAP_MS);
    return true;
  }

  close() {
    for (const s of [this.micStream, this.camStream]) {
      if (s) {
        for (const t of s.getTracks()) t.stop();
      }
    }
    this.micStream = null;
    this.camStream = null;
    if (this.silentBundle?.cleanup) {
      this.silentBundle.cleanup();
      this.silentBundle = null;
    }
    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }
    this.audioSender = null;
    this.videoSender = null;
    this.remoteStream = null;
    if (this.remoteAudioEl) this.remoteAudioEl.srcObject = null;
    if (this.remoteVideoEl) this.remoteVideoEl.srcObject = null;
    if (this.localVideoEl) this.localVideoEl.srcObject = null;
    this.muted = false;
    this.videoEnabled = false;
    this.usingSilentAudio = true;
    this.hasVideoLine = false;
    this.lastRemoteOfferSdp = '';
    this.videoNegotiated = false;
  }
}
