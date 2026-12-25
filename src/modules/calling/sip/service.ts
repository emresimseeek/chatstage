// SIP-over-TLS service: server listener, outbound user-initiated INVITE flow, and call actions.
// docs: business-messaging/whatsapp/calling/sip.md
import { createServer as createTlsServer, type Server as TlsServer, type TLSSocket } from 'node:tls';
import type { GraphObject, SimContext } from '../../../core/types.ts';
import { recordConnectedCall, recordUnansweredBusinessCall } from '../permissions.ts';
import { getCall, getCallingSettings, getPhoneObject, saveCall } from '../store.ts';
import { CALL_RING_TIMEOUT_MS, toPublicCall, type StoredCall } from '../types.ts';
import { sendCallTerminateWebhook, sendSipCallCreatedWebhook } from '../webhooks.ts';
import { DigestNonceStore, createDigestAnswer } from './digest.ts';
import {
  SipDialogStore,
  buildMidDialogRequest,
  buildOutboundInvite,
  buildPendingInviteResponse,
  type SipDialog,
} from './dialogs.ts';
import {
  DEFAULT_SIP_PORT,
  SIP_DOMAIN,
  buildOutboundRequestUri,
  buildUserMetaHeaders,
  extractSdpKeyExchange,
  phoneDigits,
  randomTag,
} from './headers.ts';
import { handleInboundSipRequest } from './inbound.ts';
import { SipMediaError, type SipMediaFactory } from './media/types.ts';
import { SdesMediaSession, type MediaAudioSource } from './media/session.ts';
import {
  createSipStreamParser,
  getHeader,
  getHeaders,
  parseNameAddr,
  serializeSipMessage,
  type SipHeader,
  type SipMessage,
} from './message.ts';
import { connectSipTls, recordSipFailureActivity } from './tls-client.ts';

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
  hasDialog(wacid: string): boolean;
}

interface OutboundServerCfg {
  hostname: string;
  port?: number;
  request_uri_user_params?: Record<string, string>;
  sip_user_password?: string;
}

function emitCallChanged(ctx: SimContext, call: StoredCall): void {
  ctx.events.emit('call.changed', toPublicCall(call) as unknown as Record<string, unknown>);
}

async function endSipCall(ctx: SimContext, call: StoredCall, reason: string, sendWebhook = true): Promise<void> {
  if (call.state === 'ended') return;
  const now = ctx.clock.nowMs();
  call.state = 'ended';
  call.ended_at = now;
  call.end_reason = reason;
  call.duration_s = call.answered_at !== null
    ? Math.max(0, Math.floor(now / 1000) - Math.floor(call.answered_at / 1000))
    : null;
  saveCall(ctx, call);
  emitCallChanged(ctx, call);
  const phone = getPhoneObject(ctx, call.business);
  if (sendWebhook && phone && getCallingSettings(phone).sip.webhook_delivery === 'ENABLED') {
    await sendCallTerminateWebhook(ctx, phone, call, 'COMPLETED');
  }
}

async function handleOutboundResponse(
  ctx: SimContext,
  dialogs: SipDialogStore,
  dialog: SipDialog,
  phone: GraphObject,
  serverCfg: OutboundServerCfg,
  inviteUri: string,
  offerSdp: string,
  extraUserHeaders: SipHeader[],
  res: SipMessage,
): Promise<void> {
  const status = res.status ?? 0;
  const toParsed = parseNameAddr(getHeader(res, 'To') ?? '');
  if (toParsed?.params.tag) dialog.remoteTag = toParsed.params.tag;
  const call = getCall(ctx, dialog.wacid);
  if (!call || call.state === 'ended') return;

  if (status >= 100 && status < 200) {
    if (status === 180 || status === 183) dialog.state = 'ringing';
    return;
  }
  if ((status === 401 || status === 407) && !dialog.digestRetried) {
    const challengeHdr = status === 407 ? getHeader(res, 'Proxy-Authenticate') : getHeader(res, 'WWW-Authenticate');
    const authHeaderName = status === 407 ? 'Proxy-Authorization' : 'Authorization';
    const answer = challengeHdr
      ? createDigestAnswer(challengeHdr, {
          username: phoneDigits(phone),
          password: serverCfg.sip_user_password ?? '',
          method: 'INVITE',
          uri: inviteUri,
        })
      : null;
    if (answer && dialog.clientConn?.isOpen()) {
      dialog.digestRetried = true;
      dialog.clientConn.send(buildMidDialogRequest(dialog, 'ACK'));
      dialog.localCseq += 1;
      dialog.clientConn.send(buildOutboundInvite({
        inviteUri,
        dialog,
        extraHeaders: [...extraUserHeaders, { name: authHeaderName, value: answer }],
        offerSdp,
      }));
      return;
    }
  }
  if (status >= 200 && status < 300) {
    const rr = getHeaders(res, 'Record-Route');
    if (rr.length > 0) dialog.routeSet = rr;
    const contact = getHeader(res, 'Contact');
    if (contact) dialog.remoteTarget = contact;
    dialog.state = 'confirmed';
    dialog.clientConn?.send(buildMidDialogRequest(dialog, 'ACK'));
    const msgAccount = getHeader(res, 'x-wa-meta-messaging-account-id')?.trim();
    if (msgAccount && !/^\d+$/.test(msgAccount)) {
      dialog.clientConn?.send(buildMidDialogRequest(dialog, 'BYE', [
        { name: 'x-wa-meta-wacid', value: dialog.wacid },
        ...buildUserMetaHeaders(ctx, phone.id, dialog.contactKey),
      ]));
      dialog.media?.stop();
      dialog.clientConn?.close();
      dialogs.delete(dialog.callId);
      await endSipCall(ctx, call, 'invalid_messaging_account_id');
      return;
    }
    if (res.body && dialog.media) {
      try {
        dialog.media.acceptRemote(res.body);
        dialog.media.start();
      } catch (err) {
        recordSipFailureActivity(ctx, {
          business: phone.id,
          contact: dialog.contactKey,
          kind: 'sip_media',
          error: err instanceof SipMediaError ? err.message : 'Failed to negotiate SDP answer',
          target: serverCfg.hostname,
        });
      }
    }
    call.state = 'active';
    call.sdp_answer = res.body || null;
    call.answered_at = ctx.clock.nowMs();
    dialog.answeredAt = call.answered_at;
    saveCall(ctx, call);
    recordConnectedCall(ctx, phone, dialog.contactKey, false);
    emitCallChanged(ctx, call);
    return;
  }
  if (status >= 300) {
    dialog.clientConn?.send(buildMidDialogRequest(dialog, 'ACK'));
    dialog.state = 'terminated';
    dialog.media?.stop();
    dialog.clientConn?.close();
    dialogs.delete(dialog.callId);
    await endSipCall(ctx, call, status === 486 || status === 603 ? 'rejected' : 'failed');
  }
}

function attachOutboundHandlers(
  ctx: SimContext,
  dialogs: SipDialogStore,
  dialog: SipDialog,
  phone: GraphObject,
  serverCfg: OutboundServerCfg,
  inviteUri: string,
  offerSdp: string,
  extraUserHeaders: SipHeader[],
  isClosed: () => boolean,
): void {
  const conn = dialog.clientConn!;
  conn.onMessage((msg) => {
    if (isClosed()) return;
    if (msg.kind === 'response') {
      void handleOutboundResponse(ctx, dialogs, dialog, phone, serverCfg, inviteUri, offerSdp, extraUserHeaders, msg).catch(() => {});
    } else if (msg.kind === 'request' && msg.method === 'BYE') {
      conn.send({
        kind: 'response',
        status: 200,
        reason: 'OK',
        headers: [
          ...getHeaders(msg, 'Via').map((value) => ({ name: 'Via', value })),
          { name: 'From', value: getHeader(msg, 'From') ?? '' },
          { name: 'To', value: getHeader(msg, 'To') ?? '' },
          { name: 'Call-ID', value: getHeader(msg, 'Call-ID') ?? '' },
          { name: 'CSeq', value: getHeader(msg, 'CSeq') ?? '' },
        ],
        body: '',
      });
      dialog.state = 'terminated';
      dialog.media?.stop();
      conn.close();
      dialogs.delete(dialog.callId);
      const latest = getCall(ctx, dialog.wacid);
      if (latest) void endSipCall(ctx, latest, 'business_hangup').catch(() => {});
    }
  });
  conn.onClose(() => {
    if (isClosed()) return;
    if (dialog.state !== 'terminated' && dialog.state !== 'confirmed') {
      dialogs.delete(dialog.callId);
      dialog.media?.stop();
      const latest = getCall(ctx, dialog.wacid);
      if (latest && latest.state !== 'ended') void endSipCall(ctx, latest, 'failed').catch(() => {});
    }
  });
}

async function runInitiateUserCall(
  ctx: SimContext,
  dialogs: SipDialogStore,
  opts: SipServiceOptions,
  input: { phone: GraphObject; contactKey: string; browserSdp?: string; deeplinkPayload?: string; ctaPayload?: string },
  isClosed: () => boolean,
): Promise<StoredCall> {
  const settings = getCallingSettings(input.phone);
  const serverCfg = settings.sip.servers[0];
  if (!serverCfg) throw new Error('No SIP server configured for this phone number');
  const maxMessageBytes = ctx.config.sipMaxMessageBytes ?? 64 * 1024;
  const port = serverCfg.port ?? DEFAULT_SIP_PORT;
  const wacid = `wacid.${ctx.ids.nextOpaque('call')}`;
  const keyExchange = extractSdpKeyExchange(ctx, input.phone.id);
  const media = opts.mediaFactory
    ? opts.mediaFactory.create({
        callId: wacid,
        keyExchange,
        role: 'caller',
        ...(input.browserSdp ? { browserSdp: input.browserSdp } : {}),
      })
    : null;
  if (media instanceof SdesMediaSession) await media.bind();
  const offerSdp = media ? media.localSdp('offer') : (input.browserSdp ?? '');
  const inviteUri = buildOutboundRequestUri(phoneDigits(input.phone), serverCfg.hostname, port, serverCfg.request_uri_user_params);
  const call: StoredCall = {
    id: wacid,
    business: input.phone.id,
    contact: input.contactKey,
    direction: 'in',
    state: 'ringing',
    signaling: 'SIP',
    key_exchange: keyExchange,
    ...(keyExchange === 'SDES' && media ? { media_ws: `/_sim/calling/sip/media/${encodeURIComponent(wacid)}` } : {}),
    sdp_offer: offerSdp,
    sdp_answer: null,
    pre_accept_sdp: null,
    started_at: ctx.clock.nowMs(),
    answered_at: null,
    ended_at: null,
    end_reason: null,
    duration_s: null,
    ...(input.deeplinkPayload ? { deeplink_payload: input.deeplinkPayload } : {}),
    ...(input.ctaPayload ? { cta_payload: input.ctaPayload } : {}),
    ring_timeout_ms: CALL_RING_TIMEOUT_MS,
  };
  saveCall(ctx, call);
  emitCallChanged(ctx, call);
  if (settings.sip.webhook_delivery === 'ENABLED') {
    await sendSipCallCreatedWebhook(ctx, input.phone, call);
  }
  const connected = await connectSipTls(ctx, {
    hostname: serverCfg.hostname,
    port,
    maxMessageBytes,
    timeoutMs: ctx.config.outboundTimeoutMs,
    extraCaPem: opts.extraCaPem,
  });
  if (!connected.conn) {
    media?.stop();
    recordSipFailureActivity(ctx, {
      business: input.phone.id,
      contact: input.contactKey,
      kind: 'sip_tls',
      error: connected.error?.message ?? 'SIP TLS connection failed',
      target: `${serverCfg.hostname}:${port}`,
    });
    await endSipCall(ctx, call, 'failed');
    return call;
  }
  const dialog: SipDialog = {
    callId: wacid,
    wacid,
    phoneId: input.phone.id,
    contactKey: input.contactKey,
    direction: 'in',
    state: 'trying',
    localTag: randomTag(),
    remoteTag: null,
    localUri: `"${input.contactKey}" <sip:+${input.contactKey}@${SIP_DOMAIN}>`,
    remoteUri: `<sip:+${phoneDigits(input.phone)}@${serverCfg.hostname}>`,
    remoteTarget: inviteUri,
    routeSet: [],
    localCseq: 1,
    remoteCseq: 0,
    peerHost: serverCfg.hostname,
    peerPort: port,
    digestRetried: false,
    clientConn: connected.conn,
    media,
    startedAt: call.started_at,
    answeredAt: null,
    ringTimeoutMs: CALL_RING_TIMEOUT_MS,
  };
  dialogs.set(dialog);
  const extraUserHeaders: SipHeader[] = [
    { name: 'x-wa-meta-wacid', value: wacid },
    ...buildUserMetaHeaders(ctx, input.phone.id, input.contactKey),
  ];
  if (input.ctaPayload) extraUserHeaders.push({ name: 'x-wa-meta-cta-payload', value: input.ctaPayload });
  if (input.deeplinkPayload) extraUserHeaders.push({ name: 'x-wa-meta-deeplink-payload', value: input.deeplinkPayload });
  attachOutboundHandlers(ctx, dialogs, dialog, input.phone, serverCfg, inviteUri, offerSdp, extraUserHeaders, isClosed);
  connected.conn.send(buildOutboundInvite({ inviteUri, dialog, extraHeaders: extraUserHeaders, offerSdp }));
  return call;
}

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
  if (!dialog?.pendingInvite || !dialog.serverSend) return;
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

export function createSipService(ctx: SimContext, opts: SipServiceOptions = {}): SipService {
  const dialogs = new SipDialogStore(ctx.config.sipMaxDialogs ?? 256);
  const nonces = new DigestNonceStore();
  const maxMessageBytes = ctx.config.sipMaxMessageBytes ?? 64 * 1024;
  const maxConnections = ctx.config.sipMaxConnections ?? 128;
  const sockets = new Set<TLSSocket>();
  let server: TlsServer | null = null;
  let listeningPort = 0;
  let closed = false;
  const isClosed = (): boolean => closed;

  function handleServerSocket(socket: TLSSocket): void {
    if (sockets.size >= maxConnections) { socket.destroy(); return; }
    sockets.add(socket);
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
    socket.on('close', () => { sockets.delete(socket); });
  }

  return {
    get port(): number { return listeningPort; },
    async start(): Promise<number> {
      if (ctx.config.sipPort === undefined || !opts.tls) return 0;
      server = createTlsServer({ cert: opts.tls.certPem, key: opts.tls.keyPem }, handleServerSocket);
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
    hasDialog: (wacid) => dialogs.getByWacid(wacid) !== undefined,
  };
}
