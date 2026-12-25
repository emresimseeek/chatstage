// SDK conformance checks for Business, User, and Pages.
// Docs: business-management, pages-api, graph-api/reference/page/subscribed_apps
import type { CheckResult, ConformanceEnv } from '../types.ts';
import { loadSdk, runCheck } from './helpers.ts';

export async function runBusinessPagesSdk(env: ConformanceEnv, results: CheckResult[]): Promise<void> {
  const sdk = loadSdk(env.httpUrl);
  const api = sdk.FacebookAdsApi.init(env.seed.userToken, 'en_US', false);

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'business',
      name: 'Read seeded Business via Business SDK',
      docPage: 'marketing-api/reference/business',
      request: `GET /${env.seed.businessId}?fields=id,name,verification_status`,
      impact: 'high',
    },
    async () => {
      const biz = new sdk.Business(env.seed.businessId, {}, undefined, api);
      await biz.read(['id', 'name', 'verification_status']);
      const ok = biz._data['id'] === env.seed.businessId && typeof biz._data['name'] === 'string';
      return { ok, expected: 'id matches and name is string', actual: JSON.stringify(biz._data) };
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'business',
      name: 'List owned_pages via Business SDK',
      docPage: 'marketing-api/reference/business/owned_pages',
      request: `GET /${env.seed.businessId}/owned_pages?fields=id,name`,
      impact: 'high',
    },
    async () => {
      const biz = new sdk.Business(env.seed.businessId, {}, undefined, api);
      const pages = await biz.getOwnedPages(['id', 'name']);
      const ids = pages.map((p) => String(p._data?.['id'] ?? p.id));
      return { ok: ids.includes(env.seed.pageId), expected: `contains ${env.seed.pageId}`, actual: JSON.stringify(ids) };
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'pages',
      name: 'List /me/accounts via User SDK',
      docPage: 'pages-api/overview',
      request: 'GET /me/accounts?fields=id,name,access_token,tasks',
      impact: 'high',
    },
    async () => {
      const me = new sdk.User('me', {}, undefined, api);
      const accounts = await me.getAccounts(['id', 'name', 'access_token', 'tasks']);
      const first = accounts[0];
      const ok = Boolean(
        first &&
          first._data &&
          String(first._data['id']) === env.seed.pageId &&
          typeof first._data['access_token'] === 'string',
      );
      return { ok, expected: `page ${env.seed.pageId} with access_token`, actual: JSON.stringify(accounts.map((a) => a._data)) };
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'pages',
      name: 'Read seeded Page via Page SDK',
      docPage: 'pages-api/overview',
      request: `GET /${env.seed.pageId}?fields=id,name,category`,
      impact: 'high',
    },
    async () => {
      const pageApi = sdk.FacebookAdsApi.init(env.seed.pageToken, 'en_US', false);
      const page = new sdk.Page(env.seed.pageId, {}, undefined, pageApi);
      await page.read(['id', 'name', 'category']);
      const ok = page._data['id'] === env.seed.pageId && typeof page._data['name'] === 'string';
      return { ok, expected: 'id matches and name is string', actual: JSON.stringify(page._data) };
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'pages',
      name: 'Subscribe, list, and unsubscribe Page subscribed_apps',
      docPage: 'pages-api/webhooks',
      request: `POST/GET/DELETE /${env.seed.pageId}/subscribed_apps`,
      impact: 'high',
    },
    async () => {
      const pageApi = sdk.FacebookAdsApi.init(env.seed.pageToken, 'en_US', false);
      const postRes = await pageApi.call('POST', [env.seed.pageId, 'subscribed_apps'], {
        subscribed_fields: 'messages,messaging_postbacks,message_deliveries,message_reads,message_echoes,message_reactions,feed',
      });
      const getRes = await pageApi.call('GET', [env.seed.pageId, 'subscribed_apps']);
      const data = Array.isArray(getRes['data']) ? getRes['data'] : [];
      const delRes = await pageApi.call('DELETE', [env.seed.pageId, 'subscribed_apps']);
      const ok = postRes['success'] === true && data.length >= 1 && delRes['success'] === true;
      return {
        ok,
        expected: 'POST success:true, GET non-empty data, DELETE success:true',
        actual: JSON.stringify({ postRes, count: data.length, delRes }),
      };
    },
  );
}
