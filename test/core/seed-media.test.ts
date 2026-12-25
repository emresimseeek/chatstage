// Unit tests for raster seed media, Messenger thumb sticker, and legacy SVG upgrade.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { FakeClock } from '../../src/core/clock.ts';
import { loadConfig } from '../../src/core/config.ts';
import { createSimServer } from '../../src/core/server.ts';
import { SimStore } from '../../src/core/store.ts';
import type { SimConfig } from '../../src/core/types.ts';
import { SEED_IDS } from '../../seed/index.ts';

const MEDIA_DIR = resolve(import.meta.dirname, '..', '..', 'seed', 'media');
const STICKER_ID = 'sticker_369239263222822';
const LEGACY_SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>', 'utf8');
const USER_SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24"/></svg>', 'utf8');

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function makeConfig(dataDir: string, overrides: Partial<SimConfig> = {}): SimConfig {
  const base = loadConfig({
    CHATSTAGE_MODE: 'local',
    CHATSTAGE_HOST: '127.0.0.1',
    CHATSTAGE_HTTP_PORT: '0',
    CHATSTAGE_DATA: dataDir,
    CHATSTAGE_LOG_REQUESTS: '0',
  });
  return { ...base, enableHttps: false, ...overrides };
}

function seedLegacySvgDb(dbPath: string, serverMode: boolean): { createdAt: number; userSvgHex: string } {
  const store = new SimStore(dbPath);
  const createdAt = Date.parse('2026-01-01T00:00:00.000Z');
  const legacyHex = sha256Hex(LEGACY_SVG);
  const userSvgHex = sha256Hex(USER_SVG);
  try {
    if (serverMode) store.setMeta('server_initialized', '1');
    store.putObject({ id: SEED_IDS.pageId, type: 'Page', fields: { id: SEED_IDS.pageId, name: 'Legacy Page' }, created: createdAt, updated: createdAt, deleted: false });
    store.putObject({ id: SEED_IDS.customerOneId, type: 'User', fields: { id: SEED_IDS.customerOneId, name: 'One', wa_id: '15550100091' }, created: createdAt, updated: createdAt, deleted: false });
    store.putMedia({ id: 'seed_biz_wa', ownerId: SEED_IDS.phoneId, mimeType: 'image/svg+xml', sha256: legacyHex, fileSize: LEGACY_SVG.length, data: LEGACY_SVG, createdAt });
    store.putMedia({ id: 'seed_wa_base_15550100091', ownerId: '15550100091', mimeType: 'image/svg+xml', sha256: legacyHex, fileSize: LEGACY_SVG.length, data: LEGACY_SVG, createdAt });
    store.putMedia({ id: 'seed_wa_img_storefront', ownerId: SEED_IDS.phoneId, mimeType: 'image/svg+xml', sha256: legacyHex, fileSize: LEGACY_SVG.length, data: LEGACY_SVG, createdAt });
    store.putMedia({ id: 'user_upload_svg', ownerId: SEED_IDS.phoneId, mimeType: 'image/svg+xml', sha256: userSvgHex, fileSize: USER_SVG.length, data: USER_SVG, createdAt });
    store.putMedia({ id: 'seed_cat_tote', ownerId: '100000000401', mimeType: 'image/png', sha256: userSvgHex, fileSize: USER_SVG.length, data: USER_SVG, createdAt });
    store.putObject({
      id: 'seed_wa_img_storefront',
      type: 'WhatsAppMedia',
      fields: { id: 'seed_wa_img_storefront', owner_id: SEED_IDS.phoneId, mime_type: 'image/svg+xml', sha256: LEGACY_SVG.toString('base64'), file_size: LEGACY_SVG.length, filename: 'pickup-entrance.svg' },
      created: createdAt,
      updated: createdAt,
      deleted: false,
    });
    store.putObject({
      id: 'wamid.seed_wa_03_1',
      type: 'WhatsAppMessage',
      fields: {
        id: 'wamid.seed_wa_03_1',
        business: SEED_IDS.phoneId,
        contact: '15550100103',
        media: { id: 'seed_wa_img_storefront', url: '/_sim/media/seed_wa_img_storefront', mime_type: 'image/svg+xml', filename: 'pickup-entrance.svg', size: LEGACY_SVG.length },
      },
      created: createdAt,
      updated: createdAt,
      deleted: false,
    });
    return { createdAt, userSvgHex };
  } finally {
    store.close();
  }
}

describe('seed raster media', () => {
  it('keeps committed seed/media assets under 1.5 MB', () => {
    const entries = readdirSync(MEDIA_DIR);
    assert.ok(entries.length >= 23);
    const total = entries.reduce((sum, name) => sum + statSync(join(MEDIA_DIR, name)).size, 0);
    assert.ok(total < 1.5 * 1024 * 1024, `seed/media total ${total} bytes exceeds 1.5 MB`);
  });

  it('serves JPEG seed images and PNG Messenger thumb sticker with accurate hashes', async () => {
    const clock = new FakeClock(Date.parse('2026-12-25T10:00:00.000Z'));
    const server = await createSimServer({ config: makeConfig(':memory:'), dbPath: ':memory:', clock, skipTls: true });
    try {
      const ids = [
        'seed_biz_wa', 'seed_biz_msgr', 'seed_biz_ig',
        'seed_wa_avatar_15550100101', 'seed_msgr_avatar_200000000101', 'seed_ig_avatar_300000000101',
        'seed_wa_img_storefront', 'seed_wa_img_parcel', 'seed_msgr_img_apron', 'seed_msgr_img_gift',
        'seed_ig_img_tote', 'seed_ig_post_1', 'seed_ig_story_1',
        'seed_cat_tote', 'seed_cat_socks', 'seed_cat_mug', 'seed_cat_apron', 'seed_cat_beans', 'seed_cat_tumbler',
        'seed_ad_banner_autumn', 'seed_ad_banner_brew',
      ];
      for (const id of ids) {
        const rec = server.context.store.getMedia(id);
        assert.ok(rec, `missing media ${id}`);
        assert.equal(rec.mimeType, 'image/jpeg', `${id} should be image/jpeg`);
        assert.equal(rec.data[0], 0xff);
        assert.equal(rec.data[1], 0xd8);
        assert.equal(rec.fileSize, rec.data.length);
        assert.equal(rec.sha256, sha256Hex(rec.data));
      }

      const sticker = server.context.store.getMedia(STICKER_ID);
      assert.ok(sticker, 'missing Messenger thumb sticker');
      assert.equal(sticker.mimeType, 'image/png');
      assert.deepEqual([...sticker.data.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

      const base = `http://127.0.0.1:${server.httpPort}`;
      const res = await fetch(`${base}/_sim/messenger/chats/${SEED_IDS.pageId}/900000000011/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'sticker', sticker_id: 369239263222822 }),
      });
      assert.equal(res.status, 201);
      const body = (await res.json()) as { media: { mime_type: string; size: number } };
      assert.equal(body.media.mime_type, 'image/png');
      assert.equal(body.media.size, sticker.fileSize);
    } finally {
      await server.close();
    }
  });

  it('seeds the Messenger thumb sticker in minimal mode too', async () => {
    const prev = process.env.CHATSTAGE_SEED;
    process.env.CHATSTAGE_SEED = 'minimal';
    const server = await createSimServer({ config: makeConfig(':memory:'), dbPath: ':memory:', skipTls: true });
    try {
      const sticker = server.context.store.getMedia(STICKER_ID);
      assert.ok(sticker);
      assert.equal(sticker.mimeType, 'image/png');
    } finally {
      if (prev === undefined) delete process.env.CHATSTAGE_SEED;
      else process.env.CHATSTAGE_SEED = prev;
      await server.close();
    }
  });

  it('upgrades legacy SVG seed media in server mode without touching user media', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chatstage-upgrade-'));
    const dbPath = join(dir, 'chatstage.sqlite');
    const passwordFile = join(dir, 'admin-password.txt');
    writeFileSync(passwordFile, 'test-password-1234', 'utf8');
    const { createdAt, userSvgHex } = seedLegacySvgDb(dbPath, true);
    const server = await createSimServer({
      config: makeConfig(dir, { mode: 'server', passwordFile, publicUrl: 'http://127.0.0.1:4799' }),
      dbPath,
      skipTls: true,
    });
    try {
      const biz = server.context.store.getMedia('seed_biz_wa');
      assert.ok(biz);
      assert.equal(biz.mimeType, 'image/jpeg');
      assert.equal(biz.ownerId, SEED_IDS.phoneId);
      assert.equal(biz.createdAt, createdAt);

      const base = server.context.store.getMedia('seed_wa_base_15550100091');
      assert.equal(base?.mimeType, 'image/jpeg');

      const storefront = server.context.store.getMedia('seed_wa_img_storefront');
      assert.equal(storefront?.mimeType, 'image/jpeg');
      const meta = server.context.store.getObject('seed_wa_img_storefront');
      assert.equal(meta?.fields.mime_type, 'image/jpeg');
      assert.equal(meta?.fields.filename, 'pickup-entrance.jpg');
      assert.equal(meta?.fields.file_size, storefront?.fileSize);

      const msg = server.context.store.getObject('wamid.seed_wa_03_1');
      const msgMedia = msg?.fields.media as Record<string, unknown>;
      assert.equal(msgMedia.mime_type, 'image/jpeg');
      assert.equal(msgMedia.filename, 'pickup-entrance.jpg');
      assert.equal(msgMedia.size, storefront?.fileSize);

      const sticker = server.context.store.getMedia(STICKER_ID);
      assert.equal(sticker?.mimeType, 'image/png');
      assert.deepEqual([...(sticker?.data.subarray(0, 4) ?? [])], [0x89, 0x50, 0x4e, 0x47]);

      // User-uploaded SVG and custom non-SVG replacement remain untouched.
      const userUpload = server.context.store.getMedia('user_upload_svg');
      assert.equal(userUpload?.mimeType, 'image/svg+xml');
      assert.equal(userUpload?.sha256, userSvgHex);
      const customCatalog = server.context.store.getMedia('seed_cat_tote');
      assert.equal(customCatalog?.mimeType, 'image/png');
      assert.equal(customCatalog?.sha256, userSvgHex);
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
