// Conversions API module: pixels, datasets, /{id}/events, /{id}/stats, control event log.
// docs: ads-commerce/conversions-api/using-the-api.md
// docs: ads-commerce/conversions-api/business-messaging.md
// docs: ads-commerce/marketing-api/reference/ads-pixel/events.md
// docs: ads-commerce/marketing-api/reference/ads-pixel/stats.md
import { GraphError, invalidParameter, missingParameter, unknownObject } from '../../core/errors.ts';
import type { GraphObject, OutgoingResponse, RequestContext, SimContext, SimModule } from '../../core/types.ts';
import { buildPixelStats, isValidAggregation } from './stats.ts';
import {
  DEDUP_WINDOW_SECONDS,
  MAX_EVENTS_PER_BATCH,
  validateServerEvent,
  type StoredConversionEvent,
} from './validate.ts';

const EVENT_TYPE = 'SimConversionEvent';
const MAX_STORED_EVENTS = 10_000;

function isPixelOrDataset(obj: GraphObject | null): obj is GraphObject {
  return obj !== null && (obj.type === 'AdsPixel' || obj.type === 'OfflineConversionDataSet' || obj.type === 'Dataset');
}

function parseEventsArray(raw: unknown): unknown[] | null {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        return Array.isArray(parsed) ? parsed : null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function loadPixelEvents(ctx: SimContext, pixelId?: string): StoredConversionEvent[] {
  const rows = ctx.store.listObjects(EVENT_TYPE, MAX_STORED_EVENTS);
  const events: StoredConversionEvent[] = [];
  for (const row of rows) {
    const ev = row.fields as unknown as StoredConversionEvent;
    if (pixelId && ev.pixel_id !== pixelId) continue;
    events.push(ev);
  }
  return events;
}

function persistEvent(ctx: RequestContext, ev: StoredConversionEvent): void {
  const now = ctx.clock.nowMs();
  ctx.store.putObject({
    id: ev.id,
    type: EVENT_TYPE,
    fields: ev as unknown as Record<string, unknown>,
    created: now,
    updated: now,
    deleted: false,
  });
  ctx.events.emit('conversions.event', {
    id: ev.id,
    pixel_id: ev.pixel_id,
    event_name: ev.event_name,
    event_id: ev.event_id,
    verdict: ev.verdict,
    is_test: ev.is_test,
  });
}

function isDuplicateEvent(
  existing: readonly StoredConversionEvent[],
  eventName: string,
  eventId: string | undefined,
  eventTime: number,
): boolean {
  if (!eventId) return false;
  return existing.some(
    (item) =>
      item.verdict === 'accepted' &&
      item.event_name === eventName &&
      item.event_id === eventId &&
      Math.abs(eventTime - item.event_time) <= DEDUP_WINDOW_SECONDS,
  );
}

function parseTimestampParam(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const num = Number(raw);
  if (Number.isFinite(num) && num > 0) return Math.floor(num);
  const parsed = Date.parse(String(raw));
  if (Number.isFinite(parsed)) return Math.floor(parsed / 1000);
  throw invalidParameter(`Invalid timestamp value: ${String(raw)}`);
}

function processEventBatch(
  ctx: RequestContext,
  targetId: string,
  validated: ReturnType<typeof validateServerEvent>[],
  testEventCode: string | undefined,
  nowSec: number,
): { eventsReceived: number; messages: string[]; errors: Array<{ index: number; message: string }> } {
  const existing = loadPixelEvents(ctx, targetId);
  const hasInvalidInBatch = validated.some((v) => !v.ok);
  const messages: string[] = [];
  const errors: Array<{ index: number; message: string }> = [];
  let eventsReceived = 0;

  for (let i = 0; i < validated.length; i += 1) {
    const item = validated[i];
    if (!item) continue;
    if (!item.ok) {
      errors.push({ index: i, message: item.reason ?? 'Invalid event' });
      persistEvent(ctx, {
        id: ctx.ids.nextOpaque('cevt'),
        pixel_id: targetId,
        event_name: item.eventName || 'UNKNOWN',
        event_time: item.eventTime || nowSec,
        ...(item.eventId ? { event_id: item.eventId } : {}),
        action_source: item.actionSource || 'other',
        ...(item.messagingChannel ? { messaging_channel: item.messagingChannel } : {}),
        ...(item.eventSourceUrl ? { event_source_url: item.eventSourceUrl } : {}),
        ...(testEventCode ? { test_event_code: testEventCode } : {}),
        is_test: Boolean(testEventCode),
        verdict: 'rejected',
        reason: item.reason,
        match_keys: item.matchKeys,
        had_pii: item.hadPii,
        received_at: ctx.clock.nowMs(),
      });
      continue;
    }

    const dup = isDuplicateEvent(existing, item.eventName, item.eventId, item.eventTime);
    const stored: StoredConversionEvent = {
      id: ctx.ids.nextOpaque('cevt'),
      pixel_id: targetId,
      event_name: item.eventName,
      event_time: item.eventTime,
      ...(item.eventId ? { event_id: item.eventId } : {}),
      action_source: item.actionSource,
      ...(item.messagingChannel ? { messaging_channel: item.messagingChannel } : {}),
      ...(item.eventSourceUrl ? { event_source_url: item.eventSourceUrl } : {}),
      ...(item.currency ? { currency: item.currency } : {}),
      ...(item.value !== undefined ? { value: item.value } : {}),
      ...(testEventCode ? { test_event_code: testEventCode } : {}),
      is_test: Boolean(testEventCode),
      verdict: dup ? 'duplicate' : 'accepted',
      ...(dup ? { reason: `Deduplicated by event_id (${item.eventId}) and event_name (${item.eventName}) within 48h` } : {}),
      match_keys: item.matchKeys,
      had_pii: item.hadPii,
      ...(item.fbp ? { fbp: item.fbp } : {}),
      ...(item.externalId ? { external_id: item.externalId } : {}),
      received_at: ctx.clock.nowMs(),
    };
    if (dup) {
      messages.push(`Duplicate event ignored for deduplication: ${item.eventName} (${item.eventId})`);
      persistEvent(ctx, stored);
      continue;
    }
    // Partial failure rule: valid events with event_id are accepted even if another event in batch failed.
    // docs: ads-commerce/conversions-api/using-the-api.md#batch-requests
    if (!hasInvalidInBatch || item.eventId) {
      persistEvent(ctx, stored);
      existing.push(stored);
      eventsReceived += 1;
    }
  }
  return { eventsReceived, messages, errors };
}

function handlePostEvents(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const targetId = pathParams.id ?? '';
  const target = ctx.store.getObject(targetId);
  if (!isPixelOrDataset(target)) throw unknownObject(targetId);

  const rawData = parseEventsArray(ctx.req.params.data);
  if (!rawData) throw missingParameter('data');
  if (rawData.length === 0) throw invalidParameter('data must contain at least one event', 'data');
  if (rawData.length > MAX_EVENTS_PER_BATCH) {
    throw invalidParameter(`data cannot contain more than ${MAX_EVENTS_PER_BATCH} events per request`, 'data');
  }

  const testEventCode = typeof ctx.req.params.test_event_code === 'string' && ctx.req.params.test_event_code.trim().length > 0
    ? ctx.req.params.test_event_code.trim()
    : undefined;
  const nowSec = ctx.clock.nowSeconds();
  const validated = rawData.map((entry) => validateServerEvent(entry, nowSec));

  // If ANY event_time exceeds max age, reject the entire request and process zero events.
  // docs: ads-commerce/conversions-api/using-the-api.md#event-transaction-time
  const tooOldIndex = validated.findIndex((v) => v.tooOld);
  if (tooOldIndex !== -1) {
    const firstTooOld = validated[tooOldIndex];
    throw new GraphError({
      status: 400,
      code: 100,
      subcode: 2804050,
      type: 'OAuthException',
      message: firstTooOld?.reason ?? 'event_time is too old',
      errorData: { blame_field_specs: [[`data[${tooOldIndex}].event_time`]] },
      userTitle: 'Invalid event_time',
      userMessage: firstTooOld?.reason ?? 'The event_time is too far in the past.',
    });
  }

  const { eventsReceived, messages, errors } = processEventBatch(ctx, target.id, validated, testEventCode, nowSec);
  ctx.store.putObject({
    ...target,
    fields: {
      ...target.fields,
      last_fired_time: new Date(ctx.clock.nowMs()).toISOString().replace(/\.\d{3}Z$/, '+0000'),
    },
    updated: ctx.clock.nowMs(),
  });

  if (errors.length > 0) {
    throw new GraphError({
      status: 400,
      code: 100,
      type: 'OAuthException',
      message: `(#100) ${errors.map((e) => `data[${e.index}]: ${e.message}`).join('; ')}`,
      errorData: {
        blame_field_specs: errors.map((e) => [`data[${e.index}]`]),
        events_accepted: eventsReceived,
        invalid_events: errors,
      },
    });
  }

  return { status: 200, body: { events_received: eventsReceived, messages, fbtrace_id: ctx.traceId } };
}

function handleGetStats(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const targetId = pathParams.id ?? '';
  const target = ctx.store.getObject(targetId);
  if (!isPixelOrDataset(target)) {
    throw unknownObject(targetId);
  }
  const aggregation = String(ctx.req.query.get('aggregation') ?? ctx.req.params.aggregation ?? 'event');
  if (!isValidAggregation(aggregation)) {
    throw invalidParameter(`Unsupported aggregation: ${aggregation}`, 'aggregation');
  }
  const nowSec = ctx.clock.nowSeconds();
  const endTime = parseTimestampParam(ctx.req.query.get('end_time') ?? ctx.req.params.end_time, nowSec);
  const startTime = parseTimestampParam(ctx.req.query.get('start_time') ?? ctx.req.params.start_time, endTime - 7 * 24 * 60 * 60);
  const eventSource = ctx.req.query.get('event_source') ?? (typeof ctx.req.params.event_source === 'string' ? ctx.req.params.event_source : undefined);
  const events = loadPixelEvents(ctx, target.id);
  const data = buildPixelStats(events, { aggregation, startTime, endTime, ...(eventSource ? { eventSource } : {}) });
  return { status: 200, body: { data } };
}

function handleDatasetEdge(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const parentId = pathParams.id ?? '';
  const parent = ctx.store.getObject(parentId);
  if (!parent || (parent.type !== 'Page' && parent.type !== 'WhatsAppBusinessAccount')) {
    throw unknownObject(parentId);
  }
  const existing = ctx.store.listConnected(parent.id, 'dataset')[0];
  if (ctx.req.method === 'GET') {
    if (!existing) return { status: 200, body: { data: [] } };
    return { status: 200, body: { data: [{ id: existing.id, name: existing.fields.name }] } };
  }
  if (existing) {
    return { status: 200, body: { id: existing.id } };
  }
  const datasetId = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const name = typeof ctx.req.params.dataset_name === 'string' && ctx.req.params.dataset_name.trim()
    ? ctx.req.params.dataset_name.trim()
    : `${String(parent.fields.name ?? parent.id)} Dataset`;
  ctx.store.putObject({
    id: datasetId,
    type: 'AdsPixel',
    fields: { id: datasetId, name, creation_time: Math.floor(now / 1000) },
    created: now,
    updated: now,
    deleted: false,
  });
  ctx.store.connect(parent.id, 'dataset', datasetId);
  return { status: 200, body: { id: datasetId } };
}

function handleControlListEvents(ctx: RequestContext): OutgoingResponse {
  const rawLimit = Number(ctx.req.query.get('limit') ?? 50);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 50;
  const cursorRaw = ctx.req.query.get('cursor');
  const offset = cursorRaw ? Math.max(0, Number.parseInt(cursorRaw, 10) || 0) : 0;
  const pixelFilter = ctx.req.query.get('pixel_id') ?? undefined;
  const all = loadPixelEvents(ctx, pixelFilter).sort((a, b) => b.received_at - a.received_at || b.id.localeCompare(a.id));
  const slice = all.slice(offset, offset + limit);
  const next = offset + limit < all.length ? String(offset + limit) : null;
  return { status: 200, body: { data: slice, next } };
}

function handleControlGetEvent(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const obj = ctx.store.getObject(pathParams.id ?? '');
  if (!obj || obj.type !== EVENT_TYPE) {
    return { status: 404, body: { error: { code: 'not_found', message: 'Conversion event not found' } } };
  }
  return { status: 200, body: obj.fields };
}

const conversionsModule: SimModule = {
  name: 'conversions',
  seed(ctx: SimContext): void {
    const existing = ctx.store.listObjects('AdsPixel', 1);
    if (existing.length > 0) return;
    const adAccount = ctx.store.listObjects('AdAccount', 1)[0];
    const business = ctx.store.listObjects('Business', 1)[0];
    const pixelId = '100000000201';
    const now = ctx.clock.nowMs();
    ctx.store.putObject({
      id: pixelId,
      type: 'AdsPixel',
      fields: {
        id: pixelId,
        name: 'Example Retail Pixel',
        creation_time: Math.floor(now / 1000),
        ...(adAccount ? { owner_ad_account: adAccount.id } : {}),
        ...(business ? { owner_business: business.id } : {}),
      },
      created: now,
      updated: now,
      deleted: false,
    });
    if (adAccount) ctx.store.connect(adAccount.id, 'adspixels', pixelId);
    if (business) ctx.store.connect(business.id, 'owned_pixels', pixelId);
  },
  routes: [
    { method: 'POST', pattern: '/:id/events', coverage: ['AdsPixel/events'], handler: handlePostEvents },
    { method: 'GET', pattern: '/:id/stats', coverage: ['AdsPixel/stats', 'OfflineConversionDataSet/stats'], handler: handleGetStats },
    { method: 'GET', pattern: '/:id/dataset', coverage: ['Page/dataset', 'WhatsAppBusinessAccount/dataset'], handler: handleDatasetEdge },
    { method: 'POST', pattern: '/:id/dataset', coverage: ['Page/dataset', 'WhatsAppBusinessAccount/dataset'], handler: handleDatasetEdge },
  ],
  control: [
    { method: 'GET', pattern: '/events', handler: handleControlListEvents },
    { method: 'GET', pattern: '/events/:id', handler: handleControlGetEvent },
  ],
};

export default conversionsModule;
