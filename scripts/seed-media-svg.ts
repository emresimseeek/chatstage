// SVG source definitions for seed media rendered into seed/media/ by scripts/render-seed-media.ts.
// Kept out of runtime code so the simulator serves real raster images (JPEG/PNG).

export interface PortraitSpec {
  bg: string;
  skin: string;
  hair: string;
  shirt: string;
  hairStyle: 'bob' | 'short' | 'wave' | 'bun' | 'side' | 'curly';
  glasses: boolean;
}

export const PORTRAIT_PRESETS: readonly PortraitSpec[] = [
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

export interface SeedAssetSpec {
  filename: string;
  format: 'jpeg' | 'png';
  width: number;
  height: number;
  svg: string;
}

export function renderPortraitSvg(index: number): string {
  const p = PORTRAIT_PRESETS[Math.abs(Math.floor(index)) % PORTRAIT_PRESETS.length]!;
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
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="320" height="320">',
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
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="320" height="320">',
    `<rect width="64" height="64" fill="${palette.bg}"/>`,
    `<circle cx="32" cy="32" r="22" fill="none" stroke="${palette.ring}" stroke-width="2.5"/>`,
    `<text x="32" y="39" text-anchor="middle" font-family="system-ui, sans-serif" font-size="22" font-weight="600" letter-spacing="1" fill="${palette.fg}">ER</text>`,
    '</svg>',
  ].join('');
}

function renderStorefrontScene(): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="1280" height="800">',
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
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="1280" height="800">',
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
        + '<polygon points="135.8,96 184.2,96 182.7,120 137.3,120" fill="#f0f2f5" opacity="0.85"/>',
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
      shape: '<path d="M124 44h30v66c0 16 14 26 30 26h14a14 14 0 0 1 0 28h-44c-18 0-30-14-30-32z" fill="#6f7a74"/>'
        + '<rect x="124" y="44" width="30" height="16" fill="#cfc6b8"/>',
    },
  };
  const cfg = configs[kind];
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="1280" height="800">',
    `<rect width="320" height="200" fill="${cfg.bg}"/>`,
    cfg.shape,
    `<text x="160" y="186" text-anchor="middle" font-family="system-ui, sans-serif" font-size="11" font-weight="600" letter-spacing="1.6" fill="#59534c">${cfg.label}</text>`,
    '</svg>',
  ].join('');
}

function renderBannerScene(kind: 'ig_post' | 'ig_story' | 'banner_autumn' | 'banner_brew'): string {
  if (kind === 'ig_story') {
    return [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 360" width="1080" height="1620">',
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
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 320" width="1080" height="1080">',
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
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 210" width="1200" height="630">',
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

/** Transparent Messenger-style thumbs-up sticker (id 369239263222822). */
export function renderThumbStickerSvg(): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="256" height="256">',
    '<defs>',
    '<linearGradient id="tg" x1="0%" y1="0%" x2="100%" y2="100%">',
    '<stop offset="0%" stop-color="#35a0ff"/>',
    '<stop offset="100%" stop-color="#0072e5"/>',
    '</linearGradient>',
    '</defs>',
    // Wrist cuff
    '<rect x="14" y="56" width="22" height="52" rx="7" fill="#0066cc"/>',
    '<rect x="16" y="58" width="18" height="48" rx="5" fill="#0a7cff"/>',
    '<circle cx="25" cy="96" r="3" fill="#b3dcff"/>',
    // Hand & raised thumb
    '<path d="M40 58 C48 56 54 44 58 29 C60 20 66 16 72 19 C78 22 80 30 78 40 L75 50 L98 50 C107 50 113 56 112 64 C112 67 110 70 107 72 C110 74 111 78 110 82 C109 86 106 89 102 90 C104 93 104 97 101 101 C98 105 93 108 86 108 L46 108 C42 108 40 105 40 101 Z" fill="url(#tg)"/>',
    // Subtle finger creases
    '<path d="M84 72 L105 72 M84 89 L101 89 M82 64 L106 64" fill="none" stroke="#005bb5" stroke-width="2.5" stroke-linecap="round" opacity="0.28"/>',
    // Soft highlight along thumb
    '<path d="M63 26 C61 36 56 46 49 54" fill="none" stroke="#99d1ff" stroke-width="3.2" stroke-linecap="round" opacity="0.55"/>',
    '</svg>',
  ].join('');
}

export function buildSeedAssetSpecs(): SeedAssetSpec[] {
  const assets: SeedAssetSpec[] = [];
  for (let i = 0; i < PORTRAIT_PRESETS.length; i += 1) {
    assets.push({ filename: `portrait_${i}.jpg`, format: 'jpeg', width: 320, height: 320, svg: renderPortraitSvg(i) });
  }
  for (const kind of ['whatsapp', 'messenger', 'instagram'] as const) {
    assets.push({ filename: `biz_${kind}.jpg`, format: 'jpeg', width: 320, height: 320, svg: renderBusinessLogoSvg(kind) });
  }
  const scenes: ReadonlyArray<[SceneKind, number, number]> = [
    ['storefront', 1280, 800],
    ['parcel', 1280, 800],
    ['tote', 1280, 800],
    ['mug', 1280, 800],
    ['beans', 1280, 800],
    ['apron', 1280, 800],
    ['tumbler', 1280, 800],
    ['giftwrap', 1280, 800],
    ['socks', 1280, 800],
    ['ig_post', 1080, 1080],
    ['ig_story', 1080, 1620],
    ['banner_autumn', 1200, 630],
    ['banner_brew', 1200, 630],
  ];
  for (const [scene, width, height] of scenes) {
    assets.push({ filename: `${scene}.jpg`, format: 'jpeg', width, height, svg: renderSceneSvg(scene) });
  }
  assets.push({ filename: 'sticker_369239263222822.png', format: 'png', width: 256, height: 256, svg: renderThumbStickerSvg() });
  return assets;
}
