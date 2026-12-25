import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { describe, it } from 'node:test';
import { parseDtmfPayload, parseRtpPacket } from '../../src/modules/calling/sip/media/rtp.ts';
import { parseSdesSdp } from '../../src/modules/calling/sip/media/sdp.ts';
import { SdesMediaSession } from '../../src/modules/calling/sip/media/session.ts';
import { SrtpSession } from '../../src/modules/calling/sip/media/srtp.ts';

describe('SIP SDES UDP loopback session', () => {
  it('exchanges exact Opus frames and DTMF digits over UDP on 127.0.0.1', async () => {
    const caller = new SdesMediaSession({
      callId: 'loop-1',
      role: 'caller',
      address: '127.0.0.1',
      port: 0,
    });
    const callee = new SdesMediaSession({
      callId: 'loop-1',
      role: 'callee',
      address: '127.0.0.1',
      port: 0,
    });

    await Promise.all([caller.bind(), callee.bind()]);
    try {
      const offer = caller.localSdp('offer');
      callee.acceptRemote(offer);
      const answer = callee.localSdp('answer');
      caller.acceptRemote(answer);

      const receivedByCallee: Buffer[] = [];
      const receivedByCaller: Buffer[] = [];
      const dtmfByCallee: string[] = [];

      const calleeGotAll = new Promise<void>((resolve) => {
        const checkDone = (): void => {
          if (receivedByCallee.length === 2 && dtmfByCallee.length === 1) resolve();
        };
        callee.setHandlers({
          onOpus: (frame) => {
            receivedByCallee.push(Buffer.from(frame));
            checkDone();
          },
          onDtmf: (digit) => {
            dtmfByCallee.push(digit);
            checkDone();
          },
        });
      });

      const callerGotReply = new Promise<void>((resolve) => {
        caller.setHandlers({
          onOpus: (frame) => {
            receivedByCaller.push(Buffer.from(frame));
            if (receivedByCaller.length === 1) resolve();
          },
        });
      });

      caller.start();
      callee.start();

      const frameA = Buffer.from([0x78, 0x01, 0x02, 0x03, 0x04]);
      const frameB = Buffer.from([0x78, 0x05, 0x06, 0x07, 0x08]);
      const reply = Buffer.from([0x78, 0xaa, 0xbb, 0xcc]);

      caller.sendOpusFrame(frameA);
      caller.sendOpusFrame(frameB);
      caller.sendDtmf('7');
      callee.sendOpusFrame(reply);

      await Promise.all([calleeGotAll, callerGotReply]);

      assert.deepEqual(receivedByCallee, [frameA, frameB]);
      assert.deepEqual(receivedByCaller, [reply]);
      assert.equal(caller.latched, true);
      assert.equal(callee.latched, true);
      assert.ok(caller.stats().packetsOut >= 5);
      assert.equal(callee.stats().dtmf, '7');
    } finally {
      caller.stop();
      callee.stop();
    }
  });

  it('sends RFC 4733 DTMF digits for 100 ms with rising durations and three end packets', async () => {
    const caller = new SdesMediaSession({
      callId: 'loop-dtmf-duration',
      role: 'caller',
      address: '127.0.0.1',
      port: 0,
    });
    const probe = createSocket('udp4');
    await Promise.all([
      caller.bind(),
      new Promise<void>((resolve) => probe.bind(0, '127.0.0.1', resolve)),
    ]);
    try {
      const offer = caller.localSdp('offer');
      const parsedOffer = parseSdesSdp(offer);
      const recvSrtp = new SrtpSession(
        parsedOffer.crypto[0]!.masterKey,
        parsedOffer.crypto[0]!.masterSalt,
        parsedOffer.crypto[0]!.suite,
      );
      const probeAddr = probe.address();
      const probePort = typeof probeAddr === 'object' ? probeAddr.port : 0;
      const answer = offer
        .replace(`m=audio ${parsedOffer.port} `, `m=audio ${probePort} `)
        .replace(`a=ssrc:${parsedOffer.ssrc} `, 'a=ssrc:42 ');
      caller.acceptRemote(answer);

      const events: Array<{ digit: string; end: boolean; duration: number; marker: boolean }> = [];
      const gotAll = new Promise<void>((resolve) => {
        probe.on('message', (msg) => {
          const plain = recvSrtp.unprotectRtp(msg);
          if (!plain) return;
          const rtp = parseRtpPacket(plain);
          if (!rtp || rtp.payloadType !== parsedOffer.dtmfPt) return;
          const ev = parseDtmfPayload(rtp.payload);
          if (!ev) return;
          events.push({ digit: ev.digit, end: ev.end, duration: ev.duration, marker: rtp.marker });
          if (events.length === 7) resolve();
        });
      });

      caller.start();
      caller.sendDtmf('5');
      await gotAll;

      assert.deepEqual(events, [
        { digit: '5', end: false, duration: 160, marker: true },
        { digit: '5', end: false, duration: 320, marker: false },
        { digit: '5', end: false, duration: 480, marker: false },
        { digit: '5', end: false, duration: 640, marker: false },
        { digit: '5', end: true, duration: 800, marker: false },
        { digit: '5', end: true, duration: 800, marker: false },
        { digit: '5', end: true, duration: 800, marker: false },
      ]);
    } finally {
      caller.stop();
      probe.close();
    }
  });
});
