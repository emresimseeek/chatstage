// Per-object webhook retry schedules and failure-window constants.
// Exact retry intervals are not published by Meta; documented total windows are preserved (see docs/limits-and-faults.md).
// docs: business-messaging/whatsapp/webhooks/create-webhook-endpoint.md:95-97 (7 days, decreasing frequency)
// docs: business-messaging/messenger-platform/webhooks.md:318-323 (15m alert, 1h disable/unsubscribe)
// docs: instagram-platform/webhooks/setup.md:142-145 (36 hours, decreasing frequency)

const MIN_MS = 60 * 1000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;

export const MAX_PENDING_DELIVERIES = 5000;
export const MESSENGER_ALERT_MS = 15 * MIN_MS;

export interface RetrySchedule {
  readonly maxWindowMs: number;
  readonly disableOnExhaust: boolean;
  readonly alertAfterMs?: number;
  readonly delaysMs: readonly number[];
}

export const WEBHOOK_RETRY_SCHEDULES: Record<'whatsapp_business_account' | 'page' | 'instagram' | 'default', RetrySchedule> = {
  whatsapp_business_account: {
    maxWindowMs: 7 * DAY_MS,
    disableOnExhaust: false,
    delaysMs: [1000, 5000, 30_000, 2 * MIN_MS, 10 * MIN_MS, 30 * MIN_MS, HOUR_MS, 2 * HOUR_MS, 6 * HOUR_MS, 12 * HOUR_MS, DAY_MS, 36 * HOUR_MS, 40 * HOUR_MS, 46 * HOUR_MS],
  },
  page: {
    maxWindowMs: HOUR_MS,
    disableOnExhaust: true,
    alertAfterMs: MESSENGER_ALERT_MS,
    delaysMs: [1000, 5000, 30_000, 2 * MIN_MS, 5 * MIN_MS, 7 * MIN_MS, 15 * MIN_MS, 15 * MIN_MS, 15 * MIN_MS],
  },
  instagram: {
    maxWindowMs: HOUR_MS,
    disableOnExhaust: true,
    alertAfterMs: MESSENGER_ALERT_MS,
    delaysMs: [1000, 5000, 30_000, 2 * MIN_MS, 5 * MIN_MS, 7 * MIN_MS, 15 * MIN_MS, 15 * MIN_MS, 15 * MIN_MS],
  },
  default: {
    maxWindowMs: 36 * HOUR_MS,
    disableOnExhaust: false,
    delaysMs: [1000, 5000, 30_000, 2 * MIN_MS, 10 * MIN_MS, 30 * MIN_MS, HOUR_MS, 3 * HOUR_MS, 6 * HOUR_MS, 12 * HOUR_MS, 13 * HOUR_MS],
  },
};

export function getRetrySchedule(object: string): RetrySchedule {
  if (object === 'whatsapp_business_account') return WEBHOOK_RETRY_SCHEDULES.whatsapp_business_account;
  if (object === 'page') return WEBHOOK_RETRY_SCHEDULES.page;
  if (object === 'instagram') return WEBHOOK_RETRY_SCHEDULES.instagram;
  return WEBHOOK_RETRY_SCHEDULES.default;
}
