// Synchronous status claiming and webhook dispatch helpers for WhatsApp messages.
import type { GraphObject, SimContext } from '../../core/types.ts';
import { getMessage, getSettings, saveMessage, saveSettings } from './state.ts';
import type { WaContactRecord, WaMessageRecord, WaMessageStatus } from './types.ts';
import { dispatchStatusWebhook } from './webhooks.ts';

const STATUS_RANK: Record<WaMessageStatus, number> = {
  accepted: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  played: 4,
  failed: 5,
};

function mergeWaStatus(current: WaMessageStatus | undefined, incoming: WaMessageStatus): WaMessageStatus {
  if (incoming === 'failed' || current === 'failed') return 'failed';
  if (!current) return incoming;
  return STATUS_RANK[incoming] >= STATUS_RANK[current] ? incoming : current;
}

export interface ClaimedWaStatus {
  claimed: WaMessageRecord;
  previous: WaMessageRecord;
  willEmitPricing: boolean;
}

/**
 * Synchronously claims a message status transition before any await so parallel
 * callers cannot observe stale status or double-decrement the service free tier.
 */
export function claimMessageStatus(
  ctx: SimContext,
  msg: WaMessageRecord,
  status: WaMessageStatus,
  errorCode?: number,
  errorDetails?: string,
): ClaimedWaStatus {
  const previous = getMessage(ctx, msg.id) ?? msg;
  const isFailed = status === 'failed';
  const willEmitPricing =
    !isFailed
    && previous.type !== 'reaction'
    && !previous.pricing_emitted
    && (status === 'sent' || status === 'delivered' || status === 'read');
  const nextStatus = mergeWaStatus(previous.status, status);
  const claimed: WaMessageRecord = {
    ...previous,
    status: nextStatus,
    pricing_emitted: Boolean(previous.pricing_emitted || willEmitPricing),
    status_history: [...(previous.status_history ?? []), status],
    ...(isFailed && errorCode
      ? { error: { code: errorCode, title: errorDetails ?? `Error ${errorCode}` } }
      : {}),
  };
  if (willEmitPricing && previous.category === 'service') {
    const settings = getSettings(ctx);
    if (settings.free_tier_remaining > 0) {
      saveSettings(ctx, { free_tier_remaining: settings.free_tier_remaining - 1 });
    }
  }
  saveMessage(ctx, claimed);
  ctx.events.emit('chat.status', {
    channel: 'whatsapp',
    id: claimed.id,
    status: nextStatus,
    ...(claimed.error ? { error: claimed.error } : {}),
  });
  return { claimed, previous, willEmitPricing };
}

export async function applyMessageStatus(
  ctx: SimContext,
  phone: GraphObject,
  contact: WaContactRecord,
  msg: WaMessageRecord,
  status: WaMessageStatus,
  errorCode?: number,
  errorDetails?: string,
): Promise<WaMessageRecord> {
  const { claimed, previous } = claimMessageStatus(ctx, msg, status, errorCode, errorDetails);
  await dispatchStatusWebhook(ctx, phone, contact, previous, status, errorCode, errorDetails);
  return claimed;
}
