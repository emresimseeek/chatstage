import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildSdesSdp,
  formatCryptoLine,
  generateCryptoMaterial,
  parseCryptoLine,
  parseSdesSdp,
} from '../../src/modules/calling/sip/media/sdp.ts';
import { buildDtmfPayload, DtmfDecoder, parseDtmfPayload } from '../../src/modules/calling/sip/media/rtp.ts';
import { SipMediaError } from '../../src/modules/calling/sip/media/types.ts';

describe('SDES SDP and DTMF', () => {
  it('round-trips SDES SDP matching Meta documentation samples (PT 107/101 and 111/126)', () => {
    const material = generateCryptoMaterial();
    const cryptoLine = formatCryptoLine({
      tag: 1,
      suite: 'AES_CM_128_HMAC_SHA1_80',
      masterKey: material.masterKey,
      masterSalt: material.masterSalt,
    });

    // Business-initiated SDES INVITE sample shape (PT 107, 101).
    const sample107 = [
      'v=0',
      'o=root 1185414872 1185414872 IN IP4 172.18.155.180',
      's=Twilio Media Gateway',
      'c=IN IP4 168.86.138.232',
      't=0 0',
      'm=audio 19534 RTP/SAVP 107 0 8 101',
      cryptoLine,
      'a=rtpmap:0 PCMU/8000',
      'a=rtpmap:107 opus/48000/2',
      'a=fmtp:107 useinbandfec=1',
      'a=rtpmap:8 PCMA/8000',
      'a=rtpmap:101 telephone-event/8000',
      'a=fmtp:101 0-16',
      'a=ptime:20',
      'a=maxptime:20',
      'a=sendrecv',
      '',
    ].join('\r\n');

    const p107 = parseSdesSdp(sample107);
    assert.equal(p107.address, '168.86.138.232');
    assert.equal(p107.port, 19534);
    assert.equal(p107.opusPt, 107);
    assert.equal(p107.dtmfPt, 101);
    assert.equal(p107.opusFmtp, 'useinbandfec=1');

    // User-initiated SDES INVITE sample shape (PT 111, 126).
    const built = buildSdesSdp({
      address: '127.0.0.1',
      port: 3480,
      masterKey: material.masterKey,
      masterSalt: material.masterSalt,
      opusPt: 111,
      dtmfPt: 126,
      ssrc: 1615009994,
      sessionId: '1746659966980',
    });
    const p111 = parseSdesSdp(built);
    assert.equal(p111.address, '127.0.0.1');
    assert.equal(p111.port, 3480);
    assert.equal(p111.opusPt, 111);
    assert.equal(p111.dtmfPt, 126);
    assert.equal(p111.ssrc, 1615009994);
    assert.equal(p111.crypto[0]?.suite, 'AES_CM_128_HMAC_SHA1_80');
    assert.deepEqual(p111.crypto[0]?.masterKey, material.masterKey);
    assert.deepEqual(p111.crypto[0]?.masterSalt, material.masterSalt);
    assert.match(built, /a=fmtp:111 maxaveragebitrate=20000;maxplaybackrate=16000;minptime=20;sprop-maxcapturerate=16000;useinbandfec=1/);
  });

  it('rejects invalid SDES crypto lines and missing fields with SipMediaError', () => {
    assert.throws(() => parseCryptoLine('a=crypto:1 AES_256_CM_HMAC_SHA1_80 inline:AAAA'), SipMediaError);
    assert.throws(() => parseCryptoLine('a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:AAAA'), SipMediaError);
    assert.throws(() => parseSdesSdp('v=0\r\ns=-\r\nt=0 0\r\nm=audio 3480 RTP/SAVP 111\r\nc=IN IP4 127.0.0.1\r\na=rtpmap:111 opus/48000/2\r\n'), SipMediaError);
  });

  it('skips unsupported fallback a=crypto suites when a supported suite is offered', () => {
    const sdp = [
      'v=0',
      'o=- 1 1 IN IP4 127.0.0.1',
      's=-',
      'c=IN IP4 127.0.0.1',
      't=0 0',
      'm=audio 16012 RTP/SAVP 107 102',
      'a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:uHm2BY8be9a/zwqomE4D3H0F8VWUg19UMdvwZaiY',
      'a=crypto:2 AES_256_CM_HMAC_SHA1_80 inline:QLV3ZY9txRyCXoxXzUE0cgydPa9kgKJ5n9aLcOVthyGjfrP+DVabks2hxWSxXQ==',
      'a=rtpmap:107 opus/48000/2',
      'a=rtpmap:102 telephone-event/8000',
      'a=sendrecv',
    ].join('\r\n') + '\r\n';
    const parsed = parseSdesSdp(sdp);
    assert.equal(parsed.crypto.length, 1);
    assert.equal(parsed.crypto[0]?.suite, 'AES_CM_128_HMAC_SHA1_80');
  });

  it('encodes, decodes, and deduplicates RFC 4733 DTMF digits', () => {
    const decoder = new DtmfDecoder();
    for (const digit of ['5', '*', '#', 'A']) {
      const p1 = buildDtmfPayload(digit, false, 160);
      const p2 = buildDtmfPayload(digit, true, 480);
      const ev = parseDtmfPayload(p2);
      assert.ok(ev);
      assert.equal(ev.digit, digit);
      assert.equal(ev.end, true);
      const ts = digit.charCodeAt(0) * 1000;
      assert.equal(decoder.push(ts, p1), digit);
      assert.equal(decoder.push(ts, p2), null);
    }
    assert.equal(decoder.digits, '5*#A');
  });
});
