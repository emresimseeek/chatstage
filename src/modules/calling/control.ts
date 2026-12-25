// Control API under /_sim/calling/* matching docs/control-api.md.
import { GraphError } from '../../core/errors.ts';
import type { OutgoingResponse, RequestContext, Route } from '../../core/types.ts';
import {
  createInboundUserCall,
  customerAnswerCall,
  customerDeclineCall,
  customerHangupCall,
  tickCallTimeouts,
} from './calls.ts';
import { recordPermissionRequest, resolveContactKey, setPermissionStateFromControl } from './permissions.ts';
import { getActiveRestrictions } from './settings.ts';
import {
  getCall,
  getCallingSettings,
  getPermission,
  getPhoneObject,
  listCalls,
  readPhoneSettingsEnvelope,
  savePhoneSettingsEnvelope,
} from './store.ts';
import {
  DAY_MS,
  MAX_LIST_LIMIT,
  WEEK_MS,
  controlError,
  isNonEmptyString,
  toPublicCall,
  type CallPermissionState,
  type CallingRestriction,
} from './types.ts';
import { sendAccountRestrictionWebhook, sendAccountViolationWebhook } from './webhooks.ts';

function toControlResponse(err: unknown): OutgoingResponse {
  if (err instanceof GraphError) {
    const status = err.status === 401 ? 400 : err.status;
    return controlError(status, `err_${err.code}`, err.message);
  }
  const message = err instanceof Error ? err.message : 'Unexpected calling error';
  return controlError(400, 'calling_error', message);
}

async function handleCreateCall(ctx: RequestContext): Promise<OutgoingResponse> {
  try {
    const business = isNonEmptyString(ctx.req.params.business) ? ctx.req.params.business.trim() : '';
    const contact = isNonEmptyString(ctx.req.params.contact) ? ctx.req.params.contact.trim() : '';
    const sdp = isNonEmptyString(ctx.req.params.sdp) ? ctx.req.params.sdp : '';
    const phone = business ? getPhoneObject(ctx, business) : null;
    const isSipSdes = phone !== null
      && getCallingSettings(phone).sip.status === 'ENABLED'
      && getCallingSettings(phone).srtp_key_exchange_protocol === 'SDES';
    if (!business || !contact || (!sdp && !isSipSdes)) {
      return controlError(400, 'invalid_parameter', 'business, contact, and sdp are required');
    }
    const call = await createInboundUserCall(ctx, {
      business,
      contact,
      sdp,
      ...(isNonEmptyString(ctx.req.params.deeplink_payload) ? { deeplinkPayload: ctx.req.params.deeplink_payload } : {}),
      ...(isNonEmptyString(ctx.req.params.cta_payload) ? { ctaPayload: ctx.req.params.cta_payload } : {}),
    });
    return { status: 201, body: toPublicCall(call) };
  } catch (err) {
    return toControlResponse(err);
  }
}

async function handleAnswerCall(ctx: RequestContext, params: Record<string, string>): Promise<OutgoingResponse> {
  try {
    const callId = params.id ?? '';
    const existing = getCall(ctx, callId);
    const sdp = isNonEmptyString(ctx.req.params.sdp) ? ctx.req.params.sdp : '';
    const isSipSdes = existing?.signaling === 'SIP' && existing.key_exchange === 'SDES';
    if (!sdp && !isSipSdes) return controlError(400, 'invalid_parameter', 'sdp is required');
    const sourceRaw = typeof ctx.req.params.source === 'string' ? ctx.req.params.source : '';
    const source = sourceRaw === 'silence' || sourceRaw === 'tone' ? sourceRaw : undefined;
    const call = await customerAnswerCall(ctx, callId, sdp, source);
    return { status: 200, body: toPublicCall(call) };
  } catch (err) {
    return toControlResponse(err);
  }
}

async function handleDeclineCall(ctx: RequestContext, params: Record<string, string>): Promise<OutgoingResponse> {
  try {
    const call = await customerDeclineCall(ctx, params.id ?? '');
    return { status: 200, body: toPublicCall(call) };
  } catch (err) {
    return toControlResponse(err);
  }
}

async function handleHangupCall(ctx: RequestContext, params: Record<string, string>): Promise<OutgoingResponse> {
  try {
    const call = await customerHangupCall(ctx, params.id ?? '');
    return { status: 200, body: toPublicCall(call) };
  } catch (err) {
    return toControlResponse(err);
  }
}

async function handleListCalls(ctx: RequestContext): Promise<OutgoingResponse> {
  await tickCallTimeouts(ctx);
  const business = ctx.req.query.get('business');
  const contact = ctx.req.query.get('contact');
  const state = ctx.req.query.get('state');
  const rawLimit = Number.parseInt(ctx.req.query.get('limit') ?? '50', 10);
  const limit = Math.max(1, Math.min(Number.isFinite(rawLimit) ? rawLimit : 50, MAX_LIST_LIMIT));
  const cursorRaw = Number.parseInt(ctx.req.query.get('cursor') ?? '0', 10);
  const offset = Number.isFinite(cursorRaw) && cursorRaw >= 0 ? cursorRaw : 0;

  let calls = listCalls(ctx);
  if (business) calls = calls.filter((c) => c.business === business);
  if (contact) calls = calls.filter((c) => c.contact === contact);
  if (state) calls = calls.filter((c) => c.state === state);

  const page = calls.slice(offset, offset + limit).map(toPublicCall);
  const next = offset + limit < calls.length ? String(offset + limit) : null;
  return { status: 200, body: { data: page, next } };
}

async function handleGetCall(ctx: RequestContext, params: Record<string, string>): Promise<OutgoingResponse> {
  await tickCallTimeouts(ctx);
  const call = getCall(ctx, params.id ?? '');
  if (!call) return controlError(404, 'not_found', `Call '${params.id ?? ''}' not found`);
  return { status: 200, body: toPublicCall(call) };
}

function handleGetPermissionControl(ctx: RequestContext, params: Record<string, string>): OutgoingResponse {
  try {
    const business = params.business ?? '';
    const phone = getPhoneObject(ctx, business);
    if (!phone) return controlError(404, 'not_found', `Phone number '${business}' not found`);
    const contact = resolveContactKey(ctx, params.contact);
    const perm = getPermission(ctx, business, contact);
    const nowMs = ctx.clock.nowMs();
    const expired = perm.state === 'temporary' && perm.until !== null && perm.until <= ctx.clock.nowSeconds();
    return {
      status: 200,
      body: {
        state: expired ? 'none' : perm.state,
        until: expired ? null : perm.until,
        unanswered_count: perm.unanswered_count,
        request_count_24h: perm.request_timestamps.filter((t) => t >= nowMs - DAY_MS).length,
        request_count_7d: perm.request_timestamps.filter((t) => t >= nowMs - WEEK_MS).length,
        connected_calls_24h: perm.connected_call_timestamps.filter((t) => t >= nowMs - DAY_MS).length,
      },
    };
  } catch (err) {
    return toControlResponse(err);
  }
}

async function handleSetPermissionControl(ctx: RequestContext, params: Record<string, string>): Promise<OutgoingResponse> {
  try {
    const business = params.business ?? '';
    const phone = getPhoneObject(ctx, business);
    if (!phone) return controlError(404, 'not_found', `Phone number '${business}' not found`);
    const contact = resolveContactKey(ctx, params.contact);
    const stateRaw = typeof ctx.req.params.state === 'string' ? ctx.req.params.state : '';
    if (stateRaw !== 'none' && stateRaw !== 'temporary' && stateRaw !== 'permanent') {
      return controlError(400, 'invalid_parameter', 'state must be none, temporary, or permanent');
    }
    const until = typeof ctx.req.params.until === 'number' ? ctx.req.params.until : null;
    const contextId = isNonEmptyString(ctx.req.params.context_id) ? ctx.req.params.context_id : undefined;
    const saved = await setPermissionStateFromControl(ctx, phone, contact, stateRaw as CallPermissionState, until, contextId);
    return { status: 200, body: { state: saved.state, until: saved.until } };
  } catch (err) {
    return toControlResponse(err);
  }
}

function handleRecordPermissionRequestControl(ctx: RequestContext, params: Record<string, string>): OutgoingResponse {
  try {
    const business = params.business ?? '';
    const phone = getPhoneObject(ctx, business);
    if (!phone) return controlError(404, 'not_found', `Phone number '${business}' not found`);
    const contact = resolveContactKey(ctx, params.contact);
    const saved = recordPermissionRequest(ctx, phone, contact);
    const nowMs = ctx.clock.nowMs();
    return {
      status: 200,
      body: {
        ok: true,
        request_count_24h: saved.request_timestamps.filter((t) => t >= nowMs - DAY_MS).length,
        request_count_7d: saved.request_timestamps.filter((t) => t >= nowMs - WEEK_MS).length,
      },
    };
  } catch (err) {
    return toControlResponse(err);
  }
}

async function handleTickControl(ctx: RequestContext): Promise<OutgoingResponse> {
  const expired = await tickCallTimeouts(ctx);
  return { status: 200, body: { expired: expired.map(toPublicCall) } };
}

async function handleSetRestrictionControl(ctx: RequestContext, params: Record<string, string>): Promise<OutgoingResponse> {
  const business = params.business ?? '';
  const phone = getPhoneObject(ctx, business);
  if (!phone) return controlError(404, 'not_found', `Phone number '${business}' not found`);
  const typeRaw = isNonEmptyString(ctx.req.params.type) ? ctx.req.params.type : '';
  const allowedTypes = [
    'RESTRICTED_BUSINESS_INITIATED_CALLING',
    'RESTRICTED_USER_INITIATED_CALLING',
    'RESTRICTED_USER_INITIATED_CALLING_CALL_BUTTON_HIDDEN',
  ];
  if (!allowedTypes.includes(typeRaw)) {
    return controlError(400, 'invalid_parameter', `type must be one of: ${allowedTypes.join(', ')}`);
  }
  const reason = isNonEmptyString(ctx.req.params.reason)
    ? ctx.req.params.reason
    : 'Calling capability temporarily disabled due to high negative feedback from users.';
  const expiration = typeof ctx.req.params.expiration === 'number'
    ? Math.floor(ctx.req.params.expiration)
    : ctx.clock.nowSeconds() + 7 * 24 * 60 * 60;
  const envelope = readPhoneSettingsEnvelope(phone);
  const calling = getCallingSettings(phone);
  const others = getActiveRestrictions(ctx, calling).filter((r) => r.type !== typeRaw);
  const nextEntry: CallingRestriction = {
    type: typeRaw as CallingRestriction['type'],
    reason,
    expiration,
  };
  const nextList = [...others, nextEntry];
  const rawCalling = envelope.calling && typeof envelope.calling === 'object' && !Array.isArray(envelope.calling)
    ? { ...(envelope.calling as Record<string, unknown>) }
    : {};
  rawCalling.restrictions = { restrictions_list: nextList };
  envelope.calling = rawCalling;
  savePhoneSettingsEnvelope(ctx, phone, envelope);
  await sendAccountRestrictionWebhook(ctx, phone, nextList);
  return { status: 200, body: { restrictions_list: nextList } };
}

function handleClearRestrictionControl(ctx: RequestContext, params: Record<string, string>): OutgoingResponse {
  const business = params.business ?? '';
  const phone = getPhoneObject(ctx, business);
  if (!phone) return controlError(404, 'not_found', `Phone number '${business}' not found`);
  const envelope = readPhoneSettingsEnvelope(phone);
  const calling = getCallingSettings(phone);
  const nextList = getActiveRestrictions(ctx, calling).filter((r) => r.type !== params.type);
  const rawCalling = envelope.calling && typeof envelope.calling === 'object' && !Array.isArray(envelope.calling)
    ? { ...(envelope.calling as Record<string, unknown>) }
    : {};
  rawCalling.restrictions = { restrictions_list: nextList };
  envelope.calling = rawCalling;
  savePhoneSettingsEnvelope(ctx, phone, envelope);
  return { status: 200, body: { restrictions_list: nextList } };
}

async function handleSendViolationControl(ctx: RequestContext, params: Record<string, string>): Promise<OutgoingResponse> {
  const business = params.business ?? '';
  const phone = getPhoneObject(ctx, business);
  if (!phone) return controlError(404, 'not_found', `Phone number '${business}' not found`);
  const violationType = isNonEmptyString(ctx.req.params.violation_type) ? ctx.req.params.violation_type : 'LOW_BUSINESS_INITIATED_CALLING_QUALITY';
  const remediation = isNonEmptyString(ctx.req.params.remediation) ? ctx.req.params.remediation : undefined;
  await sendAccountViolationWebhook(ctx, phone, violationType, remediation);
  return { status: 200, body: { ok: true, violation_type: violationType } };
}

export const callingControlRoutes: Route[] = [
  { method: 'POST', pattern: '/calls', handler: handleCreateCall },
  { method: 'POST', pattern: '/calls/tick', handler: handleTickControl },
  { method: 'GET', pattern: '/calls', handler: handleListCalls },
  { method: 'GET', pattern: '/calls/:id', handler: handleGetCall },
  { method: 'POST', pattern: '/calls/:id/answer', handler: handleAnswerCall },
  { method: 'POST', pattern: '/calls/:id/decline', handler: handleDeclineCall },
  { method: 'POST', pattern: '/calls/:id/hangup', handler: handleHangupCall },
  { method: 'GET', pattern: '/permissions/:business/:contact', handler: handleGetPermissionControl },
  { method: 'POST', pattern: '/permissions/:business/:contact', handler: handleSetPermissionControl },
  { method: 'POST', pattern: '/permissions/:business/:contact/request', handler: handleRecordPermissionRequestControl },
  { method: 'POST', pattern: '/restrictions/:business', handler: handleSetRestrictionControl },
  { method: 'DELETE', pattern: '/restrictions/:business/:type', handler: handleClearRestrictionControl },
  { method: 'POST', pattern: '/violations/:business', handler: handleSendViolationControl },
];
