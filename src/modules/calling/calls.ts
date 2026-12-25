// WhatsApp Business Calling state machine and POST /{phone-number-id}/calls handler.
// docs: business-messaging/whatsapp/calling/reference.md#calling-api-endpoints
// docs: business-messaging/whatsapp/calling/user-initiated-calls.md
// docs: business-messaging/whatsapp/calling/business-initiated-calls.md
// docs: business-messaging/whatsapp/calling/troubleshooting.md
import { authError, missingParameter, resolveLocale, unknownObject, type ErrorLocale } from '../../core/errors.ts';
import type { GraphObject, OutgoingResponse, RequestContext, SimContext } from '../../core/types.ts';
import {
  checkBusinessCallPermission,
  grantAutomaticCallbackPermission,
  recordConnectedCall,
  recordUnansweredBusinessCall,
  resolveContactKey,
} from './permissions.ts';
import { sdpsMatch, validateAndNormalizeSdp } from './sdp.ts';
import { getActiveRestrictions, isWithinCallHours } from './settings.ts';
import { getCall, getCallingSettings, getPhoneObject, listCalls, saveCall } from './store.ts';
import { validateCallRequestBody } from './schema.ts';
import {
  CALL_RING_TIMEOUT_MS,
  MAX_BIZ_OPAQUE_LENGTH,
  MAX_CONCURRENT_CALLS,
  MAX_PURPOSE_LENGTH,
  UNSUPPORTED_BIC_COUNTRIES,
  callingError,
  callingNotEnabledError,
  isNonEmptyString,
  normalizeDigits,
  toPublicCall,
  type CallMediaFeature,
  type StoredCall,
} from './types.ts';
import {
  sendCallConnectWebhook,
  sendCallStatusWebhook,
  sendCallTerminateWebhook,
} from './webhooks.ts';

function emitCallChanged(ctx: SimContext, call: StoredCall): void {
  ctx.events.emit('call.changed', toPublicCall(call) as unknown as Record<string, unknown>);
}

function activeCallsForPhone(ctx: SimContext, phoneId: string): StoredCall[] {
  return listCalls(ctx).filter((c) => c.business === phoneId && c.state !== 'ended');
}

function validateBizOpaque(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw callingError(400, 100, '(#100) biz_opaque_callback_data must be a string');
  }
  if (raw.length > MAX_BIZ_OPAQUE_LENGTH) {
    throw callingError(400, 100, `(#100) biz_opaque_callback_data exceeds maximum length of ${MAX_BIZ_OPAQUE_LENGTH}`);
  }
  return raw;
}

function validateMediaFeature(raw: unknown, fieldName: string): CallMediaFeature | undefined {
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

function extractSessionSdp(params: Record<string, unknown>, expectedType: 'offer' | 'answer'): string {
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

function ensurePhoneCallable(ctx: SimContext, phone: GraphObject, direction: 'in' | 'out', locale: ErrorLocale = 'en'): void {
  const settings = getCallingSettings(phone);
  if (settings.status !== 'ENABLED') {
    throw callingNotEnabledError(locale);
  }
  if (settings.sip.status === 'ENABLED') {
    throw callingError(400, 131055, 'Method not allowed. Graph API calls are not allowed for SIP enabled numbers');
  }
  const activeRestrictions = getActiveRestrictions(ctx, settings);
  const restrictionType = direction === 'out' ? 'RESTRICTED_BUSINESS_INITIATED_CALLING' : 'RESTRICTED_USER_INITIATED_CALLING';
  if (ctx.faults.isAccountRestricted(phone.id) || activeRestrictions.some((r) => r.type === restrictionType)) {
    throw callingError(400, 138014, 'Calling is temporarily disabled', `Phone number ${phone.id} is restricted for ${direction === 'out' ? 'business' : 'user'}-initiated calling.`);
  }
  if (phone.fields.payment_issue === true) {
    throw callingError(400, 131044, 'Business eligibility payment issue', 'No valid payment method attached.');
  }
  if (direction === 'out') {
    const country = typeof phone.fields.country_code === 'string' ? phone.fields.country_code.toUpperCase() : '';
    if (UNSUPPORTED_BIC_COUNTRIES.has(country)) {
      throw callingError(400, 138013, 'Business-initiated calling is not available for this business phone number.');
    }
  } else if (!isWithinCallHours(settings, ctx.clock.nowMs())) {
    throw callingError(400, 138004, 'Outside configured business call hours');
  }
}

export function clampCallingCallsOnRewind(ctx: SimContext, nowMs: number): void {
  for (const call of listCalls(ctx)) {
    if ((call.state === 'ringing' || call.state === 'connecting') && call.started_at > nowMs) {
      call.started_at = nowMs;
      saveCall(ctx, call);
    }
  }
}

export async function tickCallTimeouts(ctx: SimContext): Promise<StoredCall[]> {
  const nowMs = ctx.clock.nowMs();
  clampCallingCallsOnRewind(ctx, nowMs);
  const expired: StoredCall[] = [];
  for (const call of listCalls(ctx)) {
    if (call.state !== 'ringing' && call.state !== 'connecting') continue;
    if (nowMs < call.started_at + call.ring_timeout_ms) continue;
    call.state = 'ended';
    call.ended_at = call.started_at + call.ring_timeout_ms;
    call.end_reason = 'no_answer';
    call.duration_s = null;
    saveCall(ctx, call);
    expired.push(call);
  }
  for (const call of expired) {
    emitCallChanged(ctx, call);
    const phone = getPhoneObject(ctx, call.business);
    if (!phone) continue;
    if (call.direction === 'out') {
      await recordUnansweredBusinessCall(ctx, phone, call.contact);
    }
    await sendCallTerminateWebhook(ctx, phone, call, 'COMPLETED');
  }
  return expired;
}

function requireCallForPhone(ctx: SimContext, phoneId: string, callIdRaw: unknown): StoredCall {
  if (!isNonEmptyString(callIdRaw)) throw missingParameter('call_id');
  const call = getCall(ctx, callIdRaw.trim());
  if (!call || call.business !== phoneId) {
    throw callingError(400, 100, `(#100) Invalid call_id '${callIdRaw.trim()}'`, 'Call not found for this phone number.');
  }
  return call;
}

function isCallRecipientAllowed(phone: GraphObject, recipient: string): boolean {
  if (phone.fields.allowed_recipients_enabled !== true) return true;
  const list = Array.isArray(phone.fields.allowed_recipients) ? phone.fields.allowed_recipients : [];
  const digits = normalizeDigits(recipient);
  const allowedDigits = new Set(list.map((entry) => normalizeDigits(String(entry))).filter(Boolean));
  const allowedExact = new Set(list.map((entry) => String(entry).trim()).filter(Boolean));
  return allowedExact.has(recipient.trim()) || (digits.length > 0 && allowedDigits.has(digits));
}

async function handleConnectAction(ctx: RequestContext, phone: GraphObject, locale: ErrorLocale): Promise<OutgoingResponse> {
  ensurePhoneCallable(ctx, phone, 'out', locale);
  const toRaw = isNonEmptyString(ctx.req.params.to) ? ctx.req.params.to : undefined;
  const recipientRaw = isNonEmptyString(ctx.req.params.recipient) ? ctx.req.params.recipient : undefined;
  if (!toRaw && !recipientRaw) throw missingParameter('to');
  const contact = resolveContactKey(ctx, toRaw, recipientRaw);
  if (!isCallRecipientAllowed(phone, toRaw ?? recipientRaw ?? contact)) {
    throw callingError(
      400,
      131030,
      '(#131030) Recipient phone number not in allowed list',
      'Recipient phone number not in allowed list: Add recipient phone number to recipient list and try again.',
    );
  }

  const active = activeCallsForPhone(ctx, phone.id);
  if (active.length >= MAX_CONCURRENT_CALLS) {
    throw callingError(429, 138002, 'Concurrent Calls limit reached', `Maximum ${MAX_CONCURRENT_CALLS} concurrent calls.`);
  }
  if (active.some((c) => c.contact === contact)) {
    throw callingError(400, 138003, 'Duplicate call', 'A call is already ongoing with the receiver.');
  }
  checkBusinessCallPermission(ctx, phone, contact);

  const sdpOffer = extractSessionSdp(ctx.req.params, 'offer');
  const bizOpaque = validateBizOpaque(ctx.req.params.biz_opaque_callback_data);
  const recording = validateMediaFeature(ctx.req.params.recording, 'recording');
  const transcription = validateMediaFeature(ctx.req.params.transcription, 'transcription');

  const now = ctx.clock.nowMs();
  const call: StoredCall = {
    id: `wacid.${ctx.ids.nextOpaque('call')}`,
    business: phone.id,
    contact,
    direction: 'out',
    state: 'ringing',
    sdp_offer: sdpOffer,
    sdp_answer: null,
    pre_accept_sdp: null,
    started_at: now,
    answered_at: null,
    ended_at: null,
    end_reason: null,
    duration_s: null,
    ...(bizOpaque !== undefined ? { biz_opaque_callback_data: bizOpaque } : {}),
    ...(recording ? { recording } : {}),
    ...(transcription ? { transcription } : {}),
    ring_timeout_ms: CALL_RING_TIMEOUT_MS,
  };
  saveCall(ctx, call);
  emitCallChanged(ctx, call);
  const deliveries = await sendCallStatusWebhook(ctx, phone, call, 'RINGING');
  call.webhook_accepted = deliveries.length > 0 && deliveries.every((d) => d.status === 'delivered');
  call.webhook_status = deliveries.length > 0 ? deliveries[0]?.status : 'skipped';
  saveCall(ctx, call);
  emitCallChanged(ctx, call);
  return { status: 200, body: { messaging_product: 'whatsapp', calls: [{ id: call.id }] } };
}

function handlePreAcceptAction(ctx: RequestContext, phone: GraphObject, locale: ErrorLocale): OutgoingResponse {
  ensurePhoneCallable(ctx, phone, 'in', locale);
  const call = requireCallForPhone(ctx, phone.id, ctx.req.params.call_id);
  if (call.direction !== 'in') {
    throw callingError(400, 100, '(#100) Cannot pre_accept a business-initiated call');
  }
  if (call.state !== 'ringing') {
    throw callingError(400, 100, `(#100) Cannot pre_accept call in state '${call.state}'`);
  }
  const sdpAnswer = extractSessionSdp(ctx.req.params, 'answer');
  call.state = 'connecting';
  call.pre_accept_sdp = sdpAnswer;
  call.sdp_answer = sdpAnswer;
  saveCall(ctx, call);
  emitCallChanged(ctx, call);
  return { status: 200, body: { success: true } };
}

function handleAcceptAction(ctx: RequestContext, phone: GraphObject, locale: ErrorLocale): OutgoingResponse {
  ensurePhoneCallable(ctx, phone, 'in', locale);
  const call = requireCallForPhone(ctx, phone.id, ctx.req.params.call_id);
  if (call.direction !== 'in') {
    throw callingError(400, 100, '(#100) Cannot accept a business-initiated call');
  }
  if (call.state === 'active') {
    throw callingError(400, 100, '(#100) Call is already in progress');
  }
  if (call.state === 'ended') {
    throw callingError(400, 100, '(#100) Call has already ended');
  }
  let sdpAnswer: string;
  if (call.state === 'connecting' && ctx.req.params.session === undefined && call.pre_accept_sdp) {
    sdpAnswer = call.pre_accept_sdp;
  } else {
    sdpAnswer = extractSessionSdp(ctx.req.params, 'answer');
    if (call.pre_accept_sdp && !sdpsMatch(call.pre_accept_sdp, sdpAnswer)) {
      throw callingError(400, 100, '(#100) SDP answer mismatch', 'SDP answer in accept must match the SDP answer provided in pre_accept.');
    }
  }
  const bizOpaque = validateBizOpaque(ctx.req.params.biz_opaque_callback_data);
  const recording = validateMediaFeature(ctx.req.params.recording, 'recording');
  const transcription = validateMediaFeature(ctx.req.params.transcription, 'transcription');
  call.state = 'active';
  call.sdp_answer = sdpAnswer;
  call.answered_at = ctx.clock.nowMs();
  if (bizOpaque !== undefined) call.biz_opaque_callback_data = bizOpaque;
  if (recording) call.recording = recording;
  if (transcription) call.transcription = transcription;
  saveCall(ctx, call);
  recordConnectedCall(ctx, phone, call.contact, false);
  emitCallChanged(ctx, call);
  return { status: 200, body: { success: true } };
}

async function handleRejectAction(ctx: RequestContext, phone: GraphObject, locale: ErrorLocale): Promise<OutgoingResponse> {
  if (getCallingSettings(phone).status !== 'ENABLED') {
    throw callingNotEnabledError(locale);
  }
  const call = requireCallForPhone(ctx, phone.id, ctx.req.params.call_id);
  if (call.direction !== 'in') {
    throw callingError(400, 100, '(#100) Cannot reject a business-initiated call');
  }
  if (call.state === 'active') {
    throw callingError(400, 100, '(#100) Cannot reject a call that is already in progress');
  }
  if (call.state === 'ended') {
    throw callingError(400, 100, '(#100) Call has already ended');
  }
  call.state = 'ended';
  call.ended_at = ctx.clock.nowMs();
  call.end_reason = 'rejected';
  call.duration_s = null;
  saveCall(ctx, call);
  emitCallChanged(ctx, call);
  await sendCallTerminateWebhook(ctx, phone, call, 'COMPLETED');
  return { status: 200, body: { success: true } };
}

async function handleTerminateAction(ctx: RequestContext, phone: GraphObject, locale: ErrorLocale): Promise<OutgoingResponse> {
  if (getCallingSettings(phone).status !== 'ENABLED') {
    throw callingNotEnabledError(locale);
  }
  const call = requireCallForPhone(ctx, phone.id, ctx.req.params.call_id);
  if (call.state === 'ended') {
    throw callingError(400, 100, '(#100) Call has already been terminated');
  }
  const now = ctx.clock.nowMs();
  // Persist ended state synchronously before awaiting webhook delivery to guard simultaneous hangups.
  call.state = 'ended';
  call.ended_at = now;
  call.end_reason = 'business_hangup';
  call.duration_s = call.answered_at !== null
    ? Math.max(0, Math.floor(now / 1000) - Math.floor(call.answered_at / 1000))
    : null;
  saveCall(ctx, call);
  emitCallChanged(ctx, call);
  await sendCallTerminateWebhook(ctx, phone, call, 'COMPLETED');
  return { status: 200, body: { success: true } };
}

export async function handleCallsPost(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): Promise<OutgoingResponse> {
  if (!ctx.token || ctx.token.type === 'app') {
    throw authError();
  }
  await tickCallTimeouts(ctx);
  const phoneId = pathParams.phoneId ?? '';
  const phone = getPhoneObject(ctx, phoneId);
  if (!phone) throw unknownObject(phoneId);

  const action = validateCallRequestBody(ctx.req.params);
  const locale = resolveLocale(ctx.req);

  if (action === 'connect') return handleConnectAction(ctx, phone, locale);
  if (action === 'pre_accept') return handlePreAcceptAction(ctx, phone, locale);
  if (action === 'accept') return handleAcceptAction(ctx, phone, locale);
  if (action === 'reject') return handleRejectAction(ctx, phone, locale);
  if (action === 'terminate') return handleTerminateAction(ctx, phone, locale);
  throw callingError(400, 100, `(#100) Unsupported call action '${action}'. Expected connect, pre_accept, accept, reject, or terminate.`);
}

export async function createInboundUserCall(
  ctx: SimContext,
  input: {
    business: string;
    contact: string;
    sdp: string;
    deeplinkPayload?: string;
    ctaPayload?: string;
  },
): Promise<StoredCall> {
  await tickCallTimeouts(ctx);
  const phone = getPhoneObject(ctx, input.business);
  if (!phone) throw unknownObject(input.business);
  ensurePhoneCallable(ctx, phone, 'in');

  const contact = resolveContactKey(ctx, input.contact);
  const active = activeCallsForPhone(ctx, phone.id);
  if (active.length >= MAX_CONCURRENT_CALLS) {
    throw callingError(429, 138002, 'Concurrent Calls limit reached');
  }
  if (active.some((c) => c.contact === contact)) {
    throw callingError(400, 138003, 'Duplicate call', 'A call is already ongoing with this contact.');
  }

  const sdpOffer = validateAndNormalizeSdp(input.sdp, 'offer');
  const call: StoredCall = {
    id: `wacid.${ctx.ids.nextOpaque('call')}`,
    business: phone.id,
    contact,
    direction: 'in',
    state: 'ringing',
    sdp_offer: sdpOffer,
    sdp_answer: null,
    pre_accept_sdp: null,
    started_at: ctx.clock.nowMs(),
    answered_at: null,
    ended_at: null,
    end_reason: null,
    duration_s: null,
    ...(input.deeplinkPayload ? { deeplink_payload: input.deeplinkPayload.slice(0, MAX_BIZ_OPAQUE_LENGTH) } : {}),
    ...(input.ctaPayload ? { cta_payload: input.ctaPayload.slice(0, MAX_BIZ_OPAQUE_LENGTH) } : {}),
    ring_timeout_ms: CALL_RING_TIMEOUT_MS,
  };
  saveCall(ctx, call);
  emitCallChanged(ctx, call);
  await grantAutomaticCallbackPermission(ctx, phone, contact, call.id);
  const deliveries = await sendCallConnectWebhook(ctx, phone, call);
  call.webhook_accepted = deliveries.length > 0 && deliveries.every((d) => d.status === 'delivered');
  call.webhook_status = deliveries.length > 0 ? deliveries[0]?.status : 'skipped';
  saveCall(ctx, call);
  emitCallChanged(ctx, call);
  return call;
}

export async function customerAnswerCall(ctx: SimContext, callId: string, sdp: string): Promise<StoredCall> {
  await tickCallTimeouts(ctx);
  const call = getCall(ctx, callId);
  if (!call) throw callingError(404, 100, `Call '${callId}' not found`);
  if (call.direction !== 'out') throw callingError(409, 100, 'Only business-initiated calls can be answered by the customer');
  if (call.state !== 'ringing') throw callingError(409, 100, `Cannot answer call in state '${call.state}'`);
  const phone = getPhoneObject(ctx, call.business);
  if (!phone) throw unknownObject(call.business);

  const normalizedAnswer = validateAndNormalizeSdp(sdp, 'answer');
  call.state = 'active';
  call.sdp_answer = normalizedAnswer;
  call.answered_at = ctx.clock.nowMs();
  saveCall(ctx, call);
  recordConnectedCall(ctx, phone, call.contact, true);
  emitCallChanged(ctx, call);
  // docs: calling/business-initiated-calls.md (connect webhook with SDP answer, then ACCEPTED status)
  await sendCallConnectWebhook(ctx, phone, call);
  await sendCallStatusWebhook(ctx, phone, call, 'ACCEPTED');
  return call;
}

export async function customerDeclineCall(ctx: SimContext, callId: string): Promise<StoredCall> {
  await tickCallTimeouts(ctx);
  const call = getCall(ctx, callId);
  if (!call) throw callingError(404, 100, `Call '${callId}' not found`);
  if (call.state !== 'ringing' && call.state !== 'connecting') {
    throw callingError(409, 100, `Cannot decline call in state '${call.state}'`);
  }
  const phone = getPhoneObject(ctx, call.business);
  if (!phone) throw unknownObject(call.business);

  call.state = 'ended';
  call.ended_at = ctx.clock.nowMs();
  call.end_reason = 'rejected';
  call.duration_s = null;
  saveCall(ctx, call);
  emitCallChanged(ctx, call);
  if (call.direction === 'out') {
    await recordUnansweredBusinessCall(ctx, phone, call.contact);
    await sendCallStatusWebhook(ctx, phone, call, 'REJECTED');
  }
  await sendCallTerminateWebhook(ctx, phone, call, 'COMPLETED');
  return call;
}

export async function customerHangupCall(ctx: SimContext, callId: string): Promise<StoredCall> {
  await tickCallTimeouts(ctx);
  const call = getCall(ctx, callId);
  if (!call) throw callingError(404, 100, `Call '${callId}' not found`);
  if (call.state === 'ended') {
    throw callingError(409, 100, 'Call has already ended');
  }
  const phone = getPhoneObject(ctx, call.business);
  if (!phone) throw unknownObject(call.business);

  const now = ctx.clock.nowMs();
  call.state = 'ended';
  call.ended_at = now;
  call.end_reason = 'customer_hangup';
  call.duration_s = call.answered_at !== null
    ? Math.max(0, Math.floor(now / 1000) - Math.floor(call.answered_at / 1000))
    : null;
  saveCall(ctx, call);
  emitCallChanged(ctx, call);
  await sendCallTerminateWebhook(ctx, phone, call, 'COMPLETED');
  return call;
}
