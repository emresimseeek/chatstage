// Unit tests for the chatstage Graph engine, spec loader, auth, paging, batch, webhooks, faults and TLS.
// Uses FakeClock, SequentialIdSource, in-memory SQLite and an injected webhook transport (no network, no sleep).
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { buildDebugTokenData, computeAppSecretProof } from '../../src/core/auth.ts';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { EventBus } from '../../src/core/events.ts';
import { FaultManager } from '../../src/core/faults.ts';
import { parseFields } from '../../src/core/fields.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { paginate } from '../../src/core/paging.ts';
import { GraphRouter, nodeType } from '../../src/core/router.ts';
import { SpecRegistry } from '../../src/core/spec.ts';
import { SimStore } from '../../src/core/store.ts';
import { createLocalTls } from '../../src/core/tls.ts';
import type { IncomingRequest, SimContext } from '../../src/core/types.ts';
import { UsageTracker } from '../../src/core/usage.ts';
import { WebhookDispatcher, serializeWebhookPayload, signWebhookPayload, type WebhookTransport } from '../../src/core/webhooks.ts';
import loginModule from '../../src/modules/login/index.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

function createHarness(transport?: WebhookTransport): {
  sim: SimContext;
  router: GraphRouter;
  clock: FakeClock;
  ids: SequentialIdSource;
  close(): void;
} {
  const clock = new FakeClock(Date.UTC(2026, 0, 1, 12, 0, 0));
  const ids = new SequentialIdSource(200000000000n);
  const spec = new SpecRegistry();
  const store = new SimStore(':memory:');
  const events = new EventBus(clock, ids);
  const faults = new FaultManager();
  const usage = new UsageTracker();
  const webhooks = new WebhookDispatcher({
    store,
    clock,
    ids,
    events,
    faults,
    trustPaths: [],
    timeoutMs: 1000,
    transport: transport ?? (async () => ({ status: 200, body: '', error: null })),
  });
  const config = loadConfig({});
  const sim: SimContext = { config, spec, store, clock, ids, events, webhooks, faults, usage };
  seedWorld(sim);
  const router = new GraphRouter(sim, [loginModule]);
  return { sim, router, clock, ids, close: () => store.close() };
}

function makeReq(options: {
  method?: string;
  path: string;
  query?: Record<string, string>;
  params?: Record<string, unknown>;
  token?: string;
  version?: string;
  explicitVersion?: boolean;
}): IncomingRequest {
  const version = options.version ?? 'v27.0';
  const qs = new URLSearchParams(options.query ?? {});
  const params: Record<string, unknown> = { ...(options.params ?? {}) };
  for (const [k, v] of qs.entries()) {
    if (!(k in params)) params[k] = v;
  }
  const headers: Record<string, string> = {};
  if (options.token) {
    headers.authorization = `Bearer ${options.token}`;
  }
  const segments = options.path.split('/').filter(Boolean);
  return {
    method: (options.method ?? 'GET').toUpperCase(),
    rawMethod: (options.method ?? 'GET').toUpperCase(),
    host: '127.0.0.1',
    path: options.explicitVersion ? `/${version}${options.path}` : options.path,
    version,
    explicitVersion: Boolean(options.explicitVersion),
    segments,
    query: qs,
    headers,
    params,
    files: [],
    rawBody: Buffer.alloc(0),
    remoteAddress: '127.0.0.1',
    isHttps: false,
  };
}

describe('spec registry', () => {
  it('loads compiled objects including WhatsAppBusinessPhoneNumber addition', () => {
    const spec = new SpecRegistry();
    assert.ok(spec.meta.objectCount >= 1226);
    assert.ok(spec.getObject('Campaign'));
    assert.ok(spec.getObject('WhatsAppBusinessPhoneNumber'));
    assert.equal(spec.getFieldType('WhatsAppBusinessPhoneNumber', 'quality_rating'), 'WhatsAppBusinessPhoneNumber_quality_rating');
    assert.equal(spec.getEdge('WhatsAppBusinessAccount', 'phone_numbers', 'GET')?.return, 'WhatsAppBusinessPhoneNumber');
    assert.equal(spec.isSupportedVersion('v20.0'), true);
    assert.equal(spec.isSupportedVersion('v27.0'), true);
    assert.equal(spec.isSupportedVersion('v19.0'), false);
  });
});

describe('fields parser and paging', () => {
  it('parses nested selections with modifiers', () => {
    const parsed = parseFields('id,name,adsets.limit(5).after(abc){id,ads.limit(2){id,name}}');
    assert.equal(parsed.length, 3);
    assert.equal(parsed[2]?.name, 'adsets');
    assert.equal(parsed[2]?.modifiers[0]?.name, 'limit');
    assert.deepEqual(parsed[2]?.modifiers[0]?.args, ['5']);
    assert.equal(parsed[2]?.subfields?.[1]?.subfields?.length, 2);
  });

  it('pages with cursors, next/previous links and summary total_count', () => {
    const items = [{ id: '1' }, { id: '2' }, { id: '3' }];
    const baseQuery = new URLSearchParams({ limit: '2', summary: 'true' });
    const first = paginate(items, { limit: 2, summary: true }, 'https://127.0.0.1:4743/v27.0/x/y', baseQuery);
    assert.equal(first.data.length, 2);
    assert.equal(first.summary?.total_count, 3);
    assert.ok(first.paging?.next);
    assert.equal(first.paging?.previous, undefined);

    const second = paginate(items, { limit: 2, after: first.paging?.cursors.after }, 'https://127.0.0.1:4743/v27.0/x/y', baseQuery);
    assert.deepEqual(second.data, [{ id: '3' }]);
    assert.equal(second.paging?.next, undefined);
    assert.ok(second.paging?.previous);
  });
});

describe('generic engine, validation and errors', () => {
  it('creates a campaign, validates enums and rejects unknown fields', async () => {
    const h = createHarness();
    try {
      const created = await h.router.handle(
        makeReq({
          method: 'POST',
          path: `/${SEED_IDS.adAccountId}/campaigns`,
          token: SEED_SECRETS.systemToken,
          params: {
            name: 'Launch Campaign',
            objective: 'OUTCOME_TRAFFIC',
            status: 'PAUSED',
            special_ad_categories: ['NONE'],
          },
        }),
      );
      assert.equal(created.status, 200);
      const campaignId = (created.body as { id: string }).id;
      assert.ok(campaignId);

      const nested = await h.router.handle(
        makeReq({
          path: `/${SEED_IDS.adAccountId}`,
          token: SEED_SECRETS.systemToken,
          query: { fields: 'id,name,campaigns.limit(5){id,name,status}' },
        }),
      );
      assert.equal(nested.status, 200);
      const body = nested.body as { campaigns: { data: Array<{ id: string; status: string }> } };
      assert.equal(body.campaigns.data[0]?.id, campaignId);
      assert.equal(body.campaigns.data[0]?.status, 'PAUSED');

      const badField = await h.router.handle(
        makeReq({
          path: `/${SEED_IDS.adAccountId}`,
          token: SEED_SECRETS.systemToken,
          query: { fields: 'does_not_exist' },
        }),
      );
      assert.equal(badField.status, 400);
      assert.equal((badField.body as { error: { code: number } }).error.code, 100);

      const badEnum = await h.router.handle(
        makeReq({
          method: 'POST',
          path: `/${SEED_IDS.adAccountId}/campaigns`,
          token: SEED_SECRETS.systemToken,
          params: {
            name: 'Invalid Enum',
            status: 'NOT_A_STATUS',
            special_ad_categories: ['NONE'],
          },
        }),
      );
      assert.equal(badEnum.status, 400);
      assert.equal((badEnum.body as { error: { code: number; message: string; error_data?: unknown } }).error.code, 100);
      assert.match((badEnum.body as { error: { message: string } }).error.message, /^\(#100\) Param status must be one of \{.*\} - got "NOT_A_STATUS"\.$/);
      assert.equal((badEnum.body as { error: { error_data?: unknown } }).error.error_data, undefined);
    } finally {
      h.close();
    }
  });
});

describe('auth, appsecret_proof, debug_token and login module', () => {
  it('validates tokens, appsecret_proof and serves /me/accounts', async () => {
    const h = createHarness();
    try {
      const badToken = await h.router.handle(makeReq({ path: '/me', token: 'wrong-token' }));
      assert.equal(badToken.status, 401);
      assert.equal((badToken.body as { error: { code: number } }).error.code, 190);

      const proof = computeAppSecretProof(SEED_SECRETS.userToken, SEED_SECRETS.appSecret);
      const ok = await h.router.handle(
        makeReq({
          path: '/me/accounts',
          token: SEED_SECRETS.userToken,
          query: { appsecret_proof: proof, fields: 'id,name,access_token,instagram_business_account{id,username}' },
        }),
      );
      assert.equal(ok.status, 200);
      const accounts = (ok.body as { data: Array<{ id: string; instagram_business_account: { username: string } }> }).data;
      assert.equal(accounts[0]?.id, SEED_IDS.pageId);
      assert.equal(accounts[0]?.instagram_business_account.username, 'example_retail');

      const badProof = await h.router.handle(
        makeReq({
          path: '/me',
          token: SEED_SECRETS.userToken,
          query: { appsecret_proof: '0000' },
        }),
      );
      assert.equal(badProof.status, 400);
      assert.equal((badProof.body as { error: { code: number; type: string; message: string } }).error.code, 100);
      assert.equal((badProof.body as { error: { type: string } }).error.type, 'GraphMethodException');
      assert.equal(
        (badProof.body as { error: { message: string } }).error.message,
        'Invalid appsecret_proof provided in the API argument',
      );

      const debug = buildDebugTokenData(SEED_SECRETS.userToken, h.sim.store, h.clock);
      assert.equal(debug.is_valid, true);
      assert.equal(debug.app_id, SEED_IDS.appId);
    } finally {
      h.close();
    }
  });
});

describe('batch and ids lookup', () => {
  it('executes dependent batch items and multi-id lookups', async () => {
    const h = createHarness();
    try {
      const batchRes = await h.router.handle(
        makeReq({
          method: 'POST',
          path: '/',
          token: SEED_SECRETS.systemToken,
          params: {
            batch: JSON.stringify([
              {
                name: 'camp',
                method: 'POST',
                relative_url: `${SEED_IDS.adAccountId}/campaigns`,
                body: 'name=BatchCamp&status=PAUSED&special_ad_categories=["NONE"]',
              },
              {
                method: 'GET',
                relative_url: '{result=camp:$.id}?fields=id,name',
                depends_on: 'camp',
              },
            ]),
          },
        }),
      );
      assert.equal(batchRes.status, 200);
      const rows = batchRes.body as Array<{ code: number; body: string } | null>;
      // Observed on real API: named batch item referenced via {result=...} is implicitly omitted (null).
      assert.equal(rows[0], null);
      assert.equal(rows[1]?.code, 200);
      assert.equal((JSON.parse(rows[1]?.body ?? '{}') as { name: string }).name, 'BatchCamp');

      const idsRes = await h.router.handle(
        makeReq({
          path: '/',
          version: 'v25.0',
          explicitVersion: true,
          token: SEED_SECRETS.systemToken,
          query: { ids: `${SEED_IDS.pageId},${SEED_IDS.igUserId}`, fields: 'id,name' },
        }),
      );
      assert.equal(idsRes.status, 200);
      assert.ok((idsRes.body as Record<string, unknown>)[SEED_IDS.pageId]);
      assert.ok((idsRes.body as Record<string, unknown>)[SEED_IDS.igUserId]);

      const idsDeprecated = await h.router.handle(
        makeReq({
          path: '/',
          version: 'v26.0',
          explicitVersion: true,
          token: SEED_SECRETS.systemToken,
          query: { ids: `${SEED_IDS.pageId}`, fields: 'id' },
        }),
      );
      assert.equal(idsDeprecated.status, 400);
      assert.equal((idsDeprecated.body as { error: { code: number; type: string } }).error.code, 100);
      assert.equal((idsDeprecated.body as { error: { type: string } }).error.type, 'FacebookApiException');
    } finally {
      h.close();
    }
  });
});

describe('webhooks and retries', () => {
  it('verifies challenge, signs payloads and retries using the fake clock', async () => {
    let calls = 0;
    let lastSig = '';
    let lastBody = '';
    const transport: WebhookTransport = async (opts) => {
      if (opts.method === 'GET') {
        const u = new URL(opts.url);
        return { status: 200, body: u.searchParams.get('hub.challenge') ?? '', error: null };
      }
      calls += 1;
      lastSig = opts.headers['X-Hub-Signature-256'] ?? '';
      lastBody = opts.body ?? '';
      if (calls === 1) {
        return { status: 503, body: 'retry', error: null };
      }
      return { status: 200, body: 'ok', error: null };
    };

    const h = createHarness(transport);
    try {
      const appToken = `${SEED_IDS.appId}|${SEED_SECRETS.appSecret}`;
      const subRes = await h.router.handle(
        makeReq({
          method: 'POST',
          path: `/${SEED_IDS.appId}/subscriptions`,
          token: appToken,
          params: {
            object: 'whatsapp_business_account',
            callback_url: 'http://127.0.0.1:9999/hook',
            verify_token: 'sim-verify-0001',
            fields: 'messages',
          },
        }),
      );
      assert.equal(subRes.status, 200);

      // Without subscribed_apps on the WABA, no webhook is delivered.
      const unsub = await h.sim.webhooks.dispatch({
        object: 'whatsapp_business_account',
        objectId: SEED_IDS.wabaId,
        field: 'messages',
        payload: { object: 'whatsapp_business_account', entry: [{ id: SEED_IDS.wabaId, changes: [] }] },
      });
      assert.equal(unsub.length, 0);

      h.sim.store.putSubscribedApp({
        objectId: SEED_IDS.wabaId,
        appId: SEED_IDS.appId,
        subscribedFields: [],
        updatedAt: h.clock.nowMs(),
      });

      const delivered = await h.sim.webhooks.dispatch({
        object: 'whatsapp_business_account',
        objectId: SEED_IDS.wabaId,
        field: 'messages',
        payload: { object: 'whatsapp_business_account', entry: [{ id: SEED_IDS.wabaId, note: 'äöå', changes: [] }] },
      });
      assert.equal(delivered[0]?.status, 'pending');
      assert.ok(lastBody.includes('\\u00e4\\u00f6\\u00e5'));
      assert.equal(lastBody, serializeWebhookPayload({ object: 'whatsapp_business_account', entry: [{ id: SEED_IDS.wabaId, note: 'äöå', changes: [] }] }));
      assert.equal(lastSig, signWebhookPayload(lastBody, SEED_SECRETS.appSecret));

      h.clock.advanceMs(1500);
      const retried = await h.sim.webhooks.processDueRetries();
      assert.equal(retried, 1);
      const updated = h.sim.store.getWebhookDelivery(delivered[0]?.id ?? '');
      assert.equal(updated?.status, 'delivered');
      assert.equal(updated?.attempt, 2);
    } finally {
      h.close();
    }
  });
});

describe('faults and local TLS', () => {
  it('matches fault rules and generates valid X.509 CA + leaf certs', () => {
    const faults = new FaultManager();
    faults.addRule({ enabled: true, pathPrefix: '/v27.0/act_', errorCode: 17, httpStatus: 429, remaining: 1 });
    assert.equal(faults.matchRequest('/v27.0/act_1')?.errorCode, 17);
    assert.equal(faults.matchRequest('/v27.0/act_1'), undefined);

    const tls = createLocalTls(['localhost', '127.0.0.1', 'graph.facebook.com']);
    const ca = new X509Certificate(tls.caPem);
    const leaf = new X509Certificate(tls.certPem);
    assert.equal(ca.ca, true);
    assert.equal(leaf.verify(ca.publicKey), true);
    assert.ok(leaf.subjectAltName?.includes('DNS:graph.facebook.com'));
  });

  it('keeps the certificate authority between starts, so that a product goes on trusting it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'chatstage-ca-'));
    try {
      const first = createLocalTls(['localhost'], undefined, Date.now(), dir);
      const second = createLocalTls(['localhost'], undefined, Date.now(), dir);
      assert.equal(second.caPem, first.caPem);
      assert.equal(new X509Certificate(second.certPem).verify(new X509Certificate(first.caPem).publicKey), true);
      const inElevenAndAHalfMonths = Date.now() + 350 * 24 * 60 * 60 * 1000;
      assert.notEqual(createLocalTls(['localhost'], undefined, inElevenAndAHalfMonths, dir).caPem, first.caPem);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Route.match, beforeRead, validate_only and afterCreate response', () => {
  it('routes by predicate, runs beforeRead, skips writes on validate_only and returns custom afterCreate body', async () => {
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
    const sim: SimContext = { config: loadConfig({}), spec, store, clock, ids, events, webhooks, faults, usage };
    seedWorld(sim);
    const readCalls: string[] = [];
    const customRouter = new GraphRouter(sim, [
      {
        name: 'custom',
        routes: [
          {
            method: 'GET',
            pattern: '/:id',
            match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'Page',
            handler: () => ({ status: 200, body: { matched: 'page' } }),
          },
        ],
        hooks: {
          AdAccount: {
            beforeRead: (_ctx, obj, fields) => {
              readCalls.push(`${obj.id}:${fields.join(',')}`);
            },
          },
          'AdAccount/campaigns': {
            afterCreate: (_ctx, obj) => ({ id: obj.id, custom: true }),
          },
        },
      },
    ]);
    try {
      const pageRes = await customRouter.handle(makeReq({ path: `/${SEED_IDS.pageId}`, token: SEED_SECRETS.systemToken }));
      assert.deepEqual(pageRes.body, { matched: 'page' });
      assert.ok(pageRes.headers?.['X-Business-Use-Case-Usage']);

      const dryRun = await customRouter.handle(
        makeReq({
          method: 'POST',
          path: `/${SEED_IDS.adAccountId}/campaigns`,
          token: SEED_SECRETS.systemToken,
          params: { name: 'Dry', status: 'PAUSED', special_ad_categories: ['NONE'], execution_options: ['validate_only'] },
        }),
      );
      assert.equal(dryRun.status, 200);
      assert.deepEqual(dryRun.body, { success: true });
      assert.equal(store.listConnected(SEED_IDS.adAccountId, 'campaigns').length, 0);

      const created = await customRouter.handle(
        makeReq({
          method: 'POST',
          path: `/${SEED_IDS.adAccountId}/campaigns`,
          token: SEED_SECRETS.systemToken,
          params: { name: 'Real', status: 'PAUSED', special_ad_categories: ['NONE'] },
        }),
      );
      assert.equal((created.body as { custom?: boolean }).custom, true);

      await customRouter.handle(
        makeReq({ path: `/${SEED_IDS.adAccountId}`, token: SEED_SECRETS.systemToken, query: { fields: 'id,name' } }),
      );
      assert.deepEqual(readCalls, [`${SEED_IDS.adAccountId}:id,name`]);
    } finally {
      store.close();
    }
  });
});
