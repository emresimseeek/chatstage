// Unit tests for business module: system users, business users, last-admin protection,
// asset assignment, verification state, restrictions and app review access levels.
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
import businessModule from '../../src/modules/business/index.ts';
import loginModule from '../../src/modules/login/index.ts';
import { applyRestrictionControl } from '../../src/modules/business/control.ts';
import { canAppAccessExternalAsset, setAppRole, upsertAppPermission } from '../../src/modules/business/state.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

function createHarness() {
  const clock = new FakeClock(Date.UTC(2026, 5, 1, 12, 0, 0));
  const ids = new SequentialIdSource(400000000000n);
  const spec = new SpecRegistry();
  const store = new SimStore(':memory:');
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const usage = new UsageTracker();
  const webhooksSent: Array<{ field: string; payload: string }> = [];
  const webhooks = new WebhookDispatcher({
    store, clock, ids, events, faults, trustPaths: [], timeoutMs: 1000,
    transport: async (opts) => {
      if (opts.body) webhooksSent.push({ field: opts.url, payload: opts.body });
      return { status: 200, body: '', error: null };
    },
  });
  const config = loadConfig({});
  const sim: SimContext = { config, spec, store, clock, ids, events, webhooks, faults, usage };
  seedWorld(sim);
  businessModule.seed?.(sim);
  const router = new GraphRouter(sim, [businessModule, loginModule]);
  return { sim, router, clock, ids, webhooksSent, close: () => store.close() };
}

function makeReq(opts: {
  method?: string;
  path: string;
  query?: Record<string, string>;
  params?: Record<string, unknown>;
  token?: string;
}): IncomingRequest {
  const qs = new URLSearchParams(opts.query ?? {});
  const params: Record<string, unknown> = { ...(opts.params ?? {}) };
  for (const [k, v] of qs.entries()) {
    if (!(k in params)) params[k] = v;
  }
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  return {
    method: (opts.method ?? 'GET').toUpperCase(),
    rawMethod: (opts.method ?? 'GET').toUpperCase(),
    host: '127.0.0.1',
    path: opts.path,
    version: 'v27.0',
    explicitVersion: false,
    segments: opts.path.split('/').filter(Boolean),
    query: qs,
    headers,
    params,
    files: [],
    rawBody: Buffer.alloc(0),
    remoteAddress: '127.0.0.1',
    isHttps: false,
  };
}

describe('business manager module', () => {
  it('creates system users, rejects duplicates, assigns assets and protects last admin', async () => {
    const h = createHarness();
    try {
      const su = await h.router.handle(makeReq({
        method: 'POST', path: `/${SEED_IDS.businessId}/system_users`, token: SEED_SECRETS.systemToken,
        params: { name: 'CI Bot', role: 'EMPLOYEE' },
      }));
      assert.equal(su.status, 200);
      const suId = (su.body as { id: string }).id;

      const dup = await h.router.handle(makeReq({
        method: 'POST', path: `/${SEED_IDS.businessId}/system_users`, token: SEED_SECRETS.systemToken,
        params: { name: 'CI Bot', role: 'EMPLOYEE' },
      }));
      assert.equal(dup.status, 400);
      assert.equal((dup.body as { error: { code: number } }).error.code, 1690089);

      const assign = await h.router.handle(makeReq({
        method: 'POST', path: `/${SEED_IDS.wabaId}/assigned_users`, token: SEED_SECRETS.systemToken,
        params: { user: suId, tasks: '["MANAGE","DEVELOP"]', business: SEED_IDS.businessId },
      }));
      assert.equal(assign.status, 200);

      const listAssigned = await h.router.handle(makeReq({
        path: `/${SEED_IDS.wabaId}/assigned_users`, token: SEED_SECRETS.systemToken,
        query: { business: SEED_IDS.businessId },
      }));
      assert.equal(listAssigned.status, 200);
      const rows = (listAssigned.body as { data: Array<{ id: string; tasks: string[] }> }).data;
      assert.deepEqual(rows.find((r) => r.id === suId)?.tasks, ['MANAGE', 'DEVELOP']);

      // Deleting the last admin fails with 3914.
      const lastAdmin = h.sim.store.listConnected(SEED_IDS.businessId, 'business_users')[0];
      assert.ok(lastAdmin);
      const delAdmin = await h.router.handle(makeReq({
        method: 'DELETE', path: `/${lastAdmin.id}`, token: SEED_SECRETS.systemToken,
      }));
      assert.equal(delAdmin.status, 400);
      assert.equal((delAdmin.body as { error: { code: number } }).error.code, 3914);
    } finally {
      h.close();
    }
  });

  it('applies account restrictions to fields, events and faults, and enforces app review access levels', async () => {
    const h = createHarness();
    try {
      const restrictRes = await applyRestrictionControl({
        ...h.sim,
        req: makeReq({
          method: 'POST', path: '/restrictions',
          params: { object_id: SEED_IDS.adAccountId, restricted: true, restriction_types: ['RESTRICTED_ADS'], reason: 'Policy check', block_api: false },
        }),
        token: null, app: null, traceId: 't1', responseHeaders: {},
      });
      assert.equal(restrictRes.status, 200);

      const readAdAccount = await h.router.handle(makeReq({
        path: `/${SEED_IDS.adAccountId}`, token: SEED_SECRETS.systemToken,
        query: { fields: 'id,account_status,disable_reason' },
      }));
      assert.equal(readAdAccount.status, 200);
      assert.equal((readAdAccount.body as { account_status: number }).account_status, 2);
      assert.equal((readAdAccount.body as { disable_reason: number }).disable_reason, 11);

      // Now block API calls as well.
      await applyRestrictionControl({
        ...h.sim,
        req: makeReq({ method: 'POST', path: '/restrictions', params: { object_id: SEED_IDS.adAccountId, restricted: true, block_api: true } }),
        token: null, app: null, traceId: 't2', responseHeaders: {},
      });
      const blocked = await h.router.handle(makeReq({
        path: `/${SEED_IDS.adAccountId}`, token: SEED_SECRETS.systemToken,
        query: { fields: 'id' },
      }));
      assert.equal(blocked.status, 403);
      assert.equal((blocked.body as { error: { code: number } }).error.code, 1404163);

      // Create external business + WABA to verify advanced access gating.
      const extBizId = '500000000001';
      const extWabaId = '500000000002';
      const now = h.clock.nowMs();
      h.sim.store.putObject({ id: extBizId, type: 'Business', fields: { id: extBizId, name: 'External Biz' }, created: now, updated: now, deleted: false });
      h.sim.store.putObject({ id: extWabaId, type: 'WhatsAppBusinessAccount', fields: { id: extWabaId, name: 'External WABA' }, created: now, updated: now, deleted: false });
      h.sim.store.connect(extBizId, 'owned_whatsapp_business_accounts', extWabaId);

      upsertAppPermission(h.sim, SEED_IDS.appId, { permission: 'whatsapp_business_management', access_level: 'standard', status: 'live' });
      const denied = canAppAccessExternalAsset(h.sim.store, SEED_IDS.appId, SEED_IDS.userId, 'whatsapp_business_management', extWabaId);
      assert.equal(denied.allowed, false);

      upsertAppPermission(h.sim, SEED_IDS.appId, { permission: 'whatsapp_business_management', access_level: 'advanced', status: 'live' });
      const allowed = canAppAccessExternalAsset(h.sim.store, SEED_IDS.appId, SEED_IDS.userId, 'whatsapp_business_management', extWabaId);
      assert.equal(allowed.allowed, true);

      setAppRole(h.sim, SEED_IDS.appId, '999', 'testers', 'add');
      const roles = await h.router.handle(makeReq({ path: `/${SEED_IDS.appId}/roles`, token: SEED_SECRETS.systemToken }));
      assert.equal(roles.status, 200);
      assert.ok((roles.body as { data: Array<{ user: string; role: string }> }).data.some((r) => r.user === '999' && r.role === 'testers'));
    } finally {
      h.close();
    }
  });
});
