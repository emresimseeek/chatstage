// SDK conformance checks for batch requests and paging across >2 pages via Cursor.
// Docs: graph-api/making-multiple-requests, graph-api/results
import type { CheckResult, ConformanceEnv } from '../types.ts';
import { loadSdk, runCheck } from './helpers.ts';

export async function runBatchPagingSdk(env: ConformanceEnv, results: CheckResult[]): Promise<void> {
  const sdk = loadSdk(env.httpUrl);
  const api = sdk.FacebookAdsApi.init(env.seed.systemToken, 'en_US', false);
  const account = new sdk.AdAccount(env.seed.adAccountId, {}, undefined, api);

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'core',
      name: 'Execute FacebookAdsApiBatch with success and failure items',
      docPage: 'graph-api/making-multiple-requests',
      request: 'POST / (batch=[GET /business, GET /999999999999])',
      impact: 'high',
    },
    async () => {
      const batch = new sdk.FacebookAdsApiBatch(api);
      let okCount = 0;
      let errCount = 0;
      batch.add(
        'GET',
        [env.seed.businessId],
        { fields: 'id,name' },
        undefined,
        () => { okCount += 1; },
        () => { errCount += 1; },
      );
      batch.add(
        'GET',
        ['999999999999999'],
        { fields: 'id' },
        undefined,
        () => { okCount += 1; },
        () => { errCount += 1; },
      );
      const raw = await batch.execute();
      const ok = raw === null && okCount === 1 && errCount === 1;
      return { ok, expected: 'execute() resolves null with 1 success callback and 1 failure callback', actual: JSON.stringify({ raw, okCount, errCount }) };
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'core',
      name: 'Page through more than 2 pages with SDK Cursor (next/previous)',
      docPage: 'graph-api/results',
      request: `GET /${env.seed.adAccountId}/campaigns?limit=2 (across 3+ pages)`,
      impact: 'high',
    },
    async () => {
      for (let i = 0; i < 6; i += 1) {
        await account.createCampaign(['id'], {
          name: `Paging Campaign ${i}`,
          objective: 'OUTCOME_TRAFFIC',
          status: 'PAUSED',
          special_ad_categories: [],
        });
      }
      const seen = new Set<string>();
      const cursor = await account.getCampaigns(['id', 'name'], { limit: 2 });
      let pages = 1;
      for (const item of cursor) seen.add(String(item._data?.['id'] ?? item.id));
      while (cursor.hasNext() && pages < 10) {
        await cursor.next();
        pages += 1;
        for (const item of cursor) seen.add(String(item._data?.['id'] ?? item.id));
      }
      let prevOk = false;
      if (cursor.hasPrevious()) {
        await cursor.previous();
        prevOk = cursor.length > 0;
      }
      const ok = pages >= 3 && seen.size >= 6 && prevOk;
      return {
        ok,
        expected: 'pages>=3, unique items>=6, previous() returns items',
        actual: JSON.stringify({ pages, unique: seen.size, prevOk }),
      };
    },
  );
}
