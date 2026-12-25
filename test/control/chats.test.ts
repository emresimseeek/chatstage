import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSimServer } from '../../src/core/server.ts';
import { SEED_IDS } from '../../seed/index.ts';

async function withServer(fn: (baseUrl: string) => Promise<void>): Promise<void> {
  const srv = await createSimServer({
    dbPath: ':memory:',
    skipTls: true,
    config: { mode: 'local', httpPort: 0, enableHttps: false, logRequests: false },
  });
  try {
    await fn(`http://127.0.0.1:${srv.httpPort}`);
  } finally {
    await srv.close();
  }
}

describe('GET /_sim/chats', () => {
  it('merges WhatsApp, Messenger and Instagram with newest message first and silent contacts after by name', async () => {
    await withServer(async (base) => {
      // Create a silent contact that never wrote
      const silentRes = await fetch(`${base}/_sim/whatsapp/contacts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Zara Silent', handle: '+15550199999' }),
      });
      assert.equal(silentRes.status, 201);
      const silent = await silentRes.json() as { id: string };

      const alphaRes = await fetch(`${base}/_sim/messenger/contacts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Alpha Silent' }),
      });
      assert.equal(alphaRes.status, 201);

      // Send a message on WhatsApp and a newer one on Instagram
      const waContact = SEED_IDS.customerOneId;
      await fetch(`${base}/_sim/whatsapp/chats/${SEED_IDS.phoneId}/${waContact}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'text', text: 'hello whatsapp' }),
      });

      const igRes = await fetch(`${base}/_sim/instagram/contacts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Ig Customer', handle: 'ig_cust' }),
      });
      const igContact = await igRes.json() as { id: string };
      await fetch(`${base}/_sim/instagram/chats/${SEED_IDS.igUserId}/${igContact.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'text', text: 'hello instagram' }),
      });

      const listRes = await fetch(`${base}/_sim/chats?limit=50`);
      assert.equal(listRes.status, 200);
      const body = await listRes.json() as {
        data: Array<{ channel: string; business: { id: string; name: string }; contact: { id: string; name: string; handle: string; picture: string }; last: { type: string; text: string; at: number; from: string } | null; unread: number }>;
        next: string | null;
      };
      assert.ok(body.data.length >= 4);

      const withMsg = body.data.filter((r) => r.last !== null);
      const withoutMsg = body.data.filter((r) => r.last === null);
      assert.equal(body.data.indexOf(withMsg[0]!), 0);
      assert.ok(body.data.findIndex((r) => r.last === null) > body.data.findIndex((r) => r.last !== null));
      assert.equal(withMsg[0]!.last!.text, 'hello instagram');
      assert.equal(withMsg[0]!.channel, 'instagram');
      assert.equal(withMsg[0]!.last!.from, 'customer');

      // Check silent contacts sorted by name
      const names = withoutMsg.map((r) => r.contact.name);
      const alphaIdx = names.indexOf('Alpha Silent');
      const zaraIdx = names.indexOf('Zara Silent');
      assert.ok(alphaIdx >= 0 && zaraIdx >= 0 && alphaIdx < zaraIdx);
      assert.ok(withoutMsg.some((r) => r.contact.id === silent.id));

      // Filter by channel and query
      const filteredRes = await fetch(`${base}/_sim/chats?channel=whatsapp&q=hello`);
      assert.equal(filteredRes.status, 200);
      const filtered = await filteredRes.json() as { data: Array<{ channel: string; last: { text: string } | null }> };
      assert.equal(filtered.data.length, 1);
      assert.equal(filtered.data[0]!.channel, 'whatsapp');
      assert.equal(filtered.data[0]!.last!.text, 'hello whatsapp');

      // Invalid channel returns 400
      const badRes = await fetch(`${base}/_sim/chats?channel=telegram`);
      assert.equal(badRes.status, 400);
    });
  });

  it('paginates with limit and cursor', async () => {
    await withServer(async (base) => {
      const firstRes = await fetch(`${base}/_sim/chats?limit=1`);
      assert.equal(firstRes.status, 200);
      const first = await firstRes.json() as { data: unknown[]; next: string | null };
      assert.equal(first.data.length, 1);
      assert.ok(first.next !== null);

      const secondRes = await fetch(`${base}/_sim/chats?limit=1&cursor=${encodeURIComponent(first.next!)}`);
      assert.equal(secondRes.status, 200);
      const second = await secondRes.json() as { data: unknown[]; next: string | null };
      assert.equal(second.data.length, 1);
    });
  });
});
