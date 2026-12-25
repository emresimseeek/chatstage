// Seed data for Instagram: baseline profile/media/contacts (minimal & full) plus 6 lively DM chats
// (3 TR, 3 EN) with raster portraits, image, voice note, story reply, reply_to, reactions and 2 post comments.
// Dispatches zero webhooks.
import {
  generateVoiceWav,
  loadBusinessLogoAsset,
  loadPortraitAsset,
  loadSceneAsset,
  putSeedBusinessLogo,
  putSeedMedia,
  putSeedPortrait,
  putSeedScene,
  upgradeSeedSvgMedia,
} from '../../../seed/assets.ts';
import { isMinimalSeed } from '../../../seed/mode.ts';
import type { SimContext } from '../../core/types.ts';
import {
  getIgContact,
  getIgMessage,
  getOrCreateConversation,
  saveConversation,
  saveIgContact,
  saveIgMessage,
  saveIgSettings,
} from './store.ts';
import { DEFAULT_IG_SETTINGS, MS_24_HOURS, type IgMediaPayload, type IgMessageRecord } from './types.ts';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

interface IgCustomerSeed {
  id: string;
  name: string;
  handle: string;
  portraitIdx: number;
  followers: number;
}

const IG_CUSTOMERS: readonly IgCustomerSeed[] = [
  { id: '300000000101', name: 'Fatmanur Hacıbekiroğlu', handle: 'fatmanur_hb', portraitIdx: 0, followers: 640 },
  { id: '300000000102', name: 'Olivia Park', handle: 'olivia_p', portraitIdx: 2, followers: 1420 },
  { id: '300000000103', name: 'Emre Yıldırım', handle: 'emreyildirim', portraitIdx: 1, followers: 390 },
  { id: '300000000104', name: 'Sofia Martinez', handle: 'sofiam_studio', portraitIdx: 3, followers: 2850 },
  { id: '300000000105', name: 'Deniz Koç', handle: 'deniz_koc', portraitIdx: 4, followers: 510 },
  { id: '300000000106', name: 'Ethan Wright', handle: 'ethanwright', portraitIdx: 5, followers: 780 },
];

function storeIgMedia(
  ctx: SimContext,
  id: string,
  igUserId: string,
  mimeType: string,
  data: Buffer,
  filename: string,
  opts?: { caption?: string; voice?: boolean },
): IgMediaPayload {
  const url = putSeedMedia(ctx, id, igUserId, mimeType, data);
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

function seedBaseline(ctx: SimContext, igUserId: string, username: string, now: number): { postUrl: string; storyUrl: string } {
  const bizPic = putSeedBusinessLogo(ctx, 'seed_biz_ig', igUserId, 'instagram');
  const postUrl = putSeedScene(ctx, 'seed_ig_post_1', igUserId, 'ig_post');
  const storyUrl = putSeedScene(ctx, 'seed_ig_story_1', igUserId, 'ig_story');

  const igUser = ctx.store.getObject(igUserId);
  if (igUser) {
    ctx.store.putObject({
      ...igUser,
      fields: {
        ...igUser.fields,
        biography: 'Example local retail store account',
        website: 'https://example.invalid',
        profile_picture_url: bizPic,
        followers_count: 1250,
        follows_count: 180,
        is_published: true,
        has_profile_pic: true,
        shopping_product_tag_eligibility: false,
        legacy_instagram_user_id: igUserId,
      },
      updated: now,
    });
  }

  const postId = '17900000000000001';
  if (!ctx.store.getObject(postId)) {
    ctx.store.putObject({
      id: postId,
      type: 'IGMedia',
      fields: {
        id: postId,
        owner_id: igUserId,
        username,
        caption: 'Welcome to our local shop #retail #example',
        media_type: 'IMAGE',
        media_product_type: 'FEED',
        media_url: postUrl,
        permalink: 'https://instagram.invalid/p/SIM000001/',
        shortcode: 'SIM000001',
        timestamp: new Date(now - 36 * HOUR).toISOString().replace(/\.\d{3}Z$/, '+0000'),
        is_comment_enabled: true,
        is_ai_generated: false,
        like_count: 24,
        comments_count: 0,
      },
      created: now - 36 * HOUR,
      updated: now,
      deleted: false,
    });
    ctx.store.connect(igUserId, 'media', postId);
  }

  const storyId = '17900000000000002';
  if (!ctx.store.getObject(storyId)) {
    ctx.store.putObject({
      id: storyId,
      type: 'IGMedia',
      fields: {
        id: storyId,
        owner_id: igUserId,
        username,
        media_type: 'IMAGE',
        media_product_type: 'STORY',
        media_url: storyUrl,
        timestamp: new Date(now - 6 * HOUR).toISOString().replace(/\.\d{3}Z$/, '+0000'),
        sim_viewers: 18,
      },
      created: now - 6 * HOUR,
      updated: now,
      deleted: false,
    });
    ctx.store.connect(igUserId, 'media', storyId);
  }

  // Keep original two seeded contacts with their exact consent flags.
  for (const [id, name, handle, consented, pIdx] of [
    ['100000000091', 'Sample Customer One', 'customer_one', true, 1],
    ['100000000092', 'Sample Customer Two', 'customer_two', false, 4],
  ] as const) {
    if (!getIgContact(ctx, id)) {
      const pic = putSeedPortrait(ctx, `seed_ig_base_${id}`, id, pIdx);
      saveIgContact(ctx, {
        id,
        name,
        handle,
        picture: pic,
        follower_count: 85,
        is_verified_user: false,
        is_user_follow_business: true,
        is_business_follow_user: false,
        has_consented: consented,
        blocked_business: false,
        created_at: now,
      });
    }
  }
  return { postUrl, storyUrl };
}

function pushMsg(
  ctx: SimContext,
  business: string,
  contact: string,
  msg: Omit<IgMessageRecord, 'channel' | 'business' | 'contact' | 'edited' | 'edit_count' | 'unsent'>,
): void {
  saveIgMessage(ctx, {
    ...msg,
    channel: 'instagram',
    business,
    contact,
    edited: false,
    edit_count: 0,
    unsent: false,
  });
}

function finishConv(
  ctx: SimContext,
  business: string,
  contact: string,
  updatedAt: number,
  lastCustomerAt: number,
  unread: number,
  lastReadByCustomer: string | null,
): void {
  const conv = getOrCreateConversation(ctx, business, contact);
  conv.updated_at = updatedAt;
  conv.last_customer_message_at = lastCustomerAt;
  conv.last_customer_action_source = 'standard';
  conv.unread = unread;
  conv.last_read_by_customer = lastReadByCustomer;
  saveConversation(ctx, conv);
}

function seedFirstThreeDms(
  ctx: SimContext,
  igUserId: string,
  now: number,
  storyUrl: string,
  toteMedia: IgMediaPayload,
  voiceMedia: IgMediaPayload,
): void {
  // 1. Fatmanur Hacıbekiroğlu (TR) — story reply, tote image, reaction, unread=1
  pushMsg(ctx, igUserId, '300000000101', {
    id: 'ig_seed_01_1', direction: 'in', type: 'text', at: now - 28 * MIN,
    text: 'Hikâyedeki çanta yeni mi geldi? Fiyatı nedir?',
    story: { kind: 'reply', story_id: '17900000000000002', url: storyUrl }, reactions: [],
  });
  pushMsg(ctx, igUserId, '300000000101', {
    id: 'ig_seed_01_2', direction: 'out', type: 'image', at: now - 20 * MIN,
    media: toteMedia, text: 'Merhaba! Evet bugün yenilendi, fiyatı 24.99 USD.',
    reactions: [{ by: 'customer', emoji: '❤️', reaction: 'love' }], status: 'read',
  });
  pushMsg(ctx, igUserId, '300000000101', {
    id: 'ig_seed_01_3', direction: 'in', type: 'text', at: now - 11 * MIN,
    text: 'Çok güzelmiş, akşama sipariş vereceğim.', reactions: [],
  });
  finishConv(ctx, igUserId, '300000000101', now - 11 * MIN, now - 11 * MIN, 1, 'ig_seed_01_2');

  // 2. Olivia Park (EN) — ~4h ago, voice message, read marks
  pushMsg(ctx, igUserId, '300000000102', {
    id: 'ig_seed_02_1', direction: 'in', type: 'text', at: now - 4 * HOUR - 30 * MIN,
    text: 'Hi there! Will the ceramic pour-over mug be restocked in sand beige?', reactions: [],
  });
  pushMsg(ctx, igUserId, '300000000102', {
    id: 'ig_seed_02_2', direction: 'out', type: 'text', at: now - 4 * HOUR - 18 * MIN,
    text: 'Hi Olivia! Our next kiln batch arrives on Friday in sand beige and sage.', reactions: [], status: 'read',
  });
  pushMsg(ctx, igUserId, '300000000102', {
    id: 'ig_seed_02_3', direction: 'in', type: 'audio', at: now - 4 * HOUR - 6 * MIN,
    media: voiceMedia, reactions: [],
  });
  pushMsg(ctx, igUserId, '300000000102', {
    id: 'ig_seed_02_4', direction: 'out', type: 'text', at: now - 3 * HOUR - 58 * MIN,
    text: 'Added you to the restock reminder list — we will message you Friday!', reactions: [], status: 'delivered',
  });
  finishConv(ctx, igUserId, '300000000102', now - 3 * HOUR - 58 * MIN, now - 4 * HOUR - 6 * MIN, 0, 'ig_seed_02_2');

  // 3. Emre Yıldırım (TR) — ~9h ago, reply_to, unread=1
  pushMsg(ctx, igUserId, '300000000103', {
    id: 'ig_seed_03_1', direction: 'in', type: 'text', at: now - 9 * HOUR - 24 * MIN,
    text: 'Merhaba, kahve çekirdeği tadım setinin kavrum tarihi nedir?', reactions: [],
  });
  pushMsg(ctx, igUserId, '300000000103', {
    id: 'ig_seed_03_2', direction: 'out', type: 'text', at: now - 9 * HOUR - 10 * MIN,
    text: 'Bu haftaki parti pazartesi günü kavruldu, taze olarak gönderiyoruz.',
    reply_to: 'ig_seed_03_1', reactions: [], status: 'read',
  });
  pushMsg(ctx, igUserId, '300000000103', {
    id: 'ig_seed_03_3', direction: 'in', type: 'text', at: now - 9 * HOUR - 2 * MIN,
    text: 'Harika, filtre öğütüm seçeneği var mı?', reactions: [],
  });
  finishConv(ctx, igUserId, '300000000103', now - 9 * HOUR - 2 * MIN, now - 9 * HOUR - 2 * MIN, 1, 'ig_seed_03_2');
}

function seedLastThreeDms(ctx: SimContext, igUserId: string, now: number): void {
  // 4. Sofia Martinez (EN) — ~20h ago
  pushMsg(ctx, igUserId, '300000000104', {
    id: 'ig_seed_04_1', direction: 'in', type: 'text', at: now - 20 * HOUR - 30 * MIN,
    text: 'Hello! I run a small design studio and would love to ask about wholesale orders.', reactions: [],
  });
  pushMsg(ctx, igUserId, '300000000104', {
    id: 'ig_seed_04_2', direction: 'out', type: 'text', at: now - 20 * HOUR - 15 * MIN,
    text: 'Hi Sofia, thanks for reaching out! Minimum order is 20 units per SKU. Happy to share our catalog.',
    reactions: [{ by: 'customer', emoji: '👍', reaction: 'like' }], status: 'read',
  });
  pushMsg(ctx, igUserId, '300000000104', {
    id: 'ig_seed_04_3', direction: 'in', type: 'text', at: now - 20 * HOUR - 4 * MIN,
    text: 'Please send it to studio@example.invalid. Looking forward to it!', reactions: [],
  });
  finishConv(ctx, igUserId, '300000000104', now - 20 * HOUR - 4 * MIN, now - 20 * HOUR - 4 * MIN, 0, 'ig_seed_04_2');

  // 5. Deniz Koç (TR) — ~35h ago (outside 24h window)
  const base5 = now - MS_24_HOURS - 11 * HOUR;
  pushMsg(ctx, igUserId, '300000000105', {
    id: 'ig_seed_05_1', direction: 'in', type: 'text', at: base5 - 14 * MIN,
    text: 'Merino çorapların lacivert rengi de gelecek mi?', reactions: [],
  });
  pushMsg(ctx, igUserId, '300000000105', {
    id: 'ig_seed_05_2', direction: 'out', type: 'text', at: base5,
    text: 'Evet, gelecek ay lacivert ve taş grisi ekliyoruz.', reactions: [], status: 'delivered',
  });
  finishConv(ctx, igUserId, '300000000105', base5, base5 - 14 * MIN, 0, null);

  // 6. Ethan Wright (EN) — ~46h ago (outside 24h window)
  const base6 = now - MS_24_HOURS - 22 * HOUR;
  pushMsg(ctx, igUserId, '300000000106', {
    id: 'ig_seed_06_1', direction: 'in', type: 'text', at: base6 - 20 * MIN,
    text: 'Do you ship to Berlin? Trying to order a travel tumbler.', reactions: [],
  });
  pushMsg(ctx, igUserId, '300000000106', {
    id: 'ig_seed_06_2', direction: 'out', type: 'text', at: base6 - 8 * MIN,
    text: 'We do! Standard EU shipping takes 4–6 business days.', reactions: [], status: 'read',
  });
  pushMsg(ctx, igUserId, '300000000106', {
    id: 'ig_seed_06_3', direction: 'in', type: 'text', at: base6,
    text: 'Awesome, placing the order now.', reactions: [],
  });
  finishConv(ctx, igUserId, '300000000106', base6, base6, 0, 'ig_seed_06_2');
}

function seedComments(ctx: SimContext, mediaId: string, now: number): void {
  const media = ctx.store.getObject(mediaId);
  if (!media) return;
  const items = [
    { id: '17900000000000101', fromId: '300000000101', username: 'fatmanur_hb', text: 'Mağazanız harika görünüyor, hafta sonu uğrayacağım!', offsetMs: 18 * HOUR },
    { id: '17900000000000102', fromId: '300000000102', username: 'olivia_p', text: 'Love the clean neutral palette on the new collection.', offsetMs: 10 * HOUR },
  ];
  for (const c of items) {
    if (ctx.store.getObject(c.id)) continue;
    ctx.store.putObject({
      id: c.id,
      type: 'IGComment',
      fields: {
        id: c.id,
        media_id: mediaId,
        media: { id: mediaId, media_product_type: 'FEED' },
        from: { id: c.fromId, username: c.username },
        username: c.username,
        text: c.text,
        timestamp: new Date(now - c.offsetMs).toISOString().replace(/\.\d{3}Z$/, '+0000'),
        hidden: false,
        like_count: 2,
      },
      created: now - c.offsetMs,
      updated: now - c.offsetMs,
      deleted: false,
    });
    ctx.store.connect(mediaId, 'comments', c.id);
  }
  ctx.store.putObject({
    ...media,
    fields: { ...media.fields, comments_count: items.length },
    updated: now,
  });
}

export function upgradeInstagramSeedMedia(ctx: SimContext): void {
  upgradeSeedSvgMedia(ctx, 'seed_biz_ig', loadBusinessLogoAsset('instagram'));
  upgradeSeedSvgMedia(ctx, 'seed_ig_post_1', loadSceneAsset('ig_post'));
  upgradeSeedSvgMedia(ctx, 'seed_ig_story_1', loadSceneAsset('ig_story'));
  upgradeSeedSvgMedia(ctx, 'seed_ig_base_100000000091', loadPortraitAsset(1));
  upgradeSeedSvgMedia(ctx, 'seed_ig_base_100000000092', loadPortraitAsset(4));
  for (const c of IG_CUSTOMERS) {
    upgradeSeedSvgMedia(ctx, `seed_ig_avatar_${c.id}`, loadPortraitAsset(c.portraitIdx));
  }
  const tote = loadSceneAsset('tote');
  if (upgradeSeedSvgMedia(ctx, 'seed_ig_img_tote', tote)) {
    const msg = getIgMessage(ctx, 'ig_seed_01_2');
    if (msg?.media?.id === 'seed_ig_img_tote' && msg.media.mime_type === 'image/svg+xml') {
      saveIgMessage(ctx, {
        ...msg,
        media: { ...msg.media, mime_type: tote.mimeType, filename: 'canvas-tote.jpg', size: tote.data.length },
      });
    }
  }
}

export function seedInstagram(ctx: SimContext): void {
  saveIgSettings(ctx, DEFAULT_IG_SETTINGS);
  const igUser = ctx.store.listObjects('IGUser', 1)[0];
  if (!igUser) return;
  const now = ctx.clock.nowMs();
  const username = String(igUser.fields.username ?? 'example_retail');
  const { storyUrl } = seedBaseline(ctx, igUser.id, username, now);

  if (isMinimalSeed(ctx)) return;

  for (const c of IG_CUSTOMERS) {
    const picture = putSeedPortrait(ctx, `seed_ig_avatar_${c.id}`, c.id, c.portraitIdx);
    saveIgContact(ctx, {
      id: c.id,
      name: c.name,
      handle: c.handle,
      picture,
      follower_count: c.followers,
      is_verified_user: false,
      is_user_follow_business: true,
      is_business_follow_user: false,
      has_consented: true,
      blocked_business: false,
      created_at: now - 48 * HOUR,
    });
  }

  const tote = loadSceneAsset('tote');
  const toteMedia = storeIgMedia(ctx, 'seed_ig_img_tote', igUser.id, tote.mimeType, tote.data, 'canvas-tote.jpg', { caption: 'Organic cotton tote bag' });
  const voiceMedia = storeIgMedia(ctx, 'seed_ig_voice_01', igUser.id, 'audio/wav', generateVoiceWav(2.0, 3), 'voice-reply.wav', { voice: true });

  seedFirstThreeDms(ctx, igUser.id, now, storyUrl, toteMedia, voiceMedia);
  seedLastThreeDms(ctx, igUser.id, now);
  seedComments(ctx, '17900000000000001', now);
}
