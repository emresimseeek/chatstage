// Documented WhatsApp webhook payload & signature conformance checks.
// Expected shapes derived from reference/docs/business-messaging/whatsapp/webhooks/reference/**
import { checkShape, compactJson, S, type Shape } from '../shape.ts';
import type { CheckResult, ConformanceEnv, WebhookRecord } from '../types.ts';

function waWebhookEnvelope(valueShape: Shape, field: string): Shape {
  return S.obj({
    object: S.lit('whatsapp_business_account'),
    entry: S.arr(
      S.obj({
        id: S.str,
        time: S.opt(S.int),
        changes: S.arr(
          S.obj({
            field: S.lit(field),
            value: valueShape,
          }),
          1,
        ),
      }),
      1,
    ),
  });
}

const WA_CONTACT = S.obj({
  profile: S.obj({ name: S.str, username: S.opt(S.str) }),
  wa_id: S.opt(S.str),
  user_id: S.opt(S.str),
  parent_user_id: S.opt(S.str),
  identity_key_hash: S.opt(S.str),
});

const WA_METADATA = S.obj({
  display_phone_number: S.str,
  phone_number_id: S.str,
});

function waMessageEnvelope(msgShape: Shape): Shape {
  return waWebhookEnvelope(
    S.obj({
      messaging_product: S.lit('whatsapp'),
      metadata: WA_METADATA,
      contacts: S.arr(WA_CONTACT, 1),
      messages: S.arr(msgShape, 1),
    }),
    'messages',
  );
}

const WA_BASE_MSG = {
  from: S.opt(S.str),
  from_user_id: S.opt(S.str),
  from_parent_user_id: S.opt(S.str),
  id: S.str,
  timestamp: S.str,
  context: S.opt(S.obj({}, true)),
  referral: S.opt(S.obj({}, true)),
};

const WA_STATUS_ENVELOPE = waWebhookEnvelope(
  S.obj({
    messaging_product: S.lit('whatsapp'),
    metadata: WA_METADATA,
    contacts: S.opt(S.arr(WA_CONTACT, 1)),
    statuses: S.arr(
      S.obj({
        id: S.str,
        status: S.lit('sent', 'delivered', 'read', 'failed'),
        timestamp: S.str,
        recipient_id: S.opt(S.str),
        recipient_user_id: S.opt(S.str),
        conversation: S.opt(S.obj({}, true)),
        pricing: S.opt(S.obj({}, true)),
        errors: S.opt(S.arr(S.obj({}, true), 1)),
      }),
      1,
    ),
  }),
  'messages',
);

const WA_CALL_ENVELOPE = waWebhookEnvelope(
  S.obj({
    messaging_product: S.lit('whatsapp'),
    metadata: WA_METADATA,
    contacts: S.opt(S.arr(WA_CONTACT, 1)),
    calls: S.arr(
      S.obj({
        id: S.str,
        from: S.opt(S.str),
        to: S.str,
        from_user_id: S.opt(S.str),
        from_parent_user_id: S.opt(S.str),
        event: S.lit('connect', 'terminate'),
        timestamp: S.str,
        session: S.opt(S.obj({ sdp_type: S.lit('offer', 'answer'), sdp: S.str })),
        direction: S.opt(S.lit('USER_INITIATED', 'BUSINESS_INITIATED')),
        status: S.opt(S.str),
        duration: S.opt(S.int),
      }),
      1,
    ),
  }),
  'calls',
);

function hasWaField(w: WebhookRecord, field: string, pred?: (val: Record<string, unknown>) => boolean): boolean {
  if (!w.json || typeof w.json !== 'object') return false;
  const entry = (w.json as Record<string, unknown>)['entry'];
  if (!Array.isArray(entry) || !entry[0] || typeof entry[0] !== 'object') return false;
  const changes = (entry[0] as Record<string, unknown>)['changes'];
  if (!Array.isArray(changes) || !changes[0] || typeof changes[0] !== 'object') return false;
  const ch = changes[0] as Record<string, unknown>;
  if (ch['field'] !== field) return false;
  if (!pred) return true;
  return Boolean(ch['value'] && typeof ch['value'] === 'object' && pred(ch['value'] as Record<string, unknown>));
}

function recordWebhookCheck(
  results: CheckResult[],
  module: string,
  name: string,
  docPage: string,
  wh: WebhookRecord | null,
  shape: Shape,
): void {
  if (!wh) {
    results.push({
      suite: 'docs',
      module,
      name,
      docPage,
      passed: false,
      expected: 'signed webhook delivered matching documented shape',
      actual: 'no webhook received before timeout',
      impact: 'high',
    });
    return;
  }
  const shapeErrs = checkShape(wh.json, shape);
  const sigErr = wh.signatureValid === true ? [] : [`X-Hub-Signature-256 invalid (${String(wh.signatureValid)})`];
  const errs = [...sigErr, ...shapeErrs];
  results.push({
    suite: 'docs',
    module,
    name,
    docPage,
    passed: errs.length === 0,
    expected: 'valid HMAC-SHA256 signature and documented payload shape',
    actual: errs.length === 0 ? undefined : `${errs.join('; ')} payload=${compactJson(wh.json)}`,
    impact: 'high',
  });
}

export async function runWhatsAppWebhooksDocs(env: ConformanceEnv, results: CheckResult[]): Promise<void> {
  // Register webhook callback URL via Graph API POST /{app_id}/subscriptions (triggers hub.challenge verification).
  const appToken = `${env.seed.appId}|${env.seed.appSecret}`;
  await env.graph('POST', `/${env.seed.appId}/subscriptions`, {
    token: appToken,
    body: {
      object: 'whatsapp_business_account',
      callback_url: `${env.webhookBaseUrl}/wa`,
      verify_token: 'sim-verify-token',
      fields: 'messages,calls,message_template_status_update',
    },
  });
  await env.graph('POST', `/${env.seed.wabaId}/subscribed_apps`);
  env.clearWebhooks();

  // Trigger incoming text message
  const msgTypes: Array<{
    name: string;
    docPage: string;
    body: Record<string, unknown>;
    msgType: string;
    msgShape: Shape;
  }> = [
    {
      name: 'WA webhook incoming text',
      docPage: 'business-messaging/whatsapp/webhooks/reference/messages/text.md',
      body: { type: 'text', text: 'Webhook text check' },
      msgType: 'text',
      msgShape: waMessageEnvelope(S.obj({ ...WA_BASE_MSG, type: S.lit('text'), text: S.obj({ body: S.str }) })),
    },
    {
      name: 'WA webhook incoming image',
      docPage: 'business-messaging/whatsapp/webhooks/reference/messages/image.md',
      body: { type: 'image', media: { data_base64: 'iVBORw0KGgo=', mime_type: 'image/png', filename: 'wh.png', caption: 'pic' } },
      msgType: 'image',
      msgShape: waMessageEnvelope(
        S.obj({
          ...WA_BASE_MSG,
          type: S.lit('image'),
          image: S.obj({ id: S.str, mime_type: S.str, sha256: S.opt(S.str), url: S.opt(S.str), caption: S.opt(S.str) }),
        }),
      ),
    },
    {
      name: 'WA webhook incoming location',
      docPage: 'business-messaging/whatsapp/webhooks/reference/messages/location.md',
      body: { type: 'location', location: { latitude: 37.44, longitude: -122.16, name: 'Shop', address: '100 Main' } },
      msgType: 'location',
      msgShape: waMessageEnvelope(
        S.obj({
          ...WA_BASE_MSG,
          type: S.lit('location'),
          location: S.obj({
            latitude: S.num,
            longitude: S.num,
            name: S.opt(S.str),
            address: S.opt(S.str),
            url: S.opt(S.str),
          }),
        }),
      ),
    },
    {
      name: 'WA webhook incoming button_reply',
      docPage: 'business-messaging/whatsapp/webhooks/reference/messages/interactive.md',
      body: { type: 'button_reply', interactive: { type: 'button_reply', button_reply: { id: 'btn_yes', title: 'Yes' } } },
      msgType: 'interactive',
      msgShape: waMessageEnvelope(
        S.obj({
          ...WA_BASE_MSG,
          type: S.lit('interactive'),
          interactive: S.obj({
            type: S.lit('button_reply'),
            button_reply: S.obj({ id: S.str, title: S.str }),
          }),
        }),
      ),
    },
  ];

  for (const t of msgTypes) {
    env.clearWebhooks();
    await env.control('POST', `/_sim/whatsapp/chats/${env.seed.phoneId}/15550100091/messages`, t.body);
    const wh = await env.waitForWebhook((w) =>
      hasWaField(w, 'messages', (v) => {
        const msgs = v['messages'];
        return Array.isArray(msgs) && msgs[0] && typeof msgs[0] === 'object' && (msgs[0] as Record<string, unknown>)['type'] === t.msgType;
      }),
    );
    recordWebhookCheck(results, 'whatsapp', t.name, t.docPage, wh, t.msgShape);
  }

  // Trigger outbound message status webhook
  env.clearWebhooks();
  const out = await env.graph('POST', `/${env.seed.phoneId}/messages`, {
    body: { messaging_product: 'whatsapp', to: '+15550100091', type: 'text', text: { body: 'Status webhook test' } },
  });
  const outId =
    out.json && typeof out.json === 'object' && Array.isArray((out.json as Record<string, unknown>)['messages'])
      ? String((((out.json as Record<string, unknown>)['messages'] as unknown[])[0] as Record<string, unknown>)?.['id'] ?? '')
      : '';
  if (outId) {
    await env.control('POST', `/_sim/whatsapp/messages/${outId}/status`, { status: 'delivered' });
  }
  const statusWh = await env.waitForWebhook((w) =>
    hasWaField(w, 'messages', (v) => Array.isArray(v['statuses']) && v['statuses'].length > 0),
  );
  recordWebhookCheck(
    results,
    'whatsapp',
    'WA webhook status (delivered)',
    'business-messaging/whatsapp/webhooks/reference/messages/status.md',
    statusWh,
    WA_STATUS_ENVELOPE,
  );

  // Trigger message_template_status_update webhook
  env.clearWebhooks();
  const tplRes = await env.graph('POST', `/${env.seed.wabaId}/message_templates`, {
    body: {
      name: 'conf_wh_tpl',
      category: 'UTILITY',
      language: 'en_US',
      components: [
        {
          type: 'BODY',
          text: 'Your order {{1}} has been updated and is ready for pickup.',
          example: { body_text: [['12345']] },
        },
      ],
    },
  });
  const tplId =
    tplRes.json && typeof tplRes.json === 'object' ? String((tplRes.json as Record<string, unknown>)['id'] ?? '') : '';
  if (tplId) {
    await env.control('POST', `/_sim/whatsapp/templates/${tplId}/review`, { status: 'APPROVED' });
  }
  const tplWh = await env.waitForWebhook((w) => hasWaField(w, 'message_template_status_update'));
  recordWebhookCheck(
    results,
    'whatsapp',
    'WA webhook message_template_status_update',
    'business-messaging/whatsapp/webhooks/reference/message_template_status_update.md',
    tplWh,
    waWebhookEnvelope(
      S.obj({
        event: S.str,
        message_template_id: S.strOrNum,
        message_template_name: S.str,
        message_template_language: S.str,
        reason: S.opt(S.strOrNull),
        message_template_category: S.opt(S.str),
        rejection_info: S.opt(S.obj({}, true)),
      }),
      'message_template_status_update',
    ),
  );

  // Trigger customer call connect webhook
  await env.graph('POST', `/${env.seed.phoneId}/settings`, { body: { calling: { status: 'ENABLED' } } });
  env.clearWebhooks();
  await env.control('POST', '/_sim/calling/calls', {
    business: env.seed.phoneId,
    contact: '15550100091',
    sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=wh\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nc=IN IP4 127.0.0.1\r\na=rtpmap:111 opus/48000/2\r\na=fingerprint:sha-256 00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF\r\na=setup:actpass\r\na=ice-ufrag:abcd\r\na=ice-pwd:abcdefghijklmnopqrstuvwx\r\na=candidate:1 1 UDP 2122260223 127.0.0.1 50000 typ host\r\na=sendrecv\r\n',
  });
  const callWh = await env.waitForWebhook((w) => hasWaField(w, 'calls'));
  recordWebhookCheck(
    results,
    'calling',
    'WA webhook calls (connect)',
    'business-messaging/whatsapp/calling/user-initiated-calls.md',
    callWh,
    WA_CALL_ENVELOPE,
  );
}
