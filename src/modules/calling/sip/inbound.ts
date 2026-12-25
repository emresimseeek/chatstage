// Inbound SIP request handlers (business -> simulator): INVITE, CANCEL, ACK, BYE, REGISTER, OPTIONS.
// docs: business-messaging/whatsapp/calling/sip.md
// docs: business-messaging/whatsapp/calling/faq.md#session-initiation-protocol--sip--faq
// docs: business-messaging/whatsapp/calling/troubleshooting.md#sip-errors
import { isIP } from 'node:net';
import { GraphError } from '../../../core/errors.ts';
import type { GraphObject, SimContext } from '../../../core/types.ts';
import { checkBusinessCallPermission, resolveContactKey } from '../permissions.ts';
import { getActiveRestrictions } from '../settings.ts';
import { getCall, getCallingSettings, getPhoneObject, listCalls, saveCall } from '../store.ts';
import { CALL_RING_TIMEOUT_MS, MAX_CONCURRENT_CALLS, toPublicCall, type StoredCall } from '../types.ts';
import { sendCallTerminateWebhook, sendSipCallCreatedWebhook } from '../webhooks.ts';
import { DigestNonceStore, formatChallengeHeader } from './digest.ts';
import type { SipDialog, SipDialogStore } from './dialogs.ts';
import {
  SIP_DOMAIN,
  buildResponseFor,
  buildUserMetaHeaders,
  extractSdpKeyExchange,
  findPhoneByDigits,
  hostMatchesConfiguredServer,
  phoneDigits,
  randomTag,
} from './headers.ts';
import { SipMediaError, type SipMediaFactory, type SipMediaSession } from './media/types.ts';
import { SdesMediaSession } from './media/session.ts';
import { getCseq, getHeader, getHeaders, parseNameAddr, parseSipUri, type SipMessage } from './message.ts';

export interface InboundContext {
  ctx: SimContext;
  dialogs: SipDialogStore;
  nonces: DigestNonceStore;
  mediaFactory?: SipMediaFactory;
}

function emitCallChanged(ctx: SimContext, call: StoredCall): void {
  ctx.events.emit('call.changed', toPublicCall(call) as unknown as Record<string, unknown>);
}

function rejectWithWarning(send: (m: SipMessage) => void, req: SipMessage, status: number, reason: string): void {
  send(buildResponseFor(req, status, reason, {
    extraHeaders: [{ name: 'Warning', value: `399 ${SIP_DOMAIN} "${reason.replace(/"/g, "'")}"` }],
  }));
}

function parseMessagingAccountId(req: SipMessage, reqUriParams: Record<string, string>): { value?: string; invalid: boolean } {
  const headerVal = getHeader(req, 'x-wa-meta-messaging-account-id');
  const raw = headerVal !== undefined ? headerVal.trim() : reqUriParams['x-wa-meta-messaging-account-id']?.trim();
  if (raw === undefined || raw === '') return { invalid: false };
  if (!/^\d+$/.test(raw)) return { invalid: true };
  return { value: raw, invalid: false };
}

function verifyBusinessPermissions(
  ic: InboundContext,
  phone: GraphObject,
  contactKey: string,
): { status: number; reason: string } | null {
  const settings = getCallingSettings(ic.ctx.store.getObject(phone.id) ?? phone);
  if (settings.status !== 'ENABLED') {
    return { status: 403, reason: 'Calling is not enabled for this phone number' };
  }
  const restricted = getActiveRestrictions(ic.ctx, settings).some((r) => r.type === 'RESTRICTED_BUSINESS_INITIATED_CALLING');
  if (ic.ctx.faults.isAccountRestricted(phone.id) || restricted) {
    return { status: 403, reason: 'Calling is temporarily disabled' };
  }
  if (phone.fields.payment_issue === true) {
    return { status: 403, reason: 'Business eligibility payment issue' };
  }
  const active = listCalls(ic.ctx).filter((c) => c.business === phone.id && c.state !== 'ended');
  if (active.length >= MAX_CONCURRENT_CALLS) {
    return { status: 403, reason: 'Concurrent Calls limit reached' };
  }
  if (active.some((c) => c.contact === contactKey)) {
    return { status: 403, reason: 'Duplicate call' };
  }
  try {
    checkBusinessCallPermission(ic.ctx, phone, contactKey);
  } catch (err) {
    if (err instanceof GraphError) {
      if (err.code === 138006) {
        return { status: 403, reason: 'No Approved Call Permission Found: No approved call permission from the recipient' };
      }
      if (err.code === 138012) {
        return { status: 403, reason: 'Business Initiated Connected Call Per Day Limit Hit' };
      }
      return { status: 403, reason: err.message };
    }
    return { status: 403, reason: 'No Approved Call Permission Found: No approved call permission from the recipient' };
  }
  return null;
}

async function setupInboundMedia(
  ic: InboundContext,
  phoneId: string,
  wacid: string,
  offerSdp: string,
): Promise<{ media: SipMediaSession | null; keyExchange: 'DTLS' | 'SDES'; error?: string }> {
  const keyExchange = extractSdpKeyExchange(ic.ctx, phoneId);
  if (!ic.mediaFactory) return { media: null, keyExchange };
  let media: SipMediaSession | null = null;
  try {
    media = ic.mediaFactory.create({
      callId: wacid,
      keyExchange,
      role: 'callee',
    });
    if (media instanceof SdesMediaSession) await media.bind();
    media.acceptRemote(offerSdp);
    return { media, keyExchange };
  } catch (err) {
    try { media?.stop(); } catch { /* ignore */ }
    if (err instanceof SipMediaError) return { media: null, keyExchange, error: err.message };
    return { media: null, keyExchange, error: err instanceof Error ? err.message : 'SDP Validation Error' };
  }
}

interface ValidatedInvite {
  callId: string;
  cseqSeq: number;
  phone: GraphObject;
  serverPort: number;
  fromAddr: NonNullable<ReturnType<typeof parseNameAddr>>;
  contactKey: string;
  messagingAccountId?: string;
}

function validateAndAuthInvite(
  ic: InboundContext,
  req: SipMessage,
  send: (msg: SipMessage) => void,
): ValidatedInvite | null {
  const callId = getHeader(req, 'Call-ID');
  const cseq = getCseq(req);
  const reqUri = parseSipUri(req.uri ?? '');
  if (!callId || !cseq || !reqUri) {
    send(buildResponseFor(req, 400, 'Bad Request'));
    return null;
  }
  // docs: calling/troubleshooting.md: INVITEs using IP in request URI are rejected with 404
  if (isIP(reqUri.host) !== 0) {
    send(buildResponseFor(req, 404, 'Not found'));
    return null;
  }
  const msgAccount = parseMessagingAccountId(req, reqUri.params);
  if (msgAccount.invalid) {
    rejectWithWarning(send, req, 400, 'Invalid x-wa-meta-messaging-account-id; expected a numeric ID');
    return null;
  }
  const fromAddr = parseNameAddr(getHeader(req, 'From') ?? '');
  const toAddr = parseNameAddr(getHeader(req, 'To') ?? '');
  if (!fromAddr || !toAddr || !fromAddr.uri.user) {
    rejectWithWarning(send, req, 400, 'Asset not found, invalid business phone number');
    return null;
  }
  const phone = findPhoneByDigits(ic.ctx, fromAddr.uri.user);
  if (!phone) {
    rejectWithWarning(send, req, 400, 'Asset not found, invalid business phone number');
    return null;
  }
  const settings = getCallingSettings(phone);
  const server = settings.sip.status === 'ENABLED' ? settings.sip.servers[0] : undefined;
  if (!server || !hostMatchesConfiguredServer(fromAddr.uri.host, server.hostname)) {
    rejectWithWarning(
      send,
      req,
      403,
      `SIP server ${fromAddr.uri.host} from INVITE does not match any SIP server configured for phone number id ${phone.id}`,
    );
    return null;
  }
  const proxyAuth = getHeader(req, 'Proxy-Authorization') ?? getHeader(req, 'Authorization');
  if (!proxyAuth) {
    const challenge = ic.nonces.issue(SIP_DOMAIN, ic.ctx.clock.nowMs());
    send(buildResponseFor(req, 407, 'Proxy Authentication Required', {
      toTag: randomTag(),
      extraHeaders: [{ name: 'Proxy-Authenticate', value: formatChallengeHeader(challenge) }],
    }));
    return null;
  }
  const digestCheck = ic.nonces.verify(proxyAuth, {
    realm: SIP_DOMAIN,
    username: phoneDigits(phone),
    password: server.sip_user_password ?? '',
    method: 'INVITE',
    requestUri: req.uri,
    nowMs: ic.ctx.clock.nowMs(),
  });
  if (!digestCheck.ok) {
    rejectWithWarning(send, req, 403, digestCheck.reason ?? 'Invalid digest auth response');
    return null;
  }
  if (ic.dialogs.getByCallId(callId)) {
    send(buildResponseFor(req, 400, 'Bad Request'));
    return null;
  }
  if (!ic.dialogs.canAccept()) {
    send(buildResponseFor(req, 503, 'Service Unavailable'));
    return null;
  }
  const contactKey = resolveContactKey(ic.ctx, reqUri.user || toAddr.uri.user);
  const permErr = verifyBusinessPermissions(ic, phone, contactKey);
  if (permErr) {
    rejectWithWarning(send, req, permErr.status, permErr.reason);
    return null;
  }
  return {
    callId,
    cseqSeq: cseq.seq,
    phone,
    serverPort: server.port ?? 5061,
    fromAddr,
    contactKey,
    ...(msgAccount.value ? { messagingAccountId: msgAccount.value } : {}),
  };
}

async function handleInitialInvite(
  ic: InboundContext,
  req: SipMessage,
  send: (msg: SipMessage) => void,
): Promise<void> {
  const valid = validateAndAuthInvite(ic, req, send);
  if (!valid) return;
  const { callId, cseqSeq, phone, serverPort, fromAddr, contactKey, messagingAccountId } = valid;
  const settings = getCallingSettings(phone);
  const wacid = `wacid.${ic.ctx.ids.nextOpaque('call')}`;
  const mediaRes = await setupInboundMedia(ic, phone.id, wacid, req.body);
  if (mediaRes.error) {
    // docs: calling/troubleshooting.md lists 403 for SDP Validation Error (faq.md mentions 488 from partner servers).
    rejectWithWarning(send, req, 403, `SDP Validation Error: ${mediaRes.error}`);
    return;
  }
  const localTag = randomTag();
  const dialog: SipDialog = {
    callId,
    wacid,
    phoneId: phone.id,
    contactKey,
    direction: 'out',
    state: 'ringing',
    localTag,
    remoteTag: fromAddr.params.tag ?? null,
    localUri: getHeader(req, 'To') ?? '',
    remoteUri: getHeader(req, 'From') ?? '',
    remoteTarget: getHeader(req, 'Contact') ?? getHeader(req, 'From') ?? '',
    routeSet: getHeaders(req, 'Record-Route'),
    localCseq: 1,
    remoteCseq: cseqSeq,
    peerHost: fromAddr.uri.host,
    peerPort: serverPort,
    ...(messagingAccountId ? { messagingAccountId } : {}),
    digestRetried: false,
    pendingInvite: {
      viaHeaders: getHeaders(req, 'Via'),
      recordRouteHeaders: getHeaders(req, 'Record-Route'),
      cseqSeq,
      fromHeader: getHeader(req, 'From') ?? '',
      toHeader: getHeader(req, 'To') ?? '',
      callId,
      requestUri: req.uri ?? '',
      createdAt: ic.ctx.clock.nowMs(),
    },
    serverSend: send,
    media: mediaRes.media,
    startedAt: ic.ctx.clock.nowMs(),
    answeredAt: null,
    ringTimeoutMs: CALL_RING_TIMEOUT_MS,
  };
  ic.dialogs.set(dialog);
  const call: StoredCall = {
    id: wacid,
    business: phone.id,
    contact: contactKey,
    direction: 'out',
    state: 'ringing',
    signaling: 'SIP',
    key_exchange: mediaRes.keyExchange,
    ...(mediaRes.keyExchange === 'SDES' && mediaRes.media ? { media_ws: `/_sim/calling/sip/media/${encodeURIComponent(wacid)}` } : {}),
    sdp_offer: req.body,
    sdp_answer: null,
    pre_accept_sdp: null,
    started_at: dialog.startedAt,
    answered_at: null,
    ended_at: null,
    end_reason: null,
    duration_s: null,
    ring_timeout_ms: CALL_RING_TIMEOUT_MS,
  };
  saveCall(ic.ctx, call);
  emitCallChanged(ic.ctx, call);
  send(buildResponseFor(req, 100, 'Trying'));
  send(buildResponseFor(req, 180, 'Ringing', {
    toTag: localTag,
    extraHeaders: [
      { name: 'Contact', value: `<sip:+${contactKey}@${SIP_DOMAIN};transport=tls;ob>;isfocus` },
      { name: 'x-wa-meta-wacid', value: wacid },
      ...buildUserMetaHeaders(ic.ctx, phone.id, contactKey),
    ],
  }));
  if (settings.sip.webhook_delivery === 'ENABLED') {
    await sendSipCallCreatedWebhook(ic.ctx, phone, call);
  }
}

async function handleCancel(ic: InboundContext, req: SipMessage, send: (msg: SipMessage) => void): Promise<void> {
  const callId = getHeader(req, 'Call-ID');
  const dialog = callId ? ic.dialogs.getByCallId(callId) : undefined;
  if (!dialog) {
    send(buildResponseFor(req, 481, 'Call/Transaction Does Not Exist'));
    return;
  }
  const fromTag = parseNameAddr(getHeader(req, 'From') ?? '')?.params.tag;
  if (dialog.remoteTag && fromTag !== dialog.remoteTag) {
    send(buildResponseFor(req, 481, 'Call/Transaction Does Not Exist'));
    return;
  }
  // RFC 3261 §9.2: crossing CANCEL after 200 OK still answers 200 OK to CANCEL; the 200 OK dialog stands.
  if (dialog.state === 'confirmed') {
    send(buildResponseFor(req, 200, 'OK'));
    return;
  }
  if (!dialog.pendingInvite || dialog.state !== 'ringing') {
    send(buildResponseFor(req, 481, 'Call/Transaction Does Not Exist'));
    return;
  }
  send(buildResponseFor(req, 200, 'OK'));
  const inviteRes: SipMessage = {
    kind: 'response',
    status: 487,
    reason: 'Request Terminated',
    headers: [
      ...dialog.pendingInvite.viaHeaders.map((value) => ({ name: 'Via', value })),
      ...dialog.pendingInvite.recordRouteHeaders.map((value) => ({ name: 'Record-Route', value })),
      { name: 'From', value: dialog.pendingInvite.fromHeader },
      { name: 'To', value: `${dialog.pendingInvite.toHeader};tag=${dialog.localTag}` },
      { name: 'Call-ID', value: dialog.callId },
      { name: 'CSeq', value: `${dialog.pendingInvite.cseqSeq} INVITE` },
      { name: 'X-FB-External-Domain', value: SIP_DOMAIN },
    ],
    body: '',
  };
  (dialog.serverSend ?? send)(inviteRes);
  dialog.state = 'terminated';
  dialog.media?.stop();
  ic.dialogs.delete(dialog.callId);
  const call = getCall(ic.ctx, dialog.wacid);
  if (call && call.state !== 'ended') {
    call.state = 'ended';
    call.ended_at = ic.ctx.clock.nowMs();
    call.end_reason = 'cancelled';
    call.duration_s = null;
    saveCall(ic.ctx, call);
    emitCallChanged(ic.ctx, call);
    const phone = getPhoneObject(ic.ctx, call.business);
    if (phone && getCallingSettings(phone).sip.webhook_delivery === 'ENABLED') {
      await sendCallTerminateWebhook(ic.ctx, phone, call, 'COMPLETED');
    }
  }
}

async function handleBye(ic: InboundContext, req: SipMessage, send: (msg: SipMessage) => void): Promise<void> {
  const callId = getHeader(req, 'Call-ID');
  const dialog = callId ? ic.dialogs.getByCallId(callId) : undefined;
  if (!dialog) {
    send(buildResponseFor(req, 481, 'Call/Transaction Does Not Exist'));
    return;
  }
  const fromTag = parseNameAddr(getHeader(req, 'From') ?? '')?.params.tag;
  const toTag = parseNameAddr(getHeader(req, 'To') ?? '')?.params.tag;
  if (dialog.remoteTag && fromTag && fromTag !== dialog.remoteTag) {
    send(buildResponseFor(req, 481, 'Call/Transaction Does Not Exist'));
    return;
  }
  if (toTag && toTag !== dialog.localTag) {
    send(buildResponseFor(req, 481, 'Call/Transaction Does Not Exist'));
    return;
  }
  // Crossing BYE/BYE (RFC 3261 §15.1.2): answer 200 OK even if already terminating.
  send(buildResponseFor(req, 200, 'OK'));
  dialog.state = 'terminated';
  dialog.ackDeadlineAt = null;
  dialog.media?.stop();
  ic.dialogs.delete(dialog.callId);
  const call = getCall(ic.ctx, dialog.wacid);
  if (call && call.state !== 'ended') {
    const now = ic.ctx.clock.nowMs();
    call.state = 'ended';
    call.ended_at = now;
    call.end_reason = 'business_hangup';
    call.duration_s = call.answered_at !== null
      ? Math.max(0, Math.floor(now / 1000) - Math.floor(call.answered_at / 1000))
      : null;
    saveCall(ic.ctx, call);
    emitCallChanged(ic.ctx, call);
    const phone = getPhoneObject(ic.ctx, call.business);
    if (phone && getCallingSettings(phone).sip.webhook_delivery === 'ENABLED') {
      await sendCallTerminateWebhook(ic.ctx, phone, call, 'COMPLETED');
    }
  }
}

export async function handleInboundSipRequest(
  ic: InboundContext,
  req: SipMessage,
  send: (msg: SipMessage) => void,
): Promise<void> {
  const method = req.method ?? '';
  if (method === 'REGISTER') {
    // docs: calling/faq.md: REGISTER requests are rejected with 403 Forbidden
    send(buildResponseFor(req, 403, 'Forbidden'));
    return;
  }
  if (method === 'OPTIONS') {
    send(buildResponseFor(req, 200, 'OK'));
    return;
  }
  if (method === 'ACK') {
    const callId = getHeader(req, 'Call-ID');
    const dialog = callId ? ic.dialogs.getByCallId(callId) : undefined;
    if (dialog && dialog.state === 'confirmed') {
      dialog.ackDeadlineAt = null;
      dialog.media?.start();
    }
    return;
  }
  if (method === 'CANCEL') {
    await handleCancel(ic, req, send);
    return;
  }
  if (method === 'BYE') {
    await handleBye(ic, req, send);
    return;
  }
  if (method === 'INVITE') {
    const toAddr = parseNameAddr(getHeader(req, 'To') ?? '');
    const callId = getHeader(req, 'Call-ID');
    const existing = callId ? ic.dialogs.getByCallId(callId) : undefined;
    // docs: calling/faq.md: re-INVITEs are not supported -> 500 Internal Server Error
    if (toAddr?.params.tag || (existing && existing.state === 'confirmed')) {
      send(buildResponseFor(req, 500, 'Internal Server Error'));
      return;
    }
    await handleInitialInvite(ic, req, send);
    return;
  }
  send(buildResponseFor(req, 405, 'Method Not Allowed'));
}
