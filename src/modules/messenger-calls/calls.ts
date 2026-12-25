// Graph API handlers for POST /{page}/calls and POST /{page}/call_metrics.
// docs: business-messaging/messenger-platform/reference/page-calls.md
// docs: business-messaging/messenger-platform/calling/consumer2biz/accept-c2b-call.md
// docs: business-messaging/messenger-platform/calling/consumer2biz/reject-end-call.md
// docs: business-messaging/messenger-platform/calling/biz2consumer/initiate-call.md
// docs: business-messaging/messenger-platform/calling/videocalling.md
// docs: business-messaging/messenger-platform/calling/metrics.md
import { sdpHasVideo, validateAndNormalizeSdp } from '../../core/sdp.ts';
import type { OutgoingResponse, RequestContext, SimContext } from '../../core/types.ts';
import {
  clampCallsOnRewind,
  createInboundCustomerCall,
  customerAcceptCall,
  customerDeclineCall,
  customerHangupCall,
  customerMediaUpdate,
  deliverAnswerSdp,
  emitCallChanged,
  finishCall,
  recordDeliveryStatus,
  tickCallTimeouts,
} from './calls-control.ts';
import { getEffectivePermission } from './permissions.ts';
import { waitForBrowserSdpAnswer } from './sdp-bridge.ts';
import { isPageCallingEligible } from './settings.ts';
import {
  assertPageMessagingAccess,
  getCall,
  getCallSettings,
  getSimSettings,
  resolvePage,
  saveCall,
} from './store.ts';
import {
  END_CALL_REASONS,
  MAX_SDP_BYTES,
  MAX_TRACKS,
  METRICS_WINDOW_MS,
  VALID_TRACK_LABELS,
  VALID_TRACK_STATUSES,
  isNonEmptyString,
  isRecord,
  msgrCallError,
  parseJsonParam,
  type StoredMessengerCall,
} from './types.ts';
import { emitCallStatusWebhook } from './webhooks.ts';

export {
  clampCallsOnRewind,
  createInboundCustomerCall,
  customerAcceptCall,
  customerDeclineCall,
  customerHangupCall,
  customerMediaUpdate,
  deliverAnswerSdp,
  tickCallTimeouts,
};

function assertMessengerPlatform(params: Record<string, unknown>): void {
  if (params.platform === undefined || params.platform === null || params.platform === '') return;
  const platform = String(params.platform).trim().toLowerCase();
  if (platform !== 'messenger') {
    throw msgrCallError(400, 100, `(#100) Param platform must be 'messenger' - got '${platform}'.`);
  }
}

function extractOfferSdp(params: Record<string, unknown>): string {
  const rawSession = parseJsonParam(params.session, 'session');
  if (!isRecord(rawSession)) {
    throw msgrCallError(400, 100, '(#100) The parameter session is required.');
  }
  const sdpType = typeof rawSession.sdp_type === 'string' ? rawSession.sdp_type.trim().toLowerCase() : '';
  if (sdpType !== 'offer') {
    throw msgrCallError(400, 100, `(#100) session.sdp_type must be 'offer' - got '${sdpType || 'missing'}'.`);
  }
  return validateAndNormalizeSdp(rawSession.sdp, 'offer', {
    maxBytes: MAX_SDP_BYTES,
    requireCandidates: false,
    stripTrickle: false,
    ensureDtmf8000: false,
    stripDtmf48000: false,
    onError: (details) => {
      throw msgrCallError(400, 100, '(#100) Invalid connection info (SDP)', undefined, details);
    },
  });
}

function assertCallOwner(ctx: RequestContext, call: StoredMessengerCall): void {
  const appId = ctx.app?.id ?? ctx.token?.appId ?? null;
  if (call.owner_app_id && appId && call.owner_app_id !== appId) {
    throw msgrCallError(403, 200, '(#200) Calling app is not call owner.');
  }
}

function requireCall(ctx: SimContext, pageId: string, callIdRaw: unknown): StoredMessengerCall {
  const callId = isNonEmptyString(callIdRaw) ? callIdRaw.trim() : '';
  if (!callId) throw msgrCallError(400, 100, '(#100) The parameter call_id is required.');
  const call = getCall(ctx, callId);
  if (!call || call.business !== pageId) {
    throw msgrCallError(400, 100, `(#100) Invalid call_id '${callId}'.`);
  }
  return call;
}

function validateTracks(raw: unknown): boolean | null {
  if (raw === undefined || raw === null) return null;
  const parsed = parseJsonParam(raw, 'tracks');
  if (!Array.isArray(parsed)) throw msgrCallError(400, 100, '(#100) tracks must be an array.');
  if (parsed.length > MAX_TRACKS) throw msgrCallError(400, 100, `(#100) tracks allows at most ${MAX_TRACKS} items.`);
  let videoEnabled: boolean | null = null;
  for (const item of parsed) {
    if (!isRecord(item)) throw msgrCallError(400, 100, '(#100) Each track must be an object.');
    if (!isNonEmptyString(item.msid)) throw msgrCallError(400, 100, '(#100) Each track requires a non-empty msid.');
    const label = isNonEmptyString(item.label) ? item.label.trim().toLowerCase() : '';
    if (!VALID_TRACK_LABELS.has(label)) throw msgrCallError(400, 100, `(#100) Invalid track label '${label}'.`);
    const status = isNonEmptyString(item.status) ? item.status.trim().toLowerCase() : '';
    if (!VALID_TRACK_STATUSES.has(status)) throw msgrCallError(400, 100, `(#100) Invalid track status '${status}'.`);
    if (label === 'default_video') videoEnabled = status === 'enabled';
  }
  return videoEnabled;
}

function parseVersionInt(raw: unknown, name: string): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) return raw;
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) return Number.parseInt(raw.trim(), 10);
  throw msgrCallError(400, 100, `(#100) Param ${name} must be a non-negative integer.`);
}

export async function handleCallsPost(
  ctx: RequestContext,
  params: Record<string, string>,
): Promise<OutgoingResponse> {
  await tickCallTimeouts(ctx);
  const page = resolvePage(ctx, params.pageId ?? 'me');
  assertPageMessagingAccess(ctx, page);
  assertMessengerPlatform(ctx.req.params);
  const action = isNonEmptyString(ctx.req.params.action) ? ctx.req.params.action.trim().toLowerCase() : '';
  if (!action) throw msgrCallError(400, 100, '(#100) The parameter action is required.');
  if (action === 'connect') return handleConnect(ctx, page.id);
  if (action === 'accept') return handleAccept(ctx, page.id);
  if (action === 'reject') return handleReject(ctx, page.id);
  if (action === 'terminate') return handleTerminate(ctx, page.id);
  if (action === 'media_update') return handleMediaUpdate(ctx, page.id);
  throw msgrCallError(400, 100, `(#100) Param action must be one of {accept, connect, media_update, reject, terminate} - got "${action}".`);
}

async function handleConnect(ctx: RequestContext, pageId: string): Promise<OutgoingResponse> {
  const elig = isPageCallingEligible(ctx, pageId);
  if (!elig.eligible) throw msgrCallError(400, 100, `(#100) Page is not eligible for Messenger Calling (${elig.reason}).`);
  const settings = getCallSettings(ctx, pageId);
  if (!settings.audio_enabled) throw msgrCallError(400, 100, '(#100) Audio calling is not enabled for this Page.');
  const to = isNonEmptyString(ctx.req.params.to) ? ctx.req.params.to.trim() : '';
  if (!to) throw msgrCallError(400, 100, '(#100) The parameter to is required.');
  const offerSdp = extractOfferSdp(ctx.req.params);
  if (!getEffectivePermission(ctx, pageId, to).hasPermission) {
    throw msgrCallError(400, 100, '(#100) Consumer has not given permission to call.');
  }
  const sim = getSimSettings(ctx, pageId);
  const call: StoredMessengerCall = {
    id: `c_${ctx.ids.nextId()}`,
    business: pageId,
    contact: to,
    direction: 'out',
    state: 'ringing',
    owner_app_id: ctx.app?.id ?? ctx.token?.appId ?? null,
    video: sdpHasVideo(offerSdp) && settings.video_enabled,
    muted: false,
    media: false,
    version: 0,
    pending: null,
    sdp_offer: offerSdp,
    sdp_answer: null,
    sdp_renegotiation: null,
    started_at: ctx.clock.nowMs(),
    answered_at: null,
    ended_at: null,
    end_reason: null,
    terminate_status: null,
    duration_s: 0,
    ring_timeout_ms: sim.ring_timeout_ms,
    metrics_submitted: false,
  };
  saveCall(ctx, call);
  const wait = waitForBrowserSdpAnswer(ctx, call, 'connect', offerSdp, (requestId) => {
    call.pending = { request_id: requestId, kind: 'connect', sdp_offer: offerSdp };
    saveCall(ctx, call);
    emitCallChanged(ctx, call);
  });
  const answer = await wait.promise;
  const latest = getCall(ctx, call.id) ?? call;
  latest.pending = null;
  latest.sdp_answer = answer.sdp;
  latest.media = answer.media;
  if (answer.sdp_renegotiation) latest.sdp_renegotiation = answer.sdp_renegotiation;
  saveCall(ctx, latest);
  if (latest.state !== 'ended') {
    recordDeliveryStatus(latest, await emitCallStatusWebhook(ctx, latest, 'ringing'));
    saveCall(ctx, latest);
  }
  emitCallChanged(ctx, latest);
  return {
    status: 200,
    body: { success: true, id: latest.id, session: { sdp_response: { sdp_type: 'answer', sdp: answer.sdp } } },
  };
}

async function handleAccept(ctx: RequestContext, pageId: string): Promise<OutgoingResponse> {
  const call = requireCall(ctx, pageId, ctx.req.params.call_id);
  assertCallOwner(ctx, call);
  if (call.direction !== 'in') throw msgrCallError(400, 100, '(#100) Cannot accept a business-initiated call.');
  if (call.state === 'ended') throw msgrCallError(400, 100, '(#100) Cannot accept a failed or terminated call.');
  if (call.state === 'active' || call.state === 'connecting') throw msgrCallError(400, 100, '(#100) Call already accepted.');
  const offerSdp = extractOfferSdp(ctx.req.params);
  call.state = 'connecting';
  call.owner_app_id = call.owner_app_id ?? ctx.app?.id ?? ctx.token?.appId ?? null;
  call.sdp_offer = offerSdp;
  saveCall(ctx, call);
  const wait = waitForBrowserSdpAnswer(ctx, call, 'accept', offerSdp, (requestId) => {
    call.pending = { request_id: requestId, kind: 'accept', sdp_offer: offerSdp };
    saveCall(ctx, call);
    emitCallChanged(ctx, call);
  });
  const answer = await wait.promise;
  const latest = getCall(ctx, call.id) ?? call;
  latest.pending = null;
  if (latest.state === 'ended') {
    saveCall(ctx, latest);
    emitCallChanged(ctx, latest);
    throw msgrCallError(400, 100, '(#100) Cannot accept a failed or terminated call.');
  }
  latest.state = 'active';
  latest.answered_at = ctx.clock.nowMs();
  latest.sdp_answer = answer.sdp;
  latest.media = answer.media;
  if (answer.sdp_renegotiation) latest.sdp_renegotiation = answer.sdp_renegotiation;
  saveCall(ctx, latest);
  emitCallChanged(ctx, latest);
  const session: Record<string, unknown> = { sdp_response: { sdp_type: 'answer', sdp: answer.sdp } };
  if (answer.sdp_renegotiation) session.sdp_renegotiation = { sdp_type: 'offer', sdp: answer.sdp_renegotiation };
  return { status: 200, body: { success: true, session } };
}

async function handleReject(ctx: RequestContext, pageId: string): Promise<OutgoingResponse> {
  const call = requireCall(ctx, pageId, ctx.req.params.call_id);
  assertCallOwner(ctx, call);
  if (call.direction !== 'in') throw msgrCallError(400, 100, '(#100) Cannot reject a business-initiated call.');
  if (call.state === 'ended') throw msgrCallError(400, 100, '(#100) Call already rejected or terminated.');
  if (call.state === 'active') throw msgrCallError(400, 100, '(#100) Cannot reject an active call; use terminate.');
  await finishCall(ctx, call, 'business_rejected', 'Completed', true);
  return { status: 200, body: { success: true } };
}

async function handleTerminate(ctx: RequestContext, pageId: string): Promise<OutgoingResponse> {
  const call = requireCall(ctx, pageId, ctx.req.params.call_id);
  assertCallOwner(ctx, call);
  if (call.state === 'ended') throw msgrCallError(400, 100, '(#100) Call already terminated.');
  await finishCall(ctx, call, 'business_hangup', 'Completed', call.answered_at !== null);
  return { status: 200, body: { success: true } };
}

async function handleMediaUpdate(ctx: RequestContext, pageId: string): Promise<OutgoingResponse> {
  const call = requireCall(ctx, pageId, ctx.req.params.call_id);
  assertCallOwner(ctx, call);
  if (call.state === 'ended') throw msgrCallError(400, 100, '(#100) Cannot update a terminated call.');
  const fromVersion = parseVersionInt(ctx.req.params.from_version, 'from_version');
  const toVersion = parseVersionInt(ctx.req.params.to_version, 'to_version');
  if (fromVersion !== call.version) {
    throw msgrCallError(400, 100, `(#100) Conflicting media version: expected from_version ${call.version}, got ${fromVersion}.`);
  }
  if (toVersion <= fromVersion) {
    throw msgrCallError(400, 100, `(#100) to_version (${toVersion}) must be greater than from_version (${fromVersion}).`);
  }
  const tracksVideo = validateTracks(ctx.req.params.tracks);
  const offerSdp = extractOfferSdp(ctx.req.params);
  call.version = toVersion;
  if (tracksVideo !== null) call.video = tracksVideo;
  else if (sdpHasVideo(offerSdp)) call.video = true;
  saveCall(ctx, call);
  const wait = waitForBrowserSdpAnswer(ctx, call, 'media_update', offerSdp, (requestId) => {
    call.pending = { request_id: requestId, kind: 'media_update', sdp_offer: offerSdp };
    saveCall(ctx, call);
    emitCallChanged(ctx, call);
  });
  const answer = await wait.promise;
  const latest = getCall(ctx, call.id) ?? call;
  latest.pending = null;
  latest.sdp_answer = answer.sdp;
  latest.media = answer.media;
  if (answer.sdp_renegotiation) latest.sdp_renegotiation = answer.sdp_renegotiation;
  saveCall(ctx, latest);
  emitCallChanged(ctx, latest);
  const session: Record<string, unknown> = { sdp_response: { sdp_type: 'answer', sdp: answer.sdp } };
  if (answer.sdp_renegotiation) session.sdp_renegotiation = { sdp_type: 'offer', sdp: answer.sdp_renegotiation };
  return { status: 200, body: { success: true, session } };
}

export function handleCallMetricsPost(
  ctx: RequestContext,
  params: Record<string, string>,
): OutgoingResponse {
  const page = resolvePage(ctx, params.pageId ?? 'me');
  assertPageMessagingAccess(ctx, page);
  const elig = isPageCallingEligible(ctx, page.id);
  if (!elig.eligible) throw msgrCallError(400, 100, `(#100) Page is not eligible for Messenger Calling (${elig.reason}).`);
  assertMessengerPlatform(ctx.req.params);
  const call = requireCall(ctx, page.id, ctx.req.params.call_id);
  assertCallOwner(ctx, call);
  if (call.state !== 'ended' || call.ended_at === null) {
    throw msgrCallError(400, 100, '(#100) Cannot submit metrics while call is still in progress.');
  }
  if (ctx.clock.nowMs() > call.ended_at + METRICS_WINDOW_MS) {
    throw msgrCallError(400, 100, '(#100) Metrics submitted outside of 24-hour submission window.');
  }
  if (call.metrics_submitted) {
    throw msgrCallError(400, 100, '(#100) Metrics have already been submitted for this call.');
  }
  const reason = isNonEmptyString(ctx.req.params.end_call_reason) ? ctx.req.params.end_call_reason.trim() : '';
  if (!END_CALL_REASONS.has(reason)) {
    throw msgrCallError(400, 100, `(#100) Invalid end_call_reason '${reason}'.`);
  }
  call.metrics_submitted = true;
  saveCall(ctx, call);
  return { status: 200, body: { success: true } };
}
