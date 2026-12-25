// RFC 8866 SDP validation and normalization for WhatsApp Business Calling.
// docs: business-messaging/whatsapp/calling/reference.md#sdp-overview-and-sample-sdp-structures
// docs: business-messaging/whatsapp/calling/user-initiated-calls.md#dtmf-clock-rate
import { sdpsMatch, validateAndNormalizeSdp as validateCoreSdp, type SdpType } from '../../core/sdp.ts';
import { MAX_SDP_BYTES, callingError } from './types.ts';

export type { SdpType };
export { sdpsMatch };

function failSdp(details: string): never {
  throw callingError(400, 100, '(#100) Invalid SDP', details);
}

export function validateAndNormalizeSdp(rawSdp: unknown, sdpType: SdpType): string {
  return validateCoreSdp(rawSdp, sdpType, {
    maxBytes: MAX_SDP_BYTES,
    requireCandidates: true,
    stripTrickle: true,
    ensureDtmf8000: true,
    stripDtmf48000: true,
    onError: failSdp,
  });
}
