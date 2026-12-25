// Catalog module: ProductCatalog, ProductItem, ProductSet, ProductFeed, items_batch, diagnostics, scheduled feeds.
// docs: ads-commerce/marketing-api/reference/product-catalog/items_batch.md
// docs: ads-commerce/marketing-api/reference/product-catalog/check_batch_request_status.md
// docs: ads-commerce/marketing-api/reference/product-catalog/diagnostics.md
// docs: ads-commerce/marketing-api/reference/product-catalog/product_feeds.md
// docs: ads-commerce/catalog/guides/scheduled-feeds.md
import { invalidParameter, missingParameter, unknownObject } from '../../core/errors.ts';
import { parseFields } from '../../core/fields.ts';
import { paginate, parsePagingParams } from '../../core/paging.ts';
import { nodeType } from '../../core/route-match.ts';
import type { GraphObject, OutgoingResponse, Params, RequestContext, SimContext, SimModule } from '../../core/types.ts';
import {
  catalogControlRoutes,
  findProductByRetailerId,
  handleFeedUploads,
  handleUploadSchedules,
  upsertProductItem,
} from './feeds.ts';
import { computeNextRunMs, validateFeedSchedule } from './schedule.ts';
import {
  buildCatalogDiagnostics,
  isPlainObject,
  matchesProductSetFilter,
  MAX_BATCH_ITEMS,
  normalizeProductFields,
  parseJsonMaybe,
  validateBatchItem,
  type ItemValidationStatus,
} from './validate.ts';

const BATCH_TYPE = 'SimCatalogBatch';
const BATCH_FINISH_DELAY_MS = 1000;

interface StoredBatch {
  handle: string;
  catalog_id: string;
  created_at: number;
  warnings: Array<{ line: number; id: string; message: string }>;
  errors: Array<{ line: number; id: string; message: string }>;
  ids_of_invalid_requests: string[];
}

function serializeProduct(ctx: RequestContext, obj: GraphObject, fieldsParam: string | null): Record<string, unknown> {
  const selections = parseFields(fieldsParam ?? undefined);
  if (selections.length === 0) {
    return { id: obj.id, retailer_id: obj.fields.retailer_id, name: obj.fields.name ?? obj.fields.title };
  }
  const out: Record<string, unknown> = { id: obj.id };
  for (const sel of selections) {
    if (sel.name === 'id') out.id = obj.id;
    else if (Object.hasOwn(obj.fields, sel.name)) out[sel.name] = obj.fields[sel.name];
    else if (ctx.spec.hasField('ProductItem', sel.name)) out[sel.name] = undefined;
    else throw invalidParameter(`Tried accessing nonexisting field (${sel.name}) on node type (ProductItem)`, 'fields');
  }
  return out;
}

function handleItemsBatch(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const catalogId = pathParams.id ?? '';
  const catalog = ctx.store.getObject(catalogId);
  if (!catalog || catalog.type !== 'ProductCatalog') throw unknownObject(catalogId);

  const itemType = typeof ctx.req.params.item_type === 'string' ? ctx.req.params.item_type.trim() : '';
  if (!itemType) throw missingParameter('item_type');

  const rawRequests = parseJsonMaybe(ctx.req.params.requests);
  if (!Array.isArray(rawRequests)) throw missingParameter('requests');
  if (rawRequests.length > MAX_BATCH_ITEMS) {
    throw invalidParameter(`requests cannot contain more than ${MAX_BATCH_ITEMS} items`, 'requests');
  }
  const allowUpsert = ctx.req.params.allow_upsert !== false && ctx.req.params.allow_upsert !== 'false';

  const validationStatus: ItemValidationStatus[] = [];
  const batchWarnings: StoredBatch['warnings'] = [];
  const batchErrors: StoredBatch['errors'] = [];
  const invalidIds: string[] = [];
  let appliedCount = 0;

  for (let i = 0; i < rawRequests.length; i += 1) {
    const entry = rawRequests[i];
    if (!isPlainObject(entry)) {
      batchErrors.push({ line: i + 1, id: '', message: 'Each request entry must be an object with method and data.' });
      validationStatus.push({ retailer_id: '', errors: [{ message: 'Invalid request entry.' }], warnings: [] });
      continue;
    }
    const method = String(entry.method ?? '').toUpperCase();
    const data = isPlainObject(entry.data) ? entry.data : {};
    if (method !== 'CREATE' && method !== 'UPDATE' && method !== 'DELETE') {
      const rid = String(data.id ?? data.retailer_id ?? '');
      const msg = `Invalid method '${method}'. Expected CREATE, UPDATE, or DELETE.`;
      batchErrors.push({ line: i + 1, id: rid, message: msg });
      if (rid) invalidIds.push(rid);
      validationStatus.push({ retailer_id: rid, errors: [{ message: msg }], warnings: [] });
      continue;
    }
    const rid = String(data.id ?? data.retailer_id ?? '').trim();
    const existing = rid ? findProductByRetailerId(ctx, catalogId, rid) : undefined;
    const status = validateBatchItem(method, data, allowUpsert, Boolean(existing));
    validationStatus.push(status);

    for (const w of status.warnings) batchWarnings.push({ line: i + 1, id: status.retailer_id, message: w.message });
    if (status.errors.length > 0) {
      for (const e of status.errors) batchErrors.push({ line: i + 1, id: status.retailer_id, message: e.message });
      invalidIds.push(status.retailer_id);
      continue;
    }

    appliedCount += 1;
    if (method === 'DELETE' && existing) {
      ctx.store.deleteObject(existing.id, ctx.clock.nowMs());
      ctx.store.disconnect(catalogId, 'products', existing.id);
    } else if (method === 'CREATE' || method === 'UPDATE') {
      upsertProductItem(ctx, catalogId, status.retailer_id, data);
    }
  }

  const handles: string[] = [];
  if (appliedCount > 0 || batchErrors.length > 0) {
    const handle = ctx.ids.nextOpaque('batch');
    const now = ctx.clock.nowMs();
    const stored: StoredBatch = {
      handle,
      catalog_id: catalogId,
      created_at: now,
      warnings: batchWarnings,
      errors: batchErrors,
      ids_of_invalid_requests: invalidIds,
    };
    ctx.store.putObject({
      id: handle,
      type: BATCH_TYPE,
      fields: stored as unknown as Record<string, unknown>,
      created: now,
      updated: now,
      deleted: false,
    });
    if (appliedCount > 0) handles.push(handle);
  }

  ctx.events.emit('catalog.batch', { catalog_id: catalogId, applied: appliedCount, errors: batchErrors.length });
  return { status: 200, body: { handles, validation_status: validationStatus } };
}

function handleCheckBatchStatus(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const catalogId = pathParams.id ?? '';
  const catalog = ctx.store.getObject(catalogId);
  if (!catalog || catalog.type !== 'ProductCatalog') throw unknownObject(catalogId);

  const handle = ctx.req.query.get('handle') ?? (typeof ctx.req.params.handle === 'string' ? ctx.req.params.handle : '');
  if (!handle) throw missingParameter('handle');
  const obj = ctx.store.getObject(handle);
  if (!obj || obj.type !== BATCH_TYPE) throw unknownObject(handle);
  const batch = obj.fields as unknown as StoredBatch;
  if (batch.catalog_id !== catalogId) throw unknownObject(handle);

  const loadInvalid =
    ctx.req.query.get('load_ids_of_invalid_requests') === 'true' ||
    ctx.req.params.load_ids_of_invalid_requests === true ||
    ctx.req.params.load_ids_of_invalid_requests === 'true';
  const status = ctx.clock.nowMs() >= batch.created_at + BATCH_FINISH_DELAY_MS ? 'finished' : 'started';

  return {
    status: 200,
    body: {
      data: [{
        handle: batch.handle,
        status,
        warnings: batch.warnings,
        errors: batch.errors,
        errors_total_count: batch.errors.length,
        ids_of_invalid_requests: loadInvalid ? batch.ids_of_invalid_requests : [],
      }],
    },
  };
}

function parseFilterSet(raw: unknown): Set<string> | undefined {
  const parsed = parseJsonMaybe(raw);
  if (Array.isArray(parsed)) return new Set(parsed.map((x) => String(x)));
  if (typeof parsed === 'string' && parsed.trim()) return new Set(parsed.split(',').map((s) => s.trim()).filter(Boolean));
  return undefined;
}

function handleDiagnostics(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const catalogId = pathParams.id ?? '';
  const catalog = ctx.store.getObject(catalogId);
  if (!catalog || catalog.type !== 'ProductCatalog') throw unknownObject(catalogId);
  const products = ctx.store.listConnected(catalog.id, 'products');
  const groups = buildCatalogDiagnostics(products, {
    severities: parseFilterSet(ctx.req.query.get('severities') ?? ctx.req.params.severities),
    types: parseFilterSet(ctx.req.query.get('types') ?? ctx.req.params.types),
    affectedChannels: parseFilterSet(ctx.req.query.get('affected_channels') ?? ctx.req.params.affected_channels),
    affectedEntities: parseFilterSet(ctx.req.query.get('affected_entities') ?? ctx.req.params.affected_entities),
  });
  return { status: 200, body: { data: groups } };
}

function handleGetProducts(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const nodeId = pathParams.id ?? '';
  const node = ctx.store.getObject(nodeId);
  if (!node || (node.type !== 'ProductCatalog' && node.type !== 'ProductSet' && node.type !== 'ProductFeed')) {
    throw unknownObject(nodeId);
  }
  let products: GraphObject[];
  if (node.type === 'ProductSet') {
    const catalogId = String(node.fields.product_catalog ?? '');
    const all = catalogId ? ctx.store.listConnected(catalogId, 'products') : [];
    products = all.filter((p) => matchesProductSetFilter(p, node.fields.filter));
  } else {
    products = ctx.store.listConnected(node.id, 'products');
  }
  const extraFilter = ctx.req.query.get('filter') ?? ctx.req.params.filter;
  if (extraFilter) products = products.filter((p) => matchesProductSetFilter(p, extraFilter));
  const fieldsParam = ctx.req.query.get('fields') ?? (typeof ctx.req.params.fields === 'string' ? ctx.req.params.fields : null);
  const items = products.map((p) => serializeProduct(ctx, p, fieldsParam));
  const pagingInput = parsePagingParams(ctx.req.query, ctx.req.params);
  const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
  return { status: 200, body: paginate(items, pagingInput, baseUrl, ctx.req.query) };
}

const catalogModule: SimModule = {
  name: 'catalog',
  seed(ctx: SimContext): void {
    if (ctx.store.listObjects('ProductCatalog', 1).length > 0) return;
    const business = ctx.store.listObjects('Business', 1)[0];
    const catalogId = '100000000401';
    const setId = '100000000411';
    const now = ctx.clock.nowMs();
    ctx.store.putObject({
      id: catalogId,
      type: 'ProductCatalog',
      fields: { id: catalogId, name: 'Example Retail Catalog', vertical: 'commerce', ...(business ? { business: business.id } : {}) },
      created: now,
      updated: now,
      deleted: false,
    });
    if (business) ctx.store.connect(business.id, 'owned_product_catalogs', catalogId);
    upsertProductItem(ctx, catalogId, 'SKU-1001', {
      title: 'Canvas Tote Bag',
      description: 'Durable organic cotton tote bag for everyday shopping.',
      availability: 'in stock',
      condition: 'new',
      price: '24.99 USD',
      brand: 'Example Goods',
      link: 'https://example.invalid/products/tote-bag',
      image_link: 'https://example.invalid/images/tote-bag.jpg',
      product_type: 'Accessories > Bags',
    });
    upsertProductItem(ctx, catalogId, 'SKU-1002', {
      title: 'Merino Crew Socks',
      description: 'Breathable merino wool socks in neutral colors.',
      availability: 'in stock',
      condition: 'new',
      price: '14.00 USD',
      brand: 'Example Goods',
      link: 'https://example.invalid/products/crew-socks',
      image_link: 'https://example.invalid/images/crew-socks.jpg',
      product_type: 'Apparel > Socks',
    });
    ctx.store.putObject({
      id: setId,
      type: 'ProductSet',
      fields: { id: setId, name: 'All Products', product_catalog: catalogId, filter: {} },
      created: now,
      updated: now,
      deleted: false,
    });
    ctx.store.connect(catalogId, 'product_sets', setId);
  },
  routes: [
    { method: 'POST', pattern: '/:id/items_batch', coverage: ['ProductCatalog/items_batch'], handler: handleItemsBatch },
    { method: 'GET', pattern: '/:id/check_batch_request_status', coverage: ['ProductCatalog/check_batch_request_status'], handler: handleCheckBatchStatus },
    { method: 'GET', pattern: '/:id/diagnostics', coverage: ['ProductCatalog/diagnostics'], handler: handleDiagnostics },
    { method: 'GET', pattern: '/:id/products', coverage: ['ProductCatalog/products', 'ProductSet/products', 'ProductFeed/products'], handler: handleGetProducts },
    { method: 'GET', pattern: '/:id/uploads', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'ProductFeed', coverage: ['ProductFeed/uploads'], handler: handleFeedUploads },
    { method: 'POST', pattern: '/:id/uploads', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'ProductFeed', coverage: ['ProductFeed/uploads'], handler: handleFeedUploads },
    { method: 'GET', pattern: '/:id/upload_schedules', coverage: ['ProductFeed/upload_schedules'], handler: handleUploadSchedules },
    { method: 'POST', pattern: '/:id/upload_schedules', coverage: ['ProductFeed/upload_schedules'], handler: handleUploadSchedules },
  ],
  hooks: {
    'ProductCatalog/products': {
      beforeCreate(ctx: RequestContext, params: Params): Params {
        const rid = typeof params.retailer_id === 'string' && params.retailer_id ? params.retailer_id : ctx.ids.nextId();
        return { ...normalizeProductFields(params, rid), catalog_id: ctx.req.segments[0] ?? '' };
      },
    },
    'ProductCatalog/product_sets': {
      beforeCreate(ctx: RequestContext, params: Params): Params {
        return { ...params, product_catalog: ctx.req.segments[0] ?? '' };
      },
    },
    'ProductCatalog/product_feeds': {
      beforeCreate(ctx: RequestContext, params: Params): Params {
        const now = ctx.clock.nowMs();
        const out: Params = { ...params, catalog_id: ctx.req.segments[0] ?? '' };
        if (params.schedule !== undefined) {
          const sched = validateFeedSchedule(params.schedule, now, 'schedule');
          out.schedule = sched;
          out._sim_next_run_ms = computeNextRunMs(sched, now);
        }
        if (params.update_schedule !== undefined) {
          const us = validateFeedSchedule(params.update_schedule, now, 'update_schedule');
          out.update_schedule = us;
          out._sim_next_update_ms = computeNextRunMs(us, now);
        }
        return out;
      },
    },
    ProductCatalog: {
      read: {
        product_count: (ctx, obj) => ctx.store.listConnected(obj.id, 'products').length,
        feed_count: (ctx, obj) => ctx.store.listConnected(obj.id, 'product_feeds').length,
      },
    },
    ProductSet: {
      read: {
        product_count: (ctx, obj) => {
          const catalogId = String(obj.fields.product_catalog ?? '');
          const all = catalogId ? ctx.store.listConnected(catalogId, 'products') : [];
          return all.filter((p) => matchesProductSetFilter(p, obj.fields.filter)).length;
        },
      },
    },
    ProductFeed: {
      read: {
        product_count: (ctx, obj) => ctx.store.listConnected(obj.id, 'products').length,
      },
    },
  },
  control: catalogControlRoutes,
};

export default catalogModule;
