// Shared validation and SDP extraction helpers for calling/calls.ts.
import { missingParameter } from '../../core/errors.ts';
import type { GraphObject } from '../../core/types.ts';
import { validateAndNormalizeSdp } from './sdp.ts';
import {
  MAX_BIZ_OPAQUE_LENGTH,
  MAX_PURPOSE_LENGTH,
  callingError,
  isNonEmptyString,
  normalizeDigits,
  type CallMediaFeature,
} from './types.ts';

export function validateBizOpaque(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw callingError(400, 100, '(#100) biz_opaque_callback_data must be a string');
  }
  if (raw.length > MAX_BIZ_OPAQUE_LENGTH) {
    throw callingError(400, 100, `(#100) biz_opaque_callback_data exceeds maximum length of ${MAX_BIZ_OPAQUE_LENGTH}`);
  }
  return raw;
}

export function validateMediaFeature(raw: unknown, fieldName: string): CallMediaFeature | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw callingError(400, 100, `(#100) ${fieldName} must be an object`);
  }
  const rec = raw as Record<string, unknown>;
  const status = typeof rec.status === 'string' ? rec.status.toUpperCase() : '';
  if (status !== 'ENABLED' && status !== 'DISABLED') {
    throw callingError(400, 100, `(#100) ${fieldName}.status must be ENABLED or DISABLED`);
  }
  if (status === 'DISABLED') return { status: 'DISABLED' };
  const purpose = isNonEmptyString(rec.purpose) ? rec.purpose.trim() : '';
  if (!purpose) throw callingError(400, 100, `(#100) ${fieldName}.purpose is required when ENABLED`);
  if (purpose.length > MAX_PURPOSE_LENGTH) {
    throw callingError(400, 100, `(#100) ${fieldName}.purpose exceeds maximum length of ${MAX_PURPOSE_LENGTH}`);
  }
  const lang = isNonEmptyString(rec.announcement_language) ? rec.announcement_language.trim() : '';
  if (!lang) throw callingError(400, 100, `(#100) ${fieldName}.announcement_language is required when ENABLED`);
  return { status: 'ENABLED', purpose, announcement_language: lang };
}

export function extractSessionSdp(params: Record<string, unknown>, expectedType: 'offer' | 'answer'): string {
  const session = params.session;
  if (session && typeof session === 'object' && !Array.isArray(session)) {
    const rec = session as Record<string, unknown>;
    const sdpType = typeof rec.sdp_type === 'string' ? rec.sdp_type.toLowerCase() : '';
    if (sdpType !== expectedType) {
      throw callingError(400, 100, `(#100) session.sdp_type must be '${expectedType}'`, `Got '${sdpType || 'missing'}'.`);
    }
    return validateAndNormalizeSdp(rec.sdp, expectedType);
  }
  // Support legacy connection.webrtc.sdp JSON wrapper from reference.md
  const conn = params.connection;
  if (conn && typeof conn === 'object' && !Array.isArray(conn)) {
    const webrtc = (conn as Record<string, unknown>).webrtc;
    if (webrtc && typeof webrtc === 'object' && !Array.isArray(webrtc)) {
      const raw = (webrtc as Record<string, unknown>).sdp;
      if (typeof raw === 'string') {
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          const parsedType = typeof parsed.type === 'string' ? parsed.type.toLowerCase() : '';
          if (parsedType !== expectedType) {
            throw callingError(400, 100, `(#100) connection.webrtc.sdp type must be '${expectedType}'`);
          }
          return validateAndNormalizeSdp(parsed.sdp, expectedType);
        } catch (err) {
          if (err instanceof Error && err.name === 'GraphError') throw err;
          return validateAndNormalizeSdp(raw, expectedType);
        }
      }
    }
  }
  throw missingParameter('session');
}

export function isCallRecipientAllowed(phone: GraphObject, recipient: string): boolean {
  if (phone.fields.allowed_recipients_enabled !== true) return true;
  const list = Array.isArray(phone.fields.allowed_recipients) ? phone.fields.allowed_recipients : [];
  const digits = normalizeDigits(recipient);
  const allowedDigits = new Set(list.map((entry) => normalizeDigits(String(entry))).filter(Boolean));
  const allowedExact = new Set(list.map((entry) => String(entry).trim()).filter(Boolean));
  return allowedExact.has(recipient.trim()) || (digits.length > 0 && allowedDigits.has(digits));
}
