// Unit tests for the catalog module (items_batch, check_batch_request_status, product sets, diagnostics, scheduled feeds).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { EventBus } from '../../src/core/events.ts';
import { FaultManager } from '../../src/core/faults.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { GraphRouter } from '../../src/core/router.ts';
import { SpecRegistry } from '../../src/core/spec.ts';
import { SimStore } from '../../src/core/store.ts';
import type { IncomingRequest, SimContext } from '../../src/core/types.ts';
import { UsageTracker } from '../../src/core/usage.ts';
import { WebhookDispatcher } from '../../src/core/webhooks.ts';
import catalogModule from '../../src/modules/catalog/index.ts';
import { SEED_SECRETS, seedWorld } from '../../seed/index.ts';

const CATALOG_ID = '100000000401';

function createHarness() {
  const clock = new FakeClock(Date.UTC(2026, 3, 1, 10, 0, 0));
  const ids = new SequentialIdSource(600000000000n);
  const spec = new SpecRegistry();
  const store = new SimStore(':memory:');
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const usage = new UsageTracker();
  const webhooks = new WebhookDispatcher({
    store, clock, ids, events, faults, trustPaths: [], timeoutMs: 1000,
    transport: async () => ({ status: 200, body: '', error: null }),
  });
  const config = loadConfig({});
  const sim: SimContext = { config, spec, store, clock, ids, events, webhooks, faults, usage };
  seedWorld(sim);
  catalogModule.seed?.(sim);
  const router = new GraphRouter(sim, [catalogModule]);
  return { sim, router, clock, close: () => store.close() };
}

function makeReq(method: string, path: string, params: Record<string, unknown> = {}, query: Record<string, string> = {}): IncomingRequest {
  const qs = new URLSearchParams(query);
  const merged = { ...params };
  for (const [k, v] of qs.entries()) if (!(k in merged)) merged[k] = v;
  return {
    method,
    rawMethod: method,
    host: '127.0.0.1',
    path: `/v27.0${path}`,
    version: 'v27.0',
    explicitVersion: true,
    segments: path.split('/').filter(Boolean),
    query: qs,
    headers: { authorization: `Bearer ${SEED_SECRETS.userToken}` },
    params: merged,
    files: [],
    rawBody: Buffer.alloc(0),
    remoteAddress: '127.0.0.1',
    isHttps: false,
  };
}

describe('catalog module', () => {
  it('processes items_batch with one bad item and transitions status via clock', async () => {
    const h = createHarness();
    try {
      const batchRes = await h.router.handle(makeReq('POST', `/${CATALOG_ID}/items_batch`, {
        item_type: 'PRODUCT_ITEM',
        requests: [
          {
            method: 'CREATE',
            data: {
              id: 'SKU-2001',
              title: 'Linen Shirt',
              description: 'Lightweight organic linen button-down shirt.',
              availability: 'in stock',
              condition: 'new',
              price: '45.00 USD',
              link: 'https://example.invalid/products/linen-shirt',
              image_link: 'https://example.invalid/images/linen-shirt.jpg',
            },
          },
          {
            method: 'CREATE',
            data: {
              id: 'SKU-BAD',
              title: 'Broken Item',
              price: 'not-a-price',
            },
          },
        ],
      }));
      assert.equal(batchRes.status, 200);
      const body = batchRes.body as { handles: string[]; validation_status: Array<{ retailer_id: string; errors: Array<{ message: string }> }> };
      assert.equal(body.handles.length, 1);
      const handle = body.handles[0] ?? '';
      assert.equal(body.validation_status[1]?.retailer_id, 'SKU-BAD');
      assert.ok((body.validation_status[1]?.errors.length ?? 0) > 0);

      const started = await h.router.handle(makeReq('GET', `/${CATALOG_ID}/check_batch_request_status`, {}, { handle }));
      assert.equal(started.status, 200);
      assert.equal((started.body as { data: Array<{ status: string; ids_of_invalid_requests: string[] }> }).data[0]?.status, 'started');
      assert.deepEqual((started.body as { data: Array<{ ids_of_invalid_requests: string[] }> }).data[0]?.ids_of_invalid_requests, []);

      h.clock.advanceMs(1500);
      const finished = await h.router.handle(makeReq('GET', `/${CATALOG_ID}/check_batch_request_status`, {}, {
        handle,
        load_ids_of_invalid_requests: 'true',
      }));
      assert.equal(finished.status, 200);
      const row = (finished.body as { data: Array<{ status: string; errors_total_count: number; ids_of_invalid_requests: string[] }> }).data[0];
      assert.equal(row?.status, 'finished');
      assert.ok((row?.errors_total_count ?? 0) >= 1);
      assert.deepEqual(row?.ids_of_invalid_requests, ['SKU-BAD']);
    } finally {
      h.close();
    }
  });

  it('filters ProductSet products and returns catalog diagnostics', async () => {
    const h = createHarness();
    try {
      const setRes = await h.router.handle(makeReq('POST', `/${CATALOG_ID}/product_sets`, {
        name: 'Bags Set',
        filter: JSON.stringify({ product_type: { i_contains: 'bags' } }),
      }));
      assert.equal(setRes.status, 200);
      const setId = (setRes.body as { id: string }).id;

      const products = await h.router.handle(makeReq('GET', `/${setId}/products`));
      assert.equal(products.status, 200);
      const list = (products.body as { data: Array<{ retailer_id: string }> }).data;
      assert.equal(list.length, 1);
      assert.equal(list[0]?.retailer_id, 'SKU-1001');

      const diag = await h.router.handle(makeReq('GET', `/${CATALOG_ID}/diagnostics`, {}, { severities: 'MUST_FIX' }));
      assert.equal(diag.status, 200);
      assert.equal((diag.body as { data: unknown[] }).data.length, 0);
    } finally {
      h.close();
    }
  });

  it('runs scheduled ProductFeed uploads when clock advances', async () => {
    const h = createHarness();
    try {
      const feedRes = await h.router.handle(makeReq('POST', `/${CATALOG_ID}/product_feeds`, {
        name: 'Hourly Feed',
        schedule: JSON.stringify({ interval: 'HOURLY', url: 'https://example.invalid/feed.tsv' }),
      }));
      assert.equal(feedRes.status, 200);
      const feedId = (feedRes.body as { id: string }).id;

      const setPayload = catalogModule.control?.find((r) => r.pattern === '/feeds/:id/payload');
      const tick = catalogModule.control?.find((r) => r.pattern === '/tick');
      assert.ok(setPayload && tick);

      await setPayload.handler({
        ...h.sim,
        req: makeReq('POST', `/feeds/${feedId}/payload`, {
          items: [
            {
              id: 'SKU-FEED-1',
              title: 'Feed Product',
              description: 'Ingested from synthetic hourly scheduled feed.',
              availability: 'in stock',
              condition: 'new',
              price: '19.99 USD',
              brand: 'Example Feed',
              link: 'https://example.invalid/products/feed-1',
              image_link: 'https://example.invalid/images/feed-1.jpg',
            },
          ],
        }),
        token: null, app: null, traceId: 'p1', responseHeaders: {},
      }, { id: feedId });

      const earlyTick = await tick.handler({
        ...h.sim, req: makeReq('POST', '/tick'), token: null, app: null, traceId: 't1', responseHeaders: {},
      }, {});
      assert.equal((earlyTick.body as { triggered: unknown[] }).triggered.length, 0);

      h.clock.advanceMs(60 * 60 * 1000);
      const dueTick = await tick.handler({
        ...h.sim, req: makeReq('POST', '/tick'), token: null, app: null, traceId: 't2', responseHeaders: {},
      }, {});
      assert.equal((dueTick.body as { triggered: unknown[] }).triggered.length, 1);

      const uploads = await h.router.handle(makeReq('GET', `/${feedId}/uploads`));
      assert.equal(uploads.status, 200);
      const upList = (uploads.body as { data: Array<{ num_persisted_items: number }> }).data;
      assert.equal(upList.length, 1);
      assert.equal(upList[0]?.num_persisted_items, 1);
    } finally {
      h.close();
    }
  });
});
