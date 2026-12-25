// Product Feed uploads, schedules and clock-driven tick handlers for the catalog module.
// docs: ads-commerce/marketing-api/reference/product-catalog/product_feeds.md
// docs: ads-commerce/catalog/guides/scheduled-feeds.md
import { unknownObject } from '../../core/errors.ts';
import type { GraphObject, OutgoingResponse, RequestContext, Route, SimContext } from '../../core/types.ts';
import { computeNextRunMs, validateFeedSchedule, type ParsedFeedSchedule } from './schedule.ts';
import { isPlainObject, normalizeProductFields, validateBatchItem } from './validate.ts';

export function findProductByRetailerId(ctx: SimContext, catalogId: string, retailerId: string): GraphObject | undefined {
  return ctx.store.listConnected(catalogId, 'products').find((p) => String(p.fields.retailer_id ?? '') === retailerId);
}

export function upsertProductItem(
  ctx: SimContext,
  catalogId: string,
  retailerId: string,
  data: Record<string, unknown>,
  feedId?: string,
): GraphObject {
  const now = ctx.clock.nowMs();
  const existing = findProductByRetailerId(ctx, catalogId, retailerId);
  const normalized = normalizeProductFields(data, retailerId);
  if (existing) {
    const updated: GraphObject = {
      ...existing,
      fields: { ...existing.fields, ...normalized, id: existing.id, retailer_id: retailerId },
      updated: now,
    };
    ctx.store.putObject(updated);
    if (feedId) ctx.store.connect(feedId, 'products', updated.id);
    return updated;
  }
  const itemId = ctx.ids.nextId();
  const created: GraphObject = {
    id: itemId,
    type: 'ProductItem',
    fields: { ...normalized, id: itemId, retailer_id: retailerId, catalog_id: catalogId },
    created: now,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(created);
  ctx.store.connect(catalogId, 'products', created.id);
  if (feedId) ctx.store.connect(feedId, 'products', created.id);
  return created;
}

function runFeedUpload(ctx: SimContext, feed: GraphObject, isUpdateOnly: boolean): GraphObject {
  const now = ctx.clock.nowMs();
  const uploadId = ctx.ids.nextId();
  const catalogId = String(feed.fields.catalog_id ?? '');
  const rawPayload = feed.fields._sim_feed_items;
  const items = Array.isArray(rawPayload) ? rawPayload : [];
  let createdCount = 0;
  let updatedCount = 0;
  let errorCount = 0;
  const seenIds = new Set<string>();

  for (const raw of items) {
    if (!isPlainObject(raw)) {
      errorCount += 1;
      continue;
    }
    const rid = String(raw.id ?? raw.retailer_id ?? '').trim();
    if (!rid) {
      errorCount += 1;
      continue;
    }
    const exists = Boolean(findProductByRetailerId(ctx, catalogId, rid));
    const check = validateBatchItem(exists ? 'UPDATE' : 'CREATE', raw, true, exists);
    if (check.errors.length > 0) {
      errorCount += 1;
      continue;
    }
    upsertProductItem(ctx, catalogId, rid, raw, feed.id);
    seenIds.add(rid);
    if (exists) updatedCount += 1;
    else createdCount += 1;
  }

  let deletedCount = 0;
  if (!isUpdateOnly && feed.fields.deletion_enabled !== false && items.length > 0) {
    for (const p of ctx.store.listConnected(feed.id, 'products')) {
      const rid = String(p.fields.retailer_id ?? '');
      if (!seenIds.has(rid)) {
        ctx.store.deleteObject(p.id, now);
        ctx.store.disconnect(catalogId, 'products', p.id);
        ctx.store.disconnect(feed.id, 'products', p.id);
        deletedCount += 1;
      }
    }
  }

  const upload: GraphObject = {
    id: uploadId,
    type: 'ProductFeedUpload',
    fields: {
      id: uploadId,
      end_time: new Date(now).toISOString().replace(/\.\d{3}Z$/, '+0000'),
      error_count: errorCount,
      warning_count: 0,
      num_detected_items: items.length,
      num_persisted_items: createdCount + updatedCount,
      num_invalid_items: errorCount,
      num_deleted_items: deletedCount,
    },
    created: now,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(upload);
  ctx.store.connect(feed.id, 'uploads', uploadId);
  ctx.store.putObject({ ...feed, fields: { ...feed.fields, latest_upload: upload.fields }, updated: now });
  return upload;
}

export function handleFeedUploads(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const feedId = pathParams.id ?? '';
  const feed = ctx.store.getObject(feedId);
  if (!feed || feed.type !== 'ProductFeed') throw unknownObject(feedId);
  if (ctx.req.method === 'GET') {
    const uploads = ctx.store.listConnected(feed.id, 'uploads');
    return { status: 200, body: { data: uploads.map((u) => u.fields) } };
  }
  const updateOnly = ctx.req.params.update_only === true || ctx.req.params.update_only === 'true';
  const upload = runFeedUpload(ctx, feed, updateOnly);
  return { status: 200, body: { id: upload.id } };
}

export function handleUploadSchedules(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const feedId = pathParams.id ?? '';
  const feed = ctx.store.getObject(feedId);
  if (!feed || feed.type !== 'ProductFeed') throw unknownObject(feedId);
  if (ctx.req.method === 'GET') {
    const sched = feed.fields.schedule;
    return { status: 200, body: { data: sched ? [sched] : [] } };
  }
  const validated = validateFeedSchedule(ctx.req.params.upload_schedule ?? ctx.req.params.schedule, ctx.clock.nowMs(), 'upload_schedule');
  const nextRun = computeNextRunMs(validated, ctx.clock.nowMs());
  ctx.store.putObject({
    ...feed,
    fields: { ...feed.fields, schedule: validated, _sim_next_run_ms: nextRun },
    updated: ctx.clock.nowMs(),
  });
  return { status: 200, body: { id: feed.id } };
}

function handleControlTick(ctx: RequestContext): OutgoingResponse {
  const now = ctx.clock.nowMs();
  const feeds = ctx.store.listObjects('ProductFeed', 500);
  const triggered: Array<{ feed_id: string; upload_id: string; kind: 'schedule' | 'update_schedule' }> = [];
  for (const feed of feeds) {
    const sched = feed.fields.schedule as ParsedFeedSchedule | undefined;
    const nextRun = Number(feed.fields._sim_next_run_ms ?? 0);
    if (sched && sched.status === 'active' && nextRun > 0 && now >= nextRun) {
      const upload = runFeedUpload(ctx, feed, false);
      const updated = ctx.store.getObject(feed.id) ?? feed;
      ctx.store.putObject({
        ...updated,
        fields: { ...updated.fields, _sim_next_run_ms: computeNextRunMs(sched, now) },
        updated: now,
      });
      triggered.push({ feed_id: feed.id, upload_id: upload.id, kind: 'schedule' });
    }
    const updateSched = feed.fields.update_schedule as ParsedFeedSchedule | undefined;
    const nextUpdate = Number(feed.fields._sim_next_update_ms ?? 0);
    if (updateSched && updateSched.status === 'active' && nextUpdate > 0 && now >= nextUpdate) {
      const latest = ctx.store.getObject(feed.id) ?? feed;
      const upload = runFeedUpload(ctx, latest, true);
      const updated = ctx.store.getObject(feed.id) ?? latest;
      ctx.store.putObject({
        ...updated,
        fields: { ...updated.fields, _sim_next_update_ms: computeNextRunMs(updateSched, now) },
        updated: now,
      });
      triggered.push({ feed_id: feed.id, upload_id: upload.id, kind: 'update_schedule' });
    }
  }
  return { status: 200, body: { ticked_at: now, triggered } };
}

function handleControlSetFeedPayload(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const feed = ctx.store.getObject(pathParams.id ?? '');
  if (!feed || feed.type !== 'ProductFeed') {
    return { status: 404, body: { error: { code: 'not_found', message: 'ProductFeed not found' } } };
  }
  if (!Array.isArray(ctx.req.params.items)) {
    return { status: 400, body: { error: { code: 'invalid_params', message: 'items array is required' } } };
  }
  ctx.store.putObject({
    ...feed,
    fields: { ...feed.fields, _sim_feed_items: ctx.req.params.items },
    updated: ctx.clock.nowMs(),
  });
  return { status: 200, body: { id: feed.id, count: ctx.req.params.items.length } };
}

export const catalogControlRoutes: Route[] = [
  { method: 'POST', pattern: '/tick', handler: handleControlTick },
  { method: 'POST', pattern: '/feeds/:id/payload', handler: handleControlSetFeedPayload },
];
