// Deterministic, self-contained SVG portraits, scene/product images, and playable WAV voice clips.
// Zero external fetches or dependencies. Visual style matches the calm geometric portraits in the screen.
import { createHash } from 'node:crypto';
import type { SimContext } from '../src/core/types.ts';

export interface PortraitSpec {
  bg: string;
  skin: string;
  hair: string;
  shirt: string;
  hairStyle: 'bob' | 'short' | 'wave' | 'bun' | 'side' | 'curly';
  glasses: boolean;
}

const PORTRAIT_PRESETS: readonly PortraitSpec[] = [
  { bg: '#dfe8e6', skin: '#e8be9e', hair: '#2c2520', shirt: '#3a6b65', hairStyle: 'bob', glasses: false },
  { bg: '#e9e2d8', skin: '#c9936d', hair: '#1d1a18', shirt: '#6b5344', hairStyle: 'short', glasses: true },
  { bg: '#e0e3ec', skin: '#f1ccb0', hair: '#6b4226', shirt: '#495a8f', hairStyle: 'wave', glasses: false },
  { bg: '#e9e0df', skin: '#a66e4a', hair: '#181414', shirt: '#7d4c55', hairStyle: 'bun', glasses: false },
  { bg: '#e1e8df', skin: '#e6b895', hair: '#4a3728', shirt: '#4e6f52', hairStyle: 'side', glasses: true },
  { bg: '#eae4d7', skin: '#d8a37c', hair: '#2b241f', shirt: '#8f693e', hairStyle: 'curly', glasses: false },
];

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

export function pickPortraitSpec(index: number): PortraitSpec {
  const safe = Math.abs(Math.floor(index)) % PORTRAIT_PRESETS.length;
  return PORTRAIT_PRESETS[safe]!;
}

export function renderPortraitSvg(index: number, overrides?: Partial<PortraitSpec>): string {
  const p: PortraitSpec = { ...pickPortraitSpec(index), ...(overrides ?? {}) };
  const backHair: string[] = [];
  if (p.hairStyle === 'bun') {
    backHair.push(`<circle cx="32" cy="14" r="9" fill="${p.hair}"/>`);
  } else if (p.hairStyle === 'bob' || p.hairStyle === 'wave') {
    backHair.push(`<rect x="17" y="18" width="30" height="28" rx="14" fill="${p.hair}"/>`);
  } else if (p.hairStyle === 'curly') {
    for (const [cx, cy] of [[21, 21], [27, 15], [37, 15], [43, 21], [20, 29], [44, 29]] as const) {
      backHair.push(`<circle cx="${cx}" cy="${cy}" r="7" fill="${p.hair}"/>`);
    }
  }

  let frontHair = `<path d="M20.5 25c1-8 6-11 11.5-11s10.5 3 11.5 11c-3-3-7-4-11.5-4s-8.5 1-11.5 4z" fill="${p.hair}"/>`;
  if (p.hairStyle === 'side') {
    frontHair = `<path d="M20 26c1-11 9-13 13-13 7 0 11 5 11 13-4-4-8-5-13-5-4 0-8 1-11 5z" fill="${p.hair}"/>`;
  } else if (p.hairStyle === 'short') {
    frontHair = `<path d="M20 25c1-9 6-12 12-12s11 3 12 12c-3-4-7-5-12-5s-9 1-12 5z" fill="${p.hair}"/>`;
  }

  const glasses = p.glasses
    ? [
        '<rect x="23.5" y="26" width="7.5" height="6.5" rx="2" fill="none" stroke="#2c2925" stroke-width="1.4"/>',
        '<rect x="33" y="26" width="7.5" height="6.5" rx="2" fill="none" stroke="#2c2925" stroke-width="1.4"/>',
        '<line x1="31" y1="29.2" x2="33" y2="29.2" stroke="#2c2925" stroke-width="1.4"/>',
      ].join('')
    : '';

  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="128" height="128">',
    `<rect x="0" y="0" width="64" height="64" fill="${p.bg}"/>`,
    backHair.join(''),
    `<path d="M12 64c2-13 11-18 20-18s18 5 20 18z" fill="${p.shirt}"/>`,
    `<rect x="27" y="39" width="10" height="10" rx="4" fill="${p.skin}"/>`,
    `<ellipse cx="32" cy="29" rx="11.5" ry="13.5" fill="${p.skin}"/>`,
    frontHair,
    '<circle cx="28" cy="29.5" r="1.4" fill="#221f1c"/>',
    '<circle cx="36" cy="29.5" r="1.4" fill="#221f1c"/>',
    glasses,
    '<path d="M28.5 35c1.2 1.6 2.3 2.1 3.5 2.1s2.3-.5 3.5-2.1" fill="none" stroke="#6c4534" stroke-width="1.4" stroke-linecap="round"/>',
    '</svg>',
  ].join('');
}

export function renderBusinessLogoSvg(kind: 'whatsapp' | 'messenger' | 'instagram'): string {
  const palette = kind === 'whatsapp'
    ? { bg: '#2f6f62', fg: '#f4f1ea', ring: '#5c9d8f' }
    : kind === 'messenger'
      ? { bg: '#465884', fg: '#f4f1ea', ring: '#7b8cb8' }
      : { bg: '#8a525c', fg: '#f7f2ec', ring: '#c08792' };
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="128" height="128">',
    `<rect width="64" height="64" fill="${palette.bg}"/>`,
    `<circle cx="32" cy="32" r="22" fill="none" stroke="${palette.ring}" stroke-width="2.5"/>`,
    `<text x="32" y="39" text-anchor="middle" font-family="system-ui, sans-serif" font-size="22" font-weight="600" letter-spacing="1" fill="${palette.fg}">ER</text>`,
    '</svg>',
  ].join('');
}

function renderStorefrontScene(): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="640" height="400">',
    '<rect width="320" height="200" fill="#dfe6e5"/>',
    '<circle cx="242" cy="48" r="24" fill="#efd89a"/>',
    '<path d="M0 132 Q85 96 175 124 T320 112 L320 200 L0 200 Z" fill="#8fa39d"/>',
    '<path d="M0 156 Q110 136 220 154 T320 146 L320 200 L0 200 Z" fill="#6f847e"/>',
    '<rect x="114" y="106" width="84" height="58" rx="3" fill="#efe9dd"/>',
    '<polygon points="104,108 156,74 208,108" fill="#8a634c"/>',
    '<rect x="148" y="130" width="18" height="34" rx="2" fill="#5e4637"/>',
    '<rect x="124" y="122" width="16" height="16" rx="2" fill="#bfd0cd"/>',
    '<rect x="174" y="122" width="16" height="16" rx="2" fill="#bfd0cd"/>',
    '</svg>',
  ].join('');
}

function renderParcelScene(): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="640" height="400">',
    '<rect width="320" height="200" fill="#ece6dc"/>',
    '<rect x="0" y="148" width="320" height="52" fill="#d7cec0"/>',
    '<rect x="92" y="66" width="136" height="96" rx="6" fill="#c79d73"/>',
    '<rect x="92" y="66" width="136" height="22" rx="4" fill="#b3885f"/>',
    '<rect x="150" y="66" width="20" height="96" fill="#e6dcc9" opacity="0.85"/>',
    '<rect x="180" y="108" width="36" height="24" rx="2" fill="#f7f4ee"/>',
    '<line x1="186" y1="116" x2="210" y2="116" stroke="#8a7f70" stroke-width="2"/>',
    '<line x1="186" y1="123" x2="204" y2="123" stroke="#b1a696" stroke-width="2"/>',
    '<circle cx="114" cy="126" r="10" fill="#5f8b75"/>',
    '<path d="M109 126 l3.5 3.5 l6.5 -7" fill="none" stroke="#f7f4ee" stroke-width="2.2" stroke-linecap="round"/>',
    '</svg>',
  ].join('');
}

function renderProductScene(kind: 'tote' | 'mug' | 'beans' | 'apron' | 'tumbler' | 'giftwrap' | 'socks'): string {
  const configs: Record<typeof kind, { bg: string; shape: string; label: string }> = {
    tote: {
      bg: '#e8e4dc',
      label: 'CANVAS TOTE',
      shape: '<path d="M128 80c0-28 64-28 64 0" fill="none" stroke="#6f6254" stroke-width="6" stroke-linecap="round"/>'
        + '<polygon points="108,82 212,82 220,164 100,164" fill="#f3efe6" stroke="#b8ae9e" stroke-width="2"/>'
        + '<rect x="134" y="114" width="52" height="18" rx="3" fill="#4f7468"/>',
    },
    mug: {
      bg: '#e2e6e1',
      label: 'POUR-OVER MUG',
      shape: '<path d="M198 98c24 0 24 40 0 40" fill="none" stroke="#c8bdb0" stroke-width="9" stroke-linecap="round"/>'
        + '<rect x="118" y="84" width="84" height="72" rx="14" fill="#f4efe7" stroke="#c1b5a7" stroke-width="2"/>'
        + '<rect x="118" y="128" width="84" height="28" rx="10" fill="#a98268"/>',
    },
    beans: {
      bg: '#e8e1d9',
      label: 'ROASTED BEANS',
      shape: '<rect x="112" y="54" width="96" height="114" rx="8" fill="#5e493b"/>'
        + '<rect x="128" y="86" width="64" height="44" rx="4" fill="#f0e7d8"/>'
        + '<ellipse cx="152" cy="108" rx="7" ry="10" fill="#6f4e37" transform="rotate(-20 152 108)"/>'
        + '<ellipse cx="169" cy="108" rx="7" ry="10" fill="#4c3322" transform="rotate(20 169 108)"/>',
    },
    apron: {
      bg: '#e5e8e2',
      label: 'LINEN APRON',
      shape: '<path d="M136 52h48l6 44 24 22v48H106v-48l24-22z" fill="#7c8f7d"/>'
        + '<path d="M140 52c0-18 40-18 40 0" fill="none" stroke="#5c6c5d" stroke-width="4"/>'
        + '<rect x="134" y="124" width="52" height="26" rx="3" fill="#697a6a"/>',
    },
    tumbler: {
      bg: '#dfe4eb',
      label: 'TRAVEL TUMBLER',
      shape: '<rect x="132" y="54" width="56" height="14" rx="5" fill="#2c3138"/>'
        + '<polygon points="134,68 186,68 180,162 140,162" fill="#485d75"/>'
        + '<rect x="137" y="96" width="46" height="24" fill="#f0f2f5" opacity="0.85"/>',
    },
    giftwrap: {
      bg: '#ece3e2',
      label: 'GIFT WRAPPED',
      shape: '<rect x="108" y="76" width="104" height="86" rx="6" fill="#d9c6c2"/>'
        + '<rect x="150" y="76" width="20" height="86" fill="#8f5b63"/>'
        + '<rect x="108" y="110" width="104" height="18" fill="#8f5b63"/>'
        + '<circle cx="148" cy="72" r="11" fill="none" stroke="#8f5b63" stroke-width="5"/>'
        + '<circle cx="172" cy="72" r="11" fill="none" stroke="#8f5b63" stroke-width="5"/>',
    },
    socks: {
      bg: '#e5e3de',
      label: 'MERINO SOCKS',
      shape: '<path d="M124 58h30v66c0 16 14 26 30 26h14a14 14 0 0 1 0 28h-44c-18 0-30-14-30-32z" fill="#6f7a74"/>'
        + '<rect x="124" y="58" width="30" height="16" fill="#cfc6b8"/>',
    },
  };
  const cfg = configs[kind];
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="640" height="400">',
    `<rect width="320" height="200" fill="${cfg.bg}"/>`,
    cfg.shape,
    `<text x="160" y="186" text-anchor="middle" font-family="system-ui, sans-serif" font-size="11" font-weight="600" letter-spacing="1.6" fill="#59534c">${cfg.label}</text>`,
    '</svg>',
  ].join('');
}

function renderBannerScene(kind: 'ig_post' | 'ig_story' | 'banner_autumn' | 'banner_brew'): string {
  if (kind === 'ig_story') {
    return [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 360" width="360" height="540">',
      '<rect width="240" height="360" fill="#e6ddd0"/>',
      '<circle cx="120" cy="148" r="76" fill="#efe9df"/>',
      '<rect x="78" y="114" width="84" height="68" rx="8" fill="#4f7468"/>',
      '<rect x="92" y="132" width="56" height="10" rx="5" fill="#d9e4e0"/>',
      '<text x="120" y="268" text-anchor="middle" font-family="system-ui, sans-serif" font-size="18" font-weight="600" fill="#3a332d">Fresh restock</text>',
      '<text x="120" y="292" text-anchor="middle" font-family="system-ui, sans-serif" font-size="13" fill="#6b625a">Harbor St. &amp; online</text>',
      '</svg>',
    ].join('');
  }
  if (kind === 'ig_post') {
    return [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 320" width="480" height="480">',
      '<rect width="320" height="320" fill="#eae4da"/>',
      '<rect x="44" y="56" width="232" height="176" rx="14" fill="#d7cfc2"/>',
      '<circle cx="118" cy="144" r="38" fill="#f4efe7"/>',
      '<rect x="172" y="106" width="66" height="76" rx="8" fill="#4f7468"/>',
      '<text x="160" y="272" text-anchor="middle" font-family="system-ui, sans-serif" font-size="16" font-weight="600" fill="#3d362f">Example Retail</text>',
      '<text x="160" y="294" text-anchor="middle" font-family="system-ui, sans-serif" font-size="12" fill="#6e655c">Everyday essentials, made to last</text>',
      '</svg>',
    ].join('');
  }
  const isAutumn = kind === 'banner_autumn';
  const bg = isAutumn ? '#e8dfd3' : '#dfe7e3';
  const accent = isAutumn ? '#8a5a44' : '#3d6960';
  const line1 = isAutumn ? 'Autumn' : 'Morning';
  const line2 = isAutumn ? 'Everyday Essentials' : 'Pour-Over Ritual';
  const sub = isAutumn ? 'Cotton totes &amp; merino basics' : 'Ceramic mugs &amp; fresh beans';
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 210" width="600" height="315">',
    `<rect width="400" height="210" fill="${bg}"/>`,
    `<circle cx="328" cy="105" r="56" fill="${accent}" opacity="0.14"/>`,
    `<rect x="294" y="71" width="68" height="68" rx="14" fill="${accent}"/>`,
    `<circle cx="328" cy="105" r="17" fill="${bg}"/>`,
    `<text x="26" y="72" font-family="system-ui, sans-serif" font-size="20" font-weight="700" fill="#2c2621">${line1}</text>`,
    `<text x="26" y="98" font-family="system-ui, sans-serif" font-size="20" font-weight="700" fill="#2c2621">${line2}</text>`,
    `<text x="26" y="124" font-family="system-ui, sans-serif" font-size="12.5" fill="#5e554d">${sub}</text>`,
    `<rect x="26" y="144" width="94" height="28" rx="6" fill="${accent}"/>`,
    '<text x="73" y="162" text-anchor="middle" font-family="system-ui, sans-serif" font-size="12" font-weight="600" fill="#faf8f5">Shop now</text>',
    '</svg>',
  ].join('');
}

export function renderSceneSvg(scene: SceneKind): string {
  if (scene === 'storefront') return renderStorefrontScene();
  if (scene === 'parcel') return renderParcelScene();
  if (scene === 'ig_post' || scene === 'ig_story' || scene === 'banner_autumn' || scene === 'banner_brew') {
    return renderBannerScene(scene);
  }
  return renderProductScene(scene);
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
  if (ctx.store.getMedia(id)) {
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

export function putSeedSvg(ctx: SimContext, id: string, ownerId: string, svg: string): string {
  return putSeedMedia(ctx, id, ownerId, 'image/svg+xml', Buffer.from(svg, 'utf8'));
}
