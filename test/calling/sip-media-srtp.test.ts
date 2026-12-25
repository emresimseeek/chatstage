import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeAesCmKeystream,
  deriveSrtpKeys,
  estimatePacketIndex,
  SrtpSession,
} from '../../src/modules/calling/sip/media/srtp.ts';
import { buildRtpPacket, parseRtpPacket } from '../../src/modules/calling/sip/media/rtp.ts';

const RFC_MASTER_KEY = Buffer.from('E1F97A0D3E018BE0D64FA32C06DE4139', 'hex');
const RFC_MASTER_SALT = Buffer.from('0EC675AD498AFEEBB6960B3AABE6', 'hex');

describe('SRTP/SRTCP RFC 3711', () => {
  it('matches RFC 3711 Appendix B.2 AES-CM keystream first block', () => {
    const key = Buffer.from('2B7E151628AED2A6ABF7158809CF4F3C', 'hex');
    const salt = Buffer.from('F0F1F2F3F4F5F6F7F8F9FAFBFCFD', 'hex');
    const ks = computeAesCmKeystream(key, salt, 0, 0n, 16);
    assert.equal(ks.toString('hex').toUpperCase(), 'E03EAD0935C95E80E166B16DD92B4EB4');
  });

  it('matches RFC 3711 Appendix B.3 key derivation vectors', () => {
    const keys = deriveSrtpKeys(RFC_MASTER_KEY, RFC_MASTER_SALT, 'AES_CM_128_HMAC_SHA1_80');
    assert.equal(keys.srtp.cipherKey.toString('hex').toUpperCase(), 'C61E7A93744F39EE10734AFE3FF7A087');
    assert.equal(keys.srtp.salt.toString('hex').toUpperCase(), '30CBBC08863D8C85D49DB34A9AE1');
    assert.equal(keys.srtp.authKey.toString('hex').toUpperCase(), 'CEBE321F6FF7716B6FD4AB49AF256A156D38BAA4');
  });

  it('protects and unprotects SRTP packets and rejects replay and wrong tag', () => {
    const tx = new SrtpSession(RFC_MASTER_KEY, RFC_MASTER_SALT, 'AES_CM_128_HMAC_SHA1_80');
    const rx = new SrtpSession(RFC_MASTER_KEY, RFC_MASTER_SALT, 'AES_CM_128_HMAC_SHA1_80');

    const payload = Buffer.from('opus-test-frame-20ms');
    const rtp = buildRtpPacket({
      payloadType: 111,
      marker: true,
      sequenceNumber: 100,
      timestamp: 48000,
      ssrc: 0x12345678,
      payload,
    });
    const srtp = tx.protectRtp(rtp);
    assert.equal(srtp.length, rtp.length + 10);

    // Tampered tag must be rejected.
    const badTag = Buffer.from(srtp);
    badTag[badTag.length - 1] = badTag[badTag.length - 1]! ^ 0xff;
    assert.equal(rx.unprotectRtp(badTag), null);

    // Valid packet decrypts cleanly.
    const plain = rx.unprotectRtp(srtp);
    assert.ok(plain);
    const parsed = parseRtpPacket(plain);
    assert.ok(parsed);
    assert.deepEqual(parsed.payload, payload);

    // Replayed packet must be rejected.
    assert.equal(rx.unprotectRtp(srtp), null);
  });

  it('handles 16-bit sequence number wrap across ROC boundary', () => {
    const tx = new SrtpSession(RFC_MASTER_KEY, RFC_MASTER_SALT, 'AES_CM_128_HMAC_SHA1_80');
    const rx = new SrtpSession(RFC_MASTER_KEY, RFC_MASTER_SALT, 'AES_CM_128_HMAC_SHA1_80');

    assert.equal(estimatePacketIndex(0, 65535, 0).v, 1);
    assert.equal(estimatePacketIndex(1, 0, 65535).v, 0);

    const seqs = [65534, 65535, 0, 1, 2];
    for (const seq of seqs) {
      const payload = Buffer.from(`frame-${seq}`);
      const rtp = buildRtpPacket({
        payloadType: 111,
        marker: false,
        sequenceNumber: seq,
        timestamp: seq * 960,
        ssrc: 0xabcdef01,
        payload,
      });
      const srtp = tx.protectRtp(rtp);
      const plain = rx.unprotectRtp(srtp);
      assert.ok(plain, `expected packet seq=${seq} to decrypt across wrap`);
      const parsed = parseRtpPacket(plain);
      assert.ok(parsed);
      assert.equal(parsed.sequenceNumber, seq);
      assert.deepEqual(parsed.payload, payload);
    }
  });

  it('protects and unprotects SRTCP packets and rejects replay and wrong tag', () => {
    const tx = new SrtpSession(RFC_MASTER_KEY, RFC_MASTER_SALT, 'AES_CM_128_HMAC_SHA1_80');
    const rx = new SrtpSession(RFC_MASTER_KEY, RFC_MASTER_SALT, 'AES_CM_128_HMAC_SHA1_80');

    const rtcp = Buffer.alloc(28, 0);
    rtcp[0] = 0x80;
    rtcp[1] = 200; // SR
    rtcp.writeUInt16BE(6, 2);
    rtcp.writeUInt32BE(0x11223344, 4);
    Buffer.from('sender-report-data!').copy(rtcp, 8);

    const srtcp = tx.protectRtcp(rtcp);
    assert.equal(srtcp.length, rtcp.length + 4 + 10);

    const bad = Buffer.from(srtcp);
    bad[bad.length - 2] = bad[bad.length - 2]! ^ 0xaa;
    assert.equal(rx.unprotectRtcp(bad), null);

    const plain = rx.unprotectRtcp(srtcp);
    assert.ok(plain);
    assert.deepEqual(plain, rtcp);

    assert.equal(rx.unprotectRtcp(srtcp), null);
  });
});
