// Unit tests verifying general Graph API behaviour observed on the real API.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildDebugTokenData } from '../../src/core/auth.ts';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { EventBus } from '../../src/core/events.ts';
import { FaultManager } from '../../src/core/faults.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { paginate, parsePagingParams } from '../../src/core/paging.ts';
import { GraphRouter } from '../../src/core/router.ts';
import { SpecRegistry } from '../../src/core/spec.ts';
import { SimStore } from '../../src/core/store.ts';
import type { IncomingRequest, SimContext } from '../../src/core/types.ts';
import { UsageTracker } from '../../src/core/usage.ts';
import { WebhookDispatcher } from '../../src/core/webhooks.ts';
import businessModule from '../../src/modules/business/index.ts';
import loginModule from '../../src/modules/login/index.ts';
import oauthModule from '../../src/modules/oauth/index.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

function createHarness() {
  const clock = new FakeClock(Date.UTC(2026, 11, 25, 12, 0, 0));
  const ids = new SequentialIdSource(600000000000n);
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
    transport: async () => ({ status: 200, body: '', error: null }),
  });
  const sim: SimContext = { config: loadConfig({}), spec, store, clock, ids, events, webhooks, faults, usage };
  seedWorld(sim);
  businessModule.seed?.(sim);
  oauthModule.seed?.(sim);
  const router = new GraphRouter(sim, [businessModule, oauthModule, loginModule]);
  return { sim, router, close: () => store.close() };
}

function makeReq(opts: {
  method?: string;
  path: string;
  query?: Record<string, string>;
  params?: Record<string, unknown>;
  token?: string;
  version?: string;
  explicitVersion?: boolean;
}): IncomingRequest {
  const version = opts.version ?? 'v26.0';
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
    path: opts.explicitVersion ? `/${version}${opts.path}` : opts.path,
    version,
    explicitVersion: Boolean(opts.explicitVersion),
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

describe('real API core behaviour', () => {
  it('returns documented token, object, path, version and syntax errors with headers', async () => {
    const h = createHarness();
    try {
      const noTok = await h.router.handle(makeReq({ path: `/${SEED_IDS.phoneId}`, version: 'v26.0', explicitVersion: true }));
      assert.equal(noTok.status, 400);
      assert.equal((noTok.body as { error: { code: number } }).error.code, 104);
      assert.ok(noTok.headers?.['www-authenticate']);
      assert.ok(noTok.headers?.['x-fb-trace-id']);

      const badTok = await h.router.handle(makeReq({ path: `/${SEED_IDS.phoneId}`, token: 'EAAbad' }));
      assert.equal(badTok.status, 401);
      const badErr = (badTok.body as { error: { code: number; error_subcode?: number; message: string } }).error;
      assert.equal(badErr.code, 190);
      assert.equal(badErr.error_subcode, undefined);
      assert.equal(badErr.message, 'Invalid OAuth access token - Cannot parse access token');
      assert.ok(badTok.headers?.['www-authenticate']);
      assert.equal(badTok.headers?.['facebook-api-version'], undefined);

      const unknownObj = await h.router.handle(makeReq({ path: '/123456789012345', token: SEED_SECRETS.systemToken }));
      assert.equal(unknownObj.status, 400);
      const objErr = (unknownObj.body as { error: { code: number; error_subcode?: number; type: string } }).error;
      assert.equal(objErr.code, 100);
      assert.equal(objErr.error_subcode, 33);
      assert.equal(objErr.type, 'GraphMethodException');

      const root = await h.router.handle(makeReq({ path: '/', token: SEED_SECRETS.systemToken }));
      assert.equal(root.status, 400);
      assert.equal(
        (root.body as { error: { message: string } }).error.message,
        'Unsupported get request. Please read the Graph API documentation at https://developers.facebook.com/docs/graph-api',
      );

      const badEdge = await h.router.handle(makeReq({ path: `/${SEED_IDS.phoneId}/nope`, token: SEED_SECRETS.systemToken }));
      assert.equal(badEdge.status, 400);
      assert.equal((badEdge.body as { error: { code: number; message: string } }).error.code, 2500);
      assert.equal((badEdge.body as { error: { message: string } }).error.message, 'Unknown path components: /nope');

      const badField = await h.router.handle(makeReq({ path: `/${SEED_IDS.phoneId}`, token: SEED_SECRETS.systemToken, query: { fields: 'nope' } }));
      assert.equal(badField.status, 400);
      assert.equal((badField.body as { error: { message: string; error_data?: unknown } }).error.message, '(#100) Tried accessing nonexisting field (nope)');
      assert.equal((badField.body as { error: { error_data?: unknown } }).error.error_data, undefined);

      const syntax = await h.router.handle(makeReq({ path: `/${SEED_IDS.phoneId}`, token: SEED_SECRETS.systemToken, query: { fields: 'id{' } }));
      assert.equal(syntax.status, 400);
      assert.equal((syntax.body as { error: { code: number; message: string } }).error.code, 2500);
      assert.equal(
        (syntax.body as { error: { message: string } }).error.message,
        'Syntax error "Expected "}", got end of string" at character 3: id{',
      );

      const oldVer = await h.router.handle(makeReq({ path: `/${SEED_IDS.phoneId}`, version: 'v2.0', explicitVersion: true, token: SEED_SECRETS.systemToken }));
      assert.equal(oldVer.status, 200);

      const futureVer = await h.router.handle(makeReq({ path: `/${SEED_IDS.phoneId}`, version: 'v99.0', explicitVersion: true, token: SEED_SECRETS.systemToken }));
      assert.equal(futureVer.status, 400);
      assert.equal((futureVer.body as { error: { code: number; message: string } }).error.code, 2500);
      assert.equal((futureVer.body as { error: { message: string } }).error.message, `Unknown path components: /${SEED_IDS.phoneId}`);
    } finally {
      h.close();
    }
  });

  it('ignores unknown top-level params, accepts bad limit/after, returns Application link and enforces permissions', async () => {
    const h = createHarness();
    try {
      const ignored = await h.router.handle(makeReq({
        method: 'POST',
        path: `/${SEED_IDS.adAccountId}/campaigns`,
        token: SEED_SECRETS.systemToken,
        params: { name: 'SDK Camp', status: 'PAUSED', special_ad_categories: ['NONE'], id: 'ignored-sdk-id' },
      }));
      assert.equal(ignored.status, 200);

      const pagingInput = parsePagingParams(new URLSearchParams({ limit: 'abc', after: 'zzz' }), {});
      assert.equal(pagingInput.limit, 0);
      assert.deepEqual(paginate([{ id: '1' }], pagingInput), { data: [] });
      assert.deepEqual(paginate([{ id: '1' }, { id: '2' }], { limit: 1, after: 'zzz' }).data, [{ id: '1' }]);

      const appDefault = await h.router.handle(makeReq({ path: `/${SEED_IDS.appId}`, token: `${SEED_IDS.appId}|${SEED_SECRETS.appSecret}` }));
      assert.equal(appDefault.status, 200);
      assert.ok((appDefault.body as { link?: string }).link);

      const pageRead = await h.router.handle(makeReq({ path: `/${SEED_IDS.pageId}`, token: SEED_SECRETS.limitedPageToken }));
      assert.equal(pageRead.status, 400);
      assert.equal((pageRead.body as { error: { code: number } }).error.code, 100);

      const mePage = await h.router.handle(makeReq({ path: '/me', token: SEED_SECRETS.limitedPageToken }));
      assert.equal(mePage.status, 400);
      assert.equal((mePage.body as { error: { code: number } }).error.code, 100);

      const pageFeed = await h.router.handle(makeReq({ path: `/${SEED_IDS.pageId}/feed`, token: SEED_SECRETS.limitedPageToken }));
      assert.equal(pageFeed.status, 400);
      assert.equal((pageFeed.body as { error: { code: number } }).error.code, 10);

      const leadForms = await h.router.handle(makeReq({ path: `/${SEED_IDS.pageId}/leadgen_forms`, token: SEED_SECRETS.limitedPageToken }));
      assert.equal(leadForms.status, 403);
      assert.equal((leadForms.body as { error: { code: number } }).error.code, 200);

      const pageSubUser = await h.router.handle(makeReq({ method: 'POST', path: `/${SEED_IDS.pageId}/subscribed_apps`, token: SEED_SECRETS.userToken }));
      assert.equal(pageSubUser.status, 400);
      assert.equal((pageSubUser.body as { error: { code: number; error_subcode?: number } }).error.code, 190);
      assert.equal((pageSubUser.body as { error: { error_subcode?: number } }).error.error_subcode, 2069032);

      const adDenied = await h.router.handle(makeReq({
        method: 'POST',
        path: `/${SEED_IDS.adAccountId}/campaigns`,
        token: SEED_SECRETS.pageToken,
        params: { name: 'Denied', status: 'PAUSED', special_ad_categories: ['NONE'] },
      }));
      assert.equal(adDenied.status, 403);
      assert.equal((adDenied.body as { error: { code: number } }).error.code, 200);

      const oauthNone = await h.router.handle(makeReq({ path: '/oauth/access_token' }));
      assert.equal(oauthNone.status, 400);
      assert.equal((oauthNone.body as { error: { code: number } }).error.code, 101);

      const debugNone = await h.router.handle(makeReq({ path: '/debug_token', token: `${SEED_IDS.appId}|${SEED_SECRETS.appSecret}` }));
      assert.equal(debugNone.status, 400);
      assert.equal(
        (debugNone.body as { error: { message: string } }).error.message,
        "(#100) For field 'debug_token': The parameter input_token is required",
      );

      const debugBad = buildDebugTokenData('EAAbad', h.sim.store, h.sim.clock);
      assert.deepEqual(debugBad.scopes, []);
      assert.equal(debugBad.is_valid, false);
    } finally {
      h.close();
    }
  });
});
