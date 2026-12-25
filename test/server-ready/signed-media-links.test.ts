// Server-mode tests for signed outward media URLs on Messenger, Instagram, and profile pictures.
// Uses FakeClock, temp directories, and injected webhook transport (no network, no sleep).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { createSimServer, type SimServerInstance } from '../../src/core/server.ts';
import { toRelativeSimMediaUrl } from '../../src/core/url.ts';
import type { WebhookTransport } from '../../src/core/webhooks.ts';
import { SEED_IDS } from '../../seed/index.ts';

interface HttpRes {
  status: number;
  body: Buffer;
  text: string;
  headers: Record<string, string | string[] | undefined>;
}

function sendHttp(
  port: number,
  method: string,
  path: string,
  options: { headers?: Record<string, string>; body?: string } = {},
): Promise<HttpRes> {
  return new Promise((resolve, reject) => {
    const bodyBuf = options.body !== undefined ? Buffer.from(options.body, 'utf8') : undefined;
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (bodyBuf && !headers['Content-Length'] && !headers['content-length']) {
      headers['Content-Length'] = String(bodyBuf.byteLength);
    }
    const req = httpRequest({ hostname: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        resolve({ status: res.statusCode ?? 0, body, text: body.toString('utf8'), headers: res.headers });
      });
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function relativeRequestTarget(absUrl: string): string {
  const parsed = new URL(absUrl);
  return `${parsed.pathname}${parsed.search}`;
}

function mutateSig(absUrl: string): string {
  const parsed = new URL(absUrl);
  const sig = parsed.searchParams.get('sig') ?? '';
  const flipped = sig.endsWith('A') ? `${sig.slice(0, -1)}B` : `${sig.slice(0, -1)}A`;
  parsed.searchParams.set('sig', flipped);
  return `${parsed.pathname}${parsed.search}`;
}

function barePath(absUrl: string): string {
  return new URL(absUrl).pathname;
}

describe('server mode signed outward media URLs', () => {
  it('strips exp and sig in toRelativeSimMediaUrl when apps send signed URLs back', () => {
    assert.equal(
      toRelativeSimMediaUrl('https://public.example.invalid/_sim/media/m123?exp=1700000000&sig=abc_123'),
      '/_sim/media/m123',
    );
    assert.equal(
      toRelativeSimMediaUrl('/_sim/media/m123?foo=bar&exp=1700000000&sig=abc_123#frag'),
      '/_sim/media/m123?foo=bar#frag',
    );
    assert.equal(
      toRelativeSimMediaUrl('https://cdn.example.invalid/image.png?exp=1&sig=2'),
      'https://cdn.example.invalid/image.png?exp=1&sig=2',
    );
  });

  it('signs Messenger/Instagram webhook media, story reply, and profile pictures and rejects tampered/expired/bare URLs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chatstage-signed-media-'));
    const pwPath = join(dir, 'pw.txt');
    const keyPath = join(dir, 'key.txt');
    const password = 'server-media-password-12345';
    const controlKey = 'server-media-control-key-12345';
    writeFileSync(pwPath, password, 'utf8');
    writeFileSync(keyPath, controlKey, 'utf8');

    const clock = new FakeClock(1_760_000_000_000);
    const deliveries: Array<{ payload: Record<string, unknown> }> = [];
    const transport: WebhookTransport = async (req) => {
      deliveries.push({ payload: JSON.parse(req.body ?? '{}') as Record<string, unknown> });
      return { status: 200, body: 'ok', error: null };
    };

    const cfg = loadConfig({
      CHATSTAGE_MODE: 'server',
      CHATSTAGE_HTTP_PORT: '0',
      CHATSTAGE_DATA: dir,
      CHATSTAGE_PASSWORD_FILE: pwPath,
      CHATSTAGE_CONTROL_KEY_FILE: keyPath,
      CHATSTAGE_PUBLIC_URL: 'https://public.example.invalid',
      CHATSTAGE_OUTBOUND_HOSTS: 'hooks.example.invalid',
      CHATSTAGE_LOG_REQUESTS: '0',
    });

    const srv: SimServerInstance = await createSimServer({
      config: cfg,
      dbPath: join(dir, 's.sqlite'),
      clock,
      webhookTransport: transport,
    });

    try {
      const port = srv.httpPort;
      const authHeaders = {
        Host: 'public.example.invalid',
        Authorization: `Bearer ${controlKey}`,
        'Content-Type': 'application/json',
      };

      const secretsRes = await sendHttp(port, 'GET', '/_sim/secrets', { headers: authHeaders });
      assert.equal(secretsRes.status, 200);
      const secrets = JSON.parse(secretsRes.text) as { tokens: { page: string; user: string } };
      const pageToken = secrets.tokens.page;

      // Subscribe the app to page and instagram webhooks.
      srv.context.store.putSubscription({
        appId: SEED_IDS.appId,
        object: 'page',
        callbackUrl: 'https://hooks.example.invalid/messenger',
        verifyToken: 'vt-msg',
        fields: ['messages', 'message_echoes'],
        active: true,
        updatedAt: clock.nowMs(),
      });
      srv.context.store.putSubscription({
        appId: SEED_IDS.appId,
        object: 'instagram',
        callbackUrl: 'https://hooks.example.invalid/instagram',
        verifyToken: 'vt-ig',
        fields: ['messages', 'message_echoes'],
        active: true,
        updatedAt: clock.nowMs(),
      });
      srv.context.store.putSubscribedApp({
        objectId: SEED_IDS.pageId,
        appId: SEED_IDS.appId,
        subscribedFields: ['messages', 'message_echoes'],
        updatedAt: clock.nowMs(),
      });
      srv.context.store.putSubscribedApp({
        objectId: SEED_IDS.igUserId,
        appId: SEED_IDS.appId,
        subscribedFields: ['messages', 'message_echoes'],
        updatedAt: clock.nowMs(),
      });

      const imgBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
      const fileBytes = Buffer.from('PDF-stub-bytes-for-signed-media', 'utf8');
      const voiceBytes = Buffer.from('OGG-voice-bytes-for-signed-media', 'utf8');
      const storyBytes = Buffer.from('STORY-reply-bytes-for-signed-media', 'utf8');
      const profileBytes = Buffer.from('PROFILE-pic-bytes-for-signed-media', 'utf8');

      // Seed a story media blob and profile picture blob in store.
      srv.context.store.putMedia({
        id: 'story_test_blob',
        ownerId: SEED_IDS.igUserId,
        mimeType: 'image/jpeg',
        sha256: 'story_sha',
        fileSize: storyBytes.length,
        data: storyBytes,
        createdAt: clock.nowMs(),
      });
      srv.context.store.putMedia({
        id: 'profile_test_blob',
        ownerId: SEED_IDS.pageId,
        mimeType: 'image/png',
        sha256: 'profile_sha',
        fileSize: profileBytes.length,
        data: profileBytes,
        createdAt: clock.nowMs(),
      });

      const msgUser = srv.context.store.getObject('psid_test_1') ?? {
        id: 'psid_test_1',
        type: 'User',
        fields: { id: 'psid_test_1', name: 'Sample Person', profile_pic: '/_sim/media/profile_test_blob' },
        created: clock.nowMs(),
        updated: clock.nowMs(),
        deleted: false,
      };
      srv.context.store.putObject({
        ...msgUser,
        fields: { ...msgUser.fields, profile_pic: '/_sim/media/profile_test_blob' },
        updated: clock.nowMs(),
      });

      const sendAndGetLastWebhookUrl = async (path: string, body: Record<string, unknown>, pick: (msg: Record<string, unknown>) => string): Promise<string> => {
        const before = deliveries.length;
        const res = await sendHttp(port, 'POST', path, { headers: authHeaders, body: JSON.stringify(body) });
        assert.ok(res.status >= 200 && res.status < 300, `expected 2xx from ${path}, got ${res.status}: ${res.text}`);
        assert.ok(deliveries.length > before, `expected webhook delivery for ${path}`);
        const payload = deliveries[deliveries.length - 1]!.payload;
        const entry = (payload.entry as Array<Record<string, unknown>>)[0]!;
        const messaging = (entry.messaging as Array<Record<string, unknown>>)[0]!;
        const message = messaging.message as Record<string, unknown>;
        return pick(message);
      };

      const firstAttachmentUrl = (msg: Record<string, unknown>): string => {
        const atts = msg.attachments as Array<{ payload: { url: string } }>;
        return atts[0]!.payload.url;
      };

      // 1. Messenger customer picture
      const msgPicUrl = await sendAndGetLastWebhookUrl(
        `/_sim/messenger/chats/${SEED_IDS.pageId}/psid_test_1/messages`,
        { type: 'image', media: { data_base64: imgBytes.toString('base64'), mime_type: 'image/png', filename: 'p.png' } },
        firstAttachmentUrl,
      );
      // 2. Messenger file
      const msgFileUrl = await sendAndGetLastWebhookUrl(
        `/_sim/messenger/chats/${SEED_IDS.pageId}/psid_test_1/messages`,
        { type: 'file', media: { data_base64: fileBytes.toString('base64'), mime_type: 'application/pdf', filename: 'f.pdf' } },
        firstAttachmentUrl,
      );
      // 3. Messenger voice note
      const msgVoiceUrl = await sendAndGetLastWebhookUrl(
        `/_sim/messenger/chats/${SEED_IDS.pageId}/psid_test_1/messages`,
        { type: 'audio', media: { data_base64: voiceBytes.toString('base64'), mime_type: 'audio/ogg', filename: 'v.ogg' } },
        firstAttachmentUrl,
      );
      // 4. Instagram customer picture
      const igPicUrl = await sendAndGetLastWebhookUrl(
        `/_sim/instagram/chats/${SEED_IDS.igUserId}/igsid_test_1/messages`,
        { type: 'image', media: { data_base64: imgBytes.toString('base64'), mime_type: 'image/png', filename: 'ig.png' } },
        firstAttachmentUrl,
      );
      // 5. Instagram story reply
      const igStoryReplyUrl = await sendAndGetLastWebhookUrl(
        '/_sim/instagram/story-reply',
        { business: SEED_IDS.igUserId, contact: 'igsid_test_1', text: 'Nice story', url: '/_sim/media/story_test_blob' },
        (msg) => ((msg.reply_to as { story: { url: string } }).story.url),
      );
      // 6. Profile picture via Graph API
      const profileRes = await sendHttp(
        port,
        'GET',
        `/psid_test_1?fields=profile_pic&access_token=${encodeURIComponent(pageToken)}`,
        { headers: { Host: 'public.example.invalid' } },
      );
      assert.equal(profileRes.status, 200, profileRes.text);
      const profilePicUrl = (JSON.parse(profileRes.text) as { profile_pic: string }).profile_pic;

      const cases: Array<[string, string, Buffer]> = [
        ['messenger image', msgPicUrl, imgBytes],
        ['messenger file', msgFileUrl, fileBytes],
        ['messenger voice', msgVoiceUrl, voiceBytes],
        ['instagram image', igPicUrl, imgBytes],
        ['instagram story reply', igStoryReplyUrl, storyBytes],
        ['profile pic', profilePicUrl, profileBytes],
      ];

      for (const [label, url, expectedBytes] of cases) {
        const parsed = new URL(url);
        assert.ok(parsed.searchParams.has('exp'), `${label}: missing exp in ${url}`);
        assert.ok(parsed.searchParams.has('sig'), `${label}: missing sig in ${url}`);

        // Download with NO auth headers or cookies.
        const okRes = await sendHttp(port, 'GET', relativeRequestTarget(url), {
          headers: { Host: 'public.example.invalid' },
        });
        assert.equal(okRes.status, 200, `${label}: expected 200, got ${okRes.status}`);
        assert.deepEqual(okRes.body, expectedBytes, `${label}: bytes mismatch`);

        // Changed sig -> 401
        const badSigRes = await sendHttp(port, 'GET', mutateSig(url), {
          headers: { Host: 'public.example.invalid' },
        });
        assert.equal(badSigRes.status, 401, `${label}: changed sig must return 401`);

        // Bare unsigned address -> 401
        const bareRes = await sendHttp(port, 'GET', barePath(url), {
          headers: { Host: 'public.example.invalid' },
        });
        assert.equal(bareRes.status, 401, `${label}: bare URL must return 401`);
      }

      // Advance controlled clock past 7-day expiry -> 401
      clock.advanceMs(7 * 24 * 60 * 60 * 1000 + 1000);
      const expiredRes = await sendHttp(port, 'GET', relativeRequestTarget(msgPicUrl), {
        headers: { Host: 'public.example.invalid' },
      });
      assert.equal(expiredRes.status, 401, 'expired signed URL must return 401');
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
