import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSimServer } from '../../src/core/server.ts';
import { SEED_IDS, SEED_SECRETS } from '../../seed/index.ts';

async function withServer(fn: (baseUrl: string, srv: Awaited<ReturnType<typeof createSimServer>>) => Promise<void>): Promise<void> {
  const srv = await createSimServer({
    dbPath: ':memory:',
    skipTls: true,
    config: { mode: 'local', httpPort: 0, enableHttps: false, logRequests: false },
  });
  try {
    await fn(`http://127.0.0.1:${srv.httpPort}`, srv);
  } finally {
    await srv.close();
  }
}

describe('GET /_sim/activity', () => {
  it('records outbound Graph calls without storing tokens or secrets and includes refused calls', async () => {
    await withServer(async (base, srv) => {
      const events: Array<{ type: string; data: Record<string, unknown> }> = [];
      srv.context.events.subscribe((ev) => {
        if (ev.type === 'activity.changed') events.push({ type: ev.type, data: ev.data });
      });

      const recipient = '15550100091';
      // Valid WhatsApp message send with access_token in body
      const okRes = await fetch(`${base}/v21.0/${SEED_IDS.phoneId}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${SEED_SECRETS.systemToken}`,
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: recipient,
          type: 'text',
          text: { body: 'hi there' },
          access_token: SEED_SECRETS.systemToken,
        }),
      });
      assert.equal(okRes.status, 200);

      // Refused call (missing text body -> 400)
      const badRes = await fetch(`${base}/v21.0/${SEED_IDS.phoneId}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${SEED_SECRETS.systemToken}`,
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: recipient,
          type: 'text',
        }),
      });
      assert.equal(badRes.status, 400);

      await new Promise<void>((r) => queueMicrotask(r));

      const actRes = await fetch(`${base}/_sim/activity?channel=whatsapp&business=${SEED_IDS.phoneId}&contact=${recipient}`);
      assert.equal(actRes.status, 200);
      const act = await actRes.json() as {
        data: Array<{ id: string; direction: string; kind: string; state: string; http_status: number | null; request: Record<string, unknown> | null }>;
        next: string | null;
      };
      assert.ok(act.data.length >= 2);
      assert.ok(act.data.some((row) => row.direction === 'from_app' && row.state === 'ok' && row.kind === 'text'));
      assert.ok(act.data.some((row) => row.direction === 'from_app' && row.state === 'failed' && row.http_status === 400));

      // Secret token must never be stored
      const rawJson = JSON.stringify(act);
      assert.ok(!rawJson.includes(SEED_SECRETS.systemToken));

      // Event emitted
      assert.ok(events.some((e) => e.data.channel === 'whatsapp' && e.data.business === SEED_IDS.phoneId && e.data.contact === recipient));
    });
  });

  it('strips hub.verify_token from recorded activity paths', async () => {
    await withServer(async (base, srv) => {
      const contact = '15550100091';
      const secret = 'verify-secret-value-123';
      srv.context.store.putWebhookDelivery({
        id: 'wh_secret_test',
        appId: SEED_IDS.appId,
        object: 'whatsapp_business_account',
        objectId: SEED_IDS.wabaId,
        field: 'messages',
        callbackUrl: `https://example.test/webhook?hub.verify_token=${secret}&ok=1`,
        payload: JSON.stringify({
          object: 'whatsapp_business_account',
          entry: [{ id: SEED_IDS.wabaId, changes: [{ field: 'messages', value: { metadata: { phone_number_id: SEED_IDS.phoneId }, messages: [{ from: contact, type: 'text', text: { body: 'ping' } }] } }] }],
        }),
        signature: 'sha256=deadbeef',
        attempt: 1,
        status: 'delivered',
        httpStatus: 200,
        error: null,
        nextRetryAt: null,
        createdAt: 1000,
        updatedAt: 1001,
      });

      const actRes = await fetch(`${base}/_sim/activity?channel=whatsapp&business=${SEED_IDS.phoneId}&contact=${contact}`);
      assert.equal(actRes.status, 200);
      const act = await actRes.json() as { data: Array<{ id: string; path: string | null }> };
      const row = act.data.find((r) => r.id === 'wh:wh_secret_test');
      assert.ok(row);
      assert.equal(row.path, 'https://example.test/webhook?ok=1');
      assert.ok(!JSON.stringify(act).includes(secret));
    });
  });

  it('caps activity_log at 2000 rows and returns 400 for missing params', async () => {
    await withServer(async (base, srv) => {
      const badRes = await fetch(`${base}/_sim/activity?channel=whatsapp`);
      assert.equal(badRes.status, 400);

      for (let i = 0; i < 2005; i += 1) {
        srv.context.store.appendActivity({
          id: `act_test_${String(i).padStart(5, '0')}`,
          channel: 'whatsapp',
          business: SEED_IDS.phoneId,
          contact: '15550100091',
          direction: 'from_app',
          kind: 'text',
          at: 1000 + i,
          field: null,
          method: 'POST',
          path: `/${SEED_IDS.phoneId}/messages`,
          http_status: 200,
          duration_ms: 1,
          attempts: 1,
          state: 'ok',
          error: null,
          request: null,
          response: null,
          delivery_id: null,
        }, 2000);
      }
      const rows = srv.context.store.listActivityForConversation('whatsapp', SEED_IDS.phoneId, '15550100091', 2500);
      assert.equal(rows.length, 2000);
      assert.equal(rows[rows.length - 1]!.id, 'act_test_00005');
    });
  });

  it('includes skipped webhook entries when nothing is connected', async () => {
    await withServer(async (base) => {
      const contact = '15550100091';
      await fetch(`${base}/_sim/whatsapp/chats/${SEED_IDS.phoneId}/${contact}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'text', text: 'nobody listening' }),
      });

      const actRes = await fetch(`${base}/_sim/activity?channel=whatsapp&business=${SEED_IDS.phoneId}&contact=${contact}`);
      assert.equal(actRes.status, 200);
      const act = await actRes.json() as { data: Array<{ direction: string; state: string; error: string | null }> };
      assert.ok(act.data.some((row) => row.direction === 'to_app' && row.state === 'skipped' && Boolean(row.error)));
    });
  });
});
