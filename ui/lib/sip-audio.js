// Browser-side SDES SIP audio bridge using WebCodecs (Opus) + AudioWorklet + same-origin WebSocket.
// Falls back to silence when no microphone is available; throws code 'webcodecs_unsupported' when unavailable.

const SAMPLE_RATE = 48000;
const CHANNELS = 1;
const FRAME_US = 20_000;

export function supportsWebCodecsAudio() {
  return (
    globalThis.isSecureContext !== false &&
    typeof globalThis.AudioEncoder === 'function' &&
    typeof globalThis.AudioDecoder === 'function' &&
    typeof globalThis.AudioData === 'function' &&
    typeof globalThis.EncodedAudioChunk === 'function' &&
    typeof globalThis.AudioWorkletNode === 'function' &&
    typeof (globalThis.AudioContext || globalThis.webkitAudioContext) === 'function'
  );
}

function mediaWsUrl(callId) {
  const proto = globalThis.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${globalThis.location.host}/_sim/calling/sip/media/${encodeURIComponent(callId)}`;
}

export class SipAudioBridge {
  constructor(callId, onStateChange) {
    this.callId = callId;
    this.onStateChange = onStateChange;
    this.ws = null;
    this.ctx = null;
    this.worklet = null;
    this.micStream = null;
    this.micSource = null;
    this.encoder = null;
    this.decoder = null;
    this.muted = false;
    this.usingSilentAudio = false;
    this.txTimestamp = 0;
    this.rxTimestamp = 0;
    this.closed = false;
  }

  async start() {
    if (!supportsWebCodecsAudio()) {
      throw Object.assign(new Error('WebCodecs audio unavailable'), { code: 'webcodecs_unsupported' });
    }
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    this.ctx = new AudioCtx({ sampleRate: SAMPLE_RATE });
    await this.ctx.audioWorklet.addModule('/ui/lib/sip-audio-worklet.js');
    if (this.closed || !this.ctx) return;

    this.worklet = new AudioWorkletNode(this.ctx, 'sip-audio-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [CHANNELS],
    });
    this.worklet.connect(this.ctx.destination);

    this.decoder = new AudioDecoder({
      output: (audioData) => {
        const samples = new Float32Array(audioData.numberOfFrames);
        audioData.copyTo(samples, { planeIndex: 0 });
        audioData.close();
        this.worklet?.port.postMessage({ type: 'pcm', samples }, [samples.buffer]);
      },
      error: () => { /* keep call alive */ },
    });
    this.decoder.configure({
      codec: 'opus',
      sampleRate: SAMPLE_RATE,
      numberOfChannels: CHANNELS,
    });

    this.encoder = new AudioEncoder({
      output: (chunk) => {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        const buf = new Uint8Array(chunk.byteLength);
        chunk.copyTo(buf);
        this.ws.send(buf);
      },
      error: () => { /* keep call alive */ },
    });
    this.encoder.configure({
      codec: 'opus',
      sampleRate: SAMPLE_RATE,
      numberOfChannels: CHANNELS,
      bitrate: 20_000,
      opus: {
        application: 'voip',
        useinbandfec: true,
        usedtx: false,
      },
    });

    this.worklet.port.onmessage = (ev) => {
      if (this.closed || this.muted || !this.encoder || this.encoder.state !== 'configured') return;
      const msg = ev.data;
      if (!msg || msg.type !== 'capture' || !(msg.samples instanceof Float32Array)) return;
      const data = new AudioData({
        format: 'f32-planar',
        sampleRate: SAMPLE_RATE,
        numberOfFrames: msg.samples.length,
        numberOfChannels: CHANNELS,
        timestamp: this.txTimestamp,
        data: msg.samples,
      });
      this.txTimestamp += FRAME_US;
      this.encoder.encode(data);
      data.close();
    };

    await this.#attachMicrophone();
    if (this.closed || !this.ctx) return;
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume().catch(() => {});
    }
    if (this.closed) return;

    const ws = new WebSocket(mediaWsUrl(this.callId));
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => this.onStateChange?.('connected');
    ws.onclose = () => this.onStateChange?.('closed');
    ws.onmessage = (ev) => {
      if (this.closed || !(ev.data instanceof ArrayBuffer) || !this.decoder || this.decoder.state !== 'configured') return;
      const chunk = new EncodedAudioChunk({
        type: 'key',
        timestamp: this.rxTimestamp,
        data: ev.data,
      });
      this.rxTimestamp += FRAME_US;
      this.decoder.decode(chunk);
    };
  }

  async #attachMicrophone() {
    if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
      try {
        this.micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        this.micSource = this.ctx.createMediaStreamSource(this.micStream);
        this.micSource.connect(this.worklet);
        this.usingSilentAudio = false;
        return;
      } catch {
        // Fall through to silent capture when microphone is unavailable.
      }
    }
    this.usingSilentAudio = true;
  }

  sendDtmf(digit) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'dtmf', digit }));
    }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    return this.muted;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
    try { this.encoder?.close(); } catch { /* ignore */ }
    this.encoder = null;
    try { this.decoder?.close(); } catch { /* ignore */ }
    this.decoder = null;
    try { this.micSource?.disconnect(); } catch { /* ignore */ }
    this.micSource = null;
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) track.stop();
      this.micStream = null;
    }
    try { this.worklet?.disconnect(); } catch { /* ignore */ }
    this.worklet = null;
    try { this.ctx?.close?.(); } catch { /* ignore */ }
    this.ctx = null;
    this.muted = false;
    this.usingSilentAudio = false;
  }
}
