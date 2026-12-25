// Minimal RTP header parser/builder and RFC 4733 DTMF (telephone-event/8000) helpers.

export interface RtpPacket {
  payloadType: number;
  marker: boolean;
  sequenceNumber: number;
  timestamp: number;
  ssrc: number;
  payload: Buffer;
}

export interface DtmfEvent {
  digit: string;
  eventCode: number;
  end: boolean;
  volume: number;
  duration: number;
}

const DTMF_DIGITS = '0123456789*#ABCD';

// Standard RFC 6716 20ms silent Opus TOC frame (config 31, mono, 1 frame).
export const SILENT_OPUS_FRAME = Buffer.from([0xf8, 0xff, 0xfe]);

export function buildRtpPacket(pkt: RtpPacket): Buffer {
  const out = Buffer.allocUnsafe(12 + pkt.payload.length);
  out[0] = 0x80; // V=2, P=0, X=0, CC=0
  out[1] = ((pkt.marker ? 0x80 : 0) | (pkt.payloadType & 0x7f)) & 0xff;
  out.writeUInt16BE(pkt.sequenceNumber & 0xffff, 2);
  out.writeUInt32BE(pkt.timestamp >>> 0, 4);
  out.writeUInt32BE(pkt.ssrc >>> 0, 8);
  pkt.payload.copy(out, 12);
  return out;
}

export function parseRtpPacket(buf: Buffer): RtpPacket | null {
  if (buf.length < 12) return null;
  const version = (buf[0]! >> 6) & 0x03;
  if (version !== 2) return null;
  const padding = (buf[0]! & 0x20) !== 0;
  const hasExt = (buf[0]! & 0x10) !== 0;
  const cc = buf[0]! & 0x0f;
  let offset = 12 + cc * 4;
  if (buf.length < offset) return null;
  if (hasExt) {
    if (buf.length < offset + 4) return null;
    const extWords = buf.readUInt16BE(offset + 2);
    offset += 4 + extWords * 4;
    if (buf.length < offset) return null;
  }
  let end = buf.length;
  if (padding) {
    const padLen = buf[buf.length - 1]!;
    if (padLen === 0 || end - padLen < offset) return null;
    end -= padLen;
  }
  return {
    payloadType: buf[1]! & 0x7f,
    marker: (buf[1]! & 0x80) !== 0,
    sequenceNumber: buf.readUInt16BE(2),
    timestamp: buf.readUInt32BE(4),
    ssrc: buf.readUInt32BE(8),
    payload: buf.subarray(offset, end),
  };
}

export function digitToDtmfCode(digit: string): number {
  const idx = DTMF_DIGITS.indexOf(digit.toUpperCase());
  return idx;
}

export function buildDtmfPayload(digit: string, end: boolean, duration: number, volume = 10): Buffer {
  const code = digitToDtmfCode(digit);
  if (code < 0) {
    throw new Error(`Unsupported DTMF digit: ${digit}`);
  }
  const out = Buffer.allocUnsafe(4);
  out[0] = code & 0xff;
  out[1] = ((end ? 0x80 : 0) | (volume & 0x3f)) & 0xff;
  out.writeUInt16BE(duration & 0xffff, 2);
  return out;
}

export function parseDtmfPayload(payload: Buffer): DtmfEvent | null {
  if (payload.length < 4) return null;
  const eventCode = payload[0]!;
  if (eventCode >= DTMF_DIGITS.length) return null;
  const end = (payload[1]! & 0x80) !== 0;
  const volume = payload[1]! & 0x3f;
  const duration = payload.readUInt16BE(2);
  return {
    digit: DTMF_DIGITS[eventCode]!,
    eventCode,
    end,
    volume,
    duration,
  };
}

/** Deduplicates retransmitted RFC 4733 telephone-event packets by RTP timestamp. */
export class DtmfDecoder {
  #lastTimestamp: number | null = null;
  #digits = '';

  push(timestamp: number, payload: Buffer): string | null {
    const ev = parseDtmfPayload(payload);
    if (!ev) return null;
    if (this.#lastTimestamp === timestamp) return null;
    this.#lastTimestamp = timestamp;
    this.#digits += ev.digit;
    return ev.digit;
  }

  get digits(): string {
    return this.#digits;
  }
}

/** Returns true when a packet is RTCP (payload types 200..204 in byte 1). */
export function isRtcpPacket(buf: Buffer): boolean {
  if (buf.length < 2) return false;
  const pt = buf[1]! & 0xff;
  return pt >= 200 && pt <= 204;
}
