// SIP-over-TLS service: server listener, call lifecycle actions, and dialog cleanup.
// docs: business-messaging/whatsapp/calling/sip.md
import { createServer as createTlsServer, type Server as TlsServer, type TLSSocket } from 'node:tls';
import type { GraphObject, SimContext } from '../../../core/types.ts';
import { recordUnansweredBusinessCall } from '../permissions.ts';
import { getCall, getPhoneObject } from '../store.ts';
import type { StoredCall } from '../types.ts';
import { DigestNonceStore } from './digest.ts';
import {
  SipDialogStore,
  buildMidDialogRequest,
  buildPendingInviteResponse,
  type SipDialog,
} from './dialogs.ts';
import { SIP_DOMAIN, buildUserMetaHeaders } from './headers.ts';
import { handleInboundSipRequest } from './inbound.ts';
import type { SipMediaFactory } from './media/types.ts';
import { SdesMediaSession, type MediaAudioSource } from './media/session.ts';
import { createSipStreamParser, serializeSipMessage, type SipHeader, type SipMessage } from './message.ts';
import { endSipCall, runInitiateUserCall } from './outbound.ts';

export interface SipServiceOptions {
  tls?: { certPem: string; keyPem: string };
  mediaFactory?: SipMediaFactory;
  extraCaPem?: string[];
}

export interface SipService {
  readonly port: number;
  start(): Promise<number>;
  close(): Promise<void>;
  initiateUserCall(input: {
    phone: GraphObject;
    contactKey: string;
    browserSdp?: string;
    deeplinkPayload?: string;
    ctaPayload?: string;
  }): Promise<StoredCall>;
  answerCall(call: StoredCall, browserSdp?: string, source?: MediaAudioSource): Promise<void>;
  declineCall(call: StoredCall): Promise<void>;
  hangupCall(call: StoredCall): Promise<void>;
  handleTimeout(call: StoredCall): Promise<void>;
  tickAckTimeouts(): Promise<void>;
  hasDialog(wacid: string): boolean;
}

const SIP_ACK_TIMEOUT_MS = 32_000; // RFC 3261: 64 * T1
const DEFAULT_MAX_CONNECTIONS_PER_IP = 32;
const DEFAULT_TLS_IDLE_TIMEOUT_MS = 120_000;
const DEFAULT_TLS_HANDSHAKE_TIMEOUT_MS = 10_000;

function teardownDialog(dialogs: SipDialogStore, dialog: SipDialog): void {
  dialog.state = 'terminated';
  dialog.media?.stop();
  dialog.clientConn?.close();
  dialogs.delete(dialog.callId);
}

async function runAnswerCall(
  ctx: SimContext,
  dialogs: SipDialogStore,
  call: StoredCall,
  browserSdp?: string,
  source?: MediaAudioSource,
): Promise<void> {
  const dialog = dialogs.getByWacid(call.id);
  if (!dialog?.pendingInvite || !dialog.serverSend || dialog.state !== 'ringing') return;
  const isSdes = dialog.media instanceof SdesMediaSession;
  if (isSdes) await (dialog.media as SdesMediaSession).bind();
  const answerSdp = isSdes
    ? dialog.media!.localSdp('answer')
    : (browserSdp || call.sdp_answer || (dialog.media ? dialog.media.localSdp('answer') : ''));
  const extra: SipHeader[] = [
    { name: 'Contact', value: `<sip:+${dialog.contactKey}@${SIP_DOMAIN};transport=tls;ob>;isfocus` },
    { name: 'x-wa-meta-wacid', value: dialog.wacid },
    ...buildUserMetaHeaders(ctx, dialog.phoneId, dialog.contactKey),
  ];
  dialog.state = 'confirmed';
  dialog.answeredAt = call.answered_at ?? ctx.clock.nowMs();
  dialog.ackDeadlineAt = ctx.clock.nowMs() + SIP_ACK_TIMEOUT_MS;
  dialog.serverSend(buildPendingInviteResponse(dialog, 200, 'OK', extra, 'application/sdp', answerSdp));
  dialog.media?.start();
  if (isSdes && source) {
    (dialog.media as SdesMediaSession).startSource(source);
  }
}

async function runDeclineCall(dialogs: SipDialogStore, call: StoredCall): Promise<void> {
  const dialog = dialogs.getByWacid(call.id);
  if (!dialog) return;
  if (dialog.direction === 'out' && dialog.pendingInvite && dialog.serverSend) {
    dialog.serverSend(buildPendingInviteResponse(dialog, 486, 'User declined the call'));
  } else if (dialog.direction === 'in' && dialog.clientConn?.isOpen()) {
    dialog.clientConn.send(buildMidDialogRequest(dialog, 'CANCEL'));
  }
  teardownDialog(dialogs, dialog);
}

async function runHangupCall(ctx: SimContext, dialogs: SipDialogStore, call: StoredCall): Promise<void> {
  const dialog = dialogs.getByWacid(call.id);
  if (!dialog) return;
  if (dialog.state === 'confirmed') {
    const durSec = call.answered_at !== null
      ? Math.max(0, Math.floor((call.ended_at ?? ctx.clock.nowMs()) / 1000) - Math.floor(call.answered_at / 1000))
      : 0;
    const byeHeaders: SipHeader[] = [
      { name: 'x-wa-meta-call-duration', value: String(durSec) },
      { name: 'x-wa-meta-wacid', value: dialog.wacid },
      ...buildUserMetaHeaders(ctx, dialog.phoneId, dialog.contactKey),
    ];
    if (dialog.clientConn?.isOpen()) dialog.clientConn.send(buildMidDialogRequest(dialog, 'BYE', byeHeaders));
    else if (dialog.serverSend) dialog.serverSend(buildMidDialogRequest(dialog, 'BYE', byeHeaders));
  } else if (dialog.direction === 'in' && dialog.clientConn?.isOpen()) {
    dialog.clientConn.send(buildMidDialogRequest(dialog, 'CANCEL'));
  } else if (dialog.direction === 'out' && dialog.pendingInvite && dialog.serverSend) {
    dialog.serverSend(buildPendingInviteResponse(dialog, 480, 'Temporarily Unavailable'));
  }
  teardownDialog(dialogs, dialog);
}

async function runTimeoutCall(ctx: SimContext, dialogs: SipDialogStore, call: StoredCall): Promise<void> {
  const dialog = dialogs.getByWacid(call.id);
  if (!dialog) return;
  if (dialog.direction === 'out' && dialog.pendingInvite && dialog.serverSend) {
    dialog.serverSend(buildPendingInviteResponse(dialog, 480, 'Temporarily Unavailable'));
    const phone = getPhoneObject(ctx, call.business);
    if (phone) await recordUnansweredBusinessCall(ctx, phone, call.contact);
  } else if (dialog.direction === 'in' && dialog.clientConn?.isOpen()) {
    dialog.clientConn.send(buildMidDialogRequest(dialog, 'CANCEL'));
  }
  teardownDialog(dialogs, dialog);
}

async function runTickAckTimeouts(ctx: SimContext, dialogs: SipDialogStore): Promise<void> {
  const now = ctx.clock.nowMs();
  for (const dialog of dialogs.list()) {
    if (dialog.state !== 'confirmed' || !dialog.ackDeadlineAt || now < dialog.ackDeadlineAt) continue;
    dialog.state = 'terminating';
    dialog.ackDeadlineAt = null;
    const byeHeaders: SipHeader[] = [
      { name: 'x-wa-meta-call-duration', value: '0' },
      { name: 'x-wa-meta-wacid', value: dialog.wacid },
      ...buildUserMetaHeaders(ctx, dialog.phoneId, dialog.contactKey),
    ];
    if (dialog.serverSend) dialog.serverSend(buildMidDialogRequest(dialog, 'BYE', byeHeaders));
    teardownDialog(dialogs, dialog);
    const call = getCall(ctx, dialog.wacid);
    if (call && call.state !== 'ended') await endSipCall(ctx, call, 'ack_timeout');
  }
}

export function createSipService(ctx: SimContext, opts: SipServiceOptions = {}): SipService {
  const dialogs = new SipDialogStore(ctx.config.sipMaxDialogs ?? 256);
  const nonces = new DigestNonceStore();
  const maxMessageBytes = ctx.config.sipMaxMessageBytes ?? 64 * 1024;
  const maxConnections = ctx.config.sipMaxConnections ?? 128;
  const maxConnsPerIp = DEFAULT_MAX_CONNECTIONS_PER_IP;
  const connsByIp = new Map<string, number>();
  const sockets = new Set<TLSSocket>();
  let server: TlsServer | null = null;
  let listeningPort = 0;
  let closed = false;
  const isClosed = (): boolean => closed;

  function handleServerSocket(socket: TLSSocket): void {
    const ip = socket.remoteAddress ?? 'unknown';
    const ipCount = connsByIp.get(ip) ?? 0;
    if (sockets.size >= maxConnections || ipCount >= maxConnsPerIp) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    connsByIp.set(ip, ipCount + 1);
    socket.setTimeout(DEFAULT_TLS_IDLE_TIMEOUT_MS, () => { socket.destroy(); });
    const send = (msg: SipMessage): void => { if (!socket.destroyed) socket.write(serializeSipMessage(msg)); };
    const parser = createSipStreamParser(
      maxMessageBytes,
      (msg) => {
        if (msg.kind === 'request') {
          void handleInboundSipRequest({ ctx, dialogs, nonces, mediaFactory: opts.mediaFactory }, msg, send).catch(() => {});
        }
      },
      () => { socket.destroy(); },
    );
    socket.on('data', (chunk: Buffer) => parser(chunk));
    socket.on('error', () => { /* ignore */ });
    socket.on('close', () => {
      sockets.delete(socket);
      const next = (connsByIp.get(ip) ?? 1) - 1;
      if (next <= 0) connsByIp.delete(ip);
      else connsByIp.set(ip, next);
    });
  }

  return {
    get port(): number { return listeningPort; },
    async start(): Promise<number> {
      if (ctx.config.sipPort === undefined || !opts.tls) return 0;
      server = createTlsServer(
        { cert: opts.tls.certPem, key: opts.tls.keyPem, handshakeTimeout: DEFAULT_TLS_HANDSHAKE_TIMEOUT_MS },
        handleServerSocket,
      );
      listeningPort = await new Promise<number>((resolve, reject) => {
        server!.once('error', reject);
        server!.listen(ctx.config.sipPort, ctx.config.sipHost ?? ctx.config.host, () => {
          server!.removeListener('error', reject);
          const addr = server!.address();
          resolve(addr && typeof addr === 'object' ? addr.port : ctx.config.sipPort!);
        });
      });
      return listeningPort;
    },
    async close(): Promise<void> {
      closed = true;
      dialogs.closeAll();
      for (const s of sockets) s.destroy();
      sockets.clear();
      connsByIp.clear();
      if (!server) return;
      const closing = server;
      server = null;
      await new Promise<void>((resolve) => closing.close(() => resolve()));
    },
    initiateUserCall: (input) => runInitiateUserCall(ctx, dialogs, opts, input, isClosed),
    answerCall: (call, browserSdp, source) => runAnswerCall(ctx, dialogs, call, browserSdp, source),
    declineCall: (call) => runDeclineCall(dialogs, call),
    hangupCall: (call) => runHangupCall(ctx, dialogs, call),
    handleTimeout: (call) => runTimeoutCall(ctx, dialogs, call),
    tickAckTimeouts: () => runTickAckTimeouts(ctx, dialogs),
    hasDialog: (wacid) => dialogs.getByWacid(wacid) !== undefined,
  };
}
