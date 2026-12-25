// SRTP and SRTCP per RFC 3711 using node:crypto.
// Supports AES_CM_128_HMAC_SHA1_80 (default) and AES_CM_128_HMAC_SHA1_32.
import { createCipheriv, createHmac, timingSafeEqual } from 'node:crypto';
import { SipMediaError } from './types.ts';

export type CryptoSuite = 'AES_CM_128_HMAC_SHA1_80' | 'AES_CM_128_HMAC_SHA1_32';

export interface SrtpSessionKeys {
  cipherKey: Buffer;
  authKey: Buffer;
  salt: Buffer;
}

export interface SrtpContextKeys {
  srtp: SrtpSessionKeys;
  srtcp: SrtpSessionKeys;
  tagBytes: number;
}

export const MASTER_KEY_BYTES = 16;
export const MASTER_SALT_BYTES = 14;
export const MASTER_MATERIAL_BYTES = MASTER_KEY_BYTES + MASTER_SALT_BYTES;
export const MAX_RTP_HEADER_BYTES = 12;

export function suiteTagBytes(suite: CryptoSuite): number {
  return suite === 'AES_CM_128_HMAC_SHA1_32' ? 4 : 10;
}

/**
 * RFC 3711 Section 4.1.1 / Appendix B.2 AES-CM keystream generator.
 * IV = (session_salt << 16) XOR (ssrc << 64) XOR (index << 16), 128-bit big-endian.
 */
export function computeAesCmKeystream(
  sessionKey: Buffer,
  sessionSalt: Buffer,
  ssrc: number,
  index: bigint,
  length: number,
): Buffer {
  const iv = Buffer.alloc(16, 0);
  // sessionSalt is 14 bytes (112 bits) placed at bytes 0..13.
  sessionSalt.copy(iv, 0, 0, 14);
  // XOR ssrc at bytes 4..7.
  const ssrcVal = ssrc >>> 0;
  iv[4] = (iv[4]! ^ ((ssrcVal >>> 24) & 0xff)) & 0xff;
  iv[5] = (iv[5]! ^ ((ssrcVal >>> 16) & 0xff)) & 0xff;
  iv[6] = (iv[6]! ^ ((ssrcVal >>> 8) & 0xff)) & 0xff;
  iv[7] = (iv[7]! ^ (ssrcVal & 0xff)) & 0xff;
  // XOR 48-bit packet index at bytes 8..13.
  for (let i = 0; i < 6; i += 1) {
    const shift = BigInt((5 - i) * 8);
    iv[8 + i] = (iv[8 + i]! ^ Number((index >> shift) & 0xffn)) & 0xff;
  }
  const cipher = createCipheriv('aes-128-ctr', sessionKey, iv);
  return cipher.update(Buffer.alloc(length, 0));
}

function deriveKey(masterKey: Buffer, masterSalt: Buffer, label: number, outLen: number): Buffer {
  // RFC 3711 Section 4.3.1: key_id = label || r (r = 0 for key_derivation_rate = 0).
  const iv = Buffer.alloc(16, 0);
  masterSalt.copy(iv, 0, 0, 14);
  iv[7] = (iv[7]! ^ (label & 0xff)) & 0xff;
  const cipher = createCipheriv('aes-128-ctr', masterKey, iv);
  return cipher.update(Buffer.alloc(outLen, 0));
}

/** RFC 3711 Section 4.3 session key derivation for SRTP and SRTCP. */
export function deriveSrtpKeys(
  masterKey: Buffer,
  masterSalt: Buffer,
  suite: CryptoSuite = 'AES_CM_128_HMAC_SHA1_80',
): SrtpContextKeys {
  if (masterKey.length !== MASTER_KEY_BYTES) {
    throw new SipMediaError(`Invalid SRTP master key length: expected ${MASTER_KEY_BYTES} bytes.`);
  }
  if (masterSalt.length !== MASTER_SALT_BYTES) {
    throw new SipMediaError(`Invalid SRTP master salt length: expected ${MASTER_SALT_BYTES} bytes.`);
  }
  return {
    srtp: {
      cipherKey: deriveKey(masterKey, masterSalt, 0x00, 16),
      authKey: deriveKey(masterKey, masterSalt, 0x01, 20),
      salt: deriveKey(masterKey, masterSalt, 0x02, 14),
    },
    srtcp: {
      cipherKey: deriveKey(masterKey, masterSalt, 0x03, 16),
      authKey: deriveKey(masterKey, masterSalt, 0x04, 20),
      salt: deriveKey(masterKey, masterSalt, 0x05, 14),
    },
    tagBytes: suiteTagBytes(suite),
  };
}

/** RFC 3711 Appendix A packet index estimation handling 16-bit sequence wrap. */
export function estimatePacketIndex(roc: number, sL: number, seq: number): { index: bigint; v: number } {
  let v: number;
  if (sL < 32768) {
    v = seq - sL > 32768 ? Math.max(0, roc - 1) : roc;
  } else if (sL - 32768 > seq) {
    v = roc + 1;
  } else {
    v = roc;
  }
  return { index: (BigInt(v) << 16n) | BigInt(seq & 0xffff), v };
}

/** RFC 3711 Section 3.3.2 sliding 64-packet replay window. */
export class ReplayWindow {
  #initialized = false;
  #highest = 0n;
  #bitmap = 0n;

  accepts(index: bigint): boolean {
    if (!this.#initialized) return true;
    if (index > this.#highest) return true;
    const diff = this.#highest - index;
    if (diff >= 64n) return false;
    return ((this.#bitmap >> diff) & 1n) === 0n;
  }

  record(index: bigint): void {
    if (!this.#initialized) {
      this.#initialized = true;
      this.#highest = index;
      this.#bitmap = 1n;
      return;
    }
    if (index > this.#highest) {
      const shift = index - this.#highest;
      this.#bitmap = shift >= 64n ? 1n : ((this.#bitmap << shift) | 1n) & ((1n << 64n) - 1n);
      this.#highest = index;
      return;
    }
    const diff = this.#highest - index;
    if (diff < 64n) {
      this.#bitmap |= 1n << diff;
    }
  }
}

function rtpHeaderLength(packet: Buffer): number {
  if (packet.length < MAX_RTP_HEADER_BYTES) return -1;
  const cc = packet[0]! & 0x0f;
  let offset = 12 + cc * 4;
  if (packet.length < offset) return -1;
  const hasExt = (packet[0]! & 0x10) !== 0;
  if (hasExt) {
    if (packet.length < offset + 4) return -1;
    const extWords = packet.readUInt16BE(offset + 2);
    offset += 4 + extWords * 4;
    if (packet.length < offset) return -1;
  }
  return offset;
}

function computeRtpTag(authKey: Buffer, authenticatedPart: Buffer, roc: number, tagBytes: number): Buffer {
  const rocBuf = Buffer.alloc(4);
  rocBuf.writeUInt32BE(roc >>> 0, 0);
  const full = createHmac('sha1', authKey).update(authenticatedPart).update(rocBuf).digest();
  return full.subarray(0, tagBytes);
}

function xorInPlace(target: Buffer, keystream: Buffer): void {
  for (let i = 0; i < target.length; i += 1) {
    target[i] = (target[i]! ^ keystream[i]!) & 0xff;
  }
}

export class SrtpSession {
  readonly #keys: SrtpContextKeys;
  #roc = 0;
  #sL = 0;
  #initialized = false;
  readonly #replay = new ReplayWindow();
  #srtcpIndex = 0;
  readonly #srtcpReplay = new ReplayWindow();

  constructor(masterKey: Buffer, masterSalt: Buffer, suite: CryptoSuite = 'AES_CM_128_HMAC_SHA1_80') {
    this.#keys = deriveSrtpKeys(masterKey, masterSalt, suite);
  }

  /** Encrypts and authenticates an RTP packet into an SRTP packet. */
  protectRtp(rtpPacket: Buffer): Buffer {
    const hdrLen = rtpHeaderLength(rtpPacket);
    if (hdrLen < 0) throw new SipMediaError('RTP packet header is truncated.');
    const seq = rtpPacket.readUInt16BE(2);
    const ssrc = rtpPacket.readUInt32BE(8);
    if (!this.#initialized) {
      this.#initialized = true;
      this.#sL = seq;
      this.#roc = 0;
    } else if (seq < this.#sL && this.#sL - seq > 32768) {
      this.#roc = (this.#roc + 1) >>> 0;
      this.#sL = seq;
    } else if (seq > this.#sL && seq - this.#sL <= 32768) {
      this.#sL = seq;
    }
    const index = (BigInt(this.#roc) << 16n) | BigInt(seq);
    const out = Buffer.allocUnsafe(rtpPacket.length + this.#keys.tagBytes);
    rtpPacket.copy(out, 0);
    const payload = out.subarray(hdrLen, rtpPacket.length);
    if (payload.length > 0) {
      const ks = computeAesCmKeystream(this.#keys.srtp.cipherKey, this.#keys.srtp.salt, ssrc, index, payload.length);
      xorInPlace(payload, ks);
    }
    const tag = computeRtpTag(this.#keys.srtp.authKey, out.subarray(0, rtpPacket.length), this.#roc, this.#keys.tagBytes);
    tag.copy(out, rtpPacket.length);
    return out;
  }

  /** Authenticates, replay-checks, and decrypts an SRTP packet. Returns null if rejected. */
  unprotectRtp(srtpPacket: Buffer): Buffer | null {
    const tagBytes = this.#keys.tagBytes;
    if (srtpPacket.length < MAX_RTP_HEADER_BYTES + tagBytes) return null;
    const authPart = srtpPacket.subarray(0, srtpPacket.length - tagBytes);
    const receivedTag = srtpPacket.subarray(srtpPacket.length - tagBytes);
    const hdrLen = rtpHeaderLength(authPart);
    if (hdrLen < 0) return null;

    const seq = authPart.readUInt16BE(2);
    const ssrc = authPart.readUInt32BE(8);
    const { index, v } = this.#initialized
      ? estimatePacketIndex(this.#roc, this.#sL, seq)
      : { index: BigInt(seq), v: 0 };
    if (!this.#replay.accepts(index)) return null;

    const expectedTag = computeRtpTag(this.#keys.srtp.authKey, authPart, v, tagBytes);
    if (!timingSafeEqual(expectedTag, receivedTag)) return null;

    this.#replay.record(index);
    if (!this.#initialized) {
      this.#initialized = true;
      this.#sL = seq;
      this.#roc = 0;
    } else if (v > this.#roc) {
      this.#roc = v;
      this.#sL = seq;
    } else if (v === this.#roc && seq > this.#sL) {
      this.#sL = seq;
    }

    const out = Buffer.from(authPart);
    const payload = out.subarray(hdrLen);
    if (payload.length > 0) {
      const ks = computeAesCmKeystream(this.#keys.srtp.cipherKey, this.#keys.srtp.salt, ssrc, index, payload.length);
      xorInPlace(payload, ks);
    }
    return out;
  }

  /** Encrypts and authenticates an RTCP packet into an SRTCP packet (E=1). */
  protectRtcp(rtcpPacket: Buffer): Buffer {
    if (rtcpPacket.length < 8) throw new SipMediaError('RTCP packet is truncated.');
    const ssrc = rtcpPacket.readUInt32BE(4);
    const idx = this.#srtcpIndex & 0x7fffffff;
    this.#srtcpIndex = (idx + 1) & 0x7fffffff;

    const out = Buffer.allocUnsafe(rtcpPacket.length + 4 + this.#keys.tagBytes);
    rtcpPacket.copy(out, 0);
    const payload = out.subarray(8, rtcpPacket.length);
    if (payload.length > 0) {
      const ks = computeAesCmKeystream(this.#keys.srtcp.cipherKey, this.#keys.srtcp.salt, ssrc, BigInt(idx), payload.length);
      xorInPlace(payload, ks);
    }
    out.writeUInt32BE((0x80000000 | idx) >>> 0, rtcpPacket.length);
    const authPart = out.subarray(0, rtcpPacket.length + 4);
    const tag = createHmac('sha1', this.#keys.srtcp.authKey).update(authPart).digest().subarray(0, this.#keys.tagBytes);
    tag.copy(out, rtcpPacket.length + 4);
    return out;
  }

  /** Authenticates, replay-checks, and decrypts an SRTCP packet. Returns null if rejected. */
  unprotectRtcp(srtcpPacket: Buffer): Buffer | null {
    const tagBytes = this.#keys.tagBytes;
    if (srtcpPacket.length < 8 + 4 + tagBytes) return null;
    const authPart = srtcpPacket.subarray(0, srtcpPacket.length - tagBytes);
    const receivedTag = srtcpPacket.subarray(srtcpPacket.length - tagBytes);
    const expectedTag = createHmac('sha1', this.#keys.srtcp.authKey).update(authPart).digest().subarray(0, tagBytes);
    if (!timingSafeEqual(expectedTag, receivedTag)) return null;

    const idxField = authPart.readUInt32BE(authPart.length - 4);
    const encrypted = (idxField & 0x80000000) !== 0;
    const idx = BigInt(idxField & 0x7fffffff);
    if (!this.#srtcpReplay.accepts(idx)) return null;
    this.#srtcpReplay.record(idx);

    const out = Buffer.from(authPart.subarray(0, authPart.length - 4));
    if (encrypted && out.length > 8) {
      const ssrc = out.readUInt32BE(4);
      const payload = out.subarray(8);
      const ks = computeAesCmKeystream(this.#keys.srtcp.cipherKey, this.#keys.srtcp.salt, ssrc, idx, payload.length);
      xorInPlace(payload, ks);
    }
    return out;
  }
}
