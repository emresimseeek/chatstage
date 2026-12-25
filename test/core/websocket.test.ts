import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { Duplex } from 'node:stream';
import { describe, it } from 'node:test';
import {
  acceptWebSocketUpgrade,
  attachUpgradeHandlers,
  computeAcceptKey,
  encodeWsFrame,
  WS_OP_BINARY,
  WsFrameDecoder,
} from '../../src/core/websocket.ts';
import type { AccessController } from '../../src/core/access.ts';
import { SipMediaWsBridge } from '../../src/modules/calling/sip/media/ws-bridge.ts';

class MemorySocket extends Duplex {
  readonly written: Buffer[] = [];
  destroyedFlag = false;

  override _read(): void {}
  override _write(chunk: Buffer, _enc: BufferEncoding, cb: () => void): void {
    this.written.push(Buffer.from(chunk));
    cb();
  }
  override destroy(error?: Error): this {
    this.destroyedFlag = true;
    return super.destroy(error);
  }
  outputText(): string {
    return Buffer.concat(this.written).toString('utf8');
  }
}

function fakeReq(headers: Record<string, string>): IncomingMessage {
  return {
    headers,
    url: '/_sim/calling/sip/media/test-call',
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as IncomingMessage;
}

function fakeAccess(authenticated: boolean): AccessController {
  return {
    authenticate: () => ({ authenticated, authType: authenticated ? 'session' : 'none' }),
  } as unknown as AccessController;
}

describe('RFC 6455 WebSocket helper', () => {
  it('decodes masked and split frames accurately', () => {
    const decoder = new WsFrameDecoder(1024, true);
    const payload = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
    const frame = encodeWsFrame(WS_OP_BINARY, payload, true);

    const part1 = decoder.push(frame.subarray(0, 3));
    assert.equal(part1.frames.length, 0);
    assert.equal(part1.error, undefined);

    const part2 = decoder.push(frame.subarray(3));
    assert.equal(part2.error, undefined);
    assert.equal(part2.frames.length, 1);
    assert.equal(part2.frames[0]?.opcode, WS_OP_BINARY);
    assert.deepEqual(part2.frames[0]?.payload, payload);
  });

  it('rejects unmasked client frames and oversized payloads', () => {
    const decoder = new WsFrameDecoder(8, true);
    const unmasked = encodeWsFrame(WS_OP_BINARY, Buffer.from([1, 2, 3]), false);
    const resUnmasked = decoder.push(unmasked);
    assert.equal(resUnmasked.error?.code, 1002);

    const decSize = new WsFrameDecoder(8, true);
    const big = encodeWsFrame(WS_OP_BINARY, Buffer.alloc(16, 0xaa), true);
    const resBig = decSize.push(big);
    assert.equal(resBig.error?.code, 1009);

    // Fragmented control frame (FIN=0, PING=0x9) must be rejected per RFC 6455 §5.5.
    const decFragCtrl = new WsFrameDecoder(1024, true);
    const fragPing = Buffer.from([0x09, 0x80, 0x01, 0x02, 0x03, 0x04]);
    assert.equal(decFragCtrl.push(fragPing).error?.code, 1002);

    // Control frame > 125 bytes must be rejected per RFC 6455 §5.5.
    const decBigCtrl = new WsFrameDecoder(1024, true);
    const bigPing = Buffer.from([0x89, 0xfe, 0x00, 0x7e, 0x01, 0x02, 0x03, 0x04]);
    assert.equal(decBigCtrl.push(bigPing).error?.code, 1002);
  });

  it('rejects unauthenticated and foreign-origin upgrades', () => {
    const key = randomBytes(16).toString('base64');
    const baseHeaders = {
      upgrade: 'websocket',
      'sec-websocket-key': key,
      'sec-websocket-version': '13',
      host: '127.0.0.1:4700',
    };

    const s401 = new MemorySocket();
    const c401 = acceptWebSocketUpgrade(fakeReq({ ...baseHeaders, origin: 'http://127.0.0.1:4700' }), s401, Buffer.alloc(0), {
      access: fakeAccess(false),
      publicUrl: 'http://127.0.0.1:4700',
    });
    assert.equal(c401, null);
    assert.match(s401.outputText(), /^HTTP\/1\.1 401 Unauthorized/);

    const s403 = new MemorySocket();
    const c403 = acceptWebSocketUpgrade(fakeReq({ ...baseHeaders, origin: 'https://evil.example' }), s403, Buffer.alloc(0), {
      access: fakeAccess(true),
      publicUrl: 'http://127.0.0.1:4700',
    });
    assert.equal(c403, null);
    assert.match(s403.outputText(), /^HTTP\/1\.1 403 Forbidden/);

    const s101 = new MemorySocket();
    const c101 = acceptWebSocketUpgrade(fakeReq({ ...baseHeaders, origin: 'http://127.0.0.1:4700' }), s101, Buffer.alloc(0), {
      access: fakeAccess(true),
      publicUrl: 'http://127.0.0.1:4700',
    });
    assert.ok(c101);
    assert.match(s101.outputText(), /^HTTP\/1\.1 101 Switching Protocols/);
    assert.ok(s101.outputText().includes(`Sec-WebSocket-Accept: ${computeAcceptKey(key)}`));
    c101.close();
  });

  it('rejects malformed URLs and invalid percent-encoding with 400 instead of throwing', () => {
    let listener: ((req: IncomingMessage, socket: Duplex, head: Buffer) => void) | undefined;
    attachUpgradeHandlers(
      { on: (_ev, fn) => { listener = fn; } },
      [],
    );
    const sBadUrl = new MemorySocket();
    listener!({ headers: {}, url: 'http://[invalid' } as IncomingMessage, sBadUrl, Buffer.alloc(0));
    assert.match(sBadUrl.outputText(), /^HTTP\/1\.1 400 Bad Request/);

    const bridge = new SipMediaWsBridge({ access: fakeAccess(true), publicUrl: 'http://127.0.0.1:4700' });
    const sBadPct = new MemorySocket();
    bridge.handle(
      { headers: {}, url: '/_sim/calling/sip/media/%E0%A4%A' } as IncomingMessage,
      sBadPct,
      Buffer.alloc(0),
    );
    assert.match(sBadPct.outputText(), /^HTTP\/1\.1 400 Bad Request/);
  });
});
