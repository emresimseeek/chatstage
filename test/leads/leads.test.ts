// Unit tests for the leads module (LeadgenForm, Lead, filtering, leads_retrieval permission, test_leads, webhook).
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
import leadsModule from '../../src/modules/leads/index.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

const FORM_ID = '100000000301';

function createHarness() {
  const receivedWebhooks: Array<{ url: string; body: string }> = [];
  const clock = new FakeClock(Date.UTC(2026, 2, 10, 12, 0, 0));
  const ids = new SequentialIdSource(500000000000n);
  const spec = new SpecRegistry();
  const store = new SimStore(':memory:');
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const usage = new UsageTracker();
  const webhooks = new WebhookDispatcher({
    store, clock, ids, events, faults, trustPaths: [], timeoutMs: 1000,
    transport: async (opts) => {
      if (opts.method === 'POST' && opts.body) {
        receivedWebhooks.push({ url: opts.url, body: opts.body });
      }
      return { status: 200, body: 'ok', error: null };
    },
  });
  const config = loadConfig({});
  const sim: SimContext = { config, spec, store, clock, ids, events, webhooks, faults, usage };
  seedWorld(sim);
  leadsModule.seed?.(sim);
  store.putToken({
    token: 'sim-leads-token-0001',
    appId: SEED_IDS.appId,
    type: 'page',
    userId: SEED_IDS.userId,
    pageId: SEED_IDS.pageId,
    scopes: ['pages_show_list', 'pages_read_engagement', 'leads_retrieval'],
    expiresAt: null,
    isValid: true,
    issuedAt: clock.nowSeconds(),
  });
  store.putSubscription({
    appId: SEED_IDS.appId,
    object: 'page',
    callbackUrl: 'http://127.0.0.1:19999/webhook',
    verifyToken: 'sim-verify',
    fields: ['leadgen'],
    active: true,
    updatedAt: clock.nowMs(),
  });
  store.putSubscribedApp({
    objectId: SEED_IDS.pageId,
    appId: SEED_IDS.appId,
    subscribedFields: ['leadgen'],
    updatedAt: clock.nowMs(),
  });
  const router = new GraphRouter(sim, [leadsModule]);
  return { sim, router, clock, receivedWebhooks, close: () => store.close() };
}

function makeReq(method: string, path: string, token: string, params: Record<string, unknown> = {}, query: Record<string, string> = {}): IncomingRequest {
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
    headers: { authorization: `Bearer ${token}` },
    params: merged,
    files: [],
    rawBody: Buffer.alloc(0),
    remoteAddress: '127.0.0.1',
    isHttps: false,
  };
}

describe('leads module', () => {
  it('enforces leads_retrieval permission error when reading leads', async () => {
    const h = createHarness();
    try {
      const denied = await h.router.handle(makeReq('GET', `/${FORM_ID}/leads`, SEED_SECRETS.limitedPageToken));
      assert.equal(denied.status, 403);
      assert.equal((denied.body as { error: { code: number } }).error.code, 200);
    } finally {
      h.close();
    }
  });

  it('submits lead via control handler, fires leadgen webhook, and filters by time_created', async () => {
    const h = createHarness();
    try {
      const submit = leadsModule.control?.find((r) => r.method === 'POST' && r.pattern === '/:form/submit');
      assert.ok(submit);
      const t1 = h.clock.nowSeconds();
      const ctx1 = {
        ...h.sim,
        req: makeReq('POST', `/${FORM_ID}/submit`, '', { answers: { full_name: 'Ada Example', email: 'ada@example.test' } }),
        token: null, app: null, traceId: 't1', responseHeaders: {},
      };
      const out1 = await submit.handler(ctx1, { form: FORM_ID });
      assert.equal(out1.status, 200);
      assert.equal(h.receivedWebhooks.length, 1);
      const whPayload = JSON.parse(h.receivedWebhooks[0]?.body ?? '{}') as { object: string; entry: Array<{ changes: Array<{ field: string; value: { form_id: string } }> }> };
      assert.equal(whPayload.object, 'page');
      assert.equal(whPayload.entry[0]?.changes[0]?.field, 'leadgen');
      assert.equal(whPayload.entry[0]?.changes[0]?.value.form_id, FORM_ID);

      h.clock.advanceMs(120_000);
      const ctx2 = {
        ...h.sim,
        req: makeReq('POST', `/${FORM_ID}/submit`, '', { answers: { full_name: 'Grace Example', email: 'grace@example.test' } }),
        token: null, app: null, traceId: 't2', responseHeaders: {},
      };
      await submit.handler(ctx2, { form: FORM_ID });

      const filtered = await h.router.handle(makeReq('GET', `/${FORM_ID}/leads`, 'sim-leads-token-0001', {}, {
        filtering: JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: t1 }]),
        fields: 'id,field_data,created_time',
      }));
      assert.equal(filtered.status, 200);
      const data = (filtered.body as { data: Array<{ field_data: Array<{ name: string; values: string[] }> }> }).data;
      assert.equal(data.length, 1);
      assert.equal(data[0]?.field_data[0]?.values[0], 'Grace Example');
    } finally {
      h.close();
    }
  });

  it('enforces single test lead per form until deleted', async () => {
    const h = createHarness();
    try {
      const first = await h.router.handle(makeReq('POST', `/${FORM_ID}/test_leads`, 'sim-leads-token-0001', {
        field_data: [{ name: 'email', values: ['test1@example.test'] }],
      }));
      assert.equal(first.status, 200);
      const leadId = (first.body as { id: string }).id;

      const second = await h.router.handle(makeReq('POST', `/${FORM_ID}/test_leads`, 'sim-leads-token-0001'));
      assert.equal(second.status, 400);

      const del = await h.router.handle(makeReq('DELETE', `/${leadId}`, 'sim-leads-token-0001'));
      assert.equal(del.status, 200);

      const third = await h.router.handle(makeReq('POST', `/${FORM_ID}/test_leads`, 'sim-leads-token-0001'));
      assert.equal(third.status, 200);
    } finally {
      h.close();
    }
  });

  it('requires pages_manage_ads to read or create leadgen_forms', async () => {
    const h = createHarness();
    try {
      const denied = await h.router.handle(makeReq('GET', `/${SEED_IDS.pageId}/leadgen_forms`, SEED_SECRETS.limitedPageToken));
      assert.equal(denied.status, 403);
      assert.equal((denied.body as { error: { code: number; message: string } }).error.code, 200);
      assert.equal((denied.body as { error: { message: string } }).error.message, '(#200) Requires pages_manage_ads permission to manage the object');

      const allowed = await h.router.handle(makeReq('GET', `/${SEED_IDS.pageId}/leadgen_forms`, SEED_SECRETS.userToken));
      assert.equal(allowed.status, 200);
    } finally {
      h.close();
    }
  });
});
