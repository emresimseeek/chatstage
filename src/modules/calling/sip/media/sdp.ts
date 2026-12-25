// RFC 4568 SDES and RFC 8866 SDP parser/writer matching WhatsApp SIP calling documentation samples.
import { randomBytes } from 'node:crypto';
import { MASTER_KEY_BYTES, MASTER_MATERIAL_BYTES, MASTER_SALT_BYTES, type CryptoSuite } from './srtp.ts';
import { SipMediaError } from './types.ts';

export interface SdesCryptoParam {
  tag: number;
  suite: CryptoSuite;
  masterKey: Buffer;
  masterSalt: Buffer;
}

export interface ParsedSdesSdp {
  address: string;
  port: number;
  crypto: SdesCryptoParam[];
  opusPt: number;
  dtmfPt: number | null;
  opusFmtp: string | null;
  ssrc: number | null;
  direction: 'sendrecv' | 'sendonly' | 'recvonly' | 'inactive';
  ptime: number | null;
}

export interface BuildSdesSdpOptions {
  address: string;
  port: number;
  cryptoTag?: number;
  suite?: CryptoSuite;
  masterKey: Buffer;
  masterSalt: Buffer;
  opusPt?: number;
  dtmfPt?: number;
  opusFmtp?: string;
  ssrc: number;
  cname?: string;
  sessionId?: string;
}

const DEFAULT_OPUS_FMTP =
  'maxaveragebitrate=20000;maxplaybackrate=16000;minptime=20;sprop-maxcapturerate=16000;useinbandfec=1';
const SUPPORTED_SUITES = new Set<string>(['AES_CM_128_HMAC_SHA1_80', 'AES_CM_128_HMAC_SHA1_32']);
const RTPMAP_RE = /^a=rtpmap:(\d+)\s+([^/\s]+)\/(\d+)(?:\/(\d+))?$/i;
const CRYPTO_RE = /^a=crypto:(\d+)\s+(\S+)\s+inline:([A-Za-z0-9+/=]+)(?:\|.*)?$/;
const CONN_RE = /^c=IN\s+IP[46]\s+(\S+)$/i;

export function generateCryptoMaterial(): { masterKey: Buffer; masterSalt: Buffer } {
  return {
    masterKey: randomBytes(MASTER_KEY_BYTES),
    masterSalt: randomBytes(MASTER_SALT_BYTES),
  };
}

export function formatCryptoLine(param: SdesCryptoParam): string {
  const material = Buffer.concat([param.masterKey, param.masterSalt]).toString('base64');
  return `a=crypto:${param.tag} ${param.suite} inline:${material}`;
}

export function parseCryptoLine(line: string): SdesCryptoParam {
  const m = CRYPTO_RE.exec(line.trim());
  if (!m) {
    throw new SipMediaError('Invalid SDES a=crypto attribute.');
  }
  const tag = Number.parseInt(m[1]!, 10);
  const suite = m[2]!;
  if (!SUPPORTED_SUITES.has(suite)) {
    throw new SipMediaError(`Unsupported SRTP crypto suite '${suite}'.`);
  }
  const raw = Buffer.from(m[3]!, 'base64');
  if (raw.length !== MASTER_MATERIAL_BYTES) {
    throw new SipMediaError(`Invalid SRTP inline key material length: expected ${MASTER_MATERIAL_BYTES} bytes.`);
  }
  return {
    tag,
    suite: suite as CryptoSuite,
    masterKey: raw.subarray(0, MASTER_KEY_BYTES),
    masterSalt: raw.subarray(MASTER_KEY_BYTES, MASTER_MATERIAL_BYTES),
  };
}

function splitSdpLines(sdp: string): string[] {
  return sdp.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
}

/** Parses an RFC 4568 SDES SDP offer or answer for RTP/SAVP audio with Opus and optional telephone-event. */
export function parseSdesSdp(sdp: string): ParsedSdesSdp {
  if (typeof sdp !== 'string' || sdp.trim().length === 0) {
    throw new SipMediaError('SDP body is empty.');
  }
  const lines = splitSdpLines(sdp);
  if (!lines.some((l) => l === 'v=0')) throw new SipMediaError('SDP is missing v=0.');

  let sessionAddr = '';
  let mediaAddr = '';
  let mediaPort = -1;
  let mediaTransport = '';
  let inAudio = false;
  const crypto: SdesCryptoParam[] = [];
  let lastCryptoError: SipMediaError | null = null;
  let opusPt: number | null = null;
  let dtmfPt: number | null = null;
  const fmtps = new Map<number, string>();
  let ssrc: number | null = null;
  let direction: ParsedSdesSdp['direction'] = 'sendrecv';
  let ptime: number | null = null;

  for (const line of lines) {
    if (line.startsWith('m=')) {
      const parts = line.split(/\s+/);
      if (parts[0] === 'm=audio') {
        inAudio = true;
        mediaPort = Number.parseInt(parts[1] ?? '', 10);
        mediaTransport = parts[2] ?? '';
      } else {
        inAudio = false;
      }
      continue;
    }
    const conn = CONN_RE.exec(line);
    if (conn) {
      if (inAudio) mediaAddr = conn[1]!;
      else if (!sessionAddr) sessionAddr = conn[1]!;
      continue;
    }
    if (!inAudio) continue;
    if (line.startsWith('a=crypto:')) {
      try {
        crypto.push(parseCryptoLine(line));
      } catch (err) {
        if (err instanceof SipMediaError) lastCryptoError = err;
        else throw err;
      }
    } else if (line.startsWith('a=rtpmap:')) {
      const rm = RTPMAP_RE.exec(line);
      if (rm) {
        const pt = Number.parseInt(rm[1]!, 10);
        const codec = (rm[2] ?? '').toLowerCase();
        const rate = rm[3] ?? '';
        if (codec === 'opus' && rate === '48000' && opusPt === null) opusPt = pt;
        if (codec === 'telephone-event' && rate === '8000' && dtmfPt === null) dtmfPt = pt;
      }
    } else if (line.startsWith('a=fmtp:')) {
      const fm = /^a=fmtp:(\d+)\s+(.+)$/.exec(line);
      if (fm) fmtps.set(Number.parseInt(fm[1]!, 10), fm[2]!);
    } else if (line.startsWith('a=ssrc:') && ssrc === null) {
      const sm = /^a=ssrc:(\d+)\b/.exec(line);
      if (sm) ssrc = Number.parseInt(sm[1]!, 10) >>> 0;
    } else if (line === 'a=sendrecv' || line === 'a=sendonly' || line === 'a=recvonly' || line === 'a=inactive') {
      direction = line.slice(2) as ParsedSdesSdp['direction'];
    } else if (line.startsWith('a=ptime:')) {
      const p = Number.parseInt(line.slice('a=ptime:'.length), 10);
      if (Number.isInteger(p) && p > 0) ptime = p;
    }
  }

  if (mediaPort < 0 || !Number.isInteger(mediaPort)) {
    throw new SipMediaError('SDP is missing a valid m=audio line.');
  }
  if (mediaTransport !== 'RTP/SAVP' && mediaTransport !== 'RTP/SAVPF') {
    throw new SipMediaError(`Unsupported SDES transport '${mediaTransport}'. Expected RTP/SAVP.`);
  }
  const address = mediaAddr || sessionAddr;
  if (!address) {
    throw new SipMediaError('SDP is missing a connection (c=) address.');
  }
  if (crypto.length === 0) {
    throw lastCryptoError ?? new SipMediaError('SDES SDP is missing an a=crypto line.');
  }
  if (opusPt === null) {
    throw new SipMediaError('SDP audio section must include opus/48000/2.');
  }
  return {
    address,
    port: mediaPort,
    crypto,
    opusPt,
    dtmfPt,
    opusFmtp: fmtps.get(opusPt) ?? null,
    ssrc,
    direction,
    ptime,
  };
}

/** Builds an SDES RTP/SAVP SDP matching the payload types, fmtp, and order in Meta's SIP documentation samples. */
export function buildSdesSdp(opts: BuildSdesSdpOptions): string {
  const opusPt = opts.opusPt ?? 111;
  const dtmfPt = opts.dtmfPt ?? 126;
  const tag = opts.cryptoTag ?? 1;
  const suite: CryptoSuite = opts.suite ?? 'AES_CM_128_HMAC_SHA1_80';
  const ipVer = opts.address.includes(':') ? 'IP6' : 'IP4';
  const sessionId = opts.sessionId ?? String(Date.now());
  const cname = opts.cname ?? 'WhatsAppAudioStream1';
  const fmtp = opts.opusFmtp ?? DEFAULT_OPUS_FMTP;
  const cryptoLine = formatCryptoLine({
    tag,
    suite,
    masterKey: opts.masterKey,
    masterSalt: opts.masterSalt,
  });

  const lines = [
    'v=0',
    `o=- ${sessionId} 2 IN IP4 127.0.0.1`,
    's=-',
    't=0 0',
    `m=audio ${opts.port} RTP/SAVP ${opusPt} ${dtmfPt}`,
    `c=IN ${ipVer} ${opts.address}`,
    'a=rtcp-mux',
    cryptoLine,
    `a=rtpmap:${opusPt} opus/48000/2`,
    `a=fmtp:${opusPt} ${fmtp}`,
    `a=rtpmap:${dtmfPt} telephone-event/8000`,
    `a=fmtp:${dtmfPt} 0-16`,
    'a=ptime:20',
    'a=maxptime:20',
    'a=sendrecv',
    `a=ssrc:${opts.ssrc >>> 0} cname:${cname}`,
  ];
  return `${lines.join('\r\n')}\r\n`;
}
