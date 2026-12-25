// Webhook payload builders and dispatchers for Messenger Calling.
// docs: business-messaging/messenger-platform/calling/webhooks.md
// docs: business-messaging/messenger-platform/calling/biz2consumer/check-permissions.md
// docs: business-messaging/messenger-platform/calling/callsettings.md
import type { SimContext, WebhookDelivery } from '../../core/types.ts';
import type { MessengerCallSettings, StoredMessengerCall } from './types.ts';

async function dispatchPageField(
  ctx: SimContext,
  pageId: string,
  field: string,
  payload: Record<string, unknown>,
): Promise<WebhookDelivery[]> {
  return ctx.webhooks.dispatch({
    object: 'page',
    objectId: pageId,
    field,
    payload,
  });
}

function wrapPageCalls(
  pageId: string,
  nowSec: number,
  callEvent: Record<string, unknown>,
): Record<string, unknown> {
  return {
    object: 'page',
    entry: [
      {
        id: pageId,
        time: nowSec,
        calls: [callEvent],
      },
    ],
  };
}

export async function emitConnectWebhook(
  ctx: SimContext,
  call: StoredMessengerCall,
): Promise<WebhookDelivery[]> {
  const nowSec = ctx.clock.nowSeconds();
  const isUserInit = call.direction === 'in';
  const payload = wrapPageCalls(call.business, nowSec, {
    id: call.id,
    to: isUserInit ? call.business : call.contact,
    from: isUserInit ? call.contact : call.business,
    event: 'connect',
    timestamp: Math.floor(call.started_at / 1000),
    call_direction: isUserInit ? 'user_initiated' : 'business_initiated',
  });
  return dispatchPageField(ctx, call.business, 'calls', payload);
}

export async function emitCallStatusWebhook(
  ctx: SimContext,
  call: StoredMessengerCall,
  status: 'ringing' | 'accepted',
): Promise<WebhookDelivery[]> {
  const nowSec = ctx.clock.nowSeconds();
  const payload = wrapPageCalls(call.business, nowSec, {
    id: call.id,
    event: 'call_status',
    timestamp: nowSec,
    recipient_id: call.contact,
    call_status: status,
  });
  return dispatchPageField(ctx, call.business, 'calls', payload);
}

export async function emitMediaUpdateWebhook(
  ctx: SimContext,
  call: StoredMessengerCall,
  sdpRenegotiation: string,
): Promise<WebhookDelivery[]> {
  const nowSec = ctx.clock.nowSeconds();
  const payload = wrapPageCalls(call.business, nowSec, {
    id: call.id,
    event: 'media_update',
    timestamp: nowSec,
    session: {
      version: call.version,
      sdp_renegotiation: {
        sdp_type: 'offer',
        sdp: sdpRenegotiation,
      },
    },
  });
  return dispatchPageField(ctx, call.business, 'calls', payload);
}

export async function emitTerminateWebhook(
  ctx: SimContext,
  call: StoredMessengerCall,
): Promise<WebhookDelivery[]> {
  const nowSec = ctx.clock.nowSeconds();
  const status = call.terminate_status ?? 'Completed';
  const endSec = Math.floor((call.ended_at ?? ctx.clock.nowMs()) / 1000);
  const startSec = Math.floor(call.started_at / 1000);
  const event: Record<string, unknown> = {
    id: call.id,
    event: 'terminate',
    timestamp: nowSec,
    status,
    start_time: startSec,
    end_time: endSec,
  };
  if (call.answered_at !== null) {
    event.duration = call.duration_s;
  }
  return dispatchPageField(ctx, call.business, 'calls', wrapPageCalls(call.business, nowSec, event));
}

export async function emitPermissionReplyWebhook(
  ctx: SimContext,
  pageId: string,
  psid: string,
  approved: boolean,
  expirationMs: number | null,
): Promise<WebhookDelivery[]> {
  const nowSec = ctx.clock.nowSeconds();
  const reply: Record<string, unknown> = {
    response: approved ? 'approve' : 'reject',
  };
  if (approved && expirationMs !== null) {
    reply.expiration_timestamp = Math.floor(expirationMs / 1000);
  }
  const payload: Record<string, unknown> = {
    object: 'page',
    entry: [
      {
        sender: { id: psid },
        recipient: { id: pageId },
        timestamp: nowSec,
        call_permission_reply: reply,
      },
    ],
  };
  return dispatchPageField(ctx, pageId, 'call_permission_reply', payload);
}

export async function emitCallSettingsUpdateWebhook(
  ctx: SimContext,
  pageId: string,
  settings: MessengerCallSettings,
): Promise<WebhookDelivery[]> {
  const nowSec = ctx.clock.nowSeconds();
  const callSettingsPayload: Record<string, unknown> = {
    audio_enabled: settings.audio_enabled,
    icon_enabled: settings.icon_enabled,
    call_routing: settings.call_routing.ring_target,
  };
  if (settings.call_hours) {
    callSettingsPayload.call_hours = settings.call_hours;
  }
  const payload: Record<string, unknown> = {
    object: 'page',
    entry: [
      {
        id: pageId,
        time: nowSec,
        call_settings: callSettingsPayload,
      },
    ],
  };
  return dispatchPageField(ctx, pageId, 'call_settings_update', payload);
}
