// Webhook verification (hub.challenge), signing (X-Hub-Signature-256), retries and delivery log.
// docs: business-messaging/whatsapp/webhooks/create-webhook-endpoint.md
// docs: business-messaging/whatsapp/webhooks/overview.md
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Clock } from './clock.ts';
import type { EventBus } from './events.ts';
import type { FaultManager } from './faults.ts';
import type { IdSource } from './ids.ts';
import { outboundRequest } from './outbound.ts';
import { coversInstagramField } from './instagram-fields.ts';
import type { SimStore } from './store.ts';
import { overrideCallbackUrl, phoneNumberIdOf } from './webhook-override.ts';
import type { WebhookDelivery, WebhookSkipReason } from './types.ts';
import { getRetrySchedule, MAX_PENDING_DELIVERIES, WEBHOOK_RETRY_SCHEDULES } from './webhook-retry.ts';

export { WEBHOOK_RETRY_SCHEDULES };

const MAX_PAYLOAD_BYTES = 3 * 1024 * 1024;
const MAX_RESPONSE_BODY_CHARS = 512;
const MAX_SKIPPED_LOG = 200;

export interface WebhookHttpResult {
  status: number | null;
  body: string;
  error: string | null;
}

export type WebhookTransport = (options: {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
  ca?: Buffer[];
  mode?: 'local' | 'server';
  allowHosts?: readonly string[];
  maxBytes?: number;
}) => Promise<WebhookHttpResult>;

/**
 * Serializes JSON with non-ASCII characters escaped as lowercase \uXXXX
 * so the HMAC-SHA256 signature matches the exact bytes sent on the wire.
 * docs: business-messaging/messenger-platform/webhooks.md
 */
export function serializeWebhookPayload(payload: Record<string, unknown>): string {
  const raw = JSON.stringify(payload);
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x80) {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
    } else {
      out += raw[i] ?? '';
    }
  }
  return out;
}

export function signWebhookPayload(payload: string, appSecret: string): string {
  const digest = createHmac('sha256', appSecret).update(payload, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

export async function defaultWebhookTransport(options: {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
  ca?: Buffer[];
  mode?: 'local' | 'server';
  allowHosts?: readonly string[];
  maxBytes?: number;
}): Promise<WebhookHttpResult> {
  const res = await outboundRequest({
    mode: options.mode ?? 'local',
    allowHosts: options.allowHosts ?? [],
    method: options.method,
    url: options.url,
    headers: options.headers,
    body: options.body,
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxBytes ?? MAX_PAYLOAD_BYTES,
    maxRedirects: 0,
    ca: options.ca,
  });
  return {
    status: res.status,
    body: res.body.toString('utf8'),
    error: res.error,
  };
}

export interface WebhookDispatcherOptions {
  store: SimStore;
  clock: Clock;
  ids: IdSource;
  events: EventBus;
  faults: FaultManager;
  trustPaths: string[];
  timeoutMs: number;
  mode?: 'local' | 'server';
  outboundHosts?: readonly string[];
  outboundMaxBytes?: number;
  transport?: WebhookTransport;
}

export class WebhookDispatcher {
  readonly #store: SimStore;
  readonly #clock: Clock;
  readonly #ids: IdSource;
  readonly #events: EventBus;
  readonly #faults: FaultManager;
  readonly #timeoutMs: number;
  readonly #mode: 'local' | 'server';
  readonly #outboundHosts: readonly string[];
  readonly #outboundMaxBytes: number;
  readonly #transport: WebhookTransport;
  readonly #caCerts: Buffer[];
  readonly #skipped: WebhookSkipReason[] = [];

  constructor(options: WebhookDispatcherOptions) {
    this.#store = options.store;
    this.#clock = options.clock;
    this.#ids = options.ids;
    this.#events = options.events;
    this.#faults = options.faults;
    this.#timeoutMs = options.timeoutMs;
    this.#mode = options.mode ?? 'local';
    this.#outboundHosts = options.outboundHosts ?? [];
    this.#outboundMaxBytes = options.outboundMaxBytes ?? MAX_PAYLOAD_BYTES;
    this.#transport = options.transport ?? defaultWebhookTransport;
    this.#caCerts = options.trustPaths.map((p) => readFileSync(p));
  }

  async verifyEndpoint(callbackUrl: string, verifyToken: string): Promise<{ ok: boolean; error?: string }> {
    const challenge = this.#mode === 'server' ? randomBytes(16).toString('hex') : this.#ids.nextId();
    let target: URL;
    try {
      target = new URL(callbackUrl);
    } catch {
      return { ok: false, error: 'Invalid callback_url' };
    }
    target.searchParams.set('hub.mode', 'subscribe');
    target.searchParams.set('hub.challenge', challenge);
    target.searchParams.set('hub.verify_token', verifyToken);

    const res = await this.#transport({
      method: 'GET',
      url: target.toString(),
      headers: { Accept: 'text/plain' },
      timeoutMs: this.#timeoutMs,
      ca: this.#caCerts,
      mode: this.#mode,
      allowHosts: this.#outboundHosts,
      maxBytes: this.#outboundMaxBytes,
    });
    if (res.status !== 200) {
      return { ok: false, error: res.error ?? `Expected HTTP 200, got ${String(res.status)}` };
    }
    if (res.body.trim() !== challenge) {
      return { ok: false, error: 'Challenge mismatch' };
    }
    return { ok: true };
  }

  async dispatch(input: {
    object: string;
    objectId: string;
    field: string;
    payload: Record<string, unknown>;
    appId?: string;
  }): Promise<WebhookDelivery[]> {
    const json = serializeWebhookPayload(input.payload);
    if (Buffer.byteLength(json, 'utf8') > MAX_PAYLOAD_BYTES) {
      throw new Error('Webhook payload exceeds 3 MB limit');
    }
    const apps = input.appId
      ? [this.#store.getApp(input.appId)].filter((a) => a !== null)
      : this.#store.listApps();
    const phoneNumberId = phoneNumberIdOf(input.payload);
    const results: WebhookDelivery[] = [];

    for (const app of apps) {
      const targetUrl = this.#resolveCallbackUrl(app.id, input.object, input.objectId, input.field, phoneNumberId);
      if (!targetUrl) continue;
      const now = this.#clock.nowMs();
      const signature = signWebhookPayload(json, app.secret);
      const delivery: WebhookDelivery = {
        id: this.#ids.nextOpaque('wh'),
        appId: app.id,
        object: input.object,
        objectId: input.objectId,
        field: input.field,
        callbackUrl: targetUrl,
        payload: json,
        signature,
        attempt: 0,
        status: 'pending',
        httpStatus: null,
        error: null,
        nextRetryAt: null,
        createdAt: now,
        updatedAt: now,
      };
      if (this.#faults.shouldDropWebhook(input.objectId, input.field)) {
        delivery.status = 'dropped';
        delivery.error = 'Dropped by fault rule';
        this.#store.putWebhookDelivery(delivery);
        this.#events.emit('webhook.dropped', { id: delivery.id, object: input.object, field: input.field });
        results.push(delivery);
        continue;
      }
      await this.#attemptDelivery(delivery);
      results.push(delivery);
    }
    if (results.length === 0 && input.field !== 'standby') {
      const reason = this.diagnose({ object: input.object, objectId: input.objectId, field: input.field, appId: input.appId, phoneNumberId });
      if (reason) this.#pushSkipped(reason);
    }
    return results;
  }

  recordSkipped(input: { object: string; objectId: string; field: string; appId?: string }): WebhookSkipReason | null {
    if (input.field === 'standby') return null;
    const reason = this.diagnose(input);
    if (reason) this.#pushSkipped(reason);
    return reason;
  }

  listSkipped(limit = 50): WebhookSkipReason[] {
    const cap = Math.max(1, Math.min(limit, MAX_SKIPPED_LOG));
    return this.#skipped.slice(0, cap);
  }

  clearSkipped(): void {
    this.#skipped.length = 0;
  }

  #pushSkipped(reason: WebhookSkipReason): void {
    this.#skipped.unshift(reason);
    if (this.#skipped.length > MAX_SKIPPED_LOG) this.#skipped.length = MAX_SKIPPED_LOG;
    this.#events.emit('webhook.skipped', { ...reason });
  }

  #objectFixRoute(object: string, objectId: string, appId: string | null): string {
    if (object === 'page') return `#/business/pages/${encodeURIComponent(objectId)}`;
    if (object === 'instagram') return `#/business/instagram/${encodeURIComponent(objectId)}`;
    if (object === 'whatsapp_business_account') return `#/whatsapp/accounts?waba=${encodeURIComponent(objectId)}`;
    return appId ? `#/business/apps/${encodeURIComponent(appId)}` : '#/business/apps';
  }

  #diagnoseApp(appId: string, object: string, objectId: string, field: string, phoneNumberId?: string): Omit<WebhookSkipReason, 'id' | 'at'> | null {
    const subscribedApps = this.#store.getSubscribedApps(objectId);
    const objSub = subscribedApps.find((entry) => entry.appId === appId);
    const appSub = this.#store.getSubscriptions(appId, object)[0];
    const requiresObjectSub = object === 'page' || object === 'instagram' || object === 'whatsapp_business_account';
    const appRoute = `#/business/apps/${encodeURIComponent(appId)}`;
    const label = object === 'whatsapp_business_account' ? 'WhatsApp' : object === 'instagram' ? 'Instagram' : object;
    if (requiresObjectSub && !objSub) {
      return {
        appId, object, objectId, field, reasonCode: 'not_subscribed',
        message: `Not sent: ${label} is not subscribed to the application (POST /${objectId}/subscribed_apps)`,
        fixRoute: this.#objectFixRoute(object, objectId, appId),
      };
    }
    if (overrideCallbackUrl(this.#store, { object, field, phoneNumberId }, objSub?.overrideCallbackUri)) return null;
    if (!appSub || !appSub.callbackUrl) {
      return {
        appId, object, objectId, field, reasonCode: 'no_callback',
        message: `Not sent: no callback address for ${label}`,
        fixRoute: appRoute,
      };
    }
    if (!appSub.active) {
      return {
        appId, object, objectId, field, reasonCode: 'inactive',
        message: `Not sent: ${label} webhook is inactive`,
        fixRoute: appRoute,
      };
    }
    if (appSub.fields.length > 0 && !appSub.fields.includes(field)) {
      return {
        appId, object, objectId, field, reasonCode: 'field_not_subscribed',
        message: `Not sent: field \`${field}\` is not subscribed`,
        fixRoute: appRoute,
      };
    }
    if (object === 'page' || object === 'instagram') {
      if (!objSub || !this.#coversField(object, objectId, objSub.subscribedFields, field)) {
        return {
          appId, object, objectId, field, reasonCode: 'field_not_subscribed',
          message: `Not sent: field \`${field}\` is not subscribed on ${object} (POST /${objectId}/subscribed_apps)`,
          fixRoute: this.#objectFixRoute(object, objectId, appId),
        };
      }
    } else if (objSub && objSub.subscribedFields.length > 0 && !objSub.subscribedFields.includes(field)) {
      return {
        appId, object, objectId, field, reasonCode: 'field_not_subscribed',
        message: `Not sent: field \`${field}\` is not subscribed on ${object}`,
        fixRoute: appRoute,
      };
    }
    return null;
  }

  diagnose(input: { object: string; objectId: string; field: string; appId?: string; phoneNumberId?: string }): WebhookSkipReason | null {
    const apps = input.appId
      ? [this.#store.getApp(input.appId)].filter((a) => a !== null)
      : this.#store.listApps();
    const now = this.#clock.nowMs();
    if (apps.length === 0) {
      return {
        id: this.#ids.nextOpaque('whskip'),
        appId: null, object: input.object, objectId: input.objectId, field: input.field,
        reasonCode: 'no_app',
        message: 'Not sent: no application configured',
        fixRoute: '#/business/apps',
        at: now,
      };
    }
    let firstIssue: Omit<WebhookSkipReason, 'id' | 'at'> | null = null;
    for (const app of apps) {
      const issue = this.#diagnoseApp(app.id, input.object, input.objectId, input.field, input.phoneNumberId);
      if (!issue) return null;
      if (!firstIssue) firstIssue = issue;
    }
    return firstIssue ? { id: this.#ids.nextOpaque('whskip'), at: now, ...firstIssue } : null;
  }

  #coversField(object: string, objectId: string, fields: readonly string[], field: string): boolean {
    if (object !== 'instagram') return fields.includes(field);
    return coversInstagramField(fields, field, this.#store.getObject(objectId)?.type === 'Page');
  }

  #resolveCallbackUrl(appId: string, object: string, objectId: string, field: string, phoneNumberId?: string): string | null {
    const subscribedApps = this.#store.getSubscribedApps(objectId);
    const objSub = subscribedApps.find((entry) => entry.appId === appId);
    const appSub = this.#store.getSubscriptions(appId, object)[0];
    const requiresObjectSub = object === 'page' || object === 'instagram' || object === 'whatsapp_business_account';
    // docs: business-messaging/messenger-platform/webhooks.md (page/ig require per-object subscribed_apps + field)
    // docs: business-messaging/whatsapp/webhooks/override.md (WABA requires subscribed_apps; fields live on app subscription)
    if (requiresObjectSub && !objSub) {
      return null;
    }
    const override = overrideCallbackUrl(this.#store, { object, field, phoneNumberId }, objSub?.overrideCallbackUri);
    if (override) return override;
    if (!appSub || !appSub.active) {
      return null;
    }
    if (appSub.fields.length > 0 && !appSub.fields.includes(field)) {
      return null;
    }
    if (object === 'page' || object === 'instagram') {
      if (!objSub || !this.#coversField(object, objectId, objSub.subscribedFields, field)) {
        return null;
      }
    } else if (objSub && objSub.subscribedFields.length > 0 && !objSub.subscribedFields.includes(field)) {
      return null;
    }
    return appSub.callbackUrl;
  }

  async #attemptDelivery(delivery: WebhookDelivery): Promise<void> {
    delivery.attempt += 1;
    delivery.updatedAt = this.#clock.nowMs();
    const startedAt = performance.now();
    const res = await this.#transport({
      method: 'POST',
      url: delivery.callbackUrl,
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': delivery.signature,
        'Content-Length': String(Buffer.byteLength(delivery.payload, 'utf8')),
      },
      body: delivery.payload,
      timeoutMs: this.#timeoutMs,
      ca: this.#caCerts,
      mode: this.#mode,
      allowHosts: this.#outboundHosts,
      maxBytes: this.#outboundMaxBytes,
    });
    const now = this.#clock.nowMs();
    delivery.responseTimeMs = Math.max(0, Math.round(performance.now() - startedAt));
    delivery.responseBody = res.body ? res.body.slice(0, MAX_RESPONSE_BODY_CHARS) : '';
    delivery.httpStatus = res.status;
    delivery.error = res.error;
    if (res.status !== null && res.status >= 200 && res.status < 300) {
      delivery.status = 'delivered';
      delivery.nextRetryAt = null;
    } else {
      this.#scheduleRetryOrFail(delivery, now);
    }
    this.#store.putWebhookDelivery(delivery);
    this.#events.emit(`webhook.${delivery.status}`, {
      id: delivery.id,
      object: delivery.object,
      objectId: delivery.objectId,
      field: delivery.field,
      attempt: delivery.attempt,
      httpStatus: delivery.httpStatus,
    });
  }

  #scheduleRetryOrFail(delivery: WebhookDelivery, now: number): void {
    const schedule = getRetrySchedule(delivery.object);
    if (delivery.createdAt > now) delivery.createdAt = now;
    const elapsed = Math.max(0, now - delivery.createdAt);
    const delay = schedule.delaysMs[delivery.attempt - 1];
    if (schedule.alertAfterMs !== undefined && elapsed >= schedule.alertAfterMs) {
      this.#events.emit('webhook.alert', {
        id: delivery.id, appId: delivery.appId, object: delivery.object,
        objectId: delivery.objectId, elapsedMs: elapsed, reason: 'delivery_failing_15m',
      });
    }
    if (elapsed < schedule.maxWindowMs && delay !== undefined && this.#store.countPendingWebhookDeliveries() < MAX_PENDING_DELIVERIES) {
      const remaining = schedule.maxWindowMs - elapsed;
      delivery.status = 'pending';
      delivery.nextRetryAt = now + Math.min(delay, Math.max(1, remaining));
      return;
    }
    delivery.status = 'failed';
    delivery.nextRetryAt = null;
    if (schedule.disableOnExhaust) {
      this.#store.deleteSubscribedApp(delivery.objectId, delivery.appId);
      this.#events.emit('webhook.disabled', {
        id: delivery.id, appId: delivery.appId, object: delivery.object,
        objectId: delivery.objectId, reason: 'failed_for_1_hour',
      });
      this.#pushSkipped({
        id: this.#ids.nextOpaque('whskip'), appId: delivery.appId, object: delivery.object,
        objectId: delivery.objectId, field: delivery.field, reasonCode: 'webhooks_disabled',
        message: `Webhooks disabled: ${delivery.object} ${delivery.objectId} unsubscribed after 1 hour of failed deliveries`,
        fixRoute: this.#objectFixRoute(delivery.object, delivery.objectId, delivery.appId), at: now,
      });
    }
  }

  /** Clamps pending retries scheduled from a future time so rewinding the clock never stalls or extends them. */
  clampFutureRetries(nowMs = this.#clock.nowMs(), limit = 500): number {
    const deliveries = this.#store.listFuturePendingWebhookDeliveries(nowMs, limit);
    let updated = 0;
    for (const delivery of deliveries) {
      const schedule = getRetrySchedule(delivery.object);
      const delay = schedule.delaysMs[Math.max(0, delivery.attempt - 1)] ?? schedule.maxWindowMs;
      const maxAllowedNext = nowMs + Math.min(delay, schedule.maxWindowMs);
      let changed = false;
      if (delivery.createdAt > nowMs) {
        delivery.createdAt = nowMs;
        changed = true;
      }
      if (delivery.nextRetryAt !== null && delivery.nextRetryAt > maxAllowedNext) {
        delivery.nextRetryAt = maxAllowedNext;
        changed = true;
      }
      if (changed) {
        delivery.updatedAt = nowMs;
        this.#store.putWebhookDelivery(delivery);
        updated += 1;
      }
    }
    return updated;
  }

  async processDueRetries(limit = 200): Promise<number> {
    const now = this.#clock.nowMs();
    this.clampFutureRetries(now, Math.max(limit, 200));
    const deliveries = this.#store.listDueWebhookDeliveries(now, limit);
    let processed = 0;
    for (const delivery of deliveries) {
      await this.#attemptDelivery(delivery);
      processed += 1;
    }
    return processed;
  }

  async replay(deliveryId: string): Promise<WebhookDelivery | null> {
    const existing = this.#store.getWebhookDelivery(deliveryId);
    if (!existing) return null;
    await this.#attemptDelivery(existing);
    return existing;
  }
}
