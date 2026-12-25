// Shared SIP header builders, URI formatting, and phone number lookup helpers.
// docs: business-messaging/whatsapp/calling/sip.md#custom-sip-headers
import { randomBytes } from 'node:crypto';
import type { GraphObject, SimContext } from '../../../core/types.ts';
import { findCustomerByWaId, getCallingSettings } from '../store.ts';
import { normalizeDigits } from '../types.ts';
import { getHeader, getHeaders, parseNameAddr, type SipHeader, type SipMessage } from './message.ts';

export const SIP_DOMAIN = 'wa.meta.vc';
export const DEFAULT_SIP_PORT = 5061;
export const SIP_ALLOW_HEADER = 'INVITE, ACK, BYE, CANCEL, OPTIONS, NOTIFY';
export const SIP_USER_AGENT = 'Facebook SipGateway';

export function randomTag(): string {
  return randomBytes(8).toString('hex');
}

export function randomBranch(): string {
  return `z9hG4bK${randomBytes(10).toString('hex')}`;
}

export function phoneDigits(phone: GraphObject): string {
  const raw = typeof phone.fields.display_phone_number === 'string' ? phone.fields.display_phone_number : phone.id;
  return normalizeDigits(raw) || phone.id;
}

export function findPhoneByDigits(ctx: SimContext, rawUser: string): GraphObject | null {
  const digits = normalizeDigits(rawUser);
  if (!digits) return null;
  const phones = ctx.store.listObjects('WhatsAppBusinessPhoneNumber', 500);
  for (const phone of phones) {
    if (phone.id === rawUser) return phone;
    if (phoneDigits(phone) === digits) return phone;
  }
  return null;
}

export function hostMatchesConfiguredServer(fromHostRaw: string, configuredHostRaw: string): boolean {
  const fromHost = fromHostRaw.trim().toLowerCase().replace(/\.$/, '');
  const configured = configuredHostRaw.trim().toLowerCase().replace(/\.$/, '');
  if (!fromHost || !configured) return false;
  // docs: calling/troubleshooting.md: configured hostname matches From domain or is a subdomain of From domain
  return configured === fromHost || configured.endsWith(`.${fromHost}`);
}

export function buildUserMetaHeaders(ctx: SimContext, phoneId: string, contactKey: string): SipHeader[] {
  const headers: SipHeader[] = [{ name: 'x-wa-meta-phone-number-id', value: phoneId }];
  const user = findCustomerByWaId(ctx, contactKey);
  if (typeof user?.fields.bsuid === 'string' && user.fields.bsuid) {
    headers.push({ name: 'x-wa-meta-user-id', value: user.fields.bsuid });
  }
  if (typeof user?.fields.parent_bsuid === 'string' && user.fields.parent_bsuid) {
    headers.push({ name: 'x-wa-meta-parent-user-id', value: user.fields.parent_bsuid });
  }
  if (typeof user?.fields.username === 'string' && user.fields.username) {
    headers.push({ name: 'x-wa-meta-username', value: user.fields.username });
  }
  return headers;
}

export function buildOutboundRequestUri(
  businessDigits: string,
  hostname: string,
  port: number,
  userParams?: Record<string, string>,
): string {
  const paramStr = userParams
    ? Object.entries(userParams)
        .filter(([k]) => k.trim().length > 0)
        .map(([k, v]) => `;${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('')
    : '';
  const portPart = port && port !== DEFAULT_SIP_PORT ? `:${port}` : '';
  return `sip:+${businessDigits}${paramStr}@${hostname}${portPart};transport=tls`;
}

export function buildResponseFor(
  req: SipMessage,
  status: number,
  reason: string,
  opts?: {
    toTag?: string;
    extraHeaders?: SipHeader[];
    contentType?: string;
    body?: string;
  },
): SipMessage {
  const headers: SipHeader[] = [];
  for (const via of getHeaders(req, 'Via')) headers.push({ name: 'Via', value: via });
  for (const rr of getHeaders(req, 'Record-Route')) headers.push({ name: 'Record-Route', value: rr });
  const from = getHeader(req, 'From');
  if (from) headers.push({ name: 'From', value: from });
  const toRaw = getHeader(req, 'To') ?? '';
  const parsedTo = parseNameAddr(toRaw);
  const toValue = opts?.toTag && parsedTo && parsedTo.params.tag === undefined
    ? `${toRaw};tag=${opts.toTag}`
    : toRaw;
  if (toValue) headers.push({ name: 'To', value: toValue });
  const callId = getHeader(req, 'Call-ID');
  if (callId) headers.push({ name: 'Call-ID', value: callId });
  const cseq = getHeader(req, 'CSeq');
  if (cseq) headers.push({ name: 'CSeq', value: cseq });
  headers.push({ name: 'X-FB-External-Domain', value: SIP_DOMAIN });
  headers.push({ name: 'Allow', value: SIP_ALLOW_HEADER });
  if (opts?.extraHeaders) headers.push(...opts.extraHeaders);
  if (opts?.body && opts.contentType) {
    headers.push({ name: 'Content-Type', value: opts.contentType });
  }
  return { kind: 'response', status, reason, headers, body: opts?.body ?? '' };
}

export function buildDialogRequestUri(contactOrTarget: string): string {
  const parsed = parseNameAddr(contactOrTarget);
  if (!parsed) return contactOrTarget;
  const host = parsed.uri.host;
  const port = parsed.uri.port ? `:${parsed.uri.port}` : '';
  const user = parsed.uri.user ? `${parsed.uri.user}@` : '';
  return `${parsed.uri.scheme}:${user}${host}${port};transport=tls`;
}

export function extractSdpKeyExchange(ctx: SimContext, phoneId: string): 'DTLS' | 'SDES' {
  const phone = ctx.store.getObject(phoneId);
  if (!phone || phone.type !== 'WhatsAppBusinessPhoneNumber') return 'DTLS';
  return getCallingSettings(phone).srtp_key_exchange_protocol === 'SDES' ? 'SDES' : 'DTLS';
}
