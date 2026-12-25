// Outbound user-initiated SIP-over-TLS call setup and response handling.
// docs: business-messaging/whatsapp/calling/sip.md#user-initiated-calls
import type { GraphObject, SimContext } from '../../../core/types.ts';
import { recordConnectedCall } from '../permissions.ts';
import { getCall, getCallingSettings, getPhoneObject, saveCall } from '../store.ts';
import { CALL_RING_TIMEOUT_MS, toPublicCall, type StoredCall } from '../types.ts';
import { sendCallTerminateWebhook, sendSipCallCreatedWebhook } from '../webhooks.ts';
import { createDigestAnswer } from './digest.ts';
import {
  buildMidDialogRequest,
  buildOutboundInvite,
  type SipDialog,
  type SipDialogStore,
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
import { SipMediaError, type SipMediaFactory } from './media/types.ts';
import { SdesMediaSession } from './media/session.ts';
import { getHeader, getHeaders, parseNameAddr, type SipHeader, type SipMessage } from './message.ts';
import { connectSipTls, recordSipFailureActivity } from './tls-client.ts';

interface OutboundServerCfg {
  hostname: string;
  port?: number;
  request_uri_user_params?: Record<string, string>;
  sip_user_password?: string;
}

export function emitCallChanged(ctx: SimContext, call: StoredCall): void {
  ctx.events.emit('call.changed', toPublicCall(call) as unknown as Record<string, unknown>);
}

export async function endSipCall(ctx: SimContext, call: StoredCall, reason: string, sendWebhook = true): Promise<void> {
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
      dialog.clientConn.send(buildMidDialogRequest(dialog, 'ACK', [], { viaBranch: dialog.lastInviteBranch }));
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
    dialog.clientConn?.send(buildMidDialogRequest(dialog, 'ACK', [], { viaBranch: dialog.lastInviteBranch }));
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

export async function runInitiateUserCall(
  ctx: SimContext,
  dialogs: SipDialogStore,
  opts: { mediaFactory?: SipMediaFactory; extraCaPem?: string[] },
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
