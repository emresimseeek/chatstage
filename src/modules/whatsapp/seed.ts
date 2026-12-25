// Seed data for WhatsApp: baseline contacts (minimal & full) plus lively sample chats,
// templates, portraits, a storefront/parcel photo and a playable voice message (full only).
// Dispatches zero webhooks.
import { createHash } from 'node:crypto';
import {
  generateVoiceWav,
  loadBusinessLogoAsset,
  loadPortraitAsset,
  loadSceneAsset,
  putSeedBusinessLogo,
  putSeedMedia,
  putSeedPortrait,
  upgradeSeedSvgMedia,
} from '../../../seed/assets.ts';
import { isMinimalSeed } from '../../../seed/mode.ts';
import type { SimContext } from '../../core/types.ts';
import {
  chatObjectId,
  CUSTOMER_SERVICE_WINDOW_MS,
  getMediaMeta,
  getMessage,
  makeBsuid,
  makeIdentityHash,
  makeParentBsuid,
  normalizeDigits,
  saveChat,
  saveContact,
  saveMediaMeta,
  saveMessage,
  saveTemplate,
  SEVEN_DAYS_MS,
  TYPE_PHONE,
  TYPE_WABA,
} from './state.ts';
import type { WaContactRecord, WaMessageRecord, WaTemplateRecord } from './types.ts';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

interface WaCustomerSeed {
  waId: string;
  name: string;
  phone: string;
  portraitIdx: number;
  countryCode: string;
}

const WA_CUSTOMERS: readonly WaCustomerSeed[] = [
  { waId: '15550100101', name: 'Selin Demir', phone: '+1 555-010-0101', portraitIdx: 0, countryCode: 'TR' },
  { waId: '15550100102', name: 'Abdurrahman Kılıçarslanoğlu', phone: '+1 555-010-0102', portraitIdx: 5, countryCode: 'TR' },
  { waId: '15550100103', name: 'Maya Alvarez', phone: '+1 555-010-0103', portraitIdx: 2, countryCode: 'US' },
  { waId: '15550100104', name: 'Jonas Lindholm', phone: '+1 555-010-0104', portraitIdx: 1, countryCode: 'SE' },
  { waId: '15550100105', name: 'Elif Kaya', phone: '+1 555-010-0105', portraitIdx: 3, countryCode: 'TR' },
  { waId: '15550100106', name: 'Daniel Okafor', phone: '+1 555-010-0106', portraitIdx: 4, countryCode: 'GB' },
];

function storeWaMedia(
  ctx: SimContext,
  id: string,
  phoneId: string,
  mimeType: string,
  data: Buffer,
  filename: string,
): { id: string; url: string; mime_type: string; filename: string; size: number } {
  const url = putSeedMedia(ctx, id, phoneId, mimeType, data);
  const sha256 = createHash('sha256').update(data).digest('base64');
  const now = ctx.clock.nowMs();
  saveMediaMeta(ctx, {
    id,
    owner_id: phoneId,
    mime_type: mimeType,
    sha256,
    file_size: data.length,
    filename,
    source: 'inbound',
    created_at: now,
    expires_at: now + SEVEN_DAYS_MS,
    download_tokens: {},
  });
  return { id, url, mime_type: mimeType, filename, size: data.length };
}

function seedBaselineContacts(ctx: SimContext): void {
  const users = ctx.store.listObjects('User', 100);
  let idx = 0;
  for (const user of users) {
    if (typeof user.fields.wa_id !== 'string' || user.fields.wa_id.length === 0) continue;
    const waId = normalizeDigits(user.fields.wa_id);
    const picUrl = putSeedPortrait(ctx, `seed_wa_base_${waId}`, waId, idx + 1);
    const contact: WaContactRecord = {
      id: waId,
      wa_id: waId,
      phone: typeof user.fields.phone === 'string' ? user.fields.phone : `+${waId}`,
      name: typeof user.fields.name === 'string' ? user.fields.name : waId,
      handle: typeof user.fields.phone === 'string' ? user.fields.phone : `+${waId}`,
      picture: picUrl,
      user_id: makeBsuid(waId),
      parent_user_id: makeParentBsuid(waId),
      identity_key_hash: makeIdentityHash(waId),
    };
    saveContact(ctx, contact);
    idx += 1;
  }
}

function seedDefaultHelloWorldTemplate(ctx: SimContext, wabaId: string, now: number): void {
  saveTemplate(ctx, {
    id: 'wa_tpl_hello_world',
    waba_id: wabaId,
    name: 'hello_world',
    language: 'en_US',
    category: 'UTILITY',
    parameter_format: 'POSITIONAL',
    status: 'APPROVED',
    disable_ios_autofill: false,
    is_primary_device_delivery_only: false,
    quality_score: { score: 'GREEN', date: Math.floor(now / 1000) },
    rejected_reason: 'NONE',
    components: [
      { type: 'HEADER', format: 'TEXT', text: 'Hello World' },
      {
        type: 'BODY',
        text: 'Welcome and congratulations!! This message demonstrates your ability to send a WhatsApp message notification from the Cloud API, hosted by Meta. Thank you for taking the time to test with us.',
      },
      { type: 'FOOTER', text: 'WhatsApp Business Platform sample message' },
    ],
    edit_timestamps: [],
    last_updated_time: now - 72 * HOUR,
  });
}

function seedSampleTemplates(ctx: SimContext, wabaId: string, now: number): void {
  const templates: WaTemplateRecord[] = [
    {
      id: 'wa_tpl_order_confirmed',
      waba_id: wabaId,
      name: 'order_confirmed',
      language: 'en_US',
      category: 'UTILITY',
      parameter_format: 'POSITIONAL',
      status: 'APPROVED',
      quality_score: { score: 'GREEN', date: Math.floor(now / 1000) },
      rejected_reason: 'NONE',
      components: [
        { type: 'HEADER', format: 'TEXT', text: 'Order #{{1}} Confirmed', example: { header_text: ['1234'] } },
        { type: 'BODY', text: 'Your order is reserved at {{1}}. Show this message at the counter.', example: { body_text: [['Downtown Branch']] } },
        { type: 'FOOTER', text: 'Valid until 19:00 today' },
        { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'On my way' }, { type: 'QUICK_REPLY', text: 'Need help' }] },
      ],
      edit_timestamps: [],
      last_updated_time: now - 48 * HOUR,
    },
    {
      id: 'wa_tpl_kargo_guncelleme',
      waba_id: wabaId,
      name: 'kargo_guncelleme',
      language: 'tr',
      category: 'UTILITY',
      parameter_format: 'POSITIONAL',
      status: 'APPROVED',
      quality_score: { score: 'GREEN', date: Math.floor(now / 1000) },
      rejected_reason: 'NONE',
      components: [
        { type: 'HEADER', format: 'TEXT', text: 'Kargonuz Yola Çıktı' },
        { type: 'BODY', text: '#{{1}} numaralı siparişiniz kargoya verildi. Tahmini teslimat: {{2}}.', example: { body_text: [['1234', 'yarın']] } },
        { type: 'FOOTER', text: 'Example Retail' },
      ],
      edit_timestamps: [],
      last_updated_time: now - 48 * HOUR,
    },
  ];
  for (const tpl of templates) {
    saveTemplate(ctx, tpl);
  }
}

function pushMsg(
  ctx: SimContext,
  phoneId: string,
  contact: string,
  msg: Omit<WaMessageRecord, 'channel' | 'business' | 'contact' | 'edited' | 'unsent'>,
): void {
  saveMessage(ctx, {
    ...msg,
    channel: 'whatsapp',
    business: phoneId,
    contact,
    edited: false,
    unsent: false,
  });
}

function finishChat(
  ctx: SimContext,
  phoneId: string,
  contact: string,
  lastMessageId: string,
  lastInboundAt: number,
  unread: number,
): void {
  saveChat(ctx, {
    id: chatObjectId(phoneId, contact),
    business: phoneId,
    contact,
    last_message_id: lastMessageId,
    last_inbound_at: lastInboundAt,
    unread,
    free_entry_point_until: null,
    pair_send_timestamps: [],
    customer_typing: false,
    business_typing: false,
  });
}

function seedFirstThreeChats(
  ctx: SimContext,
  phoneId: string,
  now: number,
  storefrontMedia: { id: string; url: string; mime_type: string; filename: string; size: number },
  voiceMedia: { id: string; url: string; mime_type: string; filename: string; size: number },
): void {
  // 1. Selin Demir (TR) — recent, unread=2, voice message, reply, reaction, delivered/read marks
  pushMsg(ctx, phoneId, '15550100101', {
    id: 'wamid.seed_wa_01_1', direction: 'in', type: 'text', at: now - 35 * MIN,
    text: 'Merhaba, #4821 numaralı siparişimi bugün mağazadan alabilir miyim?', reactions: [],
  });
  pushMsg(ctx, phoneId, '15550100101', {
    id: 'wamid.seed_wa_01_2', direction: 'out', type: 'template', at: now - 31 * MIN,
    template: {
      name: 'order_confirmed', language: 'en_US',
      header: { type: 'TEXT', text: 'Order #4821 Confirmed' },
      body: 'Your order is reserved at Harbor St. Show this message at the counter.',
      footer: 'Valid until 19:00 today',
      buttons: [{ type: 'QUICK_REPLY', text: 'On my way' }, { type: 'QUICK_REPLY', text: 'Need help' }],
    },
    reactions: [{ by: 'customer', emoji: '👍' }], status: 'read',
  });
  pushMsg(ctx, phoneId, '15550100101', {
    id: 'wamid.seed_wa_01_3', direction: 'in', type: 'audio', at: now - 14 * MIN,
    media: { ...voiceMedia, voice: true }, reactions: [],
  });
  pushMsg(ctx, phoneId, '15550100101', {
    id: 'wamid.seed_wa_01_4', direction: 'out', type: 'text', at: now - 9 * MIN,
    text: 'Evet, 19:00’a kadar hazır bekliyor. Kasada Emre’yi sorabilirsiniz.',
    reply_to: 'wamid.seed_wa_01_1', reactions: [], status: 'delivered',
  });
  pushMsg(ctx, phoneId, '15550100101', {
    id: 'wamid.seed_wa_01_5', direction: 'in', type: 'text', at: now - 4 * MIN,
    text: 'Harika, 17:30 gibi orada olurum. Teşekkürler!', reactions: [],
  });
  finishChat(ctx, phoneId, '15550100101', 'wamid.seed_wa_01_5', now - 4 * MIN, 2);

  // 2. Abdurrahman Kılıçarslanoğlu (TR) — long name, ~3h ago, unread=1
  pushMsg(ctx, phoneId, '15550100102', {
    id: 'wamid.seed_wa_02_1', direction: 'in', type: 'text', at: now - 3 * HOUR - 20 * MIN,
    text: 'İyi günler, keten mutfak önlüğünün zeytin yeşili rengi stokta var mı?', reactions: [],
  });
  pushMsg(ctx, phoneId, '15550100102', {
    id: 'wamid.seed_wa_02_2', direction: 'out', type: 'text', at: now - 3 * HOUR - 8 * MIN,
    text: 'Merhaba Abdurrahman Bey, evet zeytin yeşili ve krem renkleri mevcut.',
    reactions: [], status: 'read',
  });
  pushMsg(ctx, phoneId, '15550100102', {
    id: 'wamid.seed_wa_02_3', direction: 'in', type: 'text', at: now - 2 * HOUR - 52 * MIN,
    text: 'Zeytin yeşilinden iki adet ayırtabilir miyiz? Yarın uğrayacağım.',
    reply_to: 'wamid.seed_wa_02_2', reactions: [],
  });
  finishChat(ctx, phoneId, '15550100102', 'wamid.seed_wa_02_3', now - 2 * HOUR - 52 * MIN, 1);

  // 3. Maya Alvarez (EN) — ~5h ago, storefront photo, reaction, read marks
  pushMsg(ctx, phoneId, '15550100103', {
    id: 'wamid.seed_wa_03_1', direction: 'in', type: 'image', at: now - 5 * HOUR - 40 * MIN,
    media: { ...storefrontMedia, caption: 'Is this the side entrance for pickups?' },
    text: 'Is this the side entrance for pickups?', reactions: [],
  });
  pushMsg(ctx, phoneId, '15550100103', {
    id: 'wamid.seed_wa_03_2', direction: 'out', type: 'text', at: now - 5 * HOUR - 25 * MIN,
    text: 'Yes, that is the right door. Ring the bell once and we will bring your order out.',
    reply_to: 'wamid.seed_wa_03_1', reactions: [{ by: 'customer', emoji: '❤️' }], status: 'read',
  });
  pushMsg(ctx, phoneId, '15550100103', {
    id: 'wamid.seed_wa_03_3', direction: 'in', type: 'text', at: now - 5 * HOUR - 10 * MIN,
    text: 'Got it, thanks! Picking up my parcel now.', reactions: [],
  });
  pushMsg(ctx, phoneId, '15550100103', {
    id: 'wamid.seed_wa_03_4', direction: 'out', type: 'text', at: now - 5 * HOUR - 5 * MIN,
    text: 'Invoice sent to your email as well. Enjoy!', reactions: [], status: 'read',
  });
  finishChat(ctx, phoneId, '15550100103', 'wamid.seed_wa_03_4', now - 5 * HOUR - 10 * MIN, 0);
}

function seedLastThreeChats(
  ctx: SimContext,
  phoneId: string,
  now: number,
  parcelMedia: { id: string; url: string; mime_type: string; filename: string; size: number },
  voiceMedia: { id: string; url: string; mime_type: string; filename: string; size: number },
): void {
  // 4. Jonas Lindholm (EN) — ~22h ago (still inside 24h window)
  pushMsg(ctx, phoneId, '15550100104', {
    id: 'wamid.seed_wa_04_1', direction: 'in', type: 'text', at: now - 22 * HOUR - 30 * MIN,
    text: 'Hi! Quick question about the insulated travel tumbler — is it dishwasher safe?', reactions: [],
  });
  pushMsg(ctx, phoneId, '15550100104', {
    id: 'wamid.seed_wa_04_2', direction: 'out', type: 'text', at: now - 22 * HOUR - 15 * MIN,
    text: 'The lid is top-rack dishwasher safe, and we recommend hand-washing the steel body.',
    reactions: [], status: 'read',
  });
  pushMsg(ctx, phoneId, '15550100104', {
    id: 'wamid.seed_wa_04_3', direction: 'in', type: 'audio', at: now - 22 * HOUR,
    media: { ...voiceMedia, voice: true }, reactions: [],
  });
  pushMsg(ctx, phoneId, '15550100104', {
    id: 'wamid.seed_wa_04_4', direction: 'out', type: 'text', at: now - 21 * HOUR - 50 * MIN,
    text: 'Sure thing, we have reserved a slate blue one under your name.', reactions: [], status: 'sent',
  });
  finishChat(ctx, phoneId, '15550100104', 'wamid.seed_wa_04_4', now - 22 * HOUR, 0);

  // 5. Elif Kaya (TR) — ~31h ago (outside 24h window)
  const elifBase = now - CUSTOMER_SERVICE_WINDOW_MS - 7 * HOUR;
  pushMsg(ctx, phoneId, '15550100105', {
    id: 'wamid.seed_wa_05_1', direction: 'out', type: 'template', at: elifBase - 4 * HOUR,
    template: {
      name: 'kargo_guncelleme', language: 'tr',
      header: { type: 'TEXT', text: 'Kargonuz Yola Çıktı' },
      body: '#4790 numaralı siparişiniz kargoya verildi. Tahmini teslimat: Yarın.',
      footer: 'Example Retail', buttons: [],
    },
    reactions: [], status: 'read',
  });
  pushMsg(ctx, phoneId, '15550100105', {
    id: 'wamid.seed_wa_05_2', direction: 'in', type: 'image', at: elifBase,
    media: { ...parcelMedia, caption: 'Paket sağlam geldi, çok teşekkür ederim!' },
    text: 'Paket sağlam geldi, çok teşekkür ederim!', reactions: [{ by: 'business', emoji: '🙏' }],
  });
  pushMsg(ctx, phoneId, '15550100105', {
    id: 'wamid.seed_wa_05_3', direction: 'out', type: 'text', at: elifBase + 12 * MIN,
    text: 'Güzel günlerde kullanın Elif Hanım!', reactions: [], status: 'read',
  });
  finishChat(ctx, phoneId, '15550100105', 'wamid.seed_wa_05_3', elifBase, 0);

  // 6. Daniel Okafor (EN) — ~44h ago (outside 24h window)
  const danielBase = now - CUSTOMER_SERVICE_WINDOW_MS - 20 * HOUR;
  pushMsg(ctx, phoneId, '15550100106', {
    id: 'wamid.seed_wa_06_1', direction: 'in', type: 'text', at: danielBase - 18 * MIN,
    text: 'Can I update my delivery address before order #4778 leaves the warehouse?', reactions: [],
  });
  pushMsg(ctx, phoneId, '15550100106', {
    id: 'wamid.seed_wa_06_2', direction: 'out', type: 'text', at: danielBase - 10 * MIN,
    text: 'Yes, send the new street and postal code and we will update it right away.',
    reactions: [], status: 'read',
  });
  pushMsg(ctx, phoneId, '15550100106', {
    id: 'wamid.seed_wa_06_3', direction: 'in', type: 'text', at: danielBase,
    text: '24 Oak Lane, Apt 3B, 10014. Appreciate the quick reply!', reactions: [],
  });
  pushMsg(ctx, phoneId, '15550100106', {
    id: 'wamid.seed_wa_06_4', direction: 'out', type: 'text', at: danielBase + 6 * MIN,
    text: 'All updated! Your courier label now shows 24 Oak Lane.', reactions: [{ by: 'customer', emoji: '👍' }], status: 'delivered',
  });
  finishChat(ctx, phoneId, '15550100106', 'wamid.seed_wa_06_4', danielBase, 0);
}

export function upgradeWhatsappSeedMedia(ctx: SimContext): void {
  upgradeSeedSvgMedia(ctx, 'seed_biz_wa', loadBusinessLogoAsset('whatsapp'));
  const users = ctx.store.listObjects('User', 100);
  let idx = 0;
  for (const user of users) {
    if (typeof user.fields.wa_id !== 'string' || user.fields.wa_id.length === 0) continue;
    upgradeSeedSvgMedia(ctx, `seed_wa_base_${normalizeDigits(user.fields.wa_id)}`, loadPortraitAsset(idx + 1));
    idx += 1;
  }
  for (const c of WA_CUSTOMERS) {
    upgradeSeedSvgMedia(ctx, `seed_wa_avatar_${c.waId}`, loadPortraitAsset(c.portraitIdx));
  }
  const upgrades: ReadonlyArray<[string, string, 'storefront' | 'parcel', string]> = [
    ['seed_wa_img_storefront', 'wamid.seed_wa_03_1', 'storefront', 'pickup-entrance.jpg'],
    ['seed_wa_img_parcel', 'wamid.seed_wa_05_2', 'parcel', 'parcel-arrived.jpg'],
  ];
  for (const [mediaId, msgId, scene, filename] of upgrades) {
    const asset = loadSceneAsset(scene);
    const replaced = upgradeSeedSvgMedia(ctx, mediaId, asset);
    if (!replaced) continue;
    const meta = getMediaMeta(ctx, mediaId);
    if (meta && meta.mime_type === 'image/svg+xml') {
      saveMediaMeta(ctx, {
        ...meta,
        mime_type: asset.mimeType,
        sha256: createHash('sha256').update(asset.data).digest('base64'),
        file_size: asset.data.length,
        filename,
      });
    }
    const msg = getMessage(ctx, msgId);
    if (msg?.media?.id === mediaId && msg.media.mime_type === 'image/svg+xml') {
      saveMessage(ctx, {
        ...msg,
        media: { ...msg.media, mime_type: asset.mimeType, filename, size: asset.data.length },
      });
    }
  }
}

export function seedWhatsapp(ctx: SimContext): void {
  seedBaselineContacts(ctx);
  const phone = ctx.store.listObjects(TYPE_PHONE, 1)[0];
  const waba = ctx.store.listObjects(TYPE_WABA, 1)[0];
  const now = ctx.clock.nowMs();
  if (waba) {
    seedDefaultHelloWorldTemplate(ctx, waba.id, now);
  }
  if (isMinimalSeed(ctx)) return;
  if (!phone) return;

  const bizPic = putSeedBusinessLogo(ctx, 'seed_biz_wa', phone.id, 'whatsapp');
  ctx.store.putObject({
    ...phone,
    fields: { ...phone.fields, picture: bizPic, id: phone.id },
    updated: now,
  });

  if (waba) {
    seedSampleTemplates(ctx, waba.id, now);
  }

  for (const c of WA_CUSTOMERS) {
    const picture = putSeedPortrait(ctx, `seed_wa_avatar_${c.waId}`, c.waId, c.portraitIdx);
    saveContact(ctx, {
      id: c.waId,
      wa_id: c.waId,
      phone: c.phone,
      name: c.name,
      handle: c.phone,
      picture,
      user_id: makeBsuid(c.waId, c.countryCode),
      parent_user_id: makeParentBsuid(c.waId, c.countryCode),
      identity_key_hash: makeIdentityHash(c.waId),
    });
  }

  const storefront = loadSceneAsset('storefront');
  const parcel = loadSceneAsset('parcel');
  const storefrontMedia = storeWaMedia(ctx, 'seed_wa_img_storefront', phone.id, storefront.mimeType, storefront.data, 'pickup-entrance.jpg');
  const parcelMedia = storeWaMedia(ctx, 'seed_wa_img_parcel', phone.id, parcel.mimeType, parcel.data, 'parcel-arrived.jpg');
  const voiceMedia = storeWaMedia(ctx, 'seed_wa_voice_01', phone.id, 'audio/wav', generateVoiceWav(2.4, 1), 'voice-note.wav');

  seedFirstThreeChats(ctx, phone.id, now, storefrontMedia, voiceMedia);
  seedLastThreeChats(ctx, phone.id, now, parcelMedia, voiceMedia);
}
