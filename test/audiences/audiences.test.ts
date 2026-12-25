// Unit tests for the audiences module (CustomAudience, hashing, sessions, replace, sizing, lookalikes, TOS, sharing).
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
import audiencesModule from '../../src/modules/audiences/index.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function createHarness() {
  const clock = new FakeClock(Date.UTC(2026, 0, 1, 12, 0, 0));
  const ids = new SequentialIdSource(300000000000n);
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
  audiencesModule.seed?.(sim);
  const router = new GraphRouter(sim, [audiencesModule]);
  return { sim, router, clock, ids, close: () => store.close() };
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

describe('audiences module', () => {
  it('uploads users across two sessions, rejects unhashed entries and hides small counts', async () => {
    const h = createHarness();
    try {
      const created = await h.router.handle(makeReq('POST', `/${SEED_IDS.adAccountId}/customaudiences`, {
        name: 'CRM Buyers',
        subtype: 'CUSTOM',
        customer_file_source: 'USER_PROVIDED_ONLY',
      }));
      assert.equal(created.status, 200);
      const audienceId = (created.body as { id: string }).id;

      const batch1 = await h.router.handle(makeReq('POST', `/${audienceId}/users`, {
        session: { session_id: '101', batch_seq: 1, last_batch_flag: false, estimated_num_total: 3 },
        payload: {
          schema: 'EMAIL_SHA256',
          data: [[sha256('one@example.test')], ['plain-not-hashed@example.test']],
        },
      }));
      assert.equal(batch1.status, 200);
      const b1 = batch1.body as { num_received: number; num_invalid_entries: number };
      assert.equal(b1.num_received, 2);
      assert.equal(b1.num_invalid_entries, 1);

      const batch2 = await h.router.handle(makeReq('POST', `/${audienceId}/users`, {
        session: { session_id: '101', batch_seq: 2, last_batch_flag: true, estimated_num_total: 3 },
        payload: {
          schema: 'EMAIL_SHA256',
          data: [[sha256('two@example.test')]],
        },
      }));
      assert.equal(batch2.status, 200);
      assert.equal((batch2.body as { num_received: number }).num_received, 3);

      const info = await h.router.handle(makeReq('GET', `/${audienceId}`, {}, {
        fields: 'approximate_count_lower_bound,approximate_count_upper_bound,delivery_status',
      }));
      assert.equal(info.status, 200);
      const body = info.body as { approximate_count_lower_bound: number; approximate_count_upper_bound: number; delivery_status: { code: number } };
      // Exact count is 2; bounds must hide the small exact number.
      assert.equal(body.approximate_count_lower_bound, 20);
      assert.equal(body.approximate_count_upper_bound, 100);
      assert.equal(body.delivery_status.code, 300);

      const sessions = await h.router.handle(makeReq('GET', `/${audienceId}/sessions`));
      assert.equal(sessions.status, 200);
      const list = (sessions.body as { data: Array<{ stage: string; num_received: number }> }).data;
      assert.equal(list.length, 1);
      assert.equal(list[0]?.stage, 'finished');
      assert.equal(list[0]?.num_received, 3);
    } finally {
      h.close();
    }
  });

  it('enforces Custom Audience TOS error 200/1870090 when not accepted', async () => {
    const h = createHarness();
    try {
      const acc = h.sim.store.getObject(SEED_IDS.adAccountId);
      assert.ok(acc);
      h.sim.store.putObject({ ...acc, fields: { ...acc.fields, tos_accepted: { custom_audience_tos: 0 } } });
      const res = await h.router.handle(makeReq('POST', `/${SEED_IDS.adAccountId}/customaudiences`, {
        name: 'Blocked Audience',
        subtype: 'CUSTOM',
        customer_file_source: 'USER_PROVIDED_ONLY',
      }));
      assert.equal(res.status, 403);
      const err = (res.body as { error: { code: number; error_subcode: number } }).error;
      assert.equal(err.code, 200);
      assert.equal(err.error_subcode, 1870090);
    } finally {
      h.close();
    }
  });

  it('enforces usersreplace sequence, timeout and blocks concurrent updates', async () => {
    const h = createHarness();
    try {
      const created = await h.router.handle(makeReq('POST', `/${SEED_IDS.adAccountId}/customaudiences`, {
        name: 'Replace Audience',
        subtype: 'CUSTOM',
      }));
      const id = (created.body as { id: string }).id;

      const badSeq = await h.router.handle(makeReq('POST', `/${id}/usersreplace`, {
        session: { session_id: '500', batch_seq: 2, last_batch_flag: true },
        payload: { schema: 'EMAIL', data: [[sha256('a@example.test')]] },
      }));
      assert.equal(badSeq.status, 400);
      assert.equal((badSeq.body as { error: { code: number; error_subcode: number } }).error.code, 2650);
      assert.equal((badSeq.body as { error: { error_subcode: number } }).error.error_subcode, 1870147);

      const first = await h.router.handle(makeReq('POST', `/${id}/usersreplace`, {
        session: { session_id: '501', batch_seq: 1, last_batch_flag: false },
        payload: { schema: 'EMAIL', data: [[sha256('a@example.test')]] },
      }));
      assert.equal(first.status, 200);

      const conflict = await h.router.handle(makeReq('POST', `/${id}/users`, {
        payload: { schema: 'EMAIL', data: [[sha256('b@example.test')]] },
      }));
      assert.equal(conflict.status, 400);
      assert.equal((conflict.body as { error: { error_subcode: number } }).error.error_subcode, 1870145);

      h.clock.advanceMs(91 * 60 * 1000);
      const expired = await h.router.handle(makeReq('POST', `/${id}/usersreplace`, {
        session: { session_id: '501', batch_seq: 2, last_batch_flag: true },
        payload: { schema: 'EMAIL', data: [[sha256('c@example.test')]] },
      }));
      assert.equal(expired.status, 400);
      assert.equal((expired.body as { error: { error_subcode: number } }).error.error_subcode, 1870158);
    } finally {
      h.close();
    }
  });

  it('rejects v27.0 lookalike country field and requires >= 100 seed members', async () => {
    const h = createHarness();
    try {
      const seed = await h.router.handle(makeReq('POST', `/${SEED_IDS.adAccountId}/customaudiences`, {
        name: 'Seed List',
        subtype: 'CUSTOM',
      }));
      const seedId = (seed.body as { id: string }).id;

      const withCountry = await h.router.handle(makeReq('POST', `/${SEED_IDS.adAccountId}/customaudiences`, {
        name: 'Bad Lookalike',
        subtype: 'LOOKALIKE',
        origin_audience_id: seedId,
        lookalike_spec: JSON.stringify({ ratio: 0.01, country: 'US' }),
      }));
      assert.equal(withCountry.status, 400);

      const tooSmall = await h.router.handle(makeReq('POST', `/${SEED_IDS.adAccountId}/customaudiences`, {
        name: 'Small Seed Lookalike',
        subtype: 'LOOKALIKE',
        origin_audience_id: seedId,
        lookalike_spec: JSON.stringify({ ratio: 0.01 }),
      }));
      assert.equal(tooSmall.status, 400);

      const hashes = Array.from({ length: 100 }, (_, i) => [sha256(`user-${i}@example.test`)]);
      await h.router.handle(makeReq('POST', `/${seedId}/users`, {
        payload: { schema: 'EMAIL', data: hashes },
      }));

      const ok = await h.router.handle(makeReq('POST', `/${SEED_IDS.adAccountId}/customaudiences`, {
        name: 'Valid Lookalike',
        subtype: 'LOOKALIKE',
        origin_audience_id: seedId,
        lookalike_spec: JSON.stringify({ ratio: 0.02 }),
      }));
      assert.equal(ok.status, 200);
    } finally {
      h.close();
    }
  });
});
