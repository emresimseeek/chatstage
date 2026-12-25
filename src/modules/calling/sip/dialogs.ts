// SIP dialog and transaction state tracking (no UDP retransmission timers over TLS).
// docs: business-messaging/whatsapp/calling/sip.md
import type { SipMediaSession } from './media/types.ts';
import type { SipHeader, SipMessage } from './message.ts';
import type { SipTlsConnection } from './tls-client.ts';
import {
  DEFAULT_SIP_PORT,
  SIP_ALLOW_HEADER,
  SIP_DOMAIN,
  SIP_USER_AGENT,
  buildDialogRequestUri,
  randomBranch,
} from './headers.ts';

export type SipDialogState = 'trying' | 'ringing' | 'confirmed' | 'terminating' | 'terminated';

export interface SipPendingInvite {
  viaHeaders: string[];
  recordRouteHeaders: string[];
  cseqSeq: number;
  fromHeader: string;
  toHeader: string;
  callId: string;
  requestUri: string;
  createdAt: number;
}

export interface SipDialog {
  callId: string;
  wacid: string;
  phoneId: string;
  contactKey: string;
  direction: 'in' | 'out';
  state: SipDialogState;
  localTag: string;
  remoteTag: string | null;
  localUri: string;
  remoteUri: string;
  remoteTarget: string;
  routeSet: string[];
  localCseq: number;
  remoteCseq: number;
  peerHost: string;
  peerPort: number;
  peerDisplayName?: string;
  messagingAccountId?: string;
  digestRetried: boolean;
  lastChallengeHeader?: string;
  lastInviteBranch?: string;
  ackDeadlineAt?: number | null;
  pendingInvite?: SipPendingInvite;
  serverSend?: (msg: SipMessage) => void;
  clientConn?: SipTlsConnection;
  media: SipMediaSession | null;
  startedAt: number;
  answeredAt: number | null;
  ringTimeoutMs: number;
}

export class SipDialogStore {
  readonly #byCallId = new Map<string, SipDialog>();
  readonly #byWacid = new Map<string, string>();
  readonly #maxDialogs: number;

  constructor(maxDialogs = 256) {
    this.#maxDialogs = maxDialogs;
  }

  get size(): number {
    return this.#byCallId.size;
  }

  canAccept(): boolean {
    return this.#byCallId.size < this.#maxDialogs;
  }

  set(dialog: SipDialog): void {
    this.#byCallId.set(dialog.callId, dialog);
    this.#byWacid.set(dialog.wacid, dialog.callId);
  }

  getByCallId(callId: string): SipDialog | undefined {
    return this.#byCallId.get(callId);
  }

  getByWacid(wacid: string): SipDialog | undefined {
    const callId = this.#byWacid.get(wacid);
    return callId ? this.#byCallId.get(callId) : undefined;
  }

  list(): SipDialog[] {
    return [...this.#byCallId.values()];
  }

  delete(callId: string): void {
    const existing = this.#byCallId.get(callId);
    if (existing) {
      this.#byWacid.delete(existing.wacid);
      this.#byCallId.delete(callId);
    }
  }

  closeAll(): void {
    for (const d of this.#byCallId.values()) {
      try { d.media?.stop(); } catch { /* ignore */ }
      try { d.clientConn?.close(); } catch { /* ignore */ }
    }
    this.#byCallId.clear();
    this.#byWacid.clear();
  }
}

export function buildPendingInviteResponse(
  dialog: SipDialog,
  status: number,
  reason: string,
  extraHeaders: SipHeader[] = [],
  contentType?: string,
  body = '',
): SipMessage {
  const pi = dialog.pendingInvite!;
  const headers: SipHeader[] = [
    ...pi.viaHeaders.map((value) => ({ name: 'Via', value })),
    ...pi.recordRouteHeaders.map((value) => ({ name: 'Record-Route', value })),
    { name: 'From', value: pi.fromHeader },
    { name: 'To', value: `${pi.toHeader};tag=${dialog.localTag}` },
    { name: 'Call-ID', value: dialog.callId },
    { name: 'CSeq', value: `${pi.cseqSeq} INVITE` },
    { name: 'X-FB-External-Domain', value: SIP_DOMAIN },
    { name: 'Allow', value: SIP_ALLOW_HEADER },
    ...extraHeaders,
  ];
  if (body && contentType) headers.push({ name: 'Content-Type', value: contentType });
  return { kind: 'response', status, reason, headers, body };
}

export function buildMidDialogRequest(
  dialog: SipDialog,
  method: 'BYE' | 'ACK' | 'CANCEL',
  extraHeaders: SipHeader[] = [],
  opts?: { viaBranch?: string },
): SipMessage {
  const reqUri = method === 'CANCEL' ? dialog.remoteTarget : buildDialogRequestUri(dialog.remoteTarget);
  const cseqNum = method === 'CANCEL' || method === 'ACK' ? dialog.localCseq : (dialog.localCseq += 1);
  const routeHeaders = dialog.direction === 'in'
    ? [...dialog.routeSet].reverse().map((value) => ({ name: 'Route', value }))
    : dialog.routeSet.map((value) => ({ name: 'Route', value }));
  const toVal = dialog.remoteTag && !/;\s*tag=/i.test(dialog.remoteUri)
    ? `${dialog.remoteUri};tag=${dialog.remoteTag}`
    : dialog.remoteUri;
  const branch = opts?.viaBranch ?? randomBranch();
  const headers: SipHeader[] = [
    { name: 'Via', value: `SIP/2.0/TLS ${SIP_DOMAIN}:${DEFAULT_SIP_PORT};branch=${branch}` },
    ...routeHeaders,
    { name: 'Max-Forwards', value: '70' },
    { name: 'From', value: `${dialog.localUri};tag=${dialog.localTag}` },
    { name: 'To', value: toVal },
    { name: 'Call-ID', value: dialog.callId },
    { name: 'CSeq', value: `${cseqNum} ${method}` },
    { name: 'User-Agent', value: SIP_USER_AGENT },
    { name: 'X-FB-External-Domain', value: SIP_DOMAIN },
    ...extraHeaders,
  ];
  return { kind: 'request', method, uri: reqUri, headers, body: '' };
}

export function buildOutboundInvite(input: {
  inviteUri: string;
  dialog: SipDialog;
  extraHeaders: SipHeader[];
  offerSdp: string;
}): SipMessage {
  const branch = randomBranch();
  input.dialog.lastInviteBranch = branch;
  const headers: SipHeader[] = [
    { name: 'Via', value: `SIP/2.0/TLS ${SIP_DOMAIN}:${DEFAULT_SIP_PORT};branch=${branch}` },
    { name: 'Max-Forwards', value: '70' },
    { name: 'From', value: `${input.dialog.localUri};tag=${input.dialog.localTag}` },
    { name: 'To', value: input.dialog.remoteUri },
    { name: 'Contact', value: `<sip:+${input.dialog.contactKey}@${SIP_DOMAIN};transport=tls;ob>;isfocus` },
    { name: 'Call-ID', value: input.dialog.callId },
    { name: 'CSeq', value: `${input.dialog.localCseq} INVITE` },
    { name: 'X-FB-External-Domain', value: SIP_DOMAIN },
    { name: 'Allow', value: SIP_ALLOW_HEADER },
    { name: 'User-Agent', value: SIP_USER_AGENT },
    ...input.extraHeaders,
  ];
  if (input.offerSdp) headers.push({ name: 'Content-Type', value: 'application/sdp' });
  return { kind: 'request', method: 'INVITE', uri: input.inviteUri, headers, body: input.offerSdp };
}
