// WebSocket bridge for SDES SIP calls: carries Opus binary frames and DTMF control messages
// between the browser and an active SdesMediaSession over /_sim/calling/sip/media/:callId.
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { AccessController } from '../../../../core/access.ts';
import {
  acceptWebSocketUpgrade,
  WS_OP_BINARY,
  WS_OP_TEXT,
  type WsConnection,
  type WsUpgradeHandler,
} from '../../../../core/websocket.ts';
import type { SdesMediaSession } from './session.ts';

const ROUTE_RE = /^\/_sim\/calling\/sip\/media\/([^/]+)$/;
const MAX_MEDIA_WS_CONNECTIONS = 64;
const MAX_OPUS_WS_FRAME_BYTES = 4096;

export class SipMediaWsBridge implements WsUpgradeHandler {
  readonly #access: AccessController;
  readonly #publicUrl: string;
  readonly #sessions = new Map<string, SdesMediaSession>();
  readonly #connections = new Map<string, WsConnection>();

  constructor(opts: { access: AccessController; publicUrl: string }) {
    this.#access = opts.access;
    this.#publicUrl = opts.publicUrl;
  }

  registerSession(callId: string, session: SdesMediaSession): void {
    this.#sessions.set(callId, session);
  }

  removeSession(callId: string): void {
    this.#sessions.delete(callId);
    const conn = this.#connections.get(callId);
    if (conn) {
      this.#connections.delete(callId);
      conn.close(1000, 'call ended');
    }
  }

  match(pathname: string): boolean {
    return ROUTE_RE.test(pathname);
  }

  handle(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const m = ROUTE_RE.exec(pathname);
    if (!m?.[1]) {
      socket.destroy();
      return;
    }
    if (this.#connections.size >= MAX_MEDIA_WS_CONNECTIONS) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    let callId: string;
    try {
      callId = decodeURIComponent(m[1]);
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const session = this.#sessions.get(callId);

    const conn = acceptWebSocketUpgrade(req, socket, head, {
      access: this.#access,
      publicUrl: this.#publicUrl,
      maxPayloadBytes: MAX_OPUS_WS_FRAME_BYTES,
      requireMask: true,
      onMessage: (frame) => {
        if (!session) return;
        if (frame.opcode === WS_OP_BINARY) {
          session.sendOpusFrame(frame.payload);
        } else if (frame.opcode === WS_OP_TEXT) {
          this.#handleControlText(session, frame.payload.toString('utf8'));
        }
      },
      onClose: () => {
        if (this.#connections.get(callId) === conn) {
          this.#connections.delete(callId);
        }
        session?.setHandlers({});
      },
    });

    if (!conn) return;
    if (!session) {
      conn.sendText(JSON.stringify({ type: 'error', reason: 'Call media session not found' }));
      conn.close(1008, 'session not found');
      return;
    }
    const prev = this.#connections.get(callId);
    if (prev) prev.close(1000, 'replaced');
    this.#connections.set(callId, conn);

    session.setHandlers({
      onOpus: (frame) => conn.sendBinary(frame),
      onDtmf: (digit) => conn.sendText(JSON.stringify({ type: 'dtmf', digit })),
    });
  }

  #handleControlText(session: SdesMediaSession, text: string): void {
    try {
      const msg = JSON.parse(text) as { type?: unknown; digit?: unknown };
      if (msg.type === 'dtmf' && typeof msg.digit === 'string' && msg.digit.length === 1) {
        session.sendDtmf(msg.digit);
      }
    } catch {
      // Ignore malformed control messages.
    }
  }
}
