// Documented error table conformance suite: triggers each error and checks HTTP status, code, subcode, and type.
// Sources: marketing-api/error-reference.md, pages-api/error-codes.md, instagram-graph-api/reference/error-codes.md,
//          whatsapp/messages/mark-message-as-read.md, whatsapp/reference/whatsapp-business-phone-number/calling-api.md
import { compactJson } from '../shape.ts';
import type { CheckResult, ConformanceEnv } from '../types.ts';

interface ErrorCase {
  readonly module: string;
  readonly name: string;
  readonly docPage: string;
  readonly expectedStatuses: readonly number[];
  readonly expectedCodes: readonly number[];
  readonly expectedSubcodes?: readonly number[];
  readonly expectedTypes?: readonly string[];
  readonly impact: CheckResult['impact'];
  readonly trigger: (env: ConformanceEnv) => Promise<{
    request: string;
    status: number;
    json: unknown;
  }>;
}

function checkErrorBody(
  c: ErrorCase,
  res: { request: string; status: number; json: unknown },
): CheckResult {
  const errObj =
    res.json && typeof res.json === 'object' && 'error' in res.json
      ? (res.json as Record<string, unknown>)['error']
      : null;
  const err = errObj && typeof errObj === 'object' ? (errObj as Record<string, unknown>) : null;
  const code = err && typeof err['code'] === 'number' ? err['code'] : null;
  const subcode = err && typeof err['error_subcode'] === 'number' ? err['error_subcode'] : null;
  const type = err && typeof err['type'] === 'string' ? err['type'] : null;
  const hasMessage = Boolean(err && typeof err['message'] === 'string' && err['message'].length > 0);
  const hasTrace = Boolean(err && typeof err['fbtrace_id'] === 'string' && err['fbtrace_id'].length > 0);

  const problems: string[] = [];
  if (!c.expectedStatuses.includes(res.status)) {
    problems.push(`status ${res.status} not in [${c.expectedStatuses.join(',')}]`);
  }
  if (!err) {
    problems.push('missing error object');
  } else {
    if (code === null || !c.expectedCodes.includes(code)) {
      problems.push(`code ${String(code)} not in [${c.expectedCodes.join(',')}]`);
    }
    if (c.expectedSubcodes && (subcode === null || !c.expectedSubcodes.includes(subcode))) {
      problems.push(`subcode ${String(subcode)} not in [${c.expectedSubcodes.join(',')}]`);
    }
    if (c.expectedTypes && (type === null || !c.expectedTypes.includes(type))) {
      problems.push(`type ${String(type)} not in [${c.expectedTypes.join(',')}]`);
    }
    if (!hasMessage) problems.push('missing error.message');
    if (!hasTrace) problems.push('missing error.fbtrace_id');
  }

  return {
    suite: 'errors',
    module: c.module,
    name: c.name,
    docPage: c.docPage,
    passed: problems.length === 0,
    request: res.request,
    expected: `HTTP [${c.expectedStatuses.join('|')}] code [${c.expectedCodes.join('|')}]${c.expectedSubcodes ? ` subcode [${c.expectedSubcodes.join('|')}]` : ''}${c.expectedTypes ? ` type [${c.expectedTypes.join('|')}]` : ''}`,
    actual: problems.length === 0 ? undefined : `${problems.join('; ')} body=${compactJson(res.json)}`,
    impact: c.impact,
  };
}

const ERROR_CASES: readonly ErrorCase[] = [
  {
    module: 'core',
    name: 'Error 104: Missing access token',
    docPage: 'ads-commerce/marketing-api/error-reference.md',
    // Observed on the real API, December 2026: missing token returns 400 code 104 (not 190).
    expectedStatuses: [400],
    expectedCodes: [104],
    expectedTypes: ['OAuthException'],
    impact: 'high',
    trigger: async (env) => {
      const r = await env.graph('GET', `/${env.seed.businessId}`, { token: null });
      return { request: `GET /${env.seed.businessId} (no token)`, status: r.status, json: r.json };
    },
  },
  {
    module: 'core',
    name: 'Error 190: Invalid OAuth access token',
    docPage: 'business-messaging/whatsapp/reference/whatsapp-business-account/message-template-api.md',
    expectedStatuses: [400, 401],
    expectedCodes: [190],
    expectedTypes: ['OAuthException'],
    impact: 'high',
    trigger: async (env) => {
      const r = await env.graph('GET', `/${env.seed.wabaId}/message_templates`, { token: 'invalid-oauth-token' });
      return { request: `GET /${env.seed.wabaId}/message_templates (bad token)`, status: r.status, json: r.json };
    },
  },
  {
    module: 'core',
    name: 'Error 100: Unknown field on Business node',
    docPage: 'ads-commerce/marketing-api/error-reference.md',
    expectedStatuses: [400],
    expectedCodes: [100],
    expectedTypes: ['OAuthException', 'GraphMethodException'],
    impact: 'high',
    trigger: async (env) => {
      const r = await env.graph('GET', `/${env.seed.businessId}`, { query: { fields: 'no_such_field_xyz' } });
      return { request: `GET /${env.seed.businessId}?fields=no_such_field_xyz`, status: r.status, json: r.json };
    },
  },
  {
    module: 'core',
    name: 'Error 100/803: Non-existent object ID',
    docPage: 'ads-commerce/marketing-api/error-reference.md',
    expectedStatuses: [400, 404],
    expectedCodes: [100, 803],
    impact: 'high',
    trigger: async (env) => {
      const r = await env.graph('GET', '/999999999999999', { query: { fields: 'id' } });
      return { request: 'GET /999999999999999?fields=id', status: r.status, json: r.json };
    },
  },
  {
    module: 'core',
    name: 'Error 200/10/294: Insufficient scope for ads_management',
    docPage: 'ads-commerce/marketing-api/error-reference.md',
    expectedStatuses: [400, 403],
    expectedCodes: [10, 200, 294],
    impact: 'high',
    trigger: async (env) => {
      const r = await env.graph('POST', `/${env.seed.adAccountId}/campaigns`, {
        token: env.seed.pageToken,
        body: { name: 'Forbidden', objective: 'OUTCOME_TRAFFIC', status: 'PAUSED', special_ad_categories: [] },
      });
      return { request: `POST /${env.seed.adAccountId}/campaigns (pageToken)`, status: r.status, json: r.json };
    },
  },
  {
    module: 'whatsapp',
    name: 'Error 131009: Mark message as read with invalid message_id',
    docPage: 'business-messaging/whatsapp/messages/mark-message-as-read.md',
    expectedStatuses: [400],
    expectedCodes: [100, 131009],
    impact: 'medium',
    trigger: async (env) => {
      const r = await env.graph('POST', `/${env.seed.phoneId}/messages`, {
        body: { messaging_product: 'whatsapp', status: 'read', message_id: 'wamid.INVALID_DOES_NOT_EXIST' },
      });
      return { request: `POST /${env.seed.phoneId}/messages (status=read, bad id)`, status: r.status, json: r.json };
    },
  },
  {
    module: 'whatsapp',
    name: 'Error 100/131008: Missing required messaging_product on WA send',
    docPage: 'business-messaging/whatsapp/reference/whatsapp-business-phone-number/message-api.md',
    expectedStatuses: [400],
    expectedCodes: [100, 131008],
    impact: 'high',
    trigger: async (env) => {
      const r = await env.graph('POST', `/${env.seed.phoneId}/messages`, {
        body: { to: '+15550100091', type: 'text', text: { body: 'no product' } },
      });
      return { request: `POST /${env.seed.phoneId}/messages (no messaging_product)`, status: r.status, json: r.json };
    },
  },
  {
    module: 'calling',
    name: 'Error 138006: Business call without user call permission',
    docPage: 'business-messaging/whatsapp/reference/whatsapp-business-phone-number/calling-api.md',
    expectedStatuses: [400, 403],
    expectedCodes: [138006],
    impact: 'high',
    trigger: async (env) => {
      await env.graph('POST', `/${env.seed.phoneId}/settings`, { body: { calling: { status: 'ENABLED' } } });
      await env.control('POST', `/_sim/calling/permissions/${env.seed.phoneId}/15550100092`, { state: 'none' });
      const r = await env.graph('POST', `/${env.seed.phoneId}/calls`, {
        body: {
          messaging_product: 'whatsapp',
          to: '15550100092',
          action: 'connect',
          session: { sdp_type: 'offer', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=c\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nc=IN IP4 127.0.0.1\r\na=rtpmap:111 opus/48000/2\r\na=sendrecv\r\n' },
        },
      });
      return { request: `POST /${env.seed.phoneId}/calls (connect, no permission)`, status: r.status, json: r.json };
    },
  },
  {
    module: 'pages',
    name: 'Error 190 subcode 2069032: Page endpoint called with non-Page token',
    docPage: 'pages-api/error-codes.md',
    expectedStatuses: [400, 401, 403],
    expectedCodes: [190, 200],
    expectedSubcodes: [2069032],
    impact: 'medium',
    trigger: async (env) => {
      const r = await env.graph('POST', `/${env.seed.pageId}/subscribed_apps`, {
        token: env.seed.userToken,
        body: { subscribed_fields: ['messages'] },
      });
      return { request: `POST /${env.seed.pageId}/subscribed_apps (userToken)`, status: r.status, json: r.json };
    },
  },
  {
    module: 'instagram',
    name: 'Error 100 subcode 2207023: Unknown IG media type',
    docPage: 'instagram-platform/instagram-graph-api/reference/error-codes.md',
    expectedStatuses: [400],
    expectedCodes: [100],
    expectedSubcodes: [2207023],
    impact: 'medium',
    trigger: async (env) => {
      const r = await env.graph('POST', `/${env.seed.igUserId}/media`, {
        token: env.seed.systemToken,
        body: { media_type: 'HOLOGRAM', image_url: 'https://example.invalid/x.jpg' },
      });
      return { request: `POST /${env.seed.igUserId}/media (media_type=HOLOGRAM, systemToken)`, status: r.status, json: r.json };
    },
  },
  {
    module: 'ads',
    name: 'Error 100: Missing required parameter on Campaign creation',
    docPage: 'ads-commerce/marketing-api/error-reference.md',
    expectedStatuses: [400],
    expectedCodes: [100],
    impact: 'high',
    trigger: async (env) => {
      const r = await env.graph('POST', `/${env.seed.adAccountId}/campaigns`, {
        body: { name: 'Missing Objective' },
      });
      return { request: `POST /${env.seed.adAccountId}/campaigns (no objective)`, status: r.status, json: r.json };
    },
  },
  {
    module: 'core',
    name: 'Error 100: Incorrect appsecret_proof signature',
    docPage: 'ads-commerce/marketing-api/error-reference.md',
    // Observed on the real API, December 2026: invalid appsecret_proof returns 400 code 100 GraphMethodException.
    expectedStatuses: [400],
    expectedCodes: [100],
    expectedTypes: ['GraphMethodException'],
    impact: 'medium',
    trigger: async (env) => {
      const r = await env.graph('GET', `/${env.seed.businessId}`, {
        query: { appsecret_proof: '0000000000000000000000000000000000000000000000000000000000000000' },
      });
      return { request: `GET /${env.seed.businessId}?appsecret_proof=000...`, status: r.status, json: r.json };
    },
  },
];

export async function runErrorTable(env: ConformanceEnv, results: CheckResult[]): Promise<void> {
  for (const c of ERROR_CASES) {
    try {
      const res = await c.trigger(env);
      results.push(checkErrorBody(c, res));
    } catch (err) {
      results.push({
        suite: 'errors',
        module: c.module,
        name: c.name,
        docPage: c.docPage,
        passed: false,
        expected: `HTTP [${c.expectedStatuses.join('|')}] code [${c.expectedCodes.join('|')}]`,
        actual: `exception: ${err instanceof Error ? err.message : String(err)}`,
        impact: c.impact,
      });
    }
  }
}
