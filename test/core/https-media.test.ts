// The local HTTPS port serves the media addresses that webhooks carry, and nothing else of the control API;
// an Instagram account is subscribed through its linked Page with Facebook Login.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig } from '../../src/core/config.ts';
import { coversInstagramField } from '../../src/core/instagram-fields.ts';
import { createSimServer } from '../../src/core/server.ts';
import { SEED_IDS } from '../../seed/index.ts';

function httpsStatus(port: number, ca: string, method: string, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, ca, method, path }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('local HTTPS port', () => {
  it('serves media and refuses the rest of the control API', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chatstage-https-'));
    const config = loadConfig({
      CHATSTAGE_MODE: 'local', CHATSTAGE_HOST: '127.0.0.1', CHATSTAGE_HTTP_PORT: '0', CHATSTAGE_HTTPS_PORT: '0',
      CHATSTAGE_HTTPS_ENABLED: '1', CHATSTAGE_DATA: dir, CHATSTAGE_LOG_REQUESTS: '0',
    });
    const server = await createSimServer({ config });
    try {
      server.context.store.putMedia({
        id: 'med-local-1', ownerId: SEED_IDS.wabaId, mimeType: 'text/plain',
        sha256: 'abc', fileSize: 2, data: Buffer.from('ok'), createdAt: Date.now(),
      });
      const media = await httpsStatus(server.httpsPort, server.caPem ?? '', 'GET', '/_sim/media/med-local-1');
      assert.equal(media.status, 200);
      assert.equal(media.body, 'ok');
      for (const [method, path] of [['GET', '/_sim/health'], ['POST', '/_sim/auth/login'], ['POST', '/_sim/media/med-local-1/sign']] as const) {
        const other = await httpsStatus(server.httpsPort, server.caPem ?? '', method, path);
        assert.equal(other.status, 400, `${method} ${path} must not reach the control API`);
      }
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Instagram fields through the linked Page', () => {
  it('knows the Page names of read receipts and edits', () => {
    assert.equal(coversInstagramField(['message_reads'], 'messaging_seen', true), true);
    assert.equal(coversInstagramField(['message_edits'], 'message_edit', true), true);
    assert.equal(coversInstagramField(['messages'], 'messages', true), true);
    assert.equal(coversInstagramField(['message_reads'], 'messaging_seen', false), false);
    assert.equal(coversInstagramField(['messages'], 'messaging_seen', true), false);
  });
});
