// Seed data for Messenger: built-in like sticker, business portrait, 6 invented customers (3 TR, 3 EN)
// with raster portraits and realistic chats spread over the last two days (full mode only). Dispatches zero webhooks.
import {
  generateVoiceWav,
  loadBusinessLogoAsset,
  loadPortraitAsset,
  loadSceneAsset,
  putSeedBusinessLogo,
  putSeedMedia,
  putSeedPortrait,
  putSeedSticker,
  upgradeSeedSvgMedia,
} from '../../../seed/assets.ts';
import { isMinimalSeed } from '../../../seed/mode.ts';
import type { SimContext } from '../../core/types.ts';
import { getMessage, getOrCreateContact, getOrCreateThread, saveMessage, saveThread } from './state.ts';
import { LIKE_STICKER_ID, MESSENGER_LIMITS, type MessengerMessageRecord, type StoredMediaInfo } from './types.ts';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

interface MsgrCustomerSeed {
  id: string;
  firstName: string;
  lastName: string;
  locale: string;
  portraitIdx: number;
}

const MSGR_CUSTOMERS: readonly MsgrCustomerSeed[] = [
  { id: '200000000101', firstName: 'Müzeyyen', lastName: 'Karaismailoğlu', locale: 'tr_TR', portraitIdx: 3 },
  { id: '200000000102', firstName: 'Lucas', lastName: 'Bennett', locale: 'en_US', portraitIdx: 1 },
  { id: '200000000103', firstName: 'Kerem', lastName: 'Aydın', locale: 'tr_TR', portraitIdx: 4 },
  { id: '200000000104', firstName: 'Hannah', lastName: 'Brooks', locale: 'en_GB', portraitIdx: 0 },
  { id: '200000000105', firstName: 'Zeynep', lastName: 'Arslan', locale: 'tr_TR', portraitIdx: 2 },
  { id: '200000000106', firstName: 'Noah', lastName: 'Patel', locale: 'en_US', portraitIdx: 5 },
];

function storeMsgrMedia(
  ctx: SimContext,
  id: string,
  pageId: string,
  mimeType: string,
  data: Buffer,
  filename: string,
  opts?: { caption?: string; voice?: boolean },
): StoredMediaInfo {
  const url = putSeedMedia(ctx, id, pageId, mimeType, data);
  return {
    id,
    url,
    mime_type: mimeType,
    filename,
    size: data.length,
    ...(opts?.caption ? { caption: opts.caption } : {}),
    ...(opts?.voice ? { voice: true } : {}),
  };
}

function addMessage(
  ctx: SimContext,
  threadId: string,
  pageId: string,
  contactId: string,
  msg: Omit<MessengerMessageRecord, 'thread_id' | 'page_id' | 'contact_id' | 'platform' | 'edited' | 'edit_count' | 'unsent'>,
): void {
  saveMessage(ctx, {
    ...msg,
    thread_id: threadId,
    page_id: pageId,
    contact_id: contactId,
    platform: 'messenger',
    edited: false,
    edit_count: 0,
    unsent: false,
  });
}

function finalizeThread(
  ctx: SimContext,
  pageId: string,
  contactId: string,
  lastMsgAt: number,
  lastInboundAt: number,
  unread: number,
  readWatermark: number,
): void {
  const thread = getOrCreateThread(ctx, pageId, contactId, 'messenger');
  thread.updated_at = lastMsgAt;
  thread.last_customer_message_at = lastInboundAt;
  thread.window_open_until = lastInboundAt + MESSENGER_LIMITS.standardWindowMs;
  thread.unread = unread;
  thread.delivery_watermark = lastMsgAt;
  thread.read_watermark = readWatermark;
  saveThread(ctx, thread);
}

function seedFirstThree(
  ctx: SimContext,
  pageId: string,
  now: number,
  apronMedia: StoredMediaInfo,
  voiceMedia: StoredMediaInfo,
): void {
  // 1. Müzeyyen Karaismailoğlu (TR) — recent, unread=1, image, reply, reaction
  const t1 = getOrCreateThread(ctx, pageId, '200000000101', 'messenger');
  addMessage(ctx, t1.id, pageId, '200000000101', {
    id: 'm_seed_msgr_01_1', direction: 'in', type: 'image', at: now - 48 * MIN,
    media: apronMedia, text: 'Bu önlükten hafta sonu için 3 adet alabilir miyim?', reactions: [],
  });
  addMessage(ctx, t1.id, pageId, '200000000101', {
    id: 'm_seed_msgr_01_2', direction: 'out', type: 'text', at: now - 36 * MIN,
    text: 'Merhaba Müzeyyen Hanım, evet depoda 5 adet kaldı. Sizin adınıza 3 adet ayırabiliriz.',
    reply_to: 'm_seed_msgr_01_1', reactions: [{ by: 'customer', emoji: '❤️', reaction: 'love', at: now - 30 * MIN }],
    status: 'read',
  });
  addMessage(ctx, t1.id, pageId, '200000000101', {
    id: 'm_seed_msgr_01_3', direction: 'in', type: 'text', at: now - 18 * MIN,
    text: 'Süper, cumartesi sabah uğrayıp ödemesini yapacağım.', reactions: [],
  });
  finalizeThread(ctx, pageId, '200000000101', now - 18 * MIN, now - 18 * MIN, 1, now - 36 * MIN);

  // 2. Lucas Bennett (EN) — ~2h ago, voice message, read marks
  const t2 = getOrCreateThread(ctx, pageId, '200000000102', 'messenger');
  addMessage(ctx, t2.id, pageId, '200000000102', {
    id: 'm_seed_msgr_02_1', direction: 'in', type: 'text', at: now - 2 * HOUR - 30 * MIN,
    text: 'Hey, are the canvas tote bags available in natural ecru at the shop today?', reactions: [],
  });
  addMessage(ctx, t2.id, pageId, '200000000102', {
    id: 'm_seed_msgr_02_2', direction: 'out', type: 'text', at: now - 2 * HOUR - 22 * MIN,
    text: 'Hi Lucas! Yes, we restocked the natural ecru totes this morning.', reactions: [], status: 'read',
  });
  addMessage(ctx, t2.id, pageId, '200000000102', {
    id: 'm_seed_msgr_02_3', direction: 'in', type: 'audio', at: now - 2 * HOUR - 10 * MIN,
    media: voiceMedia, reactions: [],
  });
  addMessage(ctx, t2.id, pageId, '200000000102', {
    id: 'm_seed_msgr_02_4', direction: 'out', type: 'text', at: now - 2 * HOUR - 2 * MIN,
    text: 'No problem at all, we put one aside behind the register for you.', reactions: [], status: 'delivered',
  });
  finalizeThread(ctx, pageId, '200000000102', now - 2 * HOUR - 2 * MIN, now - 2 * HOUR - 10 * MIN, 0, now - 2 * HOUR - 22 * MIN);

  // 3. Kerem Aydın (TR) — ~6h ago, unread=2
  const t3 = getOrCreateThread(ctx, pageId, '200000000103', 'messenger');
  addMessage(ctx, t3.id, pageId, '200000000103', {
    id: 'm_seed_msgr_03_1', direction: 'in', type: 'text', at: now - 6 * HOUR - 25 * MIN,
    text: 'Selamlar, dün verdiğim siparişin takip numarasını paylaşabilir misiniz?', reactions: [],
  });
  addMessage(ctx, t3.id, pageId, '200000000103', {
    id: 'm_seed_msgr_03_2', direction: 'out', type: 'text', at: now - 6 * HOUR - 12 * MIN,
    text: 'Merhaba Kerem Bey, takip numaranız SIM-TR-9042. Bugün dağıtıma çıktı.', reactions: [], status: 'read',
  });
  addMessage(ctx, t3.id, pageId, '200000000103', {
    id: 'm_seed_msgr_03_3', direction: 'in', type: 'text', at: now - 6 * HOUR - 4 * MIN,
    text: 'Teşekkürler, evde olacağım.', reactions: [],
  });
  addMessage(ctx, t3.id, pageId, '200000000103', {
    id: 'm_seed_msgr_03_4', direction: 'in', type: 'text', at: now - 6 * HOUR - 2 * MIN,
    text: 'Bir de faturayı e-postama tekrar gönderebilir misiniz?', reactions: [],
  });
  finalizeThread(ctx, pageId, '200000000103', now - 6 * HOUR - 2 * MIN, now - 6 * HOUR - 2 * MIN, 2, now - 6 * HOUR - 12 * MIN);
}

function seedLastThree(
  ctx: SimContext,
  pageId: string,
  now: number,
  giftMedia: StoredMediaInfo,
): void {
  // 4. Hannah Brooks (EN) — ~19h ago, image & reaction
  const t4 = getOrCreateThread(ctx, pageId, '200000000104', 'messenger');
  addMessage(ctx, t4.id, pageId, '200000000104', {
    id: 'm_seed_msgr_04_1', direction: 'in', type: 'text', at: now - 19 * HOUR - 40 * MIN,
    text: 'Do you offer gift wrapping for the roasted bean sampler?', reactions: [],
  });
  addMessage(ctx, t4.id, pageId, '200000000104', {
    id: 'm_seed_msgr_04_2', direction: 'out', type: 'image', at: now - 19 * HOUR - 22 * MIN,
    media: giftMedia, text: 'Yes! Complimentary kraft wrapping with ribbon like this.',
    reactions: [{ by: 'customer', emoji: '👍', reaction: 'like', at: now - 19 * HOUR - 12 * MIN }], status: 'read',
  });
  addMessage(ctx, t4.id, pageId, '200000000104', {
    id: 'm_seed_msgr_04_3', direction: 'in', type: 'text', at: now - 19 * HOUR - 5 * MIN,
    text: 'That looks lovely, thank you so much!', reactions: [],
  });
  finalizeThread(ctx, pageId, '200000000104', now - 19 * HOUR - 5 * MIN, now - 19 * HOUR - 5 * MIN, 0, now - 19 * HOUR - 22 * MIN);

  // 5. Zeynep Arslan (TR) — ~33h ago (outside 24h window)
  const base5 = now - MESSENGER_LIMITS.standardWindowMs - 9 * HOUR;
  const t5 = getOrCreateThread(ctx, pageId, '200000000105', 'messenger');
  addMessage(ctx, t5.id, pageId, '200000000105', {
    id: 'm_seed_msgr_05_1', direction: 'in', type: 'text', at: base5 - 20 * MIN,
    text: 'Pazar günleri kaça kadar açıksınız?', reactions: [],
  });
  addMessage(ctx, t5.id, pageId, '200000000105', {
    id: 'm_seed_msgr_05_2', direction: 'out', type: 'text', at: base5 - 8 * MIN,
    text: 'Pazar günleri 11:00–18:00 arası açığız.', reply_to: 'm_seed_msgr_05_1', reactions: [], status: 'read',
  });
  addMessage(ctx, t5.id, pageId, '200000000105', {
    id: 'm_seed_msgr_05_3', direction: 'in', type: 'text', at: base5,
    text: 'Çok teşekkürler, pazar görüşürüz.', reactions: [{ by: 'business', emoji: '👋', reaction: 'other', at: base5 + 2 * MIN }],
  });
  finalizeThread(ctx, pageId, '200000000105', base5, base5, 0, base5 - 8 * MIN);

  // 6. Noah Patel (EN) — ~45h ago (outside 24h window)
  const base6 = now - MESSENGER_LIMITS.standardWindowMs - 21 * HOUR;
  const t6 = getOrCreateThread(ctx, pageId, '200000000106', 'messenger');
  addMessage(ctx, t6.id, pageId, '200000000106', {
    id: 'm_seed_msgr_06_1', direction: 'in', type: 'text', at: base6 - 15 * MIN,
    text: 'What is your return window for unworn merino socks?', reactions: [],
  });
  addMessage(ctx, t6.id, pageId, '200000000106', {
    id: 'm_seed_msgr_06_2', direction: 'out', type: 'text', at: base6 - 6 * MIN,
    text: 'You have 30 days for an exchange or full refund with the original tag attached.',
    reactions: [], status: 'read',
  });
  addMessage(ctx, t6.id, pageId, '200000000106', {
    id: 'm_seed_msgr_06_3', direction: 'in', type: 'text', at: base6,
    text: 'Great, very clear. Thanks!', reactions: [],
  });
  finalizeThread(ctx, pageId, '200000000106', base6, base6, 0, base6 - 6 * MIN);
}

export function upgradeMessengerSeedMedia(ctx: SimContext): void {
  const page = ctx.store.listObjects('Page', 1)[0];
  if (page) {
    putSeedSticker(ctx, page.id, LIKE_STICKER_ID);
  }
  upgradeSeedSvgMedia(ctx, 'seed_biz_msgr', loadBusinessLogoAsset('messenger'));
  for (const c of MSGR_CUSTOMERS) {
    upgradeSeedSvgMedia(ctx, `seed_msgr_avatar_${c.id}`, loadPortraitAsset(c.portraitIdx));
  }
  const upgrades: ReadonlyArray<[string, string, 'apron' | 'giftwrap', string]> = [
    ['seed_msgr_img_apron', 'm_seed_msgr_01_1', 'apron', 'linen-apron.jpg'],
    ['seed_msgr_img_gift', 'm_seed_msgr_04_2', 'giftwrap', 'gift-wrap.jpg'],
  ];
  for (const [mediaId, msgId, scene, filename] of upgrades) {
    const asset = loadSceneAsset(scene);
    if (!upgradeSeedSvgMedia(ctx, mediaId, asset)) continue;
    const msg = getMessage(ctx, msgId);
    if (msg?.media?.id === mediaId && msg.media.mime_type === 'image/svg+xml') {
      saveMessage(ctx, {
        ...msg,
        media: { ...msg.media, mime_type: asset.mimeType, filename, size: asset.data.length },
      });
    }
  }
}

export function seedMessenger(ctx: SimContext): void {
  const page = ctx.store.listObjects('Page', 1)[0];
  if (!page) return;
  putSeedSticker(ctx, page.id, LIKE_STICKER_ID);
  if (isMinimalSeed(ctx)) return;
  const now = ctx.clock.nowMs();

  const bizPic = putSeedBusinessLogo(ctx, 'seed_biz_msgr', page.id, 'messenger');
  ctx.store.putObject({
    ...page,
    fields: { ...page.fields, picture: bizPic, id: page.id },
    updated: now,
  });

  for (const c of MSGR_CUSTOMERS) {
    const pic = putSeedPortrait(ctx, `seed_msgr_avatar_${c.id}`, c.id, c.portraitIdx);
    getOrCreateContact(ctx, c.id, {
      name: `${c.firstName} ${c.lastName}`,
      first_name: c.firstName,
      last_name: c.lastName,
      profile_pic: pic,
      locale: c.locale,
      timezone: c.locale === 'tr_TR' ? 3 : 0,
      gender: 'unknown',
    });
  }

  const apron = loadSceneAsset('apron');
  const gift = loadSceneAsset('giftwrap');
  const apronMedia = storeMsgrMedia(ctx, 'seed_msgr_img_apron', page.id, apron.mimeType, apron.data, 'linen-apron.jpg', { caption: 'Olive green linen apron' });
  const giftMedia = storeMsgrMedia(ctx, 'seed_msgr_img_gift', page.id, gift.mimeType, gift.data, 'gift-wrap.jpg', { caption: 'Complimentary gift wrapping' });
  const voiceMedia = storeMsgrMedia(ctx, 'seed_msgr_voice_01', page.id, 'audio/wav', generateVoiceWav(2.2, 2), 'voice-note.wav', { voice: true });

  seedFirstThree(ctx, page.id, now, apronMedia, voiceMedia);
  seedLastThree(ctx, page.id, now, giftMedia);
}
