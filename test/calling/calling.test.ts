// Unit and state-machine tests for the WhatsApp Business Calling API module.
// Uses FakeClock, SequentialIdSource and an in-memory webhook transport (no network, no sleeps).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { createSimServer, type SimServerInstance } from '../../src/core/server.ts';
import type { WebhookHttpResult } from '../../src/core/webhooks.ts';
import { SEED_IDS, SEED_SECRETS } from '../../seed/index.ts';
import loginModule from '../../src/modules/login/index.ts';
import callingModule from '../../src/modules/calling/index.ts';
import { validateAndNormalizeSdp } from '../../src/modules/calling/sdp.ts';
import { CALL_RING_TIMEOUT_MS, CONNECTED_CALLS_LIMIT_24H } from '../../src/modules/calling/types.ts';

const VALID_FP = '35:47:24:24:9f:93:c4:3e:db:37:7f:bb:ed:f8:20:b5:ad:ac:dc:35:c2:7d:67:ee:6c:35:54:df:a6:00:5c:4a';

function makeSdp(role: 'actpass' | 'active' | 'passive', opts?: {
  noCandidate?: boolean;
  noOpus?: boolean;
  trickle?: boolean;
  dtmf48k?: boolean;
  noDtmf8k?: boolean;
}): string {
  const pts = ['111'];
  if (opts?.dtmf48k) pts.push('110');
  if (!opts?.noDtmf8k) pts.push('126');
  const lines = [
    'v=0',
    'o=- 3626166318745852955 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    `m=audio 40012 UDP/TLS/RTP/SAVPF ${pts.join(' ')}`,
    'c=IN IP4 127.0.0.1',
    ...(opts?.noCandidate ? [] : ['a=candidate:1 1 udp 2113937151 127.0.0.1 40012 typ host']),
    'a=ice-ufrag:4g1c',
    'a=ice-pwd:qY/Bb+jQzg5ICn6X4fhJQetk',
    ...(opts?.trickle ? ['a=ice-options:trickle'] : []),
    `a=fingerprint:sha-256 ${VALID_FP}`,
    `a=setup:${role}`,
    'a=mid:0',
    'a=sendrecv',
    'a=rtcp-mux',
    ...(opts?.noOpus ? ['a=rtpmap:0 PCMU/8000'] : ['a=rtpmap:111 opus/48000/2']),
    ...(opts?.dtmf48k ? ['a=rtpmap:110 telephone-event/48000'] : []),
    ...(opts?.noDtmf8k ? [] : ['a=rtpmap:126 telephone-event/8000']),
  ];
  return `${lines.join('\r\n')}\r\n`;
}

interface CapturedWebhook {
  url: string;
  body: Record<string, unknown>;
}

async function createTestHarness(opts?: { webhookStatus?: number }) {
  const clock = new FakeClock(Date.UTC(2026, 0, 15, 12, 0, 0));
  const ids = new SequentialIdSource();
  const captured: CapturedWebhook[] = [];
  let nextStatus = opts?.webhookStatus ?? 200;

  const transport = async (req: { method: 'GET' | 'POST'; url: string; body?: string }): Promise<WebhookHttpResult> => {
    if (req.method === 'GET') {
      const u = new URL(req.url);
      return { status: 200, body: u.searchParams.get('hub.challenge') ?? '', error: null };
    }
    captured.push({ url: req.url, body: JSON.parse(req.body ?? '{}') as Record<string, unknown> });
    return { status: nextStatus, body: nextStatus >= 200 && nextStatus < 300 ? 'ok' : 'fail', error: nextStatus >= 400 ? 'rejected' : null };
  };

  const sim: SimServerInstance = await createSimServer({
    config: { httpPort: 0, httpsPort: 0, logRequests: false },
    clock,
    ids,
    dbPath: ':memory:',
    skipTls: true,
    modules: [loginModule, callingModule],
    webhookTransport: transport,
  });

  const base = `http://127.0.0.1:${sim.httpPort}`;
  const auth = { Authorization: `Bearer ${SEED_SECRETS.systemToken}`, 'Content-Type': 'application/json' };

  async function req(method: string, path: string, body?: unknown, headers?: Record<string, string>) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: headers ?? auth,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  async function enableCalling(extra?: Record<string, unknown>) {
    const appToken = { Authorization: `Bearer ${SEED_IDS.appId}|${SEED_SECRETS.appSecret}`, 'Content-Type': 'application/json' };
    await req('POST', `/${SEED_IDS.appId}/subscriptions`, {
      object: 'whatsapp_business_account',
      callback_url: 'http://127.0.0.1:9999/webhook',
      verify_token: 'sim-verify',
      fields: ['calls', 'messages', 'account_settings_update', 'account_update'],
    }, appToken);
    await req('POST', `/${SEED_IDS.wabaId}/subscribed_apps`, {});
    return req('POST', `/${SEED_IDS.phoneId}/settings`, { calling: { status: 'ENABLED', ...extra } });
  }

  return {
    sim,
    clock,
    captured,
    req,
    enableCalling,
    setWebhookStatus: (s: number) => { nextStatus = s; },
    close: () => sim.close(),
  };
}

function webhookValue(entry: CapturedWebhook): Record<string, unknown> {
  const entries = entry.body.entry as Array<{ changes: Array<{ field: string; value: Record<string, unknown> }> }>;
  return entries[0]?.changes[0]?.value ?? {};
}

describe('SDP validation and normalization', () => {
  it('strips trickle, removes telephone-event/48000, adds 8000, uppercases fingerprint', () => {
    const out = validateAndNormalizeSdp(makeSdp('actpass', { trickle: true, dtmf48k: true, noDtmf8k: true }), 'offer');
    assert.equal(out.includes('trickle'), false);
    assert.equal(out.includes('telephone-event/48000'), false);
    assert.equal(out.includes('telephone-event/8000'), true);
    assert.equal(out.includes(VALID_FP.toUpperCase()), true);
  });

  it('refuses missing Opus, missing candidates and wrong DTLS setup role', () => {
    assert.throws(() => validateAndNormalizeSdp(makeSdp('actpass', { noOpus: true }), 'offer'));
    assert.throws(() => validateAndNormalizeSdp(makeSdp('actpass', { noCandidate: true }), 'offer'));
    assert.throws(() => validateAndNormalizeSdp(makeSdp('active'), 'offer'));
    assert.throws(() => validateAndNormalizeSdp(makeSdp('actpass'), 'answer'));
  });
});

describe('Calling API lifecycle and state machine', () => {
  it('enforces prerequisite 138018 and SIP 131055', async () => {
    const h = await createTestHarness();
    try {
      const noSub = await h.req('POST', `/${SEED_IDS.phoneId}/settings`, { calling: { status: 'ENABLED' } });
      assert.equal((noSub.json.error as { code: number }).code, 138018);

      const sipOn = await h.req('POST', `/${SEED_IDS.phoneId}/settings`, {
        calling: { status: 'ENABLED', sip: { status: 'ENABLED', servers: [{ hostname: 'sip.example.invalid', port: 5061 }] } },
      });
      assert.equal(sipOn.status, 200);
      const hidden = await h.req('GET', `/${SEED_IDS.phoneId}/settings`);
      const hiddenServers = ((hidden.json.calling as { sip: { servers: Array<Record<string, unknown>> } }).sip.servers);
      assert.equal(hiddenServers[0]?.sip_user_password, undefined);
      const shown = await h.req('GET', `/${SEED_IDS.phoneId}/settings?include_sip_credentials=true`);
      const shownServers = ((shown.json.calling as { sip: { servers: Array<Record<string, unknown>> } }).sip.servers);
      assert.equal(typeof shownServers[0]?.sip_user_password, 'string');

      const blocked = await h.req('POST', `/${SEED_IDS.phoneId}/calls`, {
        messaging_product: 'whatsapp',
        to: '15550100091',
        action: 'connect',
        session: { sdp_type: 'offer', sdp: makeSdp('actpass') },
      });
      assert.equal((blocked.json.error as { code: number }).code, 131055);
    } finally {
      await h.close();
    }
  });

  it('handles user-initiated call with pre_accept, accept mismatch, accept twice and hangup', async () => {
    const h = await createTestHarness();
    try {
      await h.enableCalling({ callback_permission_status: 'ENABLED' });
      const started = await h.req('POST', '/_sim/calling/calls', {
        business: SEED_IDS.phoneId,
        contact: '15550100091',
        sdp: makeSdp('actpass'),
        cta_payload: 'cta-123',
      });
      assert.equal(started.status, 201);
      const callId = String(started.json.id);

      const connectWh = h.captured.find((c) => {
        const calls = webhookValue(c).calls as Array<{ event: string }> | undefined;
        return calls?.[0]?.event === 'connect';
      });
      assert.ok(connectWh);
      assert.equal((webhookValue(connectWh).calls as Array<{ direction: string }>)[0]?.direction, 'USER_INITIATED');

      const answer = makeSdp('active');
      const pre = await h.req('POST', `/${SEED_IDS.phoneId}/calls`, {
        messaging_product: 'whatsapp', call_id: callId, action: 'pre_accept', session: { sdp_type: 'answer', sdp: answer },
      });
      assert.equal(pre.status, 200);
      assert.deepEqual(pre.json, { success: true });

      const mismatch = await h.req('POST', `/${SEED_IDS.phoneId}/calls`, {
        messaging_product: 'whatsapp', call_id: callId, action: 'accept', session: { sdp_type: 'answer', sdp: makeSdp('passive') },
      });
      assert.equal(mismatch.status, 400);

      const acc = await h.req('POST', `/${SEED_IDS.phoneId}/calls`, {
        messaging_product: 'whatsapp', call_id: callId, action: 'accept', session: { sdp_type: 'answer', sdp: answer },
        biz_opaque_callback_data: 'opaque-1',
      });
      assert.equal(acc.status, 200);
      assert.deepEqual(acc.json, { success: true });

      const accTwice = await h.req('POST', `/${SEED_IDS.phoneId}/calls`, {
        messaging_product: 'whatsapp', call_id: callId, action: 'accept', session: { sdp_type: 'answer', sdp: answer },
      });
      assert.equal(accTwice.status, 400);

      h.clock.advanceMs(12_000);
      const term = await h.req('POST', `/${SEED_IDS.phoneId}/calls`, {
        messaging_product: 'whatsapp', call_id: callId, action: 'terminate',
      });
      assert.equal(term.status, 200);
      assert.deepEqual(term.json, { success: true });
      const termAgain = await h.req('POST', `/${SEED_IDS.phoneId}/calls`, {
        messaging_product: 'whatsapp', call_id: callId, action: 'terminate',
      });
      assert.equal(termAgain.status, 400);

      const termWh = h.captured.filter((c) => (webhookValue(c).calls as Array<{ event: string }> | undefined)?.[0]?.event === 'terminate');
      assert.equal(termWh.length, 1);
      const tCall = (webhookValue(termWh[0]!).calls as Array<Record<string, unknown>>)[0]!;
      assert.equal(tCall.duration, 12);
      assert.equal(tCall.biz_opaque_callback_data, 'opaque-1');
    } finally {
      await h.close();
    }
  });

  it('expires unanswered calls by FakeClock and handles unknown/after-hangup errors', async () => {
    const h = await createTestHarness();
    try {
      await h.enableCalling();
      const unknown = await h.req('POST', `/${SEED_IDS.phoneId}/calls`, {
        messaging_product: 'whatsapp', call_id: 'wacid.missing', action: 'terminate',
      });
      assert.equal(unknown.status, 400);

      const started = await h.req('POST', '/_sim/calling/calls', {
        business: SEED_IDS.phoneId, contact: '15550100091', sdp: makeSdp('actpass'),
      });
      const callId = String(started.json.id);
      h.clock.advanceMs(CALL_RING_TIMEOUT_MS + 1000);
      const acceptLate = await h.req('POST', `/${SEED_IDS.phoneId}/calls`, {
        messaging_product: 'whatsapp', call_id: callId, action: 'accept', session: { sdp_type: 'answer', sdp: makeSdp('active') },
      });
      assert.equal(acceptLate.status, 400);
      const termWh = h.captured.find((c) => (webhookValue(c).calls as Array<{ event: string }> | undefined)?.[0]?.event === 'terminate');
      assert.ok(termWh);
      const tCall = (webhookValue(termWh).calls as Array<Record<string, unknown>>)[0]!;
      assert.equal(tCall.status, 'COMPLETED');
      assert.equal(tCall.duration, undefined);
    } finally {
      await h.close();
    }
  });

  it('enforces business-initiated permissions, webhook order and unanswered revocation', async () => {
    const h = await createTestHarness();
    try {
      await h.enableCalling();
      const denied = await h.req('POST', `/${SEED_IDS.phoneId}/calls`, {
        messaging_product: 'whatsapp', to: '15550100092', action: 'connect', session: { sdp_type: 'offer', sdp: makeSdp('actpass') },
      });
      assert.equal(denied.status, 400);
      assert.equal((denied.json.error as { code: number }).code, 138006);

      await h.req('POST', `/_sim/calling/permissions/${SEED_IDS.phoneId}/15550100092`, { state: 'temporary' });
      const perm = await h.req('GET', `/${SEED_IDS.phoneId}/call_permissions?user_wa_id=15550100092`);
      assert.equal((perm.json.permission as { status: string }).status, 'temporary');

      h.captured.length = 0;
      const out = await h.req('POST', `/${SEED_IDS.phoneId}/calls`, {
        messaging_product: 'whatsapp', to: '15550100092', action: 'connect',
        session: { sdp_type: 'offer', sdp: makeSdp('actpass') },
        biz_opaque_callback_data: 'biz-out',
      });
      assert.equal(out.status, 200);
      const callId = (out.json.calls as Array<{ id: string }>)[0]!.id;
      await h.req('POST', `/_sim/calling/calls/${callId}/answer`, { sdp: makeSdp('active') });
      const events = h.captured.map((c) => {
        const val = webhookValue(c);
        if (Array.isArray(val.statuses)) return `status:${(val.statuses[0] as { status: string }).status}`;
        if (Array.isArray(val.calls)) return `call:${(val.calls[0] as { event: string }).event}`;
        return 'other';
      });
      assert.deepEqual(events, ['status:RINGING', 'call:connect', 'status:ACCEPTED']);

      const permCheck = await h.req('GET', `/${SEED_IDS.phoneId}/call_permissions?user_wa_id=15550100092`);
      const startAction = (permCheck.json.actions as Array<{ action_name: string; limits: Array<{ max_allowed: number }> }>)
        .find((a) => a.action_name === 'start_call');
      assert.equal(startAction?.limits[0]?.max_allowed, CONNECTED_CALLS_LIMIT_24H);
    } finally {
      await h.close();
    }
  });

  it('handles simultaneous hangup cleanly and records rejected webhook status', async () => {
    const h = await createTestHarness({ webhookStatus: 500 });
    try {
      await h.enableCalling();
      const started = await h.req('POST', '/_sim/calling/calls', {
        business: SEED_IDS.phoneId, contact: '15550100091', sdp: makeSdp('actpass'),
      });
      const callId = String(started.json.id);
      const [a, b] = await Promise.all([
        h.req('POST', `/${SEED_IDS.phoneId}/calls`, { messaging_product: 'whatsapp', call_id: callId, action: 'terminate' }),
        h.req('POST', `/_sim/calling/calls/${callId}/hangup`, {}),
      ]);
      const statuses = [a.status, b.status].sort();
      assert.equal(statuses[0], 200);
      assert.ok(statuses[1] === 400 || statuses[1] === 409);
      const deliveries = await h.req('GET', '/_sim/webhooks');
      const connectDelivery = (deliveries.json.data as Array<{ field: string; status: string }>)
        .find((d) => d.field === 'calls' && d.status === 'pending');
      assert.ok(connectDelivery);
    } finally {
      await h.close();
    }
  });

  it('matches real API 138000 error, default settings shape and calls JSON schema errors', async () => {
    const h = await createTestHarness();
    try {
      const defSettings = await h.req('GET', `/${SEED_IDS.phoneId}/settings`);
      assert.equal(defSettings.status, 200);
      assert.deepEqual(Object.keys(defSettings.json).sort(), ['calling', 'storage_configuration']);
      assert.deepEqual(Object.keys(defSettings.json.calling as object).sort(), [
        'call_icon_visibility',
        'call_permission_mode',
        'callback_permission_status',
        'status',
      ]);

      const notEnabled = await h.req('GET', `/${SEED_IDS.phoneId}/call_permissions?user_wa_id=15550100091`);
      assert.equal(notEnabled.status, 400);
      const err = notEnabled.json.error as Record<string, unknown>;
      assert.equal(err.code, 138000);
      assert.equal(err.error_subcode, 2593051);
      assert.equal(err.is_transient, false);
      assert.equal(typeof err.error_user_title, 'string');
      assert.equal(typeof err.error_user_msg, 'string');
      assert.equal((err.error_data as { messaging_product: string }).messaging_product, 'whatsapp');

      const emptyCalls = await h.req('POST', `/${SEED_IDS.phoneId}/calls`, {});
      assert.equal(emptyCalls.status, 400);
      assert.match((emptyCalls.json.error as { message: string }).message, /missing : 'messaging_product'/);

      const badAction = await h.req('POST', `/${SEED_IDS.phoneId}/calls`, {
        messaging_product: 'whatsapp', to: '0', action: 'nope',
      });
      assert.equal(badAction.status, 400);
      assert.match((badAction.json.error as { message: string }).message, /constraint 'enum' for the JSON field 'action'/);

      const emptySettings = await h.req('POST', `/${SEED_IDS.phoneId}/settings`, {});
      assert.equal(emptySettings.status, 400);
      assert.equal((emptySettings.json.error as { message: string }).message, '(#100) One feature setting must be specified');

      const badStatusEnum = await h.req('POST', `/${SEED_IDS.phoneId}/settings`, { calling: { status: 'NOPE' } });
      assert.equal(badStatusEnum.status, 400);
      assert.match((badStatusEnum.json.error as { message: string }).message, /calling\.status.*expected : '\["ENABLED","DISABLED",null\]'/);

      const phone = h.sim.context.store.getObject(SEED_IDS.phoneId)!;
      h.sim.context.store.putObject({
        ...phone,
        fields: { ...phone.fields, status: 'CONNECTED', allowed_recipients_enabled: true, allowed_recipients: ['15550100101'] },
      });
      await h.enableCalling();
      const callBlocked = await h.req('POST', `/${SEED_IDS.phoneId}/calls`, {
        messaging_product: 'whatsapp', to: '15550999999', action: 'connect',
      });
      assert.equal(callBlocked.status, 400);
      assert.equal((callBlocked.json.error as { code: number }).code, 131030);
    } finally {
      await h.close();
    }
  });

  it('validates calls/settings nested schemas before 138000 and localizes 138000', async () => {
    const h = await createTestHarness();
    try {
      const badSession = await h.req('POST', `/${SEED_IDS.phoneId}/calls`, {
        messaging_product: 'whatsapp', to: '0', action: 'connect', session: { sdp_type: 'nope', sdp: 'x' },
      });
      assert.equal(badSession.status, 400);
      assert.match((badSession.json.error as { message: string }).message, /session\.sdp_type.*expected : '\[answer, offer\]' but got 'nope'/);

      const termDisabled = await h.req('POST', `/${SEED_IDS.phoneId}/calls?locale=tr_TR`, {
        messaging_product: 'whatsapp', action: 'terminate', call_id: 'wacid.x',
      });
      assert.equal(termDisabled.status, 400);
      assert.equal((termDisabled.json.error as { code: number }).code, 138000);
      assert.equal((termDisabled.json.error as { error_user_title: string }).error_user_title, 'Arama Etkin Değil');

      const badCallingType = await h.req('POST', `/${SEED_IDS.phoneId}/settings`, { calling: 'x' });
      assert.equal(badCallingType.status, 400);
      assert.ok((badCallingType.json.error as { message: string }).message.endsWith("expected : 'object'"));

      const badCallingKey = await h.req('POST', `/${SEED_IDS.phoneId}/settings`, { calling: { nope: 1 } });
      assert.equal((badCallingKey.json.error as { message: string }).message, 'Unexpected key "nope" on param "calling".');

      const badHours = await h.req('POST', `/${SEED_IDS.phoneId}/settings`, { calling: { call_hours: { status: 'NOPE' } } });
      const msg = (badHours.json.error as { message: string }).message;
      assert.ok(msg.includes("missing : 'timezone_id'") && msg.includes("missing : 'weekly_operating_hours'") && msg.includes("expected : '[ENABLED, DISABLED]' but got 'NOPE'"));
    } finally {
      await h.close();
    }
  });

  it('exposes ring timeout and webhook acceptance state on control calls', async () => {
    const h = await createTestHarness();
    try {
      await h.enableCalling();
      const delivered = await h.req('POST', '/_sim/calling/calls', {
        business: SEED_IDS.phoneId, contact: '15550100091', sdp: makeSdp('actpass'),
      });
      assert.equal(delivered.status, 201);
      assert.equal(typeof delivered.json.ring_timeout_ms, 'number');
      assert.equal(delivered.json.webhook_accepted, true);
      assert.equal(delivered.json.webhook_status, 'delivered');

      const appToken = { Authorization: `Bearer ${SEED_IDS.appId}|${SEED_SECRETS.appSecret}`, 'Content-Type': 'application/json' };
      await h.req('DELETE', `/${SEED_IDS.appId}/subscriptions?object=whatsapp_business_account`, undefined, appToken);
      const skipped = await h.req('POST', '/_sim/calling/calls', {
        business: SEED_IDS.phoneId, contact: '15550100092', sdp: makeSdp('actpass'),
      });
      assert.equal(skipped.status, 201);
      assert.equal(typeof skipped.json.ring_timeout_ms, 'number');
      assert.equal(skipped.json.webhook_accepted, false);
      assert.equal(skipped.json.webhook_status, 'skipped');
    } finally {
      await h.close();
    }
  });
});
