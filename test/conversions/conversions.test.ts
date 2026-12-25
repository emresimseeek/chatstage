// Unit tests for the conversions module (CAPI validation, hashing, age window, deduplication, messaging events, stats).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
import conversionsModule from '../../src/modules/conversions/index.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

const PIXEL_ID = '100000000201';

function sha256(v: string): string {
  return createHash('sha256').update(v, 'utf8').digest('hex');
}

function createHarness() {
  const clock = new FakeClock(Date.UTC(2026, 5, 1, 12, 0, 0));
  const ids = new SequentialIdSource(400000000000n);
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
  conversionsModule.seed?.(sim);
  const router = new GraphRouter(sim, [conversionsModule]);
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

describe('conversions module', () => {
  it('accepts valid purchase, deduplicates by event_id within 48h, and updates stats', async () => {
    const h = createHarness();
    try {
      const now = h.clock.nowSeconds();
      const event = {
        event_name: 'Purchase',
        event_time: now - 60,
        event_id: 'ord-1001',
        action_source: 'website',
        event_source_url: 'https://example.invalid/checkout',
        user_data: {
          em: [sha256('buyer@example.test')],
          client_ip_address: '198.51.100.10',
          client_user_agent: 'SimBrowser/1.0',
        },
        custom_data: { currency: 'USD', value: 49.5 },
      };

      const first = await h.router.handle(makeReq('POST', `/${PIXEL_ID}/events`, {
        data: [event],
        test_event_code: 'TEST123',
      }));
      assert.equal(first.status, 200);
      assert.equal((first.body as { events_received: number }).events_received, 1);

      const dup = await h.router.handle(makeReq('POST', `/${PIXEL_ID}/events`, {
        data: [event],
      }));
      assert.equal(dup.status, 200);
      const dupBody = dup.body as { events_received: number; messages: string[] };
      assert.equal(dupBody.events_received, 0);
      assert.equal(dupBody.messages.length, 1);

      const stats = await h.router.handle(makeReq('GET', `/${PIXEL_ID}/stats`, {}, {
        aggregation: 'event_total_counts',
        start_time: String(now - 3600),
        end_time: String(now + 60),
      }));
      assert.equal(stats.status, 200);
      const rows = (stats.body as { data: Array<{ data: Array<{ value: string; count: number }> }> }).data;
      assert.equal(rows[0]?.data[0]?.value, 'Purchase');
      assert.equal(rows[0]?.data[0]?.count, 1);
    } finally {
      h.close();
    }
  });

  it('rejects entire batch when any event_time is older than 7 days', async () => {
    const h = createHarness();
    try {
      const now = h.clock.nowSeconds();
      const res = await h.router.handle(makeReq('POST', `/${PIXEL_ID}/events`, {
        data: [
          {
            event_name: 'ViewContent',
            event_time: now - 30,
            event_id: 'valid-1',
            action_source: 'website',
            event_source_url: 'https://example.invalid/p/1',
            user_data: { em: [sha256('a@example.test')], client_user_agent: 'SimBrowser/1.0' },
          },
          {
            event_name: 'ViewContent',
            event_time: now - 8 * 24 * 60 * 60,
            event_id: 'old-1',
            action_source: 'website',
            event_source_url: 'https://example.invalid/p/2',
            user_data: { em: [sha256('b@example.test')], client_user_agent: 'SimBrowser/1.0' },
          },
        ],
      }));
      assert.equal(res.status, 400);
      assert.equal((res.body as { error: { error_subcode: number } }).error.error_subcode, 2804050);
      assert.equal(h.sim.store.listObjects('SimConversionEvent', 10).length, 0);
    } finally {
      h.close();
    }
  });

  it('handles partial failure by accepting valid event with event_id while rejecting bad hash', async () => {
    const h = createHarness();
    try {
      const now = h.clock.nowSeconds();
      const res = await h.router.handle(makeReq('POST', `/${PIXEL_ID}/events`, {
        data: [
          {
            event_name: 'Lead',
            event_time: now - 10,
            event_id: 'lead-ok-1',
            action_source: 'chat',
            user_data: { ph: [sha256('15550100099')] },
          },
          {
            event_name: 'Lead',
            event_time: now - 10,
            event_id: 'lead-bad-1',
            action_source: 'chat',
            user_data: { em: ['plain@example.test'] },
          },
        ],
      }));
      assert.equal(res.status, 400);
      const events = h.sim.store.listObjects('SimConversionEvent', 10);
      assert.equal(events.length, 2);
      const verdicts = events.map((e) => e.fields.verdict).sort();
      assert.deepEqual(verdicts, ['accepted', 'rejected']);
    } finally {
      h.close();
    }
  });

  it('validates business_messaging events for WhatsApp and Messenger', async () => {
    const h = createHarness();
    try {
      const now = h.clock.nowSeconds();
      const waOk = await h.router.handle(makeReq('POST', `/${PIXEL_ID}/events`, {
        data: [
          {
            event_name: 'Purchase',
            event_time: now - 5,
            action_source: 'business_messaging',
            messaging_channel: 'whatsapp',
            user_data: { whatsapp_business_account_id: SEED_IDS.wabaId, ctwa_clid: 'ctwa_demo_123' },
            custom_data: { currency: 'USD', value: 25 },
          },
        ],
      }));
      assert.equal(waOk.status, 200);

      const waExternalOnly = await h.router.handle(makeReq('POST', `/${PIXEL_ID}/events`, {
        data: [
          {
            event_name: 'Lead',
            event_time: now - 5,
            action_source: 'business_messaging',
            messaging_channel: 'whatsapp',
            user_data: { page_id: SEED_IDS.pageId, external_id: 'ext-only-1' },
          },
        ],
      }));
      assert.equal(waExternalOnly.status, 400);

      const msgOk = await h.router.handle(makeReq('POST', `/${PIXEL_ID}/events`, {
        data: [
          {
            event_name: 'Lead',
            event_time: now - 5,
            action_source: 'business_messaging',
            messaging_channel: 'messenger',
            user_data: { page_id: SEED_IDS.pageId, page_scoped_user_id: 'psid_0001' },
          },
        ],
      }));
      assert.equal(msgOk.status, 200);

      // Official SDK v27.0 appends a base64 metadata tag after `.` to SHA-256 PII digests.
      const sdkTagOk = await h.router.handle(makeReq('POST', `/${PIXEL_ID}/events`, {
        data: [
          {
            event_name: 'Lead',
            event_time: now - 5,
            action_source: 'chat',
            user_data: { em: [`${sha256('buyer@example.invalid')}.AQQCAQMC`] },
          },
        ],
      }));
      assert.equal(sdkTagOk.status, 200);
    } finally {
      h.close();
    }
  });
});
