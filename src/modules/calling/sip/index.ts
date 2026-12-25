// SIP signalling module exports and registry helper.
// docs: business-messaging/whatsapp/calling/sip.md
export {
  DigestNonceStore,
  computeDigestResponse,
  createDigestAnswer,
  formatChallengeHeader,
  parseDigestHeader,
} from './digest.ts';
export { SipDialogStore, type SipDialog, type SipDialogState } from './dialogs.ts';
export {
  DEFAULT_SIP_PORT,
  SIP_DOMAIN,
  buildOutboundRequestUri,
  hostMatchesConfiguredServer,
} from './headers.ts';
export {
  createSipStreamParser,
  getCseq,
  getHeader,
  getHeaders,
  parseNameAddr,
  parseSipHeaders,
  parseSipUri,
  redactSipForLog,
  serializeSipMessage,
  type SipHeader,
  type SipMessage,
} from './message.ts';
export { createSipService, type SipService, type SipServiceOptions } from './service.ts';
export { connectSipTls, recordSipFailureActivity, type SipTlsConnection } from './tls-client.ts';
export { SipMediaError, type SipMediaFactory, type SipMediaSession } from './media/types.ts';
export { DefaultSipMediaFactory, SdesMediaSession, type MediaAudioSource } from './media/session.ts';
export { SipMediaWsBridge } from './media/ws-bridge.ts';

import type { SimContext } from '../../../core/types.ts';
import type { SipService } from './service.ts';

// Key by ctx.store because RequestContext is a shallow clone of SimContext per request.
const activeServices = new WeakMap<SimContext['store'], SipService>();

export function registerSipService(ctx: SimContext, service: SipService): void {
  activeServices.set(ctx.store, service);
}

export function getSipService(ctx: SimContext): SipService | undefined {
  return activeServices.get(ctx.store);
}
