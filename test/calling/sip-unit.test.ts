// Unit tests for SIP message parser/serializer, digest auth, and SIP calling settings.
// No network, no sleeps, uses FakeClock and SequentialIdSource.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { createSimServer, type SimServerInstance } from '../../src/core/server.ts';
import type { WebhookHttpResult } from '../../src/core/webhooks.ts';
import { SEED_IDS, SEED_SECRETS } from '../../seed/index.ts';
import callingModule from '../../src/modules/calling/index.ts';
import loginModule from '../../src/modules/login/index.ts';
import {
  DigestNonceStore,
  createDigestAnswer,
  createSipStreamParser,
  formatChallengeHeader,
  getCseq,
  getHeader,
  getHeaders,
  hostMatchesConfiguredServer,
  parseNameAddr,
  parseSipHeaders,
  parseSipUri,
  redactSipForLog,
  serializeSipMessage,
  type SipMessage,
} from '../../src/modules/calling/sip/index.ts';

function makeServer(): Promise<SimServerInstance> {
  return createSimServer({
    config: { httpPort: 0, httpsPort: 0, logRequests: false, dataDir: undefined },
    clock: new FakeClock(Date.UTC(2026, 5, 1, 12, 0, 0)),
    ids: new SequentialIdSource(),
    modules: [loginModule, callingModule],
    dbPath: ':memory:',
    skipTls: true,
    webhookTransport: async (): Promise<WebhookHttpResult> => ({
      status: 200,
      body: 'ok',
      error: null,
    }),
  });
}

async function graphJson(
  sim: SimServerInstance,
  method: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`http://127.0.0.1:${sim.httpPort}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${SEED_SECRETS.userToken}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('SIP message parser and serializer', () => {
  it('round-trips INVITE with user params and redacts Authorization headers', () => {
    const req: SipMessage = {
      kind: 'request',
      method: 'INVITE',
      uri: 'sip:+15551234567;tgrp=wacall;trunk-context=byoc.example.com@sip.example.com;transport=tls',
      headers: [
        { name: 'Via', value: 'SIP/2.0/TLS wa.meta.vc:5061;branch=z9hG4bK123' },
        { name: 'Via', value: 'SIP/2.0/TLS 10.0.0.1:5061;branch=z9hG4bK456' },
        { name: 'From', value: '"12195550714" <sip:+12195550714@wa.meta.vc>;tag=abc' },
        { name: 'To', value: '<sip:+15551234567@sip.example.com>' },
        { name: 'Call-ID', value: 'wacid.test1' },
        { name: 'CSeq', value: '1 INVITE' },
        { name: 'Proxy-Authorization', value: 'Digest username="15551234567",response="secret"' },
        { name: 'Content-Type', value: 'application/sdp' },
      ],
      body: 'v=0\r\n',
    };
    const raw = serializeSipMessage(req);
    const parsed: SipMessage[] = [];
    const errors: string[] = [];
    const push = createSipStreamParser(4096, (m) => parsed.push(m), (e) => errors.push(e));
    // Split across arbitrary chunk boundary to verify stream framing.
    push(raw.subarray(0, 17));
    push(raw.subarray(17));
    assert.deepEqual(errors, []);
    assert.equal(parsed.length, 1);
    const msg = parsed[0]!;
    assert.equal(msg.method, 'INVITE');
    assert.equal(getHeaders(msg, 'Via').length, 2);
    assert.deepEqual(getCseq(msg), { seq: 1, method: 'INVITE' });
    assert.equal(msg.body, 'v=0\r\n');
    const uri = parseSipUri(msg.uri!);
    assert.equal(uri?.user, '+15551234567');
    assert.equal(uri?.userParams.tgrp, 'wacall');
    assert.equal(uri?.params.transport, 'tls');
    assert.equal(parseNameAddr(getHeader(msg, 'From')!)?.params.tag, 'abc');
    // Bare URI with user params must not truncate at ';' before '@'.
    const bare = parseNameAddr('sip:+15550100070;tgrp=wacall@localhost:5069;transport=tls');
    assert.equal(bare?.uri.host, 'localhost');
    assert.equal(bare?.uri.port, 5069);
    assert.equal(bare?.uri.userParams.tgrp, 'wacall');
    const redacted = redactSipForLog(msg);
    assert.ok(redacted.includes('Proxy-Authorization: [redacted]'));
    assert.ok(!redacted.includes('secret'));
  });

  it('expands compact headers and rejects oversized frames', () => {
    const raw = 'BYE sip:+1@wa.meta.vc SIP/2.0\r\nf: <sip:+2@example.com>;tag=1\r\nt: <sip:+1@wa.meta.vc>;tag=2\r\ni: cid1\r\nl: 0\r\n\r\n';
    const msg = parseSipHeaders(raw.slice(0, -4));
    assert.ok(msg);
    assert.equal(getHeader(msg, 'Call-ID'), 'cid1');
    assert.equal(getHeader(msg, 'From'), '<sip:+2@example.com>;tag=1');

    const errors: string[] = [];
    const push = createSipStreamParser(32, () => {}, (e) => errors.push(e));
    push(Buffer.from('INVITE sip:a@b SIP/2.0\r\nX-Big: ' + 'x'.repeat(64) + '\r\n\r\n'));
    assert.equal(errors.length, 1);
  });

  it('matches exact or subdomain SIP server hostnames', () => {
    assert.equal(hostMatchesConfiguredServer('sip.example.com', 'sip.example.com'), true);
    assert.equal(hostMatchesConfiguredServer('example.com', 'bar.example.com'), true);
    assert.equal(hostMatchesConfiguredServer('other.example.com', 'sip.example.com'), false);
    assert.equal(hostMatchesConfiguredServer('evil-example.com', 'example.com'), false);
  });

  it('sanitizes CRLF header injection and rejects invalid or conflicting Content-Length', () => {
    const raw = serializeSipMessage({
      kind: 'request',
      method: 'INVITE',
      uri: 'sip:+1@example.com;transport=tls',
      headers: [
        { name: 'From', value: '"alice\r\nX-Injected: yes" <sip:+1@wa.meta.vc>' },
        { name: 'Call-ID', value: 'cid-inj' },
        { name: 'CSeq', value: '1 INVITE' },
      ],
      body: '',
    }).toString('utf8');
    assert.ok(!raw.includes('\r\nX-Injected:'));

    const cases = [
      'INVITE sip:a@b SIP/2.0\r\nContent-Length: 12abc\r\n\r\n',
      'INVITE sip:a@b SIP/2.0\r\nContent-Length: 0\r\nContent-Length: 5\r\n\r\n',
      'INVITE sip:a@b SIP/2.0\r\nX-Bad: a\nb\r\nContent-Length: 0\r\n\r\n',
      'INVITE sip:a@b SIP/2.0\r\nCall-ID: no-cl\r\n\r\n',
      `INVITE sip:a@b SIP/2.0\r\nContent-Length: 0\r\n${Array.from({ length: 105 }, (_, i) => `X-H${i}: v`).join('\r\n')}\r\n\r\n`,
    ];
    for (const bad of cases) {
      const errors: string[] = [];
      const push = createSipStreamParser(16 * 1024, () => {}, (e) => errors.push(e));
      push(Buffer.from(bad));
      assert.equal(errors.length, 1, `expected rejection for: ${JSON.stringify(bad.slice(0, 60))}`);
    }

    // Stream split byte-by-byte across header and body must parse cleanly via ChunkBuffer.
    const msgBuf = serializeSipMessage({
      kind: 'request',
      method: 'OPTIONS',
      uri: 'sip:wa.meta.vc;transport=tls',
      headers: [{ name: 'Call-ID', value: 'split-1' }, { name: 'CSeq', value: '1 OPTIONS' }],
      body: 'hi',
    });
    const out: SipMessage[] = [];
    const errs: string[] = [];
    const pushByte = createSipStreamParser(4096, (m) => out.push(m), (e) => errs.push(e));
    for (let i = 0; i < msgBuf.length; i += 1) pushByte(msgBuf.subarray(i, i + 1));
    assert.deepEqual(errs, []);
    assert.equal(out.length, 1);
    assert.equal(out[0]?.body, 'hi');
  });
});

describe('SIP digest auth', () => {
  it('verifies valid digest responses and rejects wrong password or expired nonce', () => {
    const nonces = new DigestNonceStore(60_000);
    const ch = nonces.issue('wa.meta.vc', 1000);
    const challengeHdr = formatChallengeHeader(ch);
    const answer = createDigestAnswer(challengeHdr, {
      username: '15550001111',
      password: 'correct-password',
      method: 'INVITE',
      uri: 'sip:+12223334444@wa.meta.vc;transport=tls',
      cnonce: 'abc123',
      nc: '00000001',
    });
    assert.ok(answer);
    assert.deepEqual(
      nonces.verify(answer, {
        realm: 'wa.meta.vc',
        username: '15550001111',
        password: 'correct-password',
        method: 'INVITE',
        requestUri: 'sip:+12223334444@wa.meta.vc;transport=tls',
        nowMs: 2000,
      }),
      { ok: true },
    );
    // Replayed nc=00000001 must be rejected.
    assert.equal(
      nonces.verify(answer, {
        realm: 'wa.meta.vc',
        username: '15550001111',
        password: 'correct-password',
        method: 'INVITE',
        requestUri: 'sip:+12223334444@wa.meta.vc;transport=tls',
        nowMs: 2001,
      }).ok,
      false,
    );
    // Mismatched request URI must be rejected.
    const answerNc2 = createDigestAnswer(challengeHdr, {
      username: '15550001111',
      password: 'correct-password',
      method: 'INVITE',
      uri: 'sip:+12223334444@wa.meta.vc;transport=tls',
      cnonce: 'abc123',
      nc: '00000002',
    })!;
    assert.equal(
      nonces.verify(answerNc2, {
        realm: 'wa.meta.vc',
        username: '15550001111',
        password: 'correct-password',
        method: 'INVITE',
        requestUri: 'sip:+19998887777@wa.meta.vc;transport=tls',
        nowMs: 2002,
      }).ok,
      false,
    );
    // Strictly rising nc=00000002 with matching URI succeeds.
    assert.deepEqual(
      nonces.verify(answerNc2, {
        realm: 'wa.meta.vc',
        username: '15550001111',
        password: 'correct-password',
        method: 'INVITE',
        requestUri: 'sip:+12223334444@wa.meta.vc;transport=tls',
        nowMs: 2003,
      }),
      { ok: true },
    );
    assert.equal(
      nonces.verify(answer, {
        realm: 'wa.meta.vc',
        username: '15550001111',
        password: 'wrong-password',
        method: 'INVITE',
        nowMs: 2000,
      }).ok,
      false,
    );
    assert.equal(
      nonces.verify(answer, {
        realm: 'wa.meta.vc',
        username: '15550001111',
        password: 'correct-password',
        method: 'INVITE',
        nowMs: 62_000,
      }).ok,
      false,
    );
  });
});

describe('SIP settings API and Graph refusal', () => {
  it('supports webhook_delivery, DTLS/SDES names, password reset, and refuses Graph calls with 131055', async () => {
    const sim = await makeServer();
    try {
      const phoneId = SEED_IDS.phoneId;
      const badSrtp = await graphJson(sim, 'POST', `/v21.0/${phoneId}/settings`, {
        calling: { srtp_key_exchange_protocol: 'DTLS-SRTP' },
      });
      assert.equal(badSrtp.status, 400);

      const enable = await graphJson(sim, 'POST', `/v21.0/${phoneId}/settings`, {
        calling: {
          status: 'ENABLED',
          srtp_key_exchange_protocol: 'SDES',
          sip: {
            status: 'ENABLED',
            webhook_delivery: 'ENABLED',
            servers: [{ hostname: 'sip.example.com', port: 5061, request_uri_user_params: { tgrp: 'wacall' } }],
          },
        },
      });
      assert.equal(enable.status, 200);

      const getNoCreds = await graphJson(sim, 'GET', `/v21.0/${phoneId}/settings`);
      const sipNoCreds = (getNoCreds.body.calling as Record<string, unknown>).sip as Record<string, unknown>;
      assert.equal(sipNoCreds.webhook_delivery, 'ENABLED');
      assert.equal((getNoCreds.body.calling as Record<string, unknown>).srtp_key_exchange_protocol, 'SDES');
      assert.equal((sipNoCreds.servers as Array<Record<string, unknown>>)[0]?.sip_user_password, undefined);

      const getWithCreds = await graphJson(sim, 'GET', `/v21.0/${phoneId}/settings?include_sip_credentials=true`);
      const pwd1 = ((getWithCreds.body.calling as Record<string, unknown>).sip as { servers: Array<{ sip_user_password?: string }> }).servers[0]?.sip_user_password;
      assert.ok(pwd1 && pwd1.length > 0);

      // Clearing servers while SIP is ENABLED must be rejected.
      const clearWhileEnabled = await graphJson(sim, 'POST', `/v21.0/${phoneId}/settings`, {
        calling: { sip: { status: 'ENABLED', servers: [] } },
      });
      assert.equal(clearWhileEnabled.status, 400);

      // Graph API calls are refused with 131055 when SIP is ENABLED.
      const graphCall = await graphJson(sim, 'POST', `/v21.0/${phoneId}/calls`, {
        messaging_product: 'whatsapp',
        action: 'connect',
        to: '15559990000',
        session: { sdp_type: 'offer', sdp: 'v=0\r\n' },
      });
      assert.equal(graphCall.status, 400);
      assert.equal((graphCall.body.error as Record<string, unknown>).code, 131055);

      // Reset password per sip.md: disable SIP, clear servers, re-add server.
      await graphJson(sim, 'POST', `/v21.0/${phoneId}/settings`, {
        calling: { sip: { status: 'DISABLED', servers: [] } },
      });
      await graphJson(sim, 'POST', `/v21.0/${phoneId}/settings`, {
        calling: { sip: { status: 'ENABLED', servers: [{ hostname: 'sip.example.com', port: 5061 }] } },
      });
      const afterReset = await graphJson(sim, 'GET', `/v21.0/${phoneId}/settings?include_sip_credentials=true`);
      const pwd2 = ((afterReset.body.calling as Record<string, unknown>).sip as { servers: Array<{ sip_user_password?: string }> }).servers[0]?.sip_user_password;
      assert.ok(pwd2 && pwd2 !== pwd1);
    } finally {
      await sim.close();
    }
  });
});
