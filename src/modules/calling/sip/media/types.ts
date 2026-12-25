export class SipMediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SipMediaError';
  }
}

export interface SipMediaSession {
  localSdp(kind: 'offer' | 'answer'): string;       // complete SDP body
  acceptRemote(sdp: string): void;                   // throws SipMediaError with a plain reason
  start(): void;
  stop(): void;
  stats(): { packetsIn: number; packetsOut: number; dtmf: string };
}

export interface SipMediaFactory {
  create(opts: {
    callId: string;
    keyExchange: 'DTLS' | 'SDES';
    role: 'caller' | 'callee';
    browserSdp?: string;
  }): SipMediaSession;
}
