// Seed data for Catalog: preserves ProductCatalog 100000000401, ProductSet 100000000411 and
// SKU-1001/SKU-1002 (minimal & full). Full mode attaches raster product images and adds 4 items.
import { loadSceneAsset, putSeedScene, upgradeSeedSvgMedia } from '../../../seed/assets.ts';
import { isMinimalSeed } from '../../../seed/mode.ts';
import type { SimContext } from '../../core/types.ts';
import { upsertProductItem } from './feeds.ts';

function seedExtraProducts(ctx: SimContext, catalogId: string): void {
  const extras = [
    {
      rid: 'SKU-1003',
      title: 'Ceramic Pour-Over Mug',
      description: 'Wheel-thrown stoneware mug glazed in sand beige.',
      price: '28.00 USD',
      link: 'https://example.invalid/products/pour-over-mug',
      image_link: putSeedScene(ctx, 'seed_cat_mug', catalogId, 'mug'),
      product_type: 'Kitchen > Drinkware',
    },
    {
      rid: 'SKU-1004',
      title: 'Linen Kitchen Apron',
      description: 'Stonewashed olive linen apron with deep front pockets.',
      price: '42.00 USD',
      link: 'https://example.invalid/products/linen-apron',
      image_link: putSeedScene(ctx, 'seed_cat_apron', catalogId, 'apron'),
      product_type: 'Kitchen > Textiles',
    },
    {
      rid: 'SKU-1005',
      title: 'Roasted Bean Sampler',
      description: 'Small-batch medium roast coffee beans, 3 x 250g pack.',
      price: '34.50 USD',
      link: 'https://example.invalid/products/bean-sampler',
      image_link: putSeedScene(ctx, 'seed_cat_beans', catalogId, 'beans'),
      product_type: 'Pantry > Coffee',
    },
    {
      rid: 'SKU-1006',
      title: 'Insulated Travel Tumbler',
      description: 'Double-wall stainless steel tumbler in slate blue.',
      price: '29.00 USD',
      link: 'https://example.invalid/products/travel-tumbler',
      image_link: putSeedScene(ctx, 'seed_cat_tumbler', catalogId, 'tumbler'),
      product_type: 'Accessories > Drinkware',
    },
  ];
  for (const item of extras) {
    upsertProductItem(ctx, catalogId, item.rid, {
      title: item.title,
      description: item.description,
      availability: 'in stock',
      condition: 'new',
      price: item.price,
      brand: 'Example Goods',
      link: item.link,
      image_link: item.image_link,
      product_type: item.product_type,
    });
  }
}

export function upgradeCatalogSeedMedia(ctx: SimContext): void {
  upgradeSeedSvgMedia(ctx, 'seed_cat_tote', loadSceneAsset('tote'));
  upgradeSeedSvgMedia(ctx, 'seed_cat_socks', loadSceneAsset('socks'));
  upgradeSeedSvgMedia(ctx, 'seed_cat_mug', loadSceneAsset('mug'));
  upgradeSeedSvgMedia(ctx, 'seed_cat_apron', loadSceneAsset('apron'));
  upgradeSeedSvgMedia(ctx, 'seed_cat_beans', loadSceneAsset('beans'));
  upgradeSeedSvgMedia(ctx, 'seed_cat_tumbler', loadSceneAsset('tumbler'));
}

export function seedCatalog(ctx: SimContext): void {
  if (ctx.store.listObjects('ProductCatalog', 1).length > 0) return;
  const business = ctx.store.listObjects('Business', 1)[0];
  const catalogId = '100000000401';
  const setId = '100000000411';
  const now = ctx.clock.nowMs();

  ctx.store.putObject({
    id: catalogId,
    type: 'ProductCatalog',
    fields: { id: catalogId, name: 'Example Retail Catalog', vertical: 'commerce', ...(business ? { business: business.id } : {}) },
    created: now,
    updated: now,
    deleted: false,
  });
  if (business) ctx.store.connect(business.id, 'owned_product_catalogs', catalogId);

  const minimal = isMinimalSeed(ctx);
  const toteImg = minimal ? 'https://example.invalid/images/tote-bag.jpg' : putSeedScene(ctx, 'seed_cat_tote', catalogId, 'tote');
  const socksImg = minimal ? 'https://example.invalid/images/crew-socks.jpg' : putSeedScene(ctx, 'seed_cat_socks', catalogId, 'socks');

  upsertProductItem(ctx, catalogId, 'SKU-1001', {
    title: 'Canvas Tote Bag',
    description: 'Durable organic cotton tote bag for everyday shopping.',
    availability: 'in stock',
    condition: 'new',
    price: '24.99 USD',
    brand: 'Example Goods',
    link: 'https://example.invalid/products/tote-bag',
    image_link: toteImg,
    product_type: 'Accessories > Bags',
  });
  upsertProductItem(ctx, catalogId, 'SKU-1002', {
    title: 'Merino Crew Socks',
    description: 'Breathable merino wool socks in neutral colors.',
    availability: 'in stock',
    condition: 'new',
    price: '14.00 USD',
    brand: 'Example Goods',
    link: 'https://example.invalid/products/crew-socks',
    image_link: socksImg,
    product_type: 'Apparel > Socks',
  });

  if (!minimal) seedExtraProducts(ctx, catalogId);

  ctx.store.putObject({
    id: setId,
    type: 'ProductSet',
    fields: { id: setId, name: 'All Products', product_catalog: catalogId, filter: {} },
    created: now,
    updated: now,
    deleted: false,
  });
  ctx.store.connect(catalogId, 'product_sets', setId);
}
