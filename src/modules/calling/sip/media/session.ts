// UDP SRTP/SRTCP media session and factory implementing the SipMediaSession seam.
// DTLS passes through the browser's WebRTC SDP with no server relay.
// SDES terminates SRTP on the server and bridges Opus frames to a browser WebSocket or built-in source.
import { randomBytes } from 'node:crypto';
import { createSocket, type RemoteInfo, type Socket } from 'node:dgram';
import { validateAndNormalizeSdp } from '../../../../core/sdp.ts';
import {
  buildDtmfPayload,
  buildRtpPacket,
  DtmfDecoder,
  isRtcpPacket,
  parseRtpPacket,
  SILENT_OPUS_FRAME,
} from './rtp.ts';
import {
  buildSdesSdp,
  generateCryptoMaterial,
  parseSdesSdp,
  type ParsedSdesSdp,
} from './sdp.ts';
import { SrtpSession, type CryptoSuite } from './srtp.ts';
import { SipMediaError, type SipMediaFactory, type SipMediaSession } from './types.ts';

export type MediaAudioSource = 'silence' | 'tone';

export interface MediaPortRange {
  min: number;
  max: number;
}

export interface SipMediaFactoryOptions {
  mediaAddress?: string;
  portRange?: MediaPortRange;
  maxPacketsPerSession?: number;
  onSessionCreated?: (callId: string, session: SdesMediaSession) => void;
  onSessionStopped?: (callId: string) => void;
}

const DEFAULT_MAX_DATAGRAM_BYTES = 2048;
const DEFAULT_MAX_PACKETS = 500_000;
const SAMPLES_PER_20MS_48K = 960;

export function parseMediaPortRange(raw: string | undefined): MediaPortRange | undefined {
  if (!raw || raw.trim() === '') return undefined;
  const m = /^(\d+)\s*-\s*(\d+)$/.exec(raw.trim());
  if (!m) throw new SipMediaError(`Invalid CHATSTAGE_SIP_MEDIA_PORTS value '${raw}'. Expected min-max.`);
  const min = Number.parseInt(m[1]!, 10);
  const max = Number.parseInt(m[2]!, 10);
  if (min < 1 || max > 65535 || min > max) {
    throw new SipMediaError(`Invalid media port range: ${min}-${max}.`);
  }
  return { min, max };
}

class DtlsMediaSession implements SipMediaSession {
  readonly #browserSdp: string;

  constructor(browserSdp?: string) {
    this.#browserSdp = browserSdp ?? '';
  }

  localSdp(kind: 'offer' | 'answer'): string {
    if (!this.#browserSdp) {
      throw new SipMediaError(`DTLS ${kind} requires a browser WebRTC SDP.`);
    }
    return this.#browserSdp;
  }

  acceptRemote(sdp: string): void {
    validateAndNormalizeSdp(sdp, 'answer', {
      requireCandidates: false,
      stripTrickle: false,
      ensureDtmf8000: false,
      stripDtmf48000: false,
      onError: (details) => {
        throw new SipMediaError(details);
      },
    });
  }

  start(): void {
    // Browser handles DTLS/SRTP media directly.
  }

  stop(): void {
    // Nothing held on server.
  }

  stats(): { packetsIn: number; packetsOut: number; dtmf: string } {
    return { packetsIn: 0, packetsOut: 0, dtmf: '' };
  }
}

export class SdesMediaSession implements SipMediaSession {
  readonly callId: string;
  readonly #role: 'caller' | 'callee';
  readonly #address: string;
  readonly #localCrypto: { masterKey: Buffer; masterSalt: Buffer };
  readonly #ssrc: number;
  readonly #socket: Socket;
  readonly #onStopped?: () => void;
  readonly #maxPackets: number;

  #localPort = 0;
  #bound = false;
  #started = false;
  #stopped = false;
  #opusPt = 111;
  #dtmfPt = 126;
  #suite: CryptoSuite = 'AES_CM_128_HMAC_SHA1_80';
  #cryptoTag = 1;
  #remote: ParsedSdesSdp | null = null;
  #remoteTarget: { address: string; port: number } | null = null;
  #latched = false;
  #sendSrtp: SrtpSession | null = null;
  #recvSrtp: SrtpSession | null = null;
  #seq = randomBytes(2).readUInt16BE(0);
  #timestamp = randomBytes(4).readUInt32BE(0);
  #packetsIn = 0;
  #packetsOut = 0;
  #dtmf = new DtmfDecoder();
  #onOpusIn: ((frame: Buffer) => void) | null = null;
  #onDtmfIn: ((digit: string) => void) | null = null;
  #sourceTimer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: {
    callId: string;
    role: 'caller' | 'callee';
    address: string;
    port: number;
    maxPackets?: number;
    onStopped?: () => void;
  }) {
    this.callId = opts.callId;
    this.#role = opts.role;
    this.#address = opts.address;
    this.#maxPackets = opts.maxPackets ?? DEFAULT_MAX_PACKETS;
    this.#onStopped = opts.onStopped;
    this.#localCrypto = generateCryptoMaterial();
    this.#ssrc = randomBytes(4).readUInt32BE(0);
    this.#socket = createSocket(opts.address.includes(':') ? 'udp6' : 'udp4');
    this.#socket.on('message', (msg, rinfo) => this.#onPacket(msg, rinfo));
    this.#socket.on('error', () => { /* ignore socket errors during teardown */ });
    this.#localPort = opts.port;
  }

  get localPort(): number {
    return this.#localPort;
  }

  get latched(): boolean {
    return this.#latched;
  }

  bind(): Promise<number> {
    if (this.#bound) return Promise.resolve(this.#localPort);
    return new Promise((resolve, reject) => {
      const onErr = (err: Error): void => reject(new SipMediaError(`UDP bind failed: ${err.message}`));
      this.#socket.once('error', onErr);
      this.#socket.bind(this.#localPort, this.#address, () => {
        this.#socket.removeListener('error', onErr);
        const addr = this.#socket.address();
        this.#localPort = typeof addr === 'object' ? addr.port : this.#localPort;
        this.#bound = true;
        resolve(this.#localPort);
      });
    });
  }

  localSdp(kind: 'offer' | 'answer'): string {
    if (kind === 'answer' && !this.#remote) {
      throw new SipMediaError('Cannot create SDES answer before accepting remote offer.');
    }
    if (!this.#sendSrtp) {
      this.#sendSrtp = new SrtpSession(this.#localCrypto.masterKey, this.#localCrypto.masterSalt, this.#suite);
    }
    return buildSdesSdp({
      address: this.#address,
      port: this.#localPort,
      cryptoTag: this.#cryptoTag,
      suite: this.#suite,
      masterKey: this.#localCrypto.masterKey,
      masterSalt: this.#localCrypto.masterSalt,
      opusPt: this.#opusPt,
      dtmfPt: this.#dtmfPt,
      ssrc: this.#ssrc,
    });
  }

  acceptRemote(sdp: string): void {
    const parsed = parseSdesSdp(sdp);
    const chosen = parsed.crypto[0]!;
    this.#remote = parsed;
    this.#remoteTarget = { address: parsed.address, port: parsed.port };
    this.#suite = chosen.suite;
    this.#cryptoTag = chosen.tag;
    this.#opusPt = parsed.opusPt;
    if (parsed.dtmfPt !== null) this.#dtmfPt = parsed.dtmfPt;
    this.#recvSrtp = new SrtpSession(chosen.masterKey, chosen.masterSalt, chosen.suite);
    if (!this.#sendSrtp || this.#role === 'callee') {
      this.#sendSrtp = new SrtpSession(this.#localCrypto.masterKey, this.#localCrypto.masterSalt, this.#suite);
    }
  }

  start(): void {
    if (this.#started || this.#stopped) return;
    this.#started = true;
    void this.bind().catch(() => { /* caller may have bound already */ });
  }

  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.stopSource();
    this.#onOpusIn = null;
    this.#onDtmfIn = null;
    try {
      this.#socket.close();
    } catch { /* ignore */ }
    this.#onStopped?.();
  }

  setHandlers(handlers: { onOpus?: (frame: Buffer) => void; onDtmf?: (digit: string) => void }): void {
    this.#onOpusIn = handlers.onOpus ?? null;
    this.#onDtmfIn = handlers.onDtmf ?? null;
  }

  sendOpusFrame(payload: Buffer): void {
    if (this.#stopped || !this.#sendSrtp || !this.#remoteTarget) return;
    if (payload.length === 0 || payload.length > 1500) return;
    if (this.#packetsOut >= this.#maxPackets) return;
    const rtp = buildRtpPacket({
      payloadType: this.#opusPt,
      marker: this.#packetsOut === 0,
      sequenceNumber: this.#seq,
      timestamp: this.#timestamp,
      ssrc: this.#ssrc,
      payload,
    });
    this.#seq = (this.#seq + 1) & 0xffff;
    this.#timestamp = (this.#timestamp + SAMPLES_PER_20MS_48K) >>> 0;
    const protectedPkt = this.#sendSrtp.protectRtp(rtp);
    this.#packetsOut += 1;
    this.#socket.send(protectedPkt, this.#remoteTarget.port, this.#remoteTarget.address);
  }

  sendDtmf(digit: string): void {
    if (this.#stopped || !this.#sendSrtp || !this.#remoteTarget) return;
    const ts = this.#timestamp;
    // RFC 4733 §2.5.1: 100 ms digit at 8000 Hz = 800 ticks in 20 ms steps, with 3 end packets.
    const frames = [
      { end: false, duration: 160 },
      { end: false, duration: 320 },
      { end: false, duration: 480 },
      { end: false, duration: 640 },
      { end: true, duration: 800 },
      { end: true, duration: 800 },
      { end: true, duration: 800 },
    ];
    for (const f of frames) {
      const payload = buildDtmfPayload(digit, f.end, f.duration);
      const rtp = buildRtpPacket({
        payloadType: this.#dtmfPt,
        marker: !f.end && f.duration === 160,
        sequenceNumber: this.#seq,
        timestamp: ts,
        ssrc: this.#ssrc,
        payload,
      });
      this.#seq = (this.#seq + 1) & 0xffff;
      const protectedPkt = this.#sendSrtp.protectRtp(rtp);
      this.#packetsOut += 1;
      this.#socket.send(protectedPkt, this.#remoteTarget.port, this.#remoteTarget.address);
    }
    this.#timestamp = (this.#timestamp + SAMPLES_PER_20MS_48K * 5) >>> 0;
  }

  startSource(kind: MediaAudioSource): void {
    this.stopSource();
    // Silence sends standard RFC 6716 silent Opus frame; tone uses a compact valid silent/comfort payload marker.
    const frame = kind === 'tone' ? Buffer.from([0xf8, 0x00, 0x00]) : SILENT_OPUS_FRAME;
    this.#sourceTimer = setInterval(() => {
      if (this.#stopped) {
        this.stopSource();
        return;
      }
      this.sendOpusFrame(frame);
    }, 20);
    this.#sourceTimer.unref?.();
  }

  stopSource(): void {
    if (this.#sourceTimer) {
      clearInterval(this.#sourceTimer);
      this.#sourceTimer = null;
    }
  }

  stats(): { packetsIn: number; packetsOut: number; dtmf: string } {
    return {
      packetsIn: this.#packetsIn,
      packetsOut: this.#packetsOut,
      dtmf: this.#dtmf.digits,
    };
  }

  #onPacket(msg: Buffer, rinfo: RemoteInfo): void {
    if (this.#stopped || !this.#recvSrtp) return;
    if (msg.length > DEFAULT_MAX_DATAGRAM_BYTES || this.#packetsIn >= this.#maxPackets) return;

    if (isRtcpPacket(msg)) {
      const plainRtcp = this.#recvSrtp.unprotectRtcp(msg);
      if (plainRtcp) {
        this.#latchTarget(rinfo);
      }
      return;
    }

    const plainRtp = this.#recvSrtp.unprotectRtp(msg);
    if (!plainRtp) return;
    // Symmetric RTP: only trust actual packet source after SRTP auth tag passes.
    this.#latchTarget(rinfo);
    const parsed = parseRtpPacket(plainRtp);
    if (!parsed) return;
    this.#packetsIn += 1;

    if (parsed.payloadType === this.#dtmfPt) {
      const digit = this.#dtmf.push(parsed.timestamp, parsed.payload);
      if (digit) this.#onDtmfIn?.(digit);
      return;
    }
    if (parsed.payloadType === this.#opusPt) {
      this.#onOpusIn?.(parsed.payload);
    }
  }

  #latchTarget(rinfo: RemoteInfo): void {
    if (!this.#latched) {
      this.#latched = true;
      this.#remoteTarget = { address: rinfo.address, port: rinfo.port };
    }
  }
}

export class DefaultSipMediaFactory implements SipMediaFactory {
  readonly #address: string;
  readonly #portRange?: MediaPortRange;
  readonly #usedPorts = new Set<number>();
  readonly #maxPackets?: number;
  readonly #onCreated?: (callId: string, session: SdesMediaSession) => void;
  readonly #onStopped?: (callId: string) => void;

  constructor(opts: SipMediaFactoryOptions = {}) {
    this.#address = opts.mediaAddress ?? '127.0.0.1';
    this.#portRange = opts.portRange;
    this.#maxPackets = opts.maxPacketsPerSession;
    this.#onCreated = opts.onSessionCreated;
    this.#onStopped = opts.onSessionStopped;
  }

  #allocPort(): number {
    if (!this.#portRange) return 0;
    for (let p = this.#portRange.min; p <= this.#portRange.max; p += 1) {
      if (!this.#usedPorts.has(p)) {
        this.#usedPorts.add(p);
        return p;
      }
    }
    throw new SipMediaError('No free SIP media port available in configured range.');
  }

  create(opts: {
    callId: string;
    keyExchange: 'DTLS' | 'SDES';
    role: 'caller' | 'callee';
    browserSdp?: string;
  }): SipMediaSession {
    if (opts.keyExchange === 'DTLS') {
      return new DtlsMediaSession(opts.browserSdp);
    }
    const port = this.#allocPort();
    const session = new SdesMediaSession({
      callId: opts.callId,
      role: opts.role,
      address: this.#address,
      port,
      maxPackets: this.#maxPackets,
      onStopped: () => {
        if (port > 0) this.#usedPorts.delete(port);
        this.#onStopped?.(opts.callId);
      },
    });
    this.#onCreated?.(opts.callId, session);
    return session;
  }
}
