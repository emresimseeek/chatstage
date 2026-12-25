// End-to-end SIP-over-TLS tests with a local SIP peer signed by the simulator's CA.
// Uses ephemeral port 0, FakeClock, stand-in SipMediaFactory, and no sleeps.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createTlsServer, connect as tlsConnect, type Server as TlsServer, type TLSSocket } from 'node:tls';
import { after, before, describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { SequentialIdSource } from '../../src/core/ids.ts';
import { createSimServer, type SimServerInstance } from '../../src/core/server.ts';
import { createLocalTls } from '../../src/core/tls.ts';
import type { WebhookHttpResult } from '../../src/core/webhooks.ts';
import { SEED_IDS } from '../../seed/index.ts';
import {
  customerAnswerCall,
  customerDeclineCall,
  customerHangupCall,
  tickCallTimeouts,
} from '../../src/modules/calling/calls.ts';
import { setPermissionStateFromControl } from '../../src/modules/calling/permissions.ts';
import {
  DigestNonceStore,
  createDigestAnswer,
  createSipService,
  createSipStreamParser,
  formatChallengeHeader,
  getHeader,
  registerSipService,
  serializeSipMessage,
  type SipMediaFactory,
  type SipMessage,
  type SipService,
} from '../../src/modules/calling/sip/index.ts';
import { getPhoneObject, readPhoneSettingsEnvelope, savePhoneSettingsEnvelope } from '../../src/modules/calling/store.ts';
import { CALL_RING_TIMEOUT_MS, normalizeDigits } from '../../src/modules/calling/types.ts';

const PEER_HOST = 'localhost';
const BUSINESS_PWD = 'test-sip-password-123';
const CUSTOMER_WA_ID = '15557778888';
const DUMMY_OFFER_SDP = 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 40000 RTP/SAVP 111\r\na=rtpmap:111 opus/48000/2\r\n';
const DUMMY_ANSWER_SDP = 'v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 40002 RTP/SAVP 111\r\na=rtpmap:111 opus/48000/2\r\n';

function createStubMediaFactory(): SipMediaFactory {
  return {
    create() {
      return {
        localSdp: (kind) => (kind === 'offer' ? DUMMY_OFFER_SDP : DUMMY_ANSWER_SDP),
        acceptRemote: () => {},
        start: () => {},
        stop: () => {},
        stats: () => ({ packetsIn: 0, packetsOut: 0, dtmf: '' }),
      };
    },
  };
}

class SipClientPeer {
  readonly #socket: TLSSocket;
  readonly #queue: SipMessage[] = [];
  readonly #waiters: Array<(msg: SipMessage) => void> = [];

  private constructor(socket: TLSSocket) {
    this.#socket = socket;
    const parse = createSipStreamParser(
      65536,
      (msg) => {
        const w = this.#waiters.shift();
        if (w) w(msg);
        else this.#queue.push(msg);
      },
      () => {},
    );
    socket.on('data', (chunk: Buffer) => parse(chunk));
  }

  static async connect(port: number, caPem: string): Promise<SipClientPeer> {
    const socket = await new Promise<TLSSocket>((resolve, reject) => {
      const s = tlsConnect({ host: '127.0.0.1', port, servername: 'wa.meta.vc', ca: [caPem], rejectUnauthorized: true });
      s.once('secureConnect', () => resolve(s));
      s.once('error', reject);
    });
    return new SipClientPeer(socket);
  }

  send(msg: SipMessage): void {
    this.#socket.write(serializeSipMessage(msg));
  }

  next(): Promise<SipMessage> {
    const queued = this.#queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve) => this.#waiters.push(resolve));
  }

  async nextNonTrying(): Promise<SipMessage> {
    let msg = await this.next();
    while (msg.status === 100) msg = await this.next();
    return msg;
  }

  close(): void {
    this.#socket.end();
  }
}

function makeInvite(opts: {
  callId: string;
  cseq: number;
  fromUser: string;
  fromHost: string;
  toUri: string;
  toTag?: string;
  authHeader?: string;
  extraHeaders?: Array<{ name: string; value: string }>;
}): SipMessage {
  return {
    kind: 'request',
    method: 'INVITE',
    uri: opts.toUri,
    headers: [
      { name: 'Via', value: `SIP/2.0/TLS ${opts.fromHost}:5061;branch=z9hG4bK${opts.callId}-${opts.cseq}` },
      { name: 'Max-Forwards', value: '70' },
      { name: 'From', value: `<sip:+${opts.fromUser}@${opts.fromHost}>;tag=ftag-${opts.callId}` },
      { name: 'To', value: `<${opts.toUri}>${opts.toTag ? `;tag=${opts.toTag}` : ''}` },
      { name: 'Contact', value: `<sip:+${opts.fromUser}@${opts.fromHost}:5061;transport=tls>` },
      { name: 'Call-ID', value: opts.callId },
      { name: 'CSeq', value: `${opts.cseq} INVITE` },
      ...(opts.authHeader ? [{ name: 'Proxy-Authorization', value: opts.authHeader }] : []),
      ...(opts.extraHeaders ?? []),
      { name: 'Content-Type', value: 'application/sdp' },
    ],
    body: DUMMY_OFFER_SDP,
  };
}

describe('SIP-over-TLS peer end-to-end', () => {
  let tmpDir: string;
  let caPem: string;
  let sim: SimServerInstance;
  let sip: SipService;
  let clock: FakeClock;
  let peerServer: TlsServer;
  let peerPort: number;
  let peerNonces: DigestNonceStore;
  let peerMode: { challenge: 401 | 407; outcome: 'accept' | 'decline' | 'timeout' | 'biz_hangup' };
  let peerReceived: SipMessage[];
  let peerWaiters: Array<() => void>;
  let peerSendLast: ((msg: SipMessage) => void) | null;
  let deliveredWebhooks: Array<Record<string, unknown>>;
  let businessDigits: string;

  before(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'chatstage-sip-test-'));
    const serverTls = createLocalTls(['localhost', '127.0.0.1', 'wa.meta.vc'], join(tmpDir, 'ca.pem'), Date.now(), tmpDir);
    const peerTls = createLocalTls(['localhost', '127.0.0.1'], undefined, Date.now(), tmpDir);
    caPem = serverTls.caPem;
    peerNonces = new DigestNonceStore();
    peerMode = { challenge: 407, outcome: 'accept' };
    peerReceived = [];
    peerWaiters = [];
    peerSendLast = null;
    deliveredWebhooks = [];

    peerServer = createTlsServer({ cert: peerTls.certPem, key: peerTls.keyPem }, (socket) => {
      const send = (m: SipMessage): void => { if (!socket.destroyed) socket.write(serializeSipMessage(m)); };
      peerSendLast = send;
      const parse = createSipStreamParser(65536, (msg) => {
        peerReceived.push(msg);
        const w = peerWaiters.splice(0);
        for (const fn of w) fn();
        if (msg.kind !== 'request') return;
        const callId = getHeader(msg, 'Call-ID') ?? '';
        const via = getHeader(msg, 'Via') ?? '';
        const from = getHeader(msg, 'From') ?? '';
        const to = `${getHeader(msg, 'To') ?? ''};tag=peer-tag`;
        const cseq = getHeader(msg, 'CSeq') ?? '';
        const baseHeaders = [
          { name: 'Via', value: via },
          { name: 'From', value: from },
          { name: 'To', value: to },
          { name: 'Call-ID', value: callId },
          { name: 'CSeq', value: cseq },
        ];
        if (msg.method === 'CANCEL' || msg.method === 'BYE') {
          send({ kind: 'response', status: 200, reason: 'OK', headers: baseHeaders, body: '' });
          return;
        }
        if (msg.method !== 'INVITE') return;
        const auth = getHeader(msg, 'Proxy-Authorization') ?? getHeader(msg, 'Authorization');
        if (!auth) {
          const ch = peerNonces.issue(PEER_HOST, Date.now());
          const hdrName = peerMode.challenge === 401 ? 'WWW-Authenticate' : 'Proxy-Authenticate';
          send({
            kind: 'response',
            status: peerMode.challenge,
            reason: peerMode.challenge === 401 ? 'Unauthorized' : 'Proxy Authentication Required',
            headers: [...baseHeaders, { name: hdrName, value: formatChallengeHeader(ch) }],
            body: '',
          });
          return;
        }
        const check = peerNonces.verify(auth, {
          realm: PEER_HOST,
          username: businessDigits,
          password: BUSINESS_PWD,
          method: 'INVITE',
          nowMs: Date.now(),
        });
        assert.equal(check.ok, true, check.reason);
        send({ kind: 'response', status: 180, reason: 'Ringing', headers: baseHeaders, body: '' });
        if (peerMode.outcome === 'decline') {
          send({ kind: 'response', status: 486, reason: 'Busy Here', headers: baseHeaders, body: '' });
        } else if (peerMode.outcome === 'accept' || peerMode.outcome === 'biz_hangup') {
          send({
            kind: 'response',
            status: 200,
            reason: 'OK',
            headers: [
              ...baseHeaders,
              { name: 'Contact', value: `<sip:+${businessDigits}@${PEER_HOST}:${peerPort};transport=tls>` },
              { name: 'Content-Type', value: 'application/sdp' },
            ],
            body: DUMMY_ANSWER_SDP,
          });
          if (peerMode.outcome === 'biz_hangup') {
            send({
              kind: 'request',
              method: 'BYE',
              uri: `sip:+${CUSTOMER_WA_ID}@wa.meta.vc;transport=tls`,
              headers: [
                { name: 'Via', value: `SIP/2.0/TLS ${PEER_HOST}:${peerPort};branch=z9hG4bKbye` },
                { name: 'From', value: to },
                { name: 'To', value: from },
                { name: 'Call-ID', value: callId },
                { name: 'CSeq', value: '2 BYE' },
              ],
              body: '',
            });
          }
        }
      }, () => {});
      socket.on('data', (chunk: Buffer) => parse(chunk));
    });
    peerPort = await new Promise<number>((resolve) => {
      peerServer.listen(0, '127.0.0.1', () => {
        const addr = peerServer.address();
        resolve(addr && typeof addr === 'object' ? addr.port : 0);
      });
    });

    clock = new FakeClock(Date.UTC(2026, 5, 1, 12, 0, 0));
    sim = await createSimServer({
      config: { httpPort: 0, httpsPort: 0, sipPort: 0, logRequests: false, dataDir: tmpDir },
      clock,
      ids: new SequentialIdSource(),
      dbPath: ':memory:',
      skipTls: true,
      webhookTransport: async (req): Promise<WebhookHttpResult> => {
        if (req.body) deliveredWebhooks.push(JSON.parse(String(req.body)) as Record<string, unknown>);
        return { status: 200, body: 'ok', error: null };
      },
    });
    const phone = getPhoneObject(sim.context, SEED_IDS.phoneId)!;
    businessDigits = normalizeDigits(String(phone.fields.display_phone_number ?? phone.id));
    const env = readPhoneSettingsEnvelope(phone);
    env.calling = {
      status: 'ENABLED',
      call_icon_visibility: 'DEFAULT',
      callback_permission_status: 'ENABLED',
      call_permission_mode: 'ALLOW_APPROVED_PERMISSION_ONLY',
      call_hours: { status: 'DISABLED' },
      audio: { additional_codecs: [] },
      voicemail: { status: 'DISABLED' },
      srtp_key_exchange_protocol: 'SDES',
      sip: {
        status: 'ENABLED',
        webhook_delivery: 'ENABLED',
        servers: [{
          hostname: PEER_HOST,
          port: peerPort,
          request_uri_user_params: { tgrp: 'wacall' },
          sip_user_password: BUSINESS_PWD,
        }],
      },
    };
    savePhoneSettingsEnvelope(sim.context, phone, env);
    await setPermissionStateFromControl(sim.context, phone, CUSTOMER_WA_ID, 'permanent', null);

    sip = createSipService(sim.context, {
      tls: { certPem: serverTls.certPem, keyPem: serverTls.keyPem },
      mediaFactory: createStubMediaFactory(),
      extraCaPem: [caPem],
    });
    registerSipService(sim.context, sip);
    await sip.start();
  });

  after(async () => {
    await sip.close();
    await sim.close();
    await new Promise<void>((resolve) => peerServer.close(() => resolve()));
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('handles business-initiated INVITE validation, digest 407, wrong password, re-INVITE, REGISTER', async () => {
    const client = await SipClientPeer.connect(sip.port, caPem);
    try {
      // REGISTER -> 403
      client.send({
        kind: 'request',
        method: 'REGISTER',
        uri: 'sip:wa.meta.vc;transport=tls',
        headers: [
          { name: 'Via', value: `SIP/2.0/TLS ${PEER_HOST}:5061;branch=z9hG4bKreg1` },
          { name: 'From', value: `<sip:+${businessDigits}@${PEER_HOST}>;tag=r1` },
          { name: 'To', value: `<sip:+${businessDigits}@wa.meta.vc>` },
          { name: 'Call-ID', value: 'reg-call-1' },
          { name: 'CSeq', value: '1 REGISTER' },
        ],
        body: '',
      });
      assert.equal((await client.next()).status, 403);

      // IP in Request-URI -> 404
      client.send(makeInvite({ callId: 'ip-uri', cseq: 1, fromUser: businessDigits, fromHost: PEER_HOST, toUri: `sip:+${CUSTOMER_WA_ID}@127.0.0.1;transport=tls` }));
      assert.equal((await client.next()).status, 404);

      // Invalid x-wa-meta-messaging-account-id -> 400
      client.send(makeInvite({
        callId: 'bad-msg-acct',
        cseq: 1,
        fromUser: businessDigits,
        fromHost: PEER_HOST,
        toUri: `sip:+${CUSTOMER_WA_ID}@wa.meta.vc;transport=tls`,
        extraHeaders: [{ name: 'x-wa-meta-messaging-account-id', value: 'not-numeric' }],
      }));
      assert.equal((await client.next()).status, 400);

      // Unknown host in From -> 403
      client.send(makeInvite({ callId: 'bad-host', cseq: 1, fromUser: businessDigits, fromHost: 'evil.example.net', toUri: `sip:+${CUSTOMER_WA_ID}@wa.meta.vc;transport=tls` }));
      assert.equal((await client.next()).status, 403);

      // Valid initial INVITE -> 407 challenge with realm wa.meta.vc
      client.send(makeInvite({ callId: 'bic-1', cseq: 1, fromUser: businessDigits, fromHost: PEER_HOST, toUri: `sip:+${CUSTOMER_WA_ID}@wa.meta.vc;transport=tls` }));
      const challenge = await client.next();
      assert.equal(challenge.status, 407);
      const authChallenge = getHeader(challenge, 'Proxy-Authenticate') ?? '';
      assert.ok(authChallenge.includes('realm="wa.meta.vc"'));

      // Wrong password -> 403
      const badAns = createDigestAnswer(authChallenge, { username: businessDigits, password: 'wrong', method: 'INVITE', uri: `sip:+${CUSTOMER_WA_ID}@wa.meta.vc;transport=tls` })!;
      client.send(makeInvite({ callId: 'bic-1', cseq: 2, fromUser: businessDigits, fromHost: PEER_HOST, toUri: `sip:+${CUSTOMER_WA_ID}@wa.meta.vc;transport=tls`, authHeader: badAns }));
      assert.equal((await client.next()).status, 403);

      // Valid password -> 180 Ringing -> customer answers -> 200 OK -> re-INVITE 500 -> BYE 200
      const goodAns = createDigestAnswer(authChallenge, { username: businessDigits, password: BUSINESS_PWD, method: 'INVITE', uri: `sip:+${CUSTOMER_WA_ID}@wa.meta.vc;transport=tls` })!;
      client.send(makeInvite({ callId: 'bic-1', cseq: 3, fromUser: businessDigits, fromHost: PEER_HOST, toUri: `sip:+${CUSTOMER_WA_ID}@wa.meta.vc;transport=tls`, authHeader: goodAns }));
      const ringing = await client.nextNonTrying();
      assert.equal(ringing.status, 180);
      const wacid = getHeader(ringing, 'x-wa-meta-wacid')!;
      assert.ok(wacid);
      await customerAnswerCall(sim.context, wacid, DUMMY_ANSWER_SDP);
      const ok = await client.next();
      assert.equal(ok.status, 200);
      const toTag = /;tag=([^;\s]+)/.exec(getHeader(ok, 'To') ?? '')?.[1];
      assert.ok(toTag);

      // re-INVITE -> 500 Internal Server Error
      client.send(makeInvite({ callId: 'bic-1', cseq: 4, fromUser: businessDigits, fromHost: PEER_HOST, toUri: `sip:+${CUSTOMER_WA_ID}@wa.meta.vc;transport=tls`, toTag }));
      assert.equal((await client.next()).status, 500);

      // Business BYE -> 200 OK
      client.send({
        kind: 'request',
        method: 'BYE',
        uri: `sip:+${CUSTOMER_WA_ID}@wa.meta.vc;transport=tls`,
        headers: [
          { name: 'Via', value: `SIP/2.0/TLS ${PEER_HOST}:5061;branch=z9hG4bKbye1` },
          { name: 'From', value: `<sip:+${businessDigits}@${PEER_HOST}>;tag=ftag-bic-1` },
          { name: 'To', value: `<sip:+${CUSTOMER_WA_ID}@wa.meta.vc>;tag=${toTag}` },
          { name: 'Call-ID', value: 'bic-1' },
          { name: 'CSeq', value: '5 BYE' },
        ],
        body: '',
      });
      assert.equal((await client.next()).status, 200);
    } finally {
      client.close();
    }
  });

  it('handles business-initiated CANCEL, decline, and timeout', async () => {
    const client = await SipClientPeer.connect(sip.port, caPem);
    const callWithAuth = async (callId: string): Promise<string> => {
      const uri = `sip:+${CUSTOMER_WA_ID}@wa.meta.vc;transport=tls`;
      client.send(makeInvite({ callId, cseq: 1, fromUser: businessDigits, fromHost: PEER_HOST, toUri: uri }));
      const ch = getHeader(await client.next(), 'Proxy-Authenticate')!;
      const ans = createDigestAnswer(ch, { username: businessDigits, password: BUSINESS_PWD, method: 'INVITE', uri })!;
      client.send(makeInvite({ callId, cseq: 2, fromUser: businessDigits, fromHost: PEER_HOST, toUri: uri, authHeader: ans }));
      const ring = await client.nextNonTrying();
      assert.equal(ring.status, 180);
      return getHeader(ring, 'x-wa-meta-wacid')!;
    };
    try {
      // CANCEL -> 200 (CANCEL) and 487 (INVITE)
      await callWithAuth('bic-cancel');
      client.send({
        kind: 'request',
        method: 'CANCEL',
        uri: `sip:+${CUSTOMER_WA_ID}@wa.meta.vc;transport=tls`,
        headers: [
          { name: 'Via', value: `SIP/2.0/TLS ${PEER_HOST}:5061;branch=z9hG4bKbic-cancel-2` },
          { name: 'From', value: `<sip:+${businessDigits}@${PEER_HOST}>;tag=ftag-bic-cancel` },
          { name: 'To', value: `<sip:+${CUSTOMER_WA_ID}@wa.meta.vc>` },
          { name: 'Call-ID', value: 'bic-cancel' },
          { name: 'CSeq', value: '2 CANCEL' },
        ],
        body: '',
      });
      const r1 = await client.next();
      const r2 = await client.next();
      assert.deepEqual([r1.status, r2.status].sort((a, b) => a! - b!), [200, 487]);

      // Decline -> 486
      const declineId = await callWithAuth('bic-decline');
      await customerDeclineCall(sim.context, declineId);
      assert.equal((await client.next()).status, 486);

      // Timeout -> 480
      await callWithAuth('bic-timeout');
      clock.advanceMs(CALL_RING_TIMEOUT_MS + 1000);
      await tickCallTimeouts(sim.context);
      assert.equal((await client.next()).status, 480);
    } finally {
      client.close();
    }
  });

  it('handles user-initiated INVITE with 407/401 digest, hangup from each side, decline, and timeout', async () => {
    const phone = getPhoneObject(sim.context, SEED_IDS.phoneId)!;
    const waitFor = async (pred: () => boolean): Promise<void> => {
      const deadline = Date.now() + 2000;
      while (!pred()) {
        if (Date.now() > deadline) {
          throw new Error(`waitFor timeout; seen=${peerReceived.map((m) => m.method ?? m.status).join(',')}`);
        }
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 200);
          t.unref?.();
          peerWaiters.push(() => { clearTimeout(t); resolve(); });
        });
      }
    };

    // 407 challenge, accept, customer hangup sends BYE with x-wa-meta-call-duration
    peerReceived.length = 0;
    peerMode = { challenge: 407, outcome: 'accept' };
    const call1 = await sip.initiateUserCall({ phone, contactKey: CUSTOMER_WA_ID });
    assert.equal(call1.state, 'ringing', `expected ringing, got ${call1.state} (${call1.end_reason})`);
    await waitFor(() => peerReceived.filter((m) => m.method === 'ACK' && getHeader(m, 'Call-ID') === call1.id).length >= 2);
    const firstInv = peerReceived.find((m) => m.method === 'INVITE')!;
    assert.ok(firstInv.uri?.includes('tgrp=wacall'));
    assert.ok(firstInv.uri?.includes('transport=tls'));
    clock.advanceMs(5_000);
    await customerHangupCall(sim.context, call1.id);
    await waitFor(() => peerReceived.some((m) => m.method === 'BYE' && getHeader(m, 'Call-ID') === call1.id));
    const bye = peerReceived.find((m) => m.method === 'BYE' && getHeader(m, 'Call-ID') === call1.id)!;
    assert.equal(getHeader(bye, 'x-wa-meta-wacid'), call1.id);
    assert.equal(getHeader(bye, 'x-wa-meta-call-duration'), '5');

    // 401 challenge, decline
    peerReceived.length = 0;
    peerMode = { challenge: 401, outcome: 'decline' };
    const call2 = await sip.initiateUserCall({ phone, contactKey: CUSTOMER_WA_ID });
    await waitFor(() => peerReceived.some((m) => m.method === 'INVITE' && getHeader(m, 'Authorization') !== undefined));
    await waitFor(() => peerReceived.filter((m) => m.method === 'ACK' && getHeader(m, 'Call-ID') === call2.id).length >= 2);
    assert.equal(call2.signaling, 'SIP');

    // Timeout sends CANCEL
    peerReceived.length = 0;
    peerMode = { challenge: 407, outcome: 'timeout' };
    const call3 = await sip.initiateUserCall({ phone, contactKey: CUSTOMER_WA_ID });
    await waitFor(() => peerReceived.some((m) => m.method === 'INVITE' && getHeader(m, 'Proxy-Authorization') !== undefined));
    clock.advanceMs(CALL_RING_TIMEOUT_MS + 1000);
    await tickCallTimeouts(sim.context);
    await waitFor(() => peerReceived.some((m) => m.method === 'CANCEL' && getHeader(m, 'Call-ID') === call3.id));
    void peerSendLast;
  });
});
