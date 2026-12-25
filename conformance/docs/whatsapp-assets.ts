// Documented WhatsApp templates, media, phone health, and calling conformance checks.
// Docs: message-template-api.md, media-api.md, media-upload-api.md, calling-api.md
import { checkShape, compactJson, S } from '../shape.ts';
import type { CheckResult, ConformanceEnv } from '../types.ts';

const MEDIA_UPLOAD_SHAPE = S.obj({ id: S.str });
const MEDIA_META_SHAPE = S.obj({
  id: S.str,
  url: S.str,
  mime_type: S.str,
  sha256: S.opt(S.str),
  file_size: S.opt(S.strOrNum),
  messaging_product: S.opt(S.lit('whatsapp')),
});
const TEMPLATE_CREATE_SHAPE = S.obj({
  id: S.str,
  status: S.str,
  category: S.opt(S.str),
});
const SUCCESS_SHAPE = S.obj({ success: S.lit(true) });
const CALL_PERM_SHAPE = S.obj({
  messaging_product: S.opt(S.lit('whatsapp')),
  permission: S.obj({
    status: S.lit('temporary', 'permanent', 'no_permission', 'granted', 'pending', 'denied', 'expired'),
    expiration_time: S.opt(S.int),
  }),
  actions: S.opt(
    S.arr(
      S.obj({
        action_name: S.lit('start_call', 'send_call_permission_request'),
        can_perform_action: S.bool,
        limits: S.opt(S.arr(S.obj({ time_period: S.str, current_usage: S.int, max_allowed: S.int, limit_expiration_time: S.opt(S.int) }))),
      }),
    ),
  ),
});

function recordShape(
  results: CheckResult[],
  module: string,
  name: string,
  docPage: string,
  request: string,
  status: number,
  body: unknown,
  shape: ReturnType<typeof S.obj>,
  impact: CheckResult['impact'] = 'high',
): boolean {
  const errs = status === 200 ? checkShape(body, shape) : [`HTTP ${status}`];
  const ok = status === 200 && errs.length === 0;
  results.push({
    suite: 'docs',
    module,
    name,
    docPage,
    passed: ok,
    request,
    expected: 'HTTP 200 matching documented shape',
    actual: ok ? undefined : `HTTP ${status} ${errs.join('; ')} body=${compactJson(body)}`,
    impact,
  });
  return ok;
}

export async function runWhatsAppAssetsDocs(env: ConformanceEnv, results: CheckResult[]): Promise<void> {
  // 1. Phone health fields
  const health = await env.graph('GET', `/${env.seed.phoneId}`, {
    query: { fields: 'quality_rating,status,code_verification_status' },
  });
  recordShape(
    results,
    'whatsapp',
    'WA phone number health fields',
    'business-messaging/whatsapp/reference/whatsapp-business-phone-number/whatsapp-business-account-phone-number-api.md',
    `GET /${env.seed.phoneId}?fields=quality_rating,status,code_verification_status`,
    health.status,
    health.json,
    S.obj({ id: S.opt(S.str), quality_rating: S.str, status: S.str, code_verification_status: S.str }),
  );

  // 2. Templates CRUD + send template message
  const tplName = 'conf_order_update';
  const tplCreate = await env.graph('POST', `/${env.seed.wabaId}/message_templates`, {
    body: {
      name: tplName,
      category: 'UTILITY',
      language: 'en_US',
      components: [{ type: 'BODY', text: 'Order {{1}} has shipped.' }],
    },
  });
  recordShape(
    results,
    'whatsapp',
    'WA create message template',
    'business-messaging/whatsapp/reference/whatsapp-business-account/message-template-api.md',
    `POST /${env.seed.wabaId}/message_templates`,
    tplCreate.status,
    tplCreate.json,
    TEMPLATE_CREATE_SHAPE,
  );
  const tplId =
    tplCreate.json && typeof tplCreate.json === 'object'
      ? String((tplCreate.json as Record<string, unknown>)['id'] ?? '')
      : '';

  const tplList = await env.graph('GET', `/${env.seed.wabaId}/message_templates`, {
    query: { name: tplName },
  });
  recordShape(
    results,
    'whatsapp',
    'WA list message templates',
    'business-messaging/whatsapp/reference/whatsapp-business-account/message-template-api.md',
    `GET /${env.seed.wabaId}/message_templates?name=${tplName}`,
    tplList.status,
    tplList.json,
    S.obj({ data: S.arr(S.obj({}, true), 1), paging: S.opt(S.obj({}, true)) }),
  );

  // Approve template via control API so we can test sending it
  if (tplId) {
    await env.control('POST', `/_sim/whatsapp/templates/${tplId}/review`, { status: 'APPROVED' });
  }
  const tplSend = await env.graph('POST', `/${env.seed.phoneId}/messages`, {
    body: {
      messaging_product: 'whatsapp',
      to: '+15550100091',
      type: 'template',
      template: {
        name: tplName,
        language: { code: 'en_US' },
        components: [{ type: 'body', parameters: [{ type: 'text', text: 'ORD-1001' }] }],
      },
    },
  });
  recordShape(
    results,
    'whatsapp',
    'WA send template message',
    'business-messaging/whatsapp/templates/overview.md',
    `POST /${env.seed.phoneId}/messages (type=template)`,
    tplSend.status,
    tplSend.json,
    S.obj({
      messaging_product: S.lit('whatsapp'),
      contacts: S.arr(S.obj({ input: S.str, wa_id: S.opt(S.str) }), 1),
      messages: S.arr(S.obj({ id: S.str, message_status: S.opt(S.str) }), 1),
    }),
  );

  const tplDel = await env.graph('DELETE', `/${env.seed.wabaId}/message_templates`, { query: { name: tplName } });
  recordShape(
    results,
    'whatsapp',
    'WA delete message template',
    'business-messaging/whatsapp/reference/whatsapp-business-account/message-template-api.md',
    `DELETE /${env.seed.wabaId}/message_templates?name=${tplName}`,
    tplDel.status,
    tplDel.json,
    SUCCESS_SHAPE,
  );

  // 3. Media upload, metadata, download, delete
  const payloadBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const form = new FormData();
  form.set('messaging_product', 'whatsapp');
  form.set('type', 'image/png');
  form.set('file', new Blob([payloadBytes], { type: 'image/png' }), 'tiny.png');
  const up = await env.graph('POST', `/${env.seed.phoneId}/media`, { form });
  recordShape(
    results,
    'whatsapp',
    'WA upload media',
    'business-messaging/whatsapp/reference/whatsapp-business-phone-number/media-upload-api.md',
    `POST /${env.seed.phoneId}/media`,
    up.status,
    up.json,
    MEDIA_UPLOAD_SHAPE,
  );
  const mediaId =
    up.json && typeof up.json === 'object' ? String((up.json as Record<string, unknown>)['id'] ?? '') : '';
  if (mediaId) {
    const meta = await env.graph('GET', `/${mediaId}`, { query: { fields: 'id,url,mime_type,sha256,file_size,messaging_product' } });
    recordShape(
      results,
      'whatsapp',
      'WA get media metadata',
      'business-messaging/whatsapp/reference/media/media-api.md',
      `GET /${mediaId}?fields=id,url,mime_type,sha256,file_size,messaging_product`,
      meta.status,
      meta.json,
      MEDIA_META_SHAPE,
    );
    const url =
      meta.json && typeof meta.json === 'object' ? String((meta.json as Record<string, unknown>)['url'] ?? '') : '';
    if (url) {
      const dlRes = await fetch(url, { headers: { Authorization: `Bearer ${env.seed.systemToken}` } });
      const dlBuf = Buffer.from(await dlRes.arrayBuffer());
      const ok = dlRes.status === 200 && dlBuf.length > 0;
      results.push({
        suite: 'docs',
        module: 'whatsapp',
        name: 'WA download media URL',
        docPage: 'business-messaging/whatsapp/reference/media/media-download-api.md',
        passed: ok,
        request: `GET ${url}`,
        expected: 'HTTP 200 non-empty binary body',
        actual: ok ? undefined : `HTTP ${dlRes.status} bytes=${dlBuf.length}`,
        impact: 'high',
      });
    }
    const del = await env.graph('DELETE', `/${mediaId}`);
    recordShape(
      results,
      'whatsapp',
      'WA delete media',
      'business-messaging/whatsapp/reference/media/media-api.md',
      `DELETE /${mediaId}`,
      del.status,
      del.json,
      SUCCESS_SHAPE,
    );
  }

  // 4. Calling API: subscribe calls webhook prerequisite, enable calling settings, check permissions + calls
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
  await env.graph('POST', `/${env.seed.phoneId}/settings`, {
    body: { calling: { status: 'ENABLED' } },
  });
  await env.control('POST', `/_sim/calling/permissions/${env.seed.phoneId}/15550100091`, { state: 'temporary' });
  const perms = await env.graph('GET', `/${env.seed.phoneId}/call_permissions`, { query: { user_wa_id: '15550100091' } });
  recordShape(
    results,
    'calling',
    'WA GET call_permissions',
    'business-messaging/whatsapp/reference/whatsapp-business-phone-number/calling-api.md',
    `GET /${env.seed.phoneId}/call_permissions?user_wa_id=15550100091`,
    perms.status,
    perms.json,
    CALL_PERM_SHAPE,
  );

  const sdpOffer = [
    'v=0',
    'o=- 1 2 IN IP4 127.0.0.1',
    's=conformance',
    't=0 0',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111',
    'c=IN IP4 127.0.0.1',
    'a=rtpmap:111 opus/48000/2',
    'a=fingerprint:sha-256 00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF',
    'a=setup:actpass',
    'a=ice-ufrag:abcd',
    'a=ice-pwd:abcdefghijklmnopqrstuvwx',
    'a=candidate:1 1 UDP 2122260223 127.0.0.1 50000 typ host',
    'a=sendrecv',
    '',
  ].join('\r\n');
  const sdpAnswer = sdpOffer.replace('a=setup:actpass', 'a=setup:active');

  const custCall = await env.control('POST', '/_sim/calling/calls', {
    business: env.seed.phoneId,
    contact: '15550100091',
    sdp: sdpOffer,
  });
  const callId =
    custCall.json && typeof custCall.json === 'object' ? String((custCall.json as Record<string, unknown>)['id'] ?? '') : '';
  if (callId) {
    const pre = await env.graph('POST', `/${env.seed.phoneId}/calls`, {
      body: { messaging_product: 'whatsapp', call_id: callId, action: 'pre_accept', session: { sdp_type: 'answer', sdp: sdpAnswer } },
    });
    recordShape(results, 'calling', 'WA call pre_accept', 'business-messaging/whatsapp/calling/user-initiated-calls.md', `POST /${env.seed.phoneId}/calls (pre_accept)`, pre.status, pre.json, SUCCESS_SHAPE);

    const acc = await env.graph('POST', `/${env.seed.phoneId}/calls`, {
      body: { messaging_product: 'whatsapp', call_id: callId, action: 'accept', session: { sdp_type: 'answer', sdp: sdpAnswer } },
    });
    recordShape(results, 'calling', 'WA call accept', 'business-messaging/whatsapp/calling/user-initiated-calls.md', `POST /${env.seed.phoneId}/calls (accept)`, acc.status, acc.json, SUCCESS_SHAPE);

    const term = await env.graph('POST', `/${env.seed.phoneId}/calls`, {
      body: { messaging_product: 'whatsapp', call_id: callId, action: 'terminate' },
    });
    recordShape(results, 'calling', 'WA call terminate', 'business-messaging/whatsapp/reference/whatsapp-business-phone-number/calling-api.md', `POST /${env.seed.phoneId}/calls (terminate)`, term.status, term.json, SUCCESS_SHAPE);
  } else {
    results.push({
      suite: 'docs',
      module: 'calling',
      name: 'WA trigger inbound customer call via control API',
      docPage: 'docs/control-api.md',
      passed: false,
      request: 'POST /_sim/calling/calls',
      expected: 'HTTP 200 with call id',
      actual: `HTTP ${custCall.status} ${compactJson(custCall.json)}`,
      impact: 'high',
    });
  }

  const bizCall = await env.graph('POST', `/${env.seed.phoneId}/calls`, {
    body: {
      messaging_product: 'whatsapp',
      to: '15550100091',
      action: 'connect',
      session: { sdp_type: 'offer', sdp: sdpOffer },
    },
  });
  recordShape(
    results,
    'calling',
    'WA business-initiated call connect',
    'business-messaging/whatsapp/reference/whatsapp-business-phone-number/calling-api.md',
    `POST /${env.seed.phoneId}/calls (connect)`,
    bizCall.status,
    bizCall.json,
    S.obj({ messaging_product: S.lit('whatsapp'), calls: S.arr(S.obj({ id: S.str }), 1) }),
  );
  const bizCalls =
    bizCall.json && typeof bizCall.json === 'object' ? (bizCall.json as Record<string, unknown>)['calls'] : null;
  const bizCallId =
    Array.isArray(bizCalls) && bizCalls[0] && typeof bizCalls[0] === 'object'
      ? String((bizCalls[0] as Record<string, unknown>)['id'] ?? '')
      : '';
  if (bizCallId) {
    await env.graph('POST', `/${env.seed.phoneId}/calls`, {
      body: { messaging_product: 'whatsapp', call_id: bizCallId, action: 'terminate' },
    });
  }
}
