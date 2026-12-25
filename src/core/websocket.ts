// Minimal RFC 6455 WebSocket upgrade and framing support over node:crypto + node:stream.
// Used by the SIP SDES media bridge so no external runtime dependency is needed.
import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { isSameOriginRequest, type AccessController } from './access.ts';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const WS_OP_CONTINUATION = 0x0;
export const WS_OP_TEXT = 0x1;
export const WS_OP_BINARY = 0x2;
export const WS_OP_CLOSE = 0x8;
export const WS_OP_PING = 0x9;
export const WS_OP_PONG = 0xa;

export interface WsFrame {
  fin: boolean;
  opcode: number;
  payload: Buffer;
}

export interface WsUpgradeOptions {
  access: AccessController;
  publicUrl: string;
  maxPayloadBytes?: number;
  requireMask?: boolean;
  onMessage?: (frame: WsFrame) => void;
  onClose?: () => void;
}

export interface WsConnection {
  sendBinary(data: Buffer): void;
  sendText(text: string): void;
  close(code?: number, reason?: string): void;
  readonly closed: boolean;
}

export interface WsUpgradeHandler {
  match(pathname: string): boolean;
  handle(req: IncomingMessage, socket: Duplex, head: Buffer): void;
}

const DEFAULT_MAX_PAYLOAD = 64 * 1024;

export function computeAcceptKey(clientKey: string): string {
  return createHash('sha1').update(`${clientKey.trim()}${WS_MAGIC_GUID}`, 'utf8').digest('base64');
}

export function encodeWsFrame(opcode: number, payload: Buffer, masked = false): Buffer {
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len <= 0xffff) headerLen += 2;
  else if (len > 0xffff) headerLen += 8;
  if (masked) headerLen += 4;

  const out = Buffer.allocUnsafe(headerLen + len);
  out[0] = 0x80 | (opcode & 0x0f);
  const maskBit = masked ? 0x80 : 0;
  let offset = 2;
  if (len < 126) {
    out[1] = maskBit | len;
  } else if (len <= 0xffff) {
    out[1] = maskBit | 126;
    out.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    out[1] = maskBit | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
    offset = 10;
  }
  if (masked) {
    const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
    mask.copy(out, offset);
    offset += 4;
    for (let i = 0; i < len; i += 1) {
      out[offset + i] = payload[i]! ^ mask[i & 3]!;
    }
  } else {
    payload.copy(out, offset);
  }
  return out;
}

/** Incremental RFC 6455 frame decoder supporting split TCP chunks and strict size/mask checks. */
export class WsFrameDecoder {
  #buf: Buffer = Buffer.alloc(0);
  readonly #maxPayloadBytes: number;
  readonly #requireMask: boolean;
  #fragOpcode = -1;
  #fragChunks: Buffer[] = [];
  #fragSize = 0;

  constructor(maxPayloadBytes = DEFAULT_MAX_PAYLOAD, requireMask = true) {
    this.#maxPayloadBytes = maxPayloadBytes;
    this.#requireMask = requireMask;
  }

  push(chunk: Buffer): { frames: WsFrame[]; error?: { code: number; reason: string } } {
    this.#buf = this.#buf.length === 0 ? chunk : Buffer.concat([this.#buf, chunk]);
    const frames: WsFrame[] = [];

    while (this.#buf.length >= 2) {
      const b0 = this.#buf[0]!;
      const b1 = this.#buf[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;

      if (this.#requireMask && !masked) {
        return { frames, error: { code: 1002, reason: 'Client frames must be masked' } };
      }
      if (len === 126) {
        if (this.#buf.length < 4) break;
        len = this.#buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.#buf.length < 10) break;
        const bigLen = this.#buf.readBigUInt64BE(2);
        if (bigLen > BigInt(this.#maxPayloadBytes)) {
          return { frames, error: { code: 1009, reason: 'Frame exceeds maximum payload size' } };
        }
        len = Number(bigLen);
        offset = 10;
      }
      if (len > this.#maxPayloadBytes) {
        return { frames, error: { code: 1009, reason: 'Frame exceeds maximum payload size' } };
      }

      const maskLen = masked ? 4 : 0;
      if (this.#buf.length < offset + maskLen + len) break;

      let payload = Buffer.from(this.#buf.subarray(offset + maskLen, offset + maskLen + len));
      if (masked) {
        const mask = this.#buf.subarray(offset, offset + 4);
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] = payload[i]! ^ mask[i & 3]!;
        }
      }
      this.#buf = this.#buf.subarray(offset + maskLen + len);

      const isControl = (opcode & 0x08) !== 0;
      if (isControl) {
        frames.push({ fin, opcode, payload });
        continue;
      }
      if (opcode === WS_OP_CONTINUATION) {
        if (this.#fragOpcode < 0) {
          return { frames, error: { code: 1002, reason: 'Unexpected continuation frame' } };
        }
        this.#fragSize += payload.length;
        if (this.#fragSize > this.#maxPayloadBytes) {
          return { frames, error: { code: 1009, reason: 'Message exceeds maximum payload size' } };
        }
        this.#fragChunks.push(payload);
        if (fin) {
          frames.push({ fin: true, opcode: this.#fragOpcode, payload: Buffer.concat(this.#fragChunks) });
          this.#fragOpcode = -1;
          this.#fragChunks = [];
          this.#fragSize = 0;
        }
      } else if (fin) {
        frames.push({ fin: true, opcode, payload });
      } else {
        this.#fragOpcode = opcode;
        this.#fragChunks = [payload];
        this.#fragSize = payload.length;
      }
    }

    return { frames };
  }
}

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  const body = `${text}\r\n`;
  socket.write(
    `HTTP/1.1 ${status} ${text}\r\n` +
    `Content-Type: text/plain\r\n` +
    `Content-Length: ${Buffer.byteLength(body)}\r\n` +
    `Connection: close\r\n\r\n${body}`,
  );
  socket.destroy();
}

export function acceptWebSocketUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  opts: WsUpgradeOptions,
): WsConnection | null {
  const upgrade = String(req.headers.upgrade ?? '').toLowerCase();
  const key = typeof req.headers['sec-websocket-key'] === 'string' ? req.headers['sec-websocket-key'] : '';
  const version = String(req.headers['sec-websocket-version'] ?? '');
  if (upgrade !== 'websocket' || !key || version !== '13') {
    rejectUpgrade(socket, 400, 'Bad Request');
    return null;
  }
  const auth = opts.access.authenticate(req);
  if (!auth.authenticated) {
    rejectUpgrade(socket, 401, 'Unauthorized');
    return null;
  }
  if (!isSameOriginRequest(req, opts.publicUrl)) {
    rejectUpgrade(socket, 403, 'Forbidden');
    return null;
  }

  const accept = computeAcceptKey(key);
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );

  const decoder = new WsFrameDecoder(opts.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD, opts.requireMask ?? true);
  let closed = false;

  const finishClose = (): void => {
    if (closed) return;
    closed = true;
    opts.onClose?.();
  };

  const close = (code = 1000, reason = ''): void => {
    if (closed) return;
    const reasonBuf = Buffer.from(reason, 'utf8');
    const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    try { socket.write(encodeWsFrame(WS_OP_CLOSE, payload)); } catch { /* ignore */ }
    try { socket.end(); } catch { /* ignore */ }
    finishClose();
  };

  const onChunk = (chunk: Buffer): void => {
    if (closed) return;
    const result = decoder.push(chunk);
    if (result.error) {
      close(result.error.code, result.error.reason);
      return;
    }
    for (const frame of result.frames) {
      if (frame.opcode === WS_OP_PING) {
        if (!closed) {
          try { socket.write(encodeWsFrame(WS_OP_PONG, frame.payload)); } catch { /* ignore */ }
        }
      } else if (frame.opcode === WS_OP_CLOSE) {
        close(1000, '');
        return;
      } else {
        opts.onMessage?.(frame);
      }
    }
  };

  socket.on('data', onChunk);
  socket.on('close', finishClose);
  socket.on('error', finishClose);
  if (head.length > 0) onChunk(head);

  return {
    get closed() { return closed; },
    sendBinary(data: Buffer): void {
      if (!closed) socket.write(encodeWsFrame(WS_OP_BINARY, data));
    },
    sendText(text: string): void {
      if (!closed) socket.write(encodeWsFrame(WS_OP_TEXT, Buffer.from(text, 'utf8')));
    },
    close,
  };
}

export function attachUpgradeHandlers(
  server: { on(event: 'upgrade', listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void): unknown },
  handlers: readonly WsUpgradeHandler[],
): void {
  server.on('upgrade', (req, socket, head) => {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }
    const handler = handlers.find((h) => h.match(pathname));
    if (!handler) {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }
    handler.handle(req, socket, head);
  });
}
