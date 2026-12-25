// Shared call lifecycle helpers and control-plane call actions for Messenger Calling.
import type { SimContext, WebhookDelivery } from '../../core/types.ts';
import { grantImplicitPermission } from './permissions.ts';
import { cancelPendingWaitersForCall, resolveBrowserSdpAnswer } from './sdp-bridge.ts';
import { isPageCallingEligible, isWithinCallHours } from './settings.ts';
import { getCall, getCallSettings, getSimSettings, listCalls, saveCall } from './store.ts';
import { isNonEmptyString, msgrCallError, toPublicCall, type StoredMessengerCall } from './types.ts';
import {
  emitCallStatusWebhook,
  emitConnectWebhook,
  emitMediaUpdateWebhook,
  emitTerminateWebhook,
} from './webhooks.ts';

export function emitCallChanged(ctx: SimContext, call: StoredMessengerCall): void {
  ctx.events.emit('messenger_call.changed', toPublicCall(call) as unknown as Record<string, unknown>);
}

export function recordDeliveryStatus(call: StoredMessengerCall, deliveries: WebhookDelivery[]): void {
  if (deliveries.length === 0) return;
  const last = deliveries[deliveries.length - 1];
  if (!last) return;
  call.webhook_accepted = last.status === 'delivered';
  if (typeof last.httpStatus === 'number') {
    call.webhook_status = last.httpStatus;
  }
}

function findOrCreateThreadId(ctx: SimContext, pageId: string, contactId: string): string {
  const existing = ctx.store
    .listObjects('UnifiedThread', 500)
    .find((t) => t.fields.page_id === pageId && t.fields.contact_id === contactId && t.fields.platform === 'messenger');
  if (existing) return existing.id;
  const id = `t_${ctx.ids.nextId()}`;
  const now = ctx.clock.nowMs();
  ctx.store.putObject({
    id,
    type: 'UnifiedThread',
    fields: {
      id,
      page_id: pageId,
      contact_id: contactId,
      platform: 'messenger',
      updated_at: now,
      last_customer_message_at: 0,
      window_open_until: 0,
      unread: 0,
      delivery_watermark: 0,
      read_watermark: 0,
      owner_app_id: ctx.store.listApps()[0]?.id ?? '100000000020',
      labels: [],
    },
    created: now,
    updated: now,
    deleted: false,
  });
  return id;
}

function appendCallMessageLine(ctx: SimContext, call: StoredMessengerCall): void {
  const missed = call.answered_at === null;
  const threadId = findOrCreateThreadId(ctx, call.business, call.contact);
  const msgId = `m_call_${ctx.ids.nextId()}`;
  const at = call.ended_at ?? ctx.clock.nowMs();
  const callMeta = {
    id: call.id,
    direction: call.direction,
    video: call.video,
    duration: call.duration_s,
    missed,
    end_reason: call.end_reason,
  };
  ctx.store.putObject({
    id: msgId,
    type: 'UnifiedMessage',
    fields: {
      id: msgId,
      thread_id: threadId,
      page_id: call.business,
      contact_id: call.contact,
      platform: 'messenger',
      direction: call.direction,
      type: 'call',
      at,
      call: callMeta,
      reactions: [],
      edited: false,
      edit_count: 0,
      unsent: false,
    },
    created: at,
    updated: at,
    deleted: false,
  });
  const thread = ctx.store.getObject(threadId);
  if (thread) {
    ctx.store.putObject({
      ...thread,
      fields: { ...thread.fields, updated_at: Math.max(Number(thread.fields.updated_at ?? 0), at) },
      updated: at,
    });
  }
  ctx.events.emit('chat.message', {
    id: msgId,
    channel: 'messenger',
    business: call.business,
    contact: call.contact,
    direction: call.direction,
    type: 'call',
    at,
    call: callMeta,
    reactions: [],
    edited: false,
    unsent: false,
  });
}

export async function finishCall(
  ctx: SimContext,
  call: StoredMessengerCall,
  reason: string,
  status: 'Completed' | 'Failed',
  grantCallbackPerm = false,
): Promise<StoredMessengerCall> {
  if (call.state === 'ended') return call;
  const now = ctx.clock.nowMs();
  call.state = 'ended';
  call.pending = null;
  call.ended_at = now;
  call.end_reason = reason;
  call.terminate_status = status;
  call.duration_s = call.answered_at !== null ? Math.max(0, Math.floor((now - call.answered_at) / 1000)) : 0;
  saveCall(ctx, call);
  cancelPendingWaitersForCall(call.id);
  if (grantCallbackPerm) {
    grantImplicitPermission(ctx, call.business, call.contact);
  }
  const deliveries = await emitTerminateWebhook(ctx, call);
  recordDeliveryStatus(call, deliveries);
  saveCall(ctx, call);
  appendCallMessageLine(ctx, call);
  emitCallChanged(ctx, call);
  return call;
}

export async function tickCallTimeouts(ctx: SimContext): Promise<number> {
  const now = ctx.clock.nowMs();
  let expired = 0;
  for (const call of listCalls(ctx)) {
    if (call.state !== 'ringing' && call.state !== 'connecting') continue;
    if (now < call.started_at + call.ring_timeout_ms) continue;
    await finishCall(ctx, call, 'no_answer', 'Completed', call.direction === 'in');
    expired += 1;
  }
  return expired;
}

export async function createInboundCustomerCall(
  ctx: SimContext,
  input: { business: string; contact: string; video?: boolean },
): Promise<StoredMessengerCall> {
  const page = ctx.store.getObject(input.business);
  if (!page || page.type !== 'Page') throw msgrCallError(400, 100, `Page '${input.business}' not found.`);
  const elig = isPageCallingEligible(ctx, input.business);
  if (!elig.eligible) throw msgrCallError(400, 100, `Calling not eligible (${elig.reason}).`);
  const settings = getCallSettings(ctx, input.business);
  if (!settings.audio_enabled) throw msgrCallError(400, 100, 'Audio calling is disabled for this Page.');
  if (!isWithinCallHours(ctx, settings)) throw msgrCallError(400, 100, 'Outside Page call hours.');
  const sim = getSimSettings(ctx, input.business);
  const now = ctx.clock.nowMs();
  const call: StoredMessengerCall = {
    id: `c_${ctx.ids.nextId()}`,
    business: input.business,
    contact: input.contact,
    direction: 'in',
    state: 'ringing',
    owner_app_id: null,
    video: Boolean(input.video && settings.video_enabled),
    muted: false,
    media: false,
    version: 0,
    pending: null,
    sdp_offer: null,
    sdp_answer: null,
    sdp_renegotiation: null,
    started_at: now,
    answered_at: null,
    ended_at: null,
    end_reason: null,
    terminate_status: null,
    duration_s: 0,
    ring_timeout_ms: sim.ring_timeout_ms,
    metrics_submitted: false,
  };
  saveCall(ctx, call);
  const deliveries = await emitConnectWebhook(ctx, call);
  recordDeliveryStatus(call, deliveries);
  saveCall(ctx, call);
  emitCallChanged(ctx, call);
  return call;
}

export async function customerAcceptCall(
  ctx: SimContext,
  callId: string,
  opts: { sdp_renegotiation?: string; video?: boolean },
): Promise<StoredMessengerCall> {
  await tickCallTimeouts(ctx);
  const call = getCall(ctx, callId);
  if (!call) throw msgrCallError(404, 100, `Call '${callId}' not found.`);
  if (call.direction !== 'out') throw msgrCallError(400, 100, 'Only outbound calls can be accepted by the customer.');
  if (call.state !== 'ringing') throw msgrCallError(409, 100, `Call is in state '${call.state}'.`);
  call.state = 'active';
  call.answered_at = ctx.clock.nowMs();
  if (typeof opts.video === 'boolean') call.video = opts.video;
  saveCall(ctx, call);
  const deliveries = await emitCallStatusWebhook(ctx, call, 'accepted');
  recordDeliveryStatus(call, deliveries);
  if (isNonEmptyString(opts.sdp_renegotiation)) {
    call.version += 1;
    call.sdp_renegotiation = opts.sdp_renegotiation;
    call.media = true;
    saveCall(ctx, call);
    await emitMediaUpdateWebhook(ctx, call, opts.sdp_renegotiation);
  } else {
    saveCall(ctx, call);
  }
  emitCallChanged(ctx, call);
  return call;
}

export async function customerMediaUpdate(
  ctx: SimContext,
  callId: string,
  opts: { sdp_renegotiation: string; video?: boolean; muted?: boolean },
): Promise<StoredMessengerCall> {
  const call = getCall(ctx, callId);
  if (!call) throw msgrCallError(404, 100, `Call '${callId}' not found.`);
  if (call.state !== 'active') throw msgrCallError(409, 100, `Call is in state '${call.state}'.`);
  call.version += 1;
  call.sdp_renegotiation = opts.sdp_renegotiation;
  if (typeof opts.video === 'boolean') call.video = opts.video;
  if (typeof opts.muted === 'boolean') call.muted = opts.muted;
  saveCall(ctx, call);
  const deliveries = await emitMediaUpdateWebhook(ctx, call, opts.sdp_renegotiation);
  recordDeliveryStatus(call, deliveries);
  saveCall(ctx, call);
  emitCallChanged(ctx, call);
  return call;
}

export async function customerDeclineCall(ctx: SimContext, callId: string): Promise<StoredMessengerCall> {
  const call = getCall(ctx, callId);
  if (!call) throw msgrCallError(404, 100, `Call '${callId}' not found.`);
  if (call.state === 'ended') throw msgrCallError(409, 100, 'Call already ended.');
  return finishCall(ctx, call, 'customer_declined', 'Completed', false);
}

export async function customerHangupCall(ctx: SimContext, callId: string): Promise<StoredMessengerCall> {
  const call = getCall(ctx, callId);
  if (!call) throw msgrCallError(404, 100, `Call '${callId}' not found.`);
  if (call.state === 'ended') throw msgrCallError(409, 100, 'Call already ended.');
  return finishCall(ctx, call, 'customer_hangup', 'Completed', call.direction === 'in' || call.answered_at !== null);
}

export function deliverAnswerSdp(
  ctx: SimContext,
  callId: string,
  requestId: string,
  sdp: string,
  sdpRenegotiation?: string,
): StoredMessengerCall {
  const call = getCall(ctx, callId);
  if (!call) throw msgrCallError(404, 100, `Call '${callId}' not found.`);
  if (!resolveBrowserSdpAnswer(callId, requestId, sdp, sdpRenegotiation)) {
    throw msgrCallError(409, 100, `No pending SDP request '${requestId}' for call '${callId}'.`);
  }
  call.media = true;
  call.sdp_answer = sdp;
  if (sdpRenegotiation) call.sdp_renegotiation = sdpRenegotiation;
  saveCall(ctx, call);
  return call;
}

export function clampCallsOnRewind(ctx: SimContext, nowMs: number): void {
  for (const call of listCalls(ctx)) {
    let changed = false;
    if (call.started_at > nowMs) { call.started_at = nowMs; changed = true; }
    if (call.answered_at !== null && call.answered_at > nowMs) { call.answered_at = nowMs; changed = true; }
    if (call.ended_at !== null && call.ended_at > nowMs) { call.ended_at = nowMs; changed = true; }
    if (changed) saveCall(ctx, call);
  }
}
