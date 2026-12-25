// Documented Messenger Platform Send API, Attachment Upload API, and webhook checks.
// Docs: business-messaging/messenger-platform/reference/messenger-platform-send-api.md, webhooks/webhook-events/*.md
import { checkShape, compactJson, S, type Shape } from '../shape.ts';
import type { CheckResult, ConformanceEnv, WebhookRecord } from '../types.ts';

const SEND_RESP = S.obj({
  recipient_id: S.str,
  message_id: S.opt(S.str),
  attachment_id: S.opt(S.str),
});

const PAGE_WH_BASE = (eventShape: Shape): Shape =>
  S.obj({
    object: S.lit('page'),
    entry: S.arr(
      S.obj({
        id: S.str,
        time: S.int,
        messaging: S.arr(eventShape, 1),
      }),
      1,
    ),
  });

const MSG_EVENT = PAGE_WH_BASE(
  S.obj({
    sender: S.obj({ id: S.str }),
    recipient: S.obj({ id: S.str }),
    timestamp: S.int,
    message: S.obj({
      mid: S.str,
      text: S.opt(S.str),
      attachments: S.opt(S.arr(S.obj({ type: S.str, payload: S.obj({}, true) }), 1)),
      quick_reply: S.opt(S.obj({ payload: S.str })),
      reply_to: S.opt(S.obj({ mid: S.str, is_self_reply: S.opt(S.bool) })),
    }),
  }),
);

const READ_EVENT = PAGE_WH_BASE(
  S.obj({
    sender: S.obj({ id: S.str }),
    recipient: S.obj({ id: S.str }),
    timestamp: S.int,
    read: S.obj({ watermark: S.int }),
  }),
);

const REACTION_EVENT = PAGE_WH_BASE(
  S.obj({
    sender: S.obj({ id: S.str }),
    recipient: S.obj({ id: S.str }),
    timestamp: S.int,
    reaction: S.obj({
      mid: S.str,
      action: S.lit('react', 'unreact'),
      reaction: S.opt(S.str),
      emoji: S.opt(S.str),
    }),
  }),
);

function matchPageEvent(w: WebhookRecord, key: string): boolean {
  if (!w.json || typeof w.json !== 'object') return false;
  const root = w.json as Record<string, unknown>;
  if (root['object'] !== 'page') return false;
  const entry = root['entry'];
  if (!Array.isArray(entry) || !entry[0] || typeof entry[0] !== 'object') return false;
  const messaging = (entry[0] as Record<string, unknown>)['messaging'];
  if (!Array.isArray(messaging) || !messaging[0] || typeof messaging[0] !== 'object') return false;
  return key in (messaging[0] as Record<string, unknown>);
}

async function checkMsgSend(
  env: ConformanceEnv,
  results: CheckResult[],
  name: string,
  body: Record<string, unknown>,
  shape: Shape = SEND_RESP,
): Promise<string | null> {
  const res = await env.graph('POST', `/${env.seed.pageId}/messages`, { token: env.seed.pageToken, body });
  const errs = res.status === 200 ? checkShape(res.json, shape) : [`HTTP ${res.status}`];
  const ok = res.status === 200 && errs.length === 0;
  results.push({
    suite: 'docs',
    module: 'messenger',
    name,
    docPage: 'business-messaging/messenger-platform/reference/messenger-platform-send-api.md',
    passed: ok,
    request: `POST /${env.seed.pageId}/messages`,
    expected: 'HTTP 200 matching PageMessagesResponse',
    actual: ok ? undefined : `HTTP ${res.status} ${errs.join('; ')} body=${compactJson(res.json)}`,
    impact: 'high',
  });
  if (res.status === 200 && res.json && typeof res.json === 'object') {
    const mid = (res.json as Record<string, unknown>)['message_id'];
    if (typeof mid === 'string') return mid;
  }
  return null;
}

export async function runMessengerDocs(env: ConformanceEnv, results: CheckResult[]): Promise<void> {
  const psid = '200000000001';
  const appToken = `${env.seed.appId}|${env.seed.appSecret}`;
  await env.graph('POST', `/${env.seed.appId}/subscriptions`, {
    token: appToken,
    body: {
      object: 'page',
      callback_url: `${env.webhookBaseUrl}/page`,
      verify_token: 'sim-verify-token',
      fields: 'messages,message_deliveries,message_reads,message_echoes,messaging_postbacks,message_reactions',
    },
  });
  await env.graph('POST', `/${env.seed.pageId}/subscribed_apps`, {
    token: env.seed.pageToken,
    body: { subscribed_fields: ['messages', 'message_deliveries', 'message_reads', 'message_echoes', 'messaging_postbacks', 'message_reactions'] },
  });

  // Trigger inbound message first to open 24h window and test webhook shape
  env.clearWebhooks();
  const inbound = await env.control('POST', `/_sim/messenger/chats/${env.seed.pageId}/${psid}/messages`, {
    type: 'text',
    text: 'Hi from Messenger customer',
  });
  const inboundId =
    inbound.json && typeof inbound.json === 'object' ? String((inbound.json as Record<string, unknown>)['id'] ?? '') : '';
  const msgWh = await env.waitForWebhook((w) => matchPageEvent(w, 'message'));
  const msgErrs = msgWh ? [...(msgWh.signatureValid === true ? [] : ['bad signature']), ...checkShape(msgWh.json, MSG_EVENT)] : ['no webhook'];
  results.push({
    suite: 'docs',
    module: 'messenger',
    name: 'Messenger webhook incoming text',
    docPage: 'business-messaging/messenger-platform/webhooks/webhook-events/messages.md',
    passed: msgErrs.length === 0,
    expected: 'signed page webhook with message.mid and text',
    actual: msgErrs.length === 0 ? undefined : `${msgErrs.join('; ')} payload=${compactJson(msgWh?.json)}`,
    impact: 'high',
  });

  // Send API calls
  const outMid = await checkMsgSend(env, results, 'Messenger send text message', {
    recipient: { id: psid },
    messaging_type: 'RESPONSE',
    message: { text: 'Hello from page' },
  });
  await checkMsgSend(env, results, 'Messenger send image attachment by URL', {
    recipient: { id: psid },
    messaging_type: 'RESPONSE',
    message: { attachment: { type: 'image', payload: { url: 'https://example.invalid/img.png', is_reusable: true } } },
  });
  await checkMsgSend(env, results, 'Messenger send quick_replies', {
    recipient: { id: psid },
    messaging_type: 'RESPONSE',
    message: {
      text: 'Choose a color',
      quick_replies: [
        { content_type: 'text', title: 'Red', payload: 'COLOR_RED' },
        { content_type: 'text', title: 'Blue', payload: 'COLOR_BLUE' },
      ],
    },
  });
  await checkMsgSend(env, results, 'Messenger send button template', {
    recipient: { id: psid },
    messaging_type: 'RESPONSE',
    message: {
      attachment: {
        type: 'template',
        payload: {
          template_type: 'button',
          text: 'Need help?',
          buttons: [{ type: 'postback', title: 'Talk to agent', payload: 'AGENT' }],
        },
      },
    },
  });
  await checkMsgSend(env, results, 'Messenger send generic template', {
    recipient: { id: psid },
    messaging_type: 'RESPONSE',
    message: {
      attachment: {
        type: 'template',
        payload: {
          template_type: 'generic',
          elements: [{ title: 'Sample Item', subtitle: 'In stock', buttons: [{ type: 'web_url', url: 'https://example.invalid', title: 'View' }] }],
        },
      },
    },
  });
  await checkMsgSend(
    env,
    results,
    'Messenger send sender_action typing_on',
    { recipient: { id: psid }, sender_action: 'typing_on' },
    S.obj({ recipient_id: S.str }),
  );

  // Attachment upload API
  const attUp = await env.graph('POST', `/${env.seed.pageId}/message_attachments`, {
    token: env.seed.pageToken,
    body: { message: { attachment: { type: 'image', payload: { is_reusable: true, url: 'https://example.invalid/banner.png' } } } },
  });
  const attErrs = attUp.status === 200 ? checkShape(attUp.json, S.obj({ attachment_id: S.str })) : [`HTTP ${attUp.status}`];
  results.push({
    suite: 'docs',
    module: 'messenger',
    name: 'Messenger upload reusable attachment',
    docPage: 'business-messaging/messenger-platform/reference/attachment-upload-api.md',
    passed: attErrs.length === 0,
    request: `POST /${env.seed.pageId}/message_attachments`,
    expected: 'HTTP 200 with attachment_id',
    actual: attErrs.length === 0 ? undefined : `HTTP ${attUp.status} ${attErrs.join('; ')} body=${compactJson(attUp.json)}`,
    impact: 'medium',
  });

  // Read receipt webhook
  if (outMid) {
    env.clearWebhooks();
    await env.control('POST', `/_sim/messenger/chats/${env.seed.pageId}/${psid}/read`, { message_id: outMid });
    const readWh = await env.waitForWebhook((w) => matchPageEvent(w, 'read'));
    const readErrs = readWh ? [...(readWh.signatureValid === true ? [] : ['bad signature']), ...checkShape(readWh.json, READ_EVENT)] : ['no webhook'];
    results.push({
      suite: 'docs',
      module: 'messenger',
      name: 'Messenger webhook read receipt',
      docPage: 'business-messaging/messenger-platform/webhooks/webhook-events/message-reads.md',
      passed: readErrs.length === 0,
      expected: 'signed page webhook with read.watermark',
      actual: readErrs.length === 0 ? undefined : `${readErrs.join('; ')} payload=${compactJson(readWh?.json)}`,
      impact: 'medium',
    });
  }

  // Reaction webhook
  if (inboundId) {
    env.clearWebhooks();
    await env.control('POST', `/_sim/messenger/chats/${env.seed.pageId}/${psid}/reactions`, { message_id: inboundId, emoji: '❤️' });
    const reactWh = await env.waitForWebhook((w) => matchPageEvent(w, 'reaction'));
    const reactErrs = reactWh ? [...(reactWh.signatureValid === true ? [] : ['bad signature']), ...checkShape(reactWh.json, REACTION_EVENT)] : ['no webhook'];
    results.push({
      suite: 'docs',
      module: 'messenger',
      name: 'Messenger webhook reaction',
      docPage: 'business-messaging/messenger-platform/webhooks/webhook-events/message-reactions.md',
      passed: reactErrs.length === 0,
      expected: 'signed page webhook with reaction object',
      actual: reactErrs.length === 0 ? undefined : `${reactErrs.join('; ')} payload=${compactJson(reactWh?.json)}`,
      impact: 'low',
    });
  }
}
