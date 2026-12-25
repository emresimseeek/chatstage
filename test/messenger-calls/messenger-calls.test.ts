// Unit and state-machine tests for the Messenger Calling API module.
// Uses FakeClock, SequentialIdSource, and an in-memory webhook transport (no network, no sleeps).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SEED_IDS, SEED_SECRETS } from '../../seed/index.ts';
import { FakeClock } from '../../src/core/clock.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { createSimServer, type SimServerInstance } from '../../src/core/server.ts';
import type { WebhookHttpResult } from '../../src/core/webhooks.ts';
import loginModule from '../../src/modules/login/index.ts';
import messengerCallsModule from '../../src/modules/messenger-calls/index.ts';
import messengerModule from '../../src/modules/messenger/index.ts';
import { DEFAULT_RING_TIMEOUT_MS, PERMISSION_TTL_MS } from '../../src/modules/messenger-calls/types.ts';

const VALID_FP = 'F3:A4:D1:09:55:4A:73:84:21:4C:46:56:E1:05:E7:8B:47:45:5B:A0:0E:3F:30:14:D8:5F:36:95:A2:06:AA:48';

function makeOfferSdp(opts?: { video?: boolean; noBundle?: boolean }): string {
  const lines = [
    'v=0',
    'o=- 8436422327585670287 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    ...(opts?.noBundle ? [] : [`a=group:BUNDLE ${opts?.video ? '0 1' : '0'}`]),
    'a=msid-semantic: WMS stream1',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111 126',
    'c=IN IP4 0.0.0.0',
    'a=ice-ufrag:GVWP',
    'a=ice-pwd:GoQbqNzclssPK7hZfTHBAZK3',
    'a=ice-options:trickle',
    `a=fingerprint:sha-256 ${VALID_FP}`,
    'a=setup:actpass',
    'a=mid:0',
    'a=sendrecv',
    'a=rtcp-mux',
    'a=rtpmap:111 opus/48000/2',
    'a=rtpmap:126 telephone-event/8000',
    ...(opts?.video ? [
      'm=video 9 UDP/TLS/RTP/SAVPF 96',
      'c=IN IP4 0.0.0.0',
      'a=mid:1',
      'a=sendrecv',
      'a=rtcp-mux',
      'a=rtpmap:96 VP8/90000',
    ] : []),
  ];
  return `${lines.join('\r\n')}\r\n`;
}

function makeAnswerSdp(): string {
  return makeOfferSdp().replace('a=setup:actpass', 'a=setup:passive');
}

interface CapturedWebhook {
  url: string;
  body: Record<string, unknown>;
}

async function createHarness() {
  const clock = new FakeClock(Date.UTC(2026, 0, 15, 12, 0, 0));
  const ids = new SequentialIdSource();
  const captured: CapturedWebhook[] = [];

  const transport = async (req: { method: 'GET' | 'POST'; url: string; body?: string }): Promise<WebhookHttpResult> => {
    if (req.method === 'GET') {
      const u = new URL(req.url);
      return { status: 200, body: u.searchParams.get('hub.challenge') ?? '', error: null };
    }
    captured.push({ url: req.url, body: JSON.parse(req.body ?? '{}') as Record<string, unknown> });
    return { status: 200, body: 'ok', error: null };
  };

  const sim: SimServerInstance = await createSimServer({
    config: { httpPort: 0, httpsPort: 0, logRequests: false },
    clock,
    ids,
    dbPath: ':memory:',
    skipTls: true,
    modules: [loginModule, messengerCallsModule, messengerModule],
    webhookTransport: transport,
  });

  const baseUrl = `http://127.0.0.1:${sim.httpPort}`;
  const pageId = SEED_IDS.pageId;
  const pageToken = SEED_SECRETS.pageToken;
  const appToken = `${SEED_IDS.appId}|${SEED_SECRETS.appSecret}`;
  const psid = '200000000101';

  // Subscribe app and page to calling webhook fields
  await fetch(`${baseUrl}/v27.0/${SEED_IDS.appId}/subscriptions?access_token=${encodeURIComponent(appToken)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      object: 'page',
      callback_url: 'https://example.invalid/webhook',
      verify_token: 'sim-verify',
      fields: 'calls,call_permission_reply,call_settings_update',
    }),
  });
  await fetch(`${baseUrl}/v27.0/${pageId}/subscribed_apps?access_token=${encodeURIComponent(pageToken)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      subscribed_fields: 'calls,call_permission_reply,call_settings_update',
    }),
  });

  async function graph(method: string, path: string, body?: unknown, token = pageToken) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await fetch(`${baseUrl}/v27.0${path}${sep}access_token=${encodeURIComponent(token)}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  async function control(method: string, path: string, body?: unknown) {
    const res = await fetch(`${baseUrl}/_sim/messenger-calls${path}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  async function waitForPending(callId: string): Promise<{ request_id: string; kind: string; sdp_offer: string }> {
    for (let i = 0; i < 40; i += 1) {
      const r = await control('GET', `/calls/${callId}`);
      const pending = r.json.pending as { request_id: string; kind: string; sdp_offer: string } | null;
      if (pending) return pending;
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error(`No pending SDP request appeared for ${callId}`);
  }

  return { sim, clock, captured, pageId, pageToken, psid, graph, control, waitForPending };
}

describe('messenger-calls', () => {
  it('handles feature status, settings, and call hours checks', async () => {
    const h = await createHarness();
    try {
      const feat = await h.graph('POST', `/${h.pageId}/business_messaging_feature_status`, {
        features: [{ feature: 'messenger_api_calling' }],
      });
      assert.equal(feat.status, 200);
      assert.deepEqual(feat.json.data, [{ feature: 'messenger_api_calling', status: 'enabled' }]);

      const badHours = await h.graph('POST', `/${h.pageId}/messenger_call_settings`, {
        call_hours: {
          timezone_id: 'UTC',
          weekly_operating_hours: [{ day_of_week: 'MONDAY', open_time: '1800', close_time: '0900' }],
        },
      });
      assert.equal(badHours.status, 400);

      const upd = await h.graph('POST', `/${h.pageId}/messenger_call_settings`, {
        icon_enabled: false,
        call_routing: { ring_target: 'PARTNERS' },
      });
      assert.equal(upd.status, 200);
      assert.equal(upd.json.result, 'success');

      const read = await h.graph('GET', `/${h.pageId}/messenger_call_settings?fields=icon_enabled,call_routing`);
      assert.equal(read.status, 200);
      const rows = read.json.data as Array<Record<string, unknown>>;
      assert.equal(rows[0]?.icon_enabled, false);
      assert.deepEqual(rows[0]?.call_routing, { ring_target: 'PARTNERS' });
    } finally {
      await h.sim.close();
    }
  });

  it('completes an inbound call with browser SDP answer, renegotiation, and terminate webhook', async () => {
    const h = await createHarness();
    try {
      const created = await h.control('POST', '/calls', { business: h.pageId, contact: h.psid });
      assert.equal(created.status, 201);
      const callId = String(created.json.id);

      const connectEvt = h.captured.at(-1)?.body;
      assert.equal(connectEvt?.object, 'page');

      const acceptPromise = h.graph('POST', `/${h.pageId}/calls`, {
        platform: 'messenger',
        call_id: callId,
        action: 'accept',
        session: { sdp_type: 'offer', sdp: makeOfferSdp() },
      });
      const pending = await h.waitForPending(callId);
      assert.equal(pending.kind, 'accept');

      const answerRes = await h.control('POST', `/calls/${callId}/answer-sdp`, {
        request_id: pending.request_id,
        sdp: makeAnswerSdp(),
        sdp_renegotiation: makeOfferSdp(),
      });
      assert.equal(answerRes.status, 200);

      const accepted = await acceptPromise;
      assert.equal(accepted.status, 200);
      assert.equal(accepted.json.success, true);
      const session = accepted.json.session as Record<string, Record<string, unknown>>;
      assert.equal(session.sdp_response?.sdp_type, 'answer');
      assert.equal(session.sdp_renegotiation?.sdp_type, 'offer');

      // Second accept fails
      const dup = await h.graph('POST', `/${h.pageId}/calls`, {
        call_id: callId,
        action: 'accept',
        session: { sdp_type: 'offer', sdp: makeOfferSdp() },
      });
      assert.equal(dup.status, 400);

      h.clock.advanceMs(12_000);
      const term = await h.graph('POST', `/${h.pageId}/calls`, { call_id: callId, action: 'terminate' });
      assert.equal(term.status, 200);

      const lastEntry = ((h.captured.at(-1)?.body.entry as Array<Record<string, unknown>>)[0]?.calls as Array<Record<string, unknown>>)[0];
      assert.equal(lastEntry?.event, 'terminate');
      assert.equal(lastEntry?.status, 'Completed');
      assert.equal(lastEntry?.duration, 12);

      // Metrics accepted once, then rejected on duplicate
      const m1 = await h.graph('POST', `/${h.pageId}/call_metrics`, {
        platform: 'messenger',
        call_id: callId,
        end_call_reason: 'Hangup_Call',
      });
      assert.equal(m1.status, 200);
      const m2 = await h.graph('POST', `/${h.pageId}/call_metrics`, {
        platform: 'messenger',
        call_id: callId,
        end_call_reason: 'Hangup_Call',
      });
      assert.equal(m2.status, 400);
    } finally {
      await h.sim.close();
    }
  });

  it('handles unlucky orders: customer hangup while accept waits, timeout, and version collision', async () => {
    const h = await createHarness();
    try {
      // 1) Customer hangs up while accept waits
      const c1 = await h.control('POST', '/calls', { business: h.pageId, contact: h.psid });
      const id1 = String(c1.json.id);
      const acceptPromise = h.graph('POST', `/${h.pageId}/calls`, {
        call_id: id1,
        action: 'accept',
        session: { sdp_type: 'offer', sdp: makeOfferSdp() },
      });
      await h.waitForPending(id1);
      await h.control('POST', `/calls/${id1}/hangup`);
      const acceptAfterHangup = await acceptPromise;
      assert.equal(acceptAfterHangup.status, 400);

      // 2) Timeout on unanswered inbound call (60s) grants implicit callback permission
      const c2 = await h.control('POST', '/calls', { business: h.pageId, contact: h.psid });
      const id2 = String(c2.json.id);
      h.clock.advanceMs(DEFAULT_RING_TIMEOUT_MS + 1);
      const tick = await h.control('POST', '/calls/tick');
      assert.equal(tick.json.expired, 1);
      const c2State = await h.control('GET', `/calls/${id2}`);
      assert.equal(c2State.json.state, 'ended');
      assert.equal(c2State.json.end_reason, 'no_answer');

      // Implicit permission expires after 7 days
      const p1 = await h.graph('GET', `/${h.pageId}/messenger_call_permissions?psid=${h.psid}`);
      const d1 = (p1.json.data as Array<Record<string, Record<string, unknown>>>)[0];
      assert.equal(d1?.permission?.status, 'HAS_PERMISSION');
      h.clock.advanceMs(PERMISSION_TTL_MS + 1);
      const p2 = await h.graph('GET', `/${h.pageId}/messenger_call_permissions?psid=${h.psid}`);
      const d2 = (p2.json.data as Array<Record<string, Record<string, unknown>>>)[0];
      assert.equal(d2?.permission?.status, 'NO_PERMISSION');

      // 3) Outbound call requires permission, then version collision on media_update
      const denied = await h.graph('POST', `/${h.pageId}/calls`, {
        to: h.psid,
        action: 'connect',
        session: { sdp_type: 'offer', sdp: makeOfferSdp() },
      });
      assert.equal(denied.status, 400);

      await h.control('POST', `/permissions/${h.pageId}/${h.psid}`, { state: 'permanent' });
      const c3 = await h.control('POST', '/calls', { business: h.pageId, contact: h.psid });
      const id3 = String(c3.json.id);
      const accept3 = h.graph('POST', `/${h.pageId}/calls`, {
        call_id: id3,
        action: 'accept',
        session: { sdp_type: 'offer', sdp: makeOfferSdp() },
      });
      const pending3 = await h.waitForPending(id3);
      await h.control('POST', `/calls/${id3}/answer-sdp`, { request_id: pending3.request_id, sdp: makeAnswerSdp() });
      assert.equal((await accept3).status, 200);

      await h.control('POST', `/calls/${id3}/media`, {
        sdp_renegotiation: makeOfferSdp({ video: true }),
        video: true,
        muted: false,
      });
      const badVer = await h.graph('POST', `/${h.pageId}/calls`, {
        call_id: id3,
        action: 'media_update',
        from_version: 0,
        to_version: 1,
        tracks: [{ msid: 't1', label: 'default_audio', status: 'enabled' }],
        session: { sdp_type: 'offer', sdp: makeOfferSdp() },
      });
      assert.equal(badVer.status, 400);
    } finally {
      await h.sim.close();
    }
  });

  it('validates calling_optin rate limit, call_prompt, and audio_call button in Messenger Send API', async () => {
    const h = await createHarness();
    try {
      const sendOptin = () => h.graph('POST', `/${h.pageId}/messages`, {
        recipient: { id: h.psid },
        message: { attachment: { type: 'template', payload: { template_type: 'calling_optin' } } },
      });
      assert.equal((await sendOptin()).status, 200);
      assert.equal((await sendOptin()).status, 200);
      assert.equal((await sendOptin()).status, 400);

      const prompt = await h.graph('POST', `/${h.pageId}/messages`, {
        recipient: { id: h.psid },
        message: { attachment: { type: 'template', payload: { template_type: 'call_prompt', ttl_days: 5 } } },
      });
      assert.equal(prompt.status, 200);

      const cta = await h.graph('POST', `/${h.pageId}/messages`, {
        recipient: { id: h.psid },
        message: {
          attachment: {
            type: 'template',
            payload: {
              template_type: 'button',
              text: 'Need help?',
              buttons: [{ type: 'audio_call', title: 'Call Now', expires_in_days: 7 }],
            },
          },
        },
      });
      assert.equal(cta.status, 200);
    } finally {
      await h.sim.close();
    }
  });
});
