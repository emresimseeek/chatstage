import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SdesMediaSession } from '../../src/modules/calling/sip/media/session.ts';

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
});
