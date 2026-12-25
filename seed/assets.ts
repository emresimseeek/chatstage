// Deterministic raster seed assets loaded from seed/media/ (rendered from scripts/seed-media-svg.ts
// via scripts/render-seed-media.ts using headless Chromium CDP) plus playable WAV voice clips.
// Zero runtime dependencies or external fetches.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimContext } from '../src/core/types.ts';

export type SceneKind =
  | 'storefront'
  | 'parcel'
  | 'tote'
  | 'mug'
  | 'beans'
  | 'apron'
  | 'tumbler'
  | 'giftwrap'
  | 'socks'
  | 'ig_post'
  | 'ig_story'
  | 'banner_autumn'
  | 'banner_brew';

export interface SeedAsset {
  filename: string;
  mimeType: string;
  data: Buffer;
  sha256: string;
}

const PORTRAIT_COUNT = 6;
const MEDIA_DIR = join(import.meta.dirname, 'media');
const assetCache = new Map<string, SeedAsset>();

function loadSeedAsset(filename: string, mimeType: string): SeedAsset {
  const cached = assetCache.get(filename);
  if (cached) return cached;
  const data = readFileSync(join(MEDIA_DIR, filename));
  const sha256 = createHash('sha256').update(data).digest('hex');
  const asset: SeedAsset = { filename, mimeType, data, sha256 };
  assetCache.set(filename, asset);
  return asset;
}

export function loadPortraitAsset(index: number): SeedAsset {
  const safe = Math.abs(Math.floor(index)) % PORTRAIT_COUNT;
  return loadSeedAsset(`portrait_${safe}.jpg`, 'image/jpeg');
}

export function loadBusinessLogoAsset(kind: 'whatsapp' | 'messenger' | 'instagram'): SeedAsset {
  return loadSeedAsset(`biz_${kind}.jpg`, 'image/jpeg');
}

export function loadSceneAsset(scene: SceneKind): SeedAsset {
  return loadSeedAsset(`${scene}.jpg`, 'image/jpeg');
}

export function loadStickerAsset(stickerId: number): SeedAsset {
  return loadSeedAsset(`sticker_${stickerId}.png`, 'image/png');
}

/**
 * Generates a short deterministic 16-bit PCM mono 8 kHz WAV file with a soft cadence envelope.
 * Browser-playable via <audio> without any external codec or dependency.
 */
export function generateVoiceWav(durationSec = 2.4, seedOffset = 0): Buffer {
  const sampleRate = 8000;
  const numSamples = Math.max(1600, Math.round(sampleRate * durationSec));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  const baseFreq = 210 + (seedOffset % 5) * 24;
  const syllables = 5 + (seedOffset % 3);
  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const progress = t / durationSec;
    const globalEnv = Math.sin(Math.min(1, progress / 0.08) * (Math.PI / 2))
      * Math.sin(Math.min(1, (1 - progress) / 0.12) * (Math.PI / 2));
    const cadence = Math.max(0, Math.sin(progress * Math.PI * syllables));
    const env = globalEnv * (0.25 + 0.75 * cadence * cadence);
    const freq = baseFreq + 22 * Math.sin(2 * Math.PI * 1.4 * t + seedOffset);
    const wave =
      0.55 * Math.sin(2 * Math.PI * freq * t)
      + 0.25 * Math.sin(2 * Math.PI * (freq * 1.5) * t)
      + 0.12 * Math.sin(2 * Math.PI * (freq * 2.0) * t);
    const sample = Math.max(-1, Math.min(1, wave * env * 0.48));
    buf.writeInt16LE(Math.round(sample * 32767), 44 + i * 2);
  }
  return buf;
}

export function putSeedMedia(
  ctx: SimContext,
  id: string,
  ownerId: string,
  mimeType: string,
  data: Buffer,
): string {
  const existing = ctx.store.getMedia(id);
  if (existing) {
    // Upgrade legacy SVG-seeded entries in place without touching user-uploaded or custom media.
    if (existing.mimeType === 'image/svg+xml' && mimeType !== 'image/svg+xml') {
      const sha256 = createHash('sha256').update(data).digest('hex');
      ctx.store.updateMediaData(id, mimeType, sha256, data.length, data);
    }
    return `/_sim/media/${id}`;
  }
  const sha256 = createHash('sha256').update(data).digest('hex');
  ctx.store.putMedia({
    id,
    ownerId,
    mimeType,
    sha256,
    fileSize: data.length,
    data,
    createdAt: ctx.clock.nowMs(),
  });
  return `/_sim/media/${id}`;
}

export function upgradeSeedSvgMedia(ctx: SimContext, id: string, asset: SeedAsset): boolean {
  const existing = ctx.store.getMedia(id);
  if (!existing || existing.mimeType !== 'image/svg+xml') return false;
  return ctx.store.updateMediaData(id, asset.mimeType, asset.sha256, asset.data.length, asset.data);
}

export function putSeedPortrait(ctx: SimContext, id: string, ownerId: string, index: number): string {
  const asset = loadPortraitAsset(index);
  return putSeedMedia(ctx, id, ownerId, asset.mimeType, asset.data);
}

export function putSeedBusinessLogo(
  ctx: SimContext,
  id: string,
  ownerId: string,
  kind: 'whatsapp' | 'messenger' | 'instagram',
): string {
  const asset = loadBusinessLogoAsset(kind);
  return putSeedMedia(ctx, id, ownerId, asset.mimeType, asset.data);
}

export function putSeedScene(ctx: SimContext, id: string, ownerId: string, scene: SceneKind): string {
  const asset = loadSceneAsset(scene);
  return putSeedMedia(ctx, id, ownerId, asset.mimeType, asset.data);
}

export function putSeedSticker(ctx: SimContext, ownerId: string, stickerId: number): string {
  const asset = loadStickerAsset(stickerId);
  return putSeedMedia(ctx, `sticker_${stickerId}`, ownerId, asset.mimeType, asset.data);
}
