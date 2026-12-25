// Documented Instagram Messaging Send API and webhook conformance checks.
// Docs: business-messaging/instagram-messaging/features/send-message.md, webhooks.md
import { checkShape, compactJson, S, type Shape } from '../shape.ts';
import type { CheckResult, ConformanceEnv, WebhookRecord } from '../types.ts';

const IG_SEND_RESP = S.obj({
  recipient_id: S.str,
  message_id: S.str,
});

const IG_WH_BASE = (eventShape: Shape): Shape =>
  S.obj({
    object: S.lit('instagram'),
    entry: S.arr(
      S.obj({
        id: S.str,
        time: S.int,
        messaging: S.arr(eventShape, 1),
      }),
      1,
    ),
  });

const IG_MSG_WH = IG_WH_BASE(
  S.obj({
    sender: S.obj({ id: S.str }),
    recipient: S.obj({ id: S.str }),
    timestamp: S.int,
    message: S.obj({
      mid: S.str,
      text: S.opt(S.str),
      attachments: S.opt(S.arr(S.obj({ type: S.str, payload: S.obj({}, true) }), 1)),
      quick_reply: S.opt(S.obj({ payload: S.str })),
    }),
  }),
);

const IG_READ_WH = IG_WH_BASE(
  S.obj({
    sender: S.obj({ id: S.str }),
    recipient: S.obj({ id: S.str }),
    timestamp: S.int,
    read: S.obj({ mid: S.opt(S.str), watermark: S.opt(S.int) }),
  }),
);

function matchIgEvent(w: WebhookRecord, key: string): boolean {
  if (!w.json || typeof w.json !== 'object') return false;
  const root = w.json as Record<string, unknown>;
  if (root['object'] !== 'instagram') return false;
  const entry = root['entry'];
  if (!Array.isArray(entry) || !entry[0] || typeof entry[0] !== 'object') return false;
  const messaging = (entry[0] as Record<string, unknown>)['messaging'];
  if (!Array.isArray(messaging) || !messaging[0] || typeof messaging[0] !== 'object') return false;
  return key in (messaging[0] as Record<string, unknown>);
}

async function checkIgSend(
  env: ConformanceEnv,
  results: CheckResult[],
  name: string,
  body: Record<string, unknown>,
  shape: Shape = IG_SEND_RESP,
): Promise<string | null> {
  const res = await env.graph('POST', `/${env.seed.igUserId}/messages`, { token: env.seed.pageToken, body });
  const errs = res.status === 200 ? checkShape(res.json, shape) : [`HTTP ${res.status}`];
  const ok = res.status === 200 && errs.length === 0;
  results.push({
    suite: 'docs',
    module: 'instagram',
    name,
    docPage: 'business-messaging/instagram-messaging/features/send-message.md',
    passed: ok,
    request: `POST /${env.seed.igUserId}/messages`,
    expected: 'HTTP 200 matching documented IG send response',
    actual: ok ? undefined : `HTTP ${res.status} ${errs.join('; ')} body=${compactJson(res.json)}`,
    impact: 'high',
  });
  if (res.status === 200 && res.json && typeof res.json === 'object') {
    const mid = (res.json as Record<string, unknown>)['message_id'];
    if (typeof mid === 'string') return mid;
  }
  return null;
}

export async function runInstagramDocs(env: ConformanceEnv, results: CheckResult[]): Promise<void> {
  const igsid = '300000000001';
  const appToken = `${env.seed.appId}|${env.seed.appSecret}`;
  await env.graph('POST', `/${env.seed.appId}/subscriptions`, {
    token: appToken,
    body: {
      object: 'instagram',
      callback_url: `${env.webhookBaseUrl}/ig`,
      verify_token: 'sim-verify-token',
      fields: 'messages,messaging_postbacks,message_reactions,messaging_seen',
    },
  });
  await env.graph('POST', `/${env.seed.igUserId}/subscribed_apps`, {
    token: env.seed.pageToken,
    body: { subscribed_fields: ['messages', 'messaging_postbacks', 'message_reactions', 'messaging_seen'] },
  });

  // Account health check
  const igNode = await env.graph('GET', `/${env.seed.igUserId}`, { token: env.seed.pageToken, query: { fields: 'id' } });
  const idErrs = igNode.status === 200 ? checkShape(igNode.json, S.obj({ id: S.str })) : [`HTTP ${igNode.status}`];
  results.push({
    suite: 'docs',
    module: 'instagram',
    name: 'Instagram account GET /{id}?fields=id',
    docPage: 'instagram-platform/instagram-graph-api/reference/ig-user',
    passed: idErrs.length === 0,
    request: `GET /${env.seed.igUserId}?fields=id`,
    expected: 'HTTP 200 with { id }',
    actual: idErrs.length === 0 ? undefined : `HTTP ${igNode.status} ${idErrs.join('; ')} body=${compactJson(igNode.json)}`,
    impact: 'high',
  });

  // Inbound message webhook
  env.clearWebhooks();
  await env.control('POST', `/_sim/instagram/chats/${env.seed.igUserId}/${igsid}/messages`, {
    type: 'text',
    text: 'Hi from IG customer',
  });
  const msgWh = await env.waitForWebhook((w) => matchIgEvent(w, 'message'));
  const msgErrs = msgWh ? [...(msgWh.signatureValid === true ? [] : ['bad signature']), ...checkShape(msgWh.json, IG_MSG_WH)] : ['no webhook'];
  results.push({
    suite: 'docs',
    module: 'instagram',
    name: 'Instagram webhook incoming text',
    docPage: 'business-messaging/instagram-messaging/webhooks.md',
    passed: msgErrs.length === 0,
    expected: 'signed instagram webhook with message.mid and text',
    actual: msgErrs.length === 0 ? undefined : `${msgErrs.join('; ')} payload=${compactJson(msgWh?.json)}`,
    impact: 'high',
  });

  // Send API calls
  const outMid = await checkIgSend(env, results, 'Instagram send text message', {
    recipient: { id: igsid },
    message: { text: 'Hello from Instagram business' },
  });
  await checkIgSend(env, results, 'Instagram send image attachment', {
    recipient: { id: igsid },
    message: { attachment: { type: 'image', payload: { url: 'https://example.invalid/ig.jpg' } } },
  });
  await checkIgSend(env, results, 'Instagram send quick_replies', {
    recipient: { id: igsid },
    message: {
      text: 'Pick one',
      quick_replies: [{ content_type: 'text', title: 'Option A', payload: 'OPT_A' }],
    },
  });
  await checkIgSend(env, results, 'Instagram send generic template', {
    recipient: { id: igsid },
    message: {
      attachment: {
        type: 'template',
        payload: {
          template_type: 'generic',
          elements: [{ title: 'Item', buttons: [{ type: 'web_url', url: 'https://example.invalid', title: 'Open' }] }],
        },
      },
    },
  });
  await checkIgSend(
    env,
    results,
    'Instagram send sender_action typing_on',
    { recipient: { id: igsid }, sender_action: 'typing_on' },
    S.obj({ recipient_id: S.str }),
  );

  // Read receipt webhook
  if (outMid) {
    env.clearWebhooks();
    await env.control('POST', `/_sim/instagram/chats/${env.seed.igUserId}/${igsid}/read`, { message_id: outMid });
    const readWh = await env.waitForWebhook((w) => matchIgEvent(w, 'read'));
    const readErrs = readWh ? [...(readWh.signatureValid === true ? [] : ['bad signature']), ...checkShape(readWh.json, IG_READ_WH)] : ['no webhook'];
    results.push({
      suite: 'docs',
      module: 'instagram',
      name: 'Instagram webhook read receipt',
      docPage: 'business-messaging/instagram-messaging/webhooks.md',
      passed: readErrs.length === 0,
      expected: 'signed instagram webhook with read object',
      actual: readErrs.length === 0 ? undefined : `${readErrs.join('; ')} payload=${compactJson(readWh?.json)}`,
      impact: 'medium',
    });
  }
}
