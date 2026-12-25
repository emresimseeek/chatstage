// Control API under /_sim/messenger-calls/* matching docs/control-api.md.
import { GraphError } from '../../core/errors.ts';
import type { OutgoingResponse, RequestContext, Route } from '../../core/types.ts';
import {
  createInboundCustomerCall,
  customerAcceptCall,
  customerDeclineCall,
  customerHangupCall,
  customerMediaUpdate,
  deliverAnswerSdp,
  tickCallTimeouts,
} from './calls.ts';
import { getEffectivePermission, setPermissionFromControl } from './permissions.ts';
import { isPageCallingEligible, isWithinCallHours } from './settings.ts';
import { getCall, getCallSettings, getSimSettings, listCalls, saveSimSettings } from './store.ts';
import {
  AVAILABLE_COUNTRIES,
  MAX_LIST_LIMIT,
  controlError,
  isNonEmptyString,
  toPublicCall,
  type PermissionControlState,
} from './types.ts';

function toControlErr(err: unknown): OutgoingResponse {
  if (err instanceof GraphError) {
    return controlError(err.status === 401 ? 400 : err.status, `err_${err.code}`, err.message);
  }
  return controlError(400, 'messenger_calls_error', err instanceof Error ? err.message : 'Unexpected error');
}

async function handleCreateCall(ctx: RequestContext): Promise<OutgoingResponse> {
  try {
    const business = isNonEmptyString(ctx.req.params.business) ? ctx.req.params.business.trim() : '';
    const contact = isNonEmptyString(ctx.req.params.contact) ? ctx.req.params.contact.trim() : '';
    if (!business || !contact) return controlError(400, 'invalid_parameter', 'business and contact are required');
    const call = await createInboundCustomerCall(ctx, {
      business,
      contact,
      video: ctx.req.params.video === true,
    });
    return { status: 201, body: toPublicCall(call) };
  } catch (err) {
    return toControlErr(err);
  }
}

async function handleListCalls(ctx: RequestContext): Promise<OutgoingResponse> {
  await tickCallTimeouts(ctx);
  const business = ctx.req.query.get('business');
  const contact = ctx.req.query.get('contact');
  const state = ctx.req.query.get('state');
  const rawLimit = Number.parseInt(ctx.req.query.get('limit') ?? '50', 10);
  const limit = Math.max(1, Math.min(Number.isFinite(rawLimit) ? rawLimit : 50, MAX_LIST_LIMIT));
  const rawOffset = Number.parseInt(ctx.req.query.get('cursor') ?? '0', 10);
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;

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

function handleAnswerSdp(ctx: RequestContext, params: Record<string, string>): OutgoingResponse {
  try {
    const requestId = isNonEmptyString(ctx.req.params.request_id) ? ctx.req.params.request_id.trim() : '';
    const sdp = isNonEmptyString(ctx.req.params.sdp) ? ctx.req.params.sdp : '';
    if (!requestId || !sdp) {
      return controlError(400, 'invalid_parameter', 'request_id and sdp are required');
    }
    const reneg = isNonEmptyString(ctx.req.params.sdp_renegotiation) ? ctx.req.params.sdp_renegotiation : undefined;
    const call = deliverAnswerSdp(ctx, params.id ?? '', requestId, sdp, reneg);
    return { status: 200, body: toPublicCall(call) };
  } catch (err) {
    return toControlErr(err);
  }
}

async function handleAccept(ctx: RequestContext, params: Record<string, string>): Promise<OutgoingResponse> {
  try {
    const call = await customerAcceptCall(ctx, params.id ?? '', {
      ...(isNonEmptyString(ctx.req.params.sdp_renegotiation) ? { sdp_renegotiation: ctx.req.params.sdp_renegotiation } : {}),
      ...(typeof ctx.req.params.video === 'boolean' ? { video: ctx.req.params.video } : {}),
    });
    return { status: 200, body: toPublicCall(call) };
  } catch (err) {
    return toControlErr(err);
  }
}

async function handleMedia(ctx: RequestContext, params: Record<string, string>): Promise<OutgoingResponse> {
  try {
    const sdpReneg = isNonEmptyString(ctx.req.params.sdp_renegotiation) ? ctx.req.params.sdp_renegotiation : '';
    if (!sdpReneg) return controlError(400, 'invalid_parameter', 'sdp_renegotiation is required');
    const call = await customerMediaUpdate(ctx, params.id ?? '', {
      sdp_renegotiation: sdpReneg,
      ...(typeof ctx.req.params.video === 'boolean' ? { video: ctx.req.params.video } : {}),
      ...(typeof ctx.req.params.muted === 'boolean' ? { muted: ctx.req.params.muted } : {}),
    });
    return { status: 200, body: toPublicCall(call) };
  } catch (err) {
    return toControlErr(err);
  }
}

async function handleDecline(ctx: RequestContext, params: Record<string, string>): Promise<OutgoingResponse> {
  try {
    const call = await customerDeclineCall(ctx, params.id ?? '');
    return { status: 200, body: toPublicCall(call) };
  } catch (err) {
    return toControlErr(err);
  }
}

async function handleHangup(ctx: RequestContext, params: Record<string, string>): Promise<OutgoingResponse> {
  try {
    const call = await customerHangupCall(ctx, params.id ?? '');
    return { status: 200, body: toPublicCall(call) };
  } catch (err) {
    return toControlErr(err);
  }
}

async function handleTick(ctx: RequestContext): Promise<OutgoingResponse> {
  const expired = await tickCallTimeouts(ctx);
  return { status: 200, body: { expired } };
}

function handleGetState(ctx: RequestContext, params: Record<string, string>): OutgoingResponse {
  const business = params.business ?? '';
  const contact = params.contact ?? '';
  const elig = isPageCallingEligible(ctx, business);
  const settings = getCallSettings(ctx, business);
  const within = isWithinCallHours(ctx, settings);
  const { perm } = getEffectivePermission(ctx, business, contact);
  let reason: string | null = elig.reason;
  if (!reason && !settings.audio_enabled) reason = 'audio_disabled';
  if (!reason && !settings.icon_enabled) reason = 'icon_hidden';
  if (!reason && !within) reason = 'outside_call_hours';
  const canCall = elig.eligible && settings.audio_enabled && settings.icon_enabled && within;
  return {
    status: 200,
    body: {
      feature_enabled: elig.eligible,
      icon_enabled: settings.icon_enabled,
      within_call_hours: within,
      can_call: canCall,
      reason,
      permission: { state: perm.state, until: perm.until },
    },
  };
}

async function handleSetPermission(ctx: RequestContext, params: Record<string, string>): Promise<OutgoingResponse> {
  const business = params.business ?? '';
  const contact = params.contact ?? '';
  const rawState = isNonEmptyString(ctx.req.params.state) ? ctx.req.params.state.trim().toLowerCase() : '';
  if (rawState !== 'none' && rawState !== 'temporary' && rawState !== 'permanent' && rawState !== 'declined') {
    return controlError(400, 'invalid_parameter', 'state must be one of none, temporary, permanent, declined');
  }
  const until = typeof ctx.req.params.until === 'number' && Number.isFinite(ctx.req.params.until)
    ? ctx.req.params.until
    : null;
  const perm = await setPermissionFromControl(ctx, business, contact, rawState as PermissionControlState, until);
  return { status: 200, body: { state: perm.state, until: perm.until } };
}

function handleGetSimSettings(ctx: RequestContext, params: Record<string, string>): OutgoingResponse {
  const settings = getSimSettings(ctx, params.business ?? '');
  return { status: 200, body: { ...settings, supported_country: AVAILABLE_COUNTRIES.has(settings.country) } };
}

function handlePostSimSettings(ctx: RequestContext, params: Record<string, string>): OutgoingResponse {
  const business = params.business ?? '';
  const current = getSimSettings(ctx, business);
  if (typeof ctx.req.params.feature_enabled === 'boolean') {
    current.feature_enabled = ctx.req.params.feature_enabled;
  }
  if (isNonEmptyString(ctx.req.params.country)) {
    current.country = ctx.req.params.country.trim();
  }
  if (typeof ctx.req.params.ring_timeout_ms === 'number' && Number.isFinite(ctx.req.params.ring_timeout_ms)) {
    if (ctx.req.params.ring_timeout_ms < 100) {
      return controlError(400, 'invalid_parameter', 'ring_timeout_ms must be >= 100');
    }
    current.ring_timeout_ms = Math.round(ctx.req.params.ring_timeout_ms);
  }
  saveSimSettings(ctx, business, current);
  return { status: 200, body: { ...current, supported_country: AVAILABLE_COUNTRIES.has(current.country) } };
}

export const messengerCallsControlRoutes: Route[] = [
  { method: 'POST', pattern: '/calls', handler: handleCreateCall },
  { method: 'POST', pattern: '/calls/tick', handler: handleTick },
  { method: 'GET', pattern: '/calls', handler: handleListCalls },
  { method: 'GET', pattern: '/calls/:id', handler: handleGetCall },
  { method: 'POST', pattern: '/calls/:id/answer-sdp', handler: handleAnswerSdp },
  { method: 'POST', pattern: '/calls/:id/accept', handler: handleAccept },
  { method: 'POST', pattern: '/calls/:id/media', handler: handleMedia },
  { method: 'POST', pattern: '/calls/:id/decline', handler: handleDecline },
  { method: 'POST', pattern: '/calls/:id/hangup', handler: handleHangup },
  { method: 'GET', pattern: '/state/:business/:contact', handler: handleGetState },
  { method: 'POST', pattern: '/permissions/:business/:contact', handler: handleSetPermission },
  { method: 'GET', pattern: '/settings/:business', handler: handleGetSimSettings },
  { method: 'POST', pattern: '/settings/:business', handler: handlePostSimSettings },
];
