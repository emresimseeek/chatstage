// Unit tests for round-5 table-driven validation, login subscriptions, /app/uploads, Messenger/IG APIs and header escaping.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { buildWwwAuthenticate, GraphError } from '../../src/core/errors.ts';
import { EventBus } from '../../src/core/events.ts';
import { FaultManager } from '../../src/core/faults.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { runExclusiveChecks, runParamChecks } from '../../src/core/param-check.ts';
import { GraphRouter } from '../../src/core/router.ts';
import { SpecRegistry } from '../../src/core/spec.ts';
import { SimStore } from '../../src/core/store.ts';
import type { IncomingRequest, SimContext } from '../../src/core/types.ts';
import { UsageTracker } from '../../src/core/usage.ts';
import { WebhookDispatcher } from '../../src/core/webhooks.ts';
import loginModule from '../../src/modules/login/index.ts';
import messengerModule from '../../src/modules/messenger/index.ts';
import pagesModule from '../../src/modules/pages/index.ts';
import { MESSAGE_PRECHECK_RULES, SEND_TOP_LEVEL_EXCLUSIVES } from '../../src/modules/messenger/schemas.ts';
import { SEED_IDS, SEED_SECRETS, seedWorld } from '../../seed/index.ts';

function createTestHarness() {
  const clock = new FakeClock(Date.UTC(2026, 11, 25, 12, 0, 0));
  const ids = new SequentialIdSource(700000000000n);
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
  const modules = [loginModule, messengerModule, pagesModule];
  for (const mod of modules) mod.seed?.(sim);
  return { sim, router: new GraphRouter(sim, modules) };
}

function makeReq(
  method: string,
  path: string,
  token?: string,
  params?: Record<string, unknown>,
  query?: Record<string, string>,
): IncomingRequest {
  const parts = path.split('/').filter(Boolean);
  const explicitVersion = Boolean(parts[0] && /^v\d+\.\d+$/.test(parts[0]));
  const version = explicitVersion && parts[0] ? parts[0] : 'v26.0';
  const segments = explicitVersion ? parts.slice(1) : parts;
  return {
    method,
    rawMethod: method,
    host: '127.0.0.1:4700',
    version,
    explicitVersion,
    segments,
    path,
    query: new URLSearchParams(query ?? {}),
    headers: token ? { authorization: `Bearer ${token}` } : {},
    params: params ?? {},
    files: [],
    rawBody: Buffer.alloc(0),
    isHttps: false,
    remoteAddress: '127.0.0.1',
  };
}

describe('real5-general', () => {
  it('escapes non-ASCII characters in www-authenticate header values', () => {
    const err = new GraphError({
      status: 400,
      code: 100,
      subcode: 2018005,
      type: 'OAuthException',
      message: '(#100) Yanlış sayıda dosya yüklendi.',
    });
    const header = buildWwwAuthenticate(err);
    assert.match(header, /^[\x20-\x7e]+$/);
    assert.match(header, /\\u0131/);
  });

  it('enforces table-driven Send API exclusives and unknown keys', () => {
    assert.throws(
      () => runExclusiveChecks({ message: { text: 'x' }, sender_action: 'mark_seen' }, SEND_TOP_LEVEL_EXCLUSIVES),
      (err: unknown) => err instanceof GraphError && err.subcode === 2018014,
    );
    assert.throws(
      () => runParamChecks({ message: { nope: 1 } }, MESSAGE_PRECHECK_RULES),
      (err: unknown) => err instanceof GraphError && err.message === '(#100) Invalid keys "nope" were found in param "message".',
    );
    assert.throws(
      () => runParamChecks({ message: { attachment: { payload: {} } } }, MESSAGE_PRECHECK_RULES),
      (err: unknown) => err instanceof GraphError && err.message === '(#100) The parameter message[attachment][type] is required',
    );
  });

  it('handles /app/uploads alias, app subscriptions errors, and WABA subscribed_apps permission', async () => {
    const h = createTestHarness();
    const appToken = `${SEED_IDS.appId}|${SEED_SECRETS.appSecret}`;
    const up = await h.router.handle(makeReq('POST', '/v26.0/app/uploads', SEED_SECRETS.systemToken, {}));
    assert.equal(up.status, 200);
    assert.match(String((up.body as { id: string }).id), /^upload:/);

    const noUrl = await h.router.handle(makeReq('POST', `/v26.0/${SEED_IDS.appId}/subscriptions`, appToken, { object: 'page', fields: 'messages' }));
    assert.equal(noUrl.status, 400);
    assert.equal((noUrl.body as { error: { message: string } }).error.message, 'Missing callback_url');

    const badField = await h.router.handle(makeReq('POST', `/v26.0/${SEED_IDS.appId}/subscriptions`, appToken, {
      object: 'page',
      callback_url: 'https://example.com/hook',
      fields: 'nope',
      verify_token: 'x',
    }));
    assert.equal(badField.status, 400);
    const err = (badField.body as { error: { code: number; error_subcode: number } }).error;
    assert.equal(err.code, 1);
    assert.equal(err.error_subcode, 1929002);

    const pageOnWaba = await h.router.handle(makeReq('GET', `/v26.0/${SEED_IDS.wabaId}/subscribed_apps`, SEED_SECRETS.limitedPageToken));
    assert.equal(pageOnWaba.status, 403);
    assert.equal((pageOnWaba.body as { error: { code: number } }).error.code, 200);
  });

  it('exposes documented UnifiedThread fields and rejects Page feed POST without pages_read_engagement (283)', async () => {
    const h = createTestHarness();
    const conv = await h.router.handle(makeReq('GET', `/v26.0/${SEED_IDS.pageId}/conversations`, SEED_SECRETS.pageToken, undefined, {
      fields: 'id,unread_count,message_count,can_reply,senders,former_participants,link',
    }));
    assert.equal(conv.status, 200);
    const first = (conv.body as { data: Array<Record<string, unknown>> }).data[0];
    if (first) {
      assert.equal(typeof first.unread_count, 'number');
      assert.equal(typeof first.message_count, 'number');
      assert.equal(typeof first.can_reply, 'boolean');
      assert.equal(typeof first.link, 'string');
    }

    const postDenied = await h.router.handle(makeReq('POST', `/v26.0/${SEED_IDS.pageId}/feed`, SEED_SECRETS.limitedPageToken, {}));
    assert.equal(postDenied.status, 400);
    assert.equal((postDenied.body as { error: { code: number } }).error.code, 283);
  });
});
