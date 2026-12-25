// SDK error class checks: refusals arrive as FacebookRequestError with documented code/type.
// Docs: ads-commerce/marketing-api/error-reference, graph-api/guides/error-handling
import type { CheckResult, ConformanceEnv } from '../types.ts';
import { asSdkError, loadSdk, runCheck } from './helpers.ts';

async function expectSdkError(
  fn: () => Promise<unknown>,
  expectedCodes: readonly number[],
  expectedStatus?: number,
): Promise<{ ok: boolean; expected: string; actual: string }> {
  try {
    const val = await fn();
    return {
      ok: false,
      expected: `FacebookRequestError code in [${expectedCodes.join(',')}]`,
      actual: `resolved with ${JSON.stringify(val)}`,
    };
  } catch (err) {
    const e = asSdkError(err);
    const code = e.response && typeof e.response['code'] === 'number' ? e.response['code'] : null;
    const isFbErr = e.name === 'FacebookRequestError';
    const codeOk = code !== null && expectedCodes.includes(code);
    const statusOk = expectedStatus === undefined || e.status === expectedStatus;
    return {
      ok: isFbErr && codeOk && statusOk,
      expected: `FacebookRequestError code in [${expectedCodes.join(',')}]${expectedStatus !== undefined ? ` status=${expectedStatus}` : ''}`,
      actual: `${e.name ?? 'Error'} status=${e.status ?? 'none'} code=${code ?? 'none'} type=${String(e.response?.['type'] ?? 'none')} msg=${e.message ?? ''}`,
    };
  }
}

export async function runErrorSdk(env: ConformanceEnv, results: CheckResult[]): Promise<void> {
  const sdk = loadSdk(env.httpUrl);

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'errors',
      name: 'Invalid token arrives as FacebookRequestError code 190',
      docPage: 'ads-commerce/marketing-api/error-reference',
      request: `GET /${env.seed.businessId} (invalid token)`,
      impact: 'high',
    },
    async () => {
      const badApi = sdk.FacebookAdsApi.init('invalid-token-000', 'en_US', false);
      return expectSdkError(() => new sdk.Business(env.seed.businessId, {}, undefined, badApi).read(['id']), [190]);
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'errors',
      name: 'Unknown node id arrives as FacebookRequestError code 100/803',
      docPage: 'ads-commerce/marketing-api/error-reference',
      request: 'GET /999999999999999?fields=id',
      impact: 'high',
    },
    async () => {
      const api = sdk.FacebookAdsApi.init(env.seed.systemToken, 'en_US', false);
      return expectSdkError(() => api.call('GET', ['999999999999999'], { fields: 'id' }), [100, 803], 400);
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'errors',
      name: 'Unknown field arrives as FacebookRequestError code 100',
      docPage: 'graph-api/guides/error-handling',
      request: `GET /${env.seed.businessId}?fields=definitely_nonexistent_field`,
      impact: 'high',
    },
    async () => {
      const api = sdk.FacebookAdsApi.init(env.seed.systemToken, 'en_US', false);
      return expectSdkError(
        () => new sdk.Business(env.seed.businessId, {}, undefined, api).read(['definitely_nonexistent_field']),
        [100],
        400,
      );
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'errors',
      name: 'Missing required Campaign param arrives as FacebookRequestError code 100',
      docPage: 'ads-commerce/marketing-api/error-reference',
      request: `POST /${env.seed.adAccountId}/campaigns (missing objective)`,
      impact: 'high',
    },
    async () => {
      const api = sdk.FacebookAdsApi.init(env.seed.systemToken, 'en_US', false);
      return expectSdkError(
        () => new sdk.AdAccount(env.seed.adAccountId, {}, undefined, api).createCampaign(['id'], { name: 'Bad' }),
        [100],
        400,
      );
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'errors',
      name: 'Insufficient permission arrives as FacebookRequestError code 10 or 200',
      docPage: 'ads-commerce/marketing-api/error-reference',
      request: `POST /${env.seed.adAccountId}/campaigns (pageToken lacking ads_management)`,
      impact: 'high',
    },
    async () => {
      const pageApi = sdk.FacebookAdsApi.init(env.seed.pageToken, 'en_US', false);
      return expectSdkError(
        () =>
          new sdk.AdAccount(env.seed.adAccountId, {}, undefined, pageApi).createCampaign(['id'], {
            name: 'No Perm',
            objective: 'OUTCOME_TRAFFIC',
            status: 'PAUSED',
            special_ad_categories: [],
          }),
        [10, 200, 294],
        403,
      );
    },
  );
}
