// AudioWorkletProcessor with a small PCM jitter buffer for SDES SIP calls over WebSocket.
// Operates at 48 kHz mono (960 samples = 20 ms Opus frame).

const FRAME_SAMPLES = 960;
const TARGET_BUFFER_FRAMES = 3;
const MAX_BUFFER_FRAMES = 10;

class SipAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.playQueue = [];
    this.playOffset = 0;
    this.started = false;
    this.captureBuf = new Float32Array(FRAME_SAMPLES);
    this.captureLen = 0;

    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (msg && msg.type === 'pcm' && msg.samples instanceof Float32Array) {
        if (this.playQueue.length >= MAX_BUFFER_FRAMES) {
          this.playQueue.shift();
          this.playOffset = 0;
        }
        this.playQueue.push(msg.samples);
      } else if (msg && msg.type === 'reset') {
        this.playQueue = [];
        this.playOffset = 0;
        this.started = false;
      }
    };
  }

  process(inputs, outputs) {
    const outChan = outputs[0]?.[0];
    if (outChan) {
      if (!this.started && this.playQueue.length >= TARGET_BUFFER_FRAMES) {
        this.started = true;
      }
      if (this.started) {
        let written = 0;
        while (written < outChan.length && this.playQueue.length > 0) {
          const cur = this.playQueue[0];
          const avail = cur.length - this.playOffset;
          const need = outChan.length - written;
          const copy = Math.min(avail, need);
          outChan.set(cur.subarray(this.playOffset, this.playOffset + copy), written);
          written += copy;
          this.playOffset += copy;
          if (this.playOffset >= cur.length) {
            this.playQueue.shift();
            this.playOffset = 0;
          }
        }
        for (let i = written; i < outChan.length; i += 1) {
          outChan[i] = 0;
        }
        if (this.playQueue.length === 0) {
          this.started = false;
        }
      } else {
        outChan.fill(0);
      }
    }

    const inChan = inputs[0]?.[0];
    if (inChan) {
      let read = 0;
      while (read < inChan.length) {
        const space = FRAME_SAMPLES - this.captureLen;
        const copy = Math.min(space, inChan.length - read);
        this.captureBuf.set(inChan.subarray(read, read + copy), this.captureLen);
        this.captureLen += copy;
        read += copy;
        if (this.captureLen === FRAME_SAMPLES) {
          const frame = new Float32Array(this.captureBuf);
          this.port.postMessage({ type: 'capture', samples: frame }, [frame.buffer]);
          this.captureLen = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('sip-audio-processor', SipAudioProcessor);
