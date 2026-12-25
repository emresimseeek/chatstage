// Product Catalog validation, product set filter evaluation and diagnostics builder.
// docs: ads-commerce/marketing-api/reference/product-catalog/items_batch.md
// docs: ads-commerce/marketing-api/reference/product-catalog/product_sets.md
// docs: ads-commerce/marketing-api/reference/product-catalog/diagnostics.md
import type { GraphObject } from '../../core/types.ts';

export const MAX_BATCH_ITEMS = 5000;

export const ALLOWED_AVAILABILITY = new Set([
  'in stock',
  'out of stock',
  'available for order',
  'discontinued',
  'preorder',
  'pending',
]);

export const ALLOWED_CONDITION = new Set(['new', 'refurbished', 'used']);

export const PRICE_WITH_CURRENCY_RE = /^\d+(?:\.\d{1,2})?\s+[A-Z]{3}$/;

export interface BatchMessage {
  message: string;
}

export interface ItemValidationStatus {
  retailer_id: string;
  errors: BatchMessage[];
  warnings: BatchMessage[];
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function parseJsonMaybe(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  const code = trimmed.codePointAt(0);
  if (code === 0x7b || code === 0x5b) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

export function parsePriceString(raw: unknown): { amountMinor: number; currency: string } | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d+(?:\.\d{1,2})?)\s+([A-Za-z]{3})$/.exec(raw.trim());
  if (!m?.[1] || !m[2]) return null;
  return { amountMinor: Math.round(Number(m[1]) * 100), currency: m[2].toUpperCase() };
}

export function validateBatchItem(
  method: string,
  data: Record<string, unknown>,
  allowUpsert: boolean,
  exists: boolean,
): ItemValidationStatus {
  const retailerId = String(data.id ?? data.retailer_id ?? '').trim();
  const errors: BatchMessage[] = [];
  const warnings: BatchMessage[] = [];

  if (!retailerId) {
    errors.push({ message: 'Missing required identifier field: id (retailer_id).' });
    return { retailer_id: '', errors, warnings };
  }
  if (retailerId.length > 100) {
    errors.push({ message: 'Field id exceeds maximum length of 100 characters.' });
  }

  if (method === 'DELETE') {
    if (!exists) warnings.push({ message: `Item '${retailerId}' does not exist in catalog.` });
    return { retailer_id: retailerId, errors, warnings };
  }

  if (method === 'UPDATE' && !exists && !allowUpsert) {
    errors.push({ message: `Item '${retailerId}' does not exist and allow_upsert is false.` });
    return { retailer_id: retailerId, errors, warnings };
  }

  const isFullRequired = method === 'CREATE' || (method === 'UPDATE' && !exists && allowUpsert);
  const title = data.title ?? data.name;
  const description = data.description;
  const availability = data.availability;
  const condition = data.condition;
  const price = data.price;
  const link = data.link ?? data.url;
  const image = data.image_link ?? data.image_url ?? data.image;

  if (isFullRequired) {
    if (!title || String(title).trim().length === 0) errors.push({ message: 'Missing required field: title.' });
    if (!description || String(description).trim().length === 0) errors.push({ message: 'Missing required field: description.' });
    if (!availability) errors.push({ message: 'Missing required field: availability.' });
    if (!condition) errors.push({ message: 'Missing required field: condition.' });
    if (price === undefined || price === null || String(price).trim() === '') errors.push({ message: 'Missing required field: price.' });
    if (!link) errors.push({ message: 'Missing required field: link.' });
    if (!image || (Array.isArray(image) && image.length === 0)) errors.push({ message: 'Missing required field: image_link or image.' });
  }

  if (title !== undefined && String(title).length > 200) {
    errors.push({ message: 'Field title exceeds maximum length of 200 characters.' });
  }
  if (description !== undefined && String(description).length > 5000) {
    errors.push({ message: 'Field description exceeds maximum length of 5000 characters.' });
  }
  if (availability !== undefined && !ALLOWED_AVAILABILITY.has(String(availability).toLowerCase())) {
    errors.push({ message: `Invalid availability '${String(availability)}'. Expected one of: in stock, out of stock, available for order, discontinued.` });
  }
  if (condition !== undefined && !ALLOWED_CONDITION.has(String(condition).toLowerCase())) {
    errors.push({ message: `Invalid condition '${String(condition)}'. Expected one of: new, refurbished, used.` });
  }
  if (price !== undefined && typeof price === 'string' && !PRICE_WITH_CURRENCY_RE.test(price.trim().toUpperCase())) {
    errors.push({ message: `Invalid price format '${price}'. Expected '<amount> <ISO 4217 currency>', e.g. '9.99 USD'.` });
  }
  if (link !== undefined) {
    const ls = String(link);
    if (!ls.startsWith('http://') && !ls.startsWith('https://')) {
      errors.push({ message: `Invalid link '${ls}'. URL must begin with http:// or https://.` });
    }
  }
  if (!data.brand && isFullRequired) warnings.push({ message: 'Recommended field missing: brand.' });
  if (!data.gtin && isFullRequired) warnings.push({ message: 'Recommended field missing: gtin.' });

  return { retailer_id: retailerId, errors, warnings };
}

export function normalizeProductFields(data: Record<string, unknown>, retailerId: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...data, retailer_id: retailerId };
  if (data.title !== undefined && out.name === undefined) out.name = data.title;
  if (data.name !== undefined && out.title === undefined) out.title = data.name;
  if (data.link !== undefined && out.url === undefined) out.url = data.link;
  if (data.url !== undefined && out.link === undefined) out.link = data.url;
  if (data.image_link !== undefined && out.image_url === undefined) out.image_url = data.image_link;
  if (data.image_url !== undefined && out.image_link === undefined) out.image_link = data.image_url;
  if (Array.isArray(data.image) && data.image.length > 0 && out.image_url === undefined) {
    const first = data.image[0];
    if (isPlainObject(first) && typeof first.url === 'string') {
      out.image_url = first.url;
      out.image_link = first.url;
    }
  }
  if (typeof data.price === 'string') {
    const parsed = parsePriceString(data.price);
    if (parsed) {
      out.price = `${(parsed.amountMinor / 100).toFixed(2)} ${parsed.currency}`;
      out.currency = parsed.currency;
      out._price_minor = parsed.amountMinor;
    }
  } else if (typeof data.price === 'number') {
    out._price_minor = data.price;
    if (typeof data.currency === 'string') {
      out.currency = data.currency.toUpperCase();
    }
  }
  return out;
}

function getComparableField(item: GraphObject, field: string): unknown {
  if (field === 'price_amount') return item.fields._price_minor ?? item.fields.price;
  if (field === 'title' || field === 'name') return item.fields.name ?? item.fields.title;
  return item.fields[field];
}

function evalOperator(actual: unknown, op: string, expected: unknown): boolean {
  const actualStr = String(actual ?? '').toLowerCase();
  const expectedStr = String(expected ?? '').toLowerCase();
  switch (op) {
    case 'eq':
    case 'i_eq':
      return actualStr === expectedStr;
    case 'neq':
    case 'i_neq':
      return actualStr !== expectedStr;
    case 'contains':
    case 'i_contains':
      return actualStr.includes(expectedStr);
    case 'not_contains':
    case 'i_not_contains':
      return !actualStr.includes(expectedStr);
    case 'starts_with':
    case 'i_starts_with':
      return actualStr.startsWith(expectedStr);
    case 'is_any':
      return Array.isArray(expected) && expected.some((v) => String(v).toLowerCase() === actualStr);
    case 'is_none':
      return Array.isArray(expected) && expected.every((v) => String(v).toLowerCase() !== actualStr);
    case 'gt':
      return Number(actual) > Number(expected);
    case 'gte':
      return Number(actual) >= Number(expected);
    case 'lt':
      return Number(actual) < Number(expected);
    case 'lte':
      return Number(actual) <= Number(expected);
    default:
      return true;
  }
}

export function matchesProductSetFilter(item: GraphObject, rawFilter: unknown): boolean {
  const filter = parseJsonMaybe(rawFilter);
  if (!filter || !isPlainObject(filter) || Object.keys(filter).length === 0) {
    return true;
  }
  for (const [key, value] of Object.entries(filter)) {
    if (key === 'and' && Array.isArray(value)) {
      if (!value.every((sub) => matchesProductSetFilter(item, sub))) return false;
      continue;
    }
    if (key === 'or' && Array.isArray(value)) {
      if (!value.some((sub) => matchesProductSetFilter(item, sub))) return false;
      continue;
    }
    if (isPlainObject(value)) {
      const actual = getComparableField(item, key);
      for (const [op, expected] of Object.entries(value)) {
        if (!evalOperator(actual, op, expected)) return false;
      }
    }
  }
  return true;
}

export interface DiagnosticGroup {
  type: string;
  severity: 'MUST_FIX' | 'OPPORTUNITY';
  title: string;
  description: string;
  number_of_affected_entities: number;
  affected_channels: string[];
  affected_entity: string;
  call_to_action: string;
  sample_affected_entities: Array<{ id: string; name: string }>;
}

export function buildCatalogDiagnostics(
  products: readonly GraphObject[],
  filters: {
    severities?: Set<string>;
    types?: Set<string>;
    affectedChannels?: Set<string>;
    affectedEntities?: Set<string>;
  },
): DiagnosticGroup[] {
  const groups: DiagnosticGroup[] = [];
  const missingBrand = products.filter((p) => !p.fields.brand);
  const missingImage = products.filter((p) => !p.fields.image_url && !p.fields.image_link && !p.fields.image);
  const outOfStock = products.filter((p) => String(p.fields.availability ?? '').toLowerCase() === 'out of stock');
  const shortDesc = products.filter((p) => String(p.fields.description ?? '').trim().length < 20);

  if (missingImage.length > 0) {
    groups.push({
      type: 'ATTRIBUTES_MISSING',
      severity: 'MUST_FIX',
      title: 'Missing product images',
      description: 'Items require a valid image_link or image URL to be displayed in ads and shops.',
      number_of_affected_entities: missingImage.length,
      affected_channels: ['da', 'shops', 'whatsapp'],
      affected_entity: 'product_item',
      call_to_action: 'Add image_link to each affected product item.',
      sample_affected_entities: missingImage.slice(0, 5).map((p) => ({ id: p.id, name: String(p.fields.name ?? p.id) })),
    });
  }
  if (missingBrand.length > 0) {
    groups.push({
      type: 'ATTRIBUTES_MISSING',
      severity: 'OPPORTUNITY',
      title: 'Missing brand attribute',
      description: 'Adding brand improves ad relevance and catalog quality.',
      number_of_affected_entities: missingBrand.length,
      affected_channels: ['da', 'shops'],
      affected_entity: 'product_item',
      call_to_action: 'Provide the brand field on each item.',
      sample_affected_entities: missingBrand.slice(0, 5).map((p) => ({ id: p.id, name: String(p.fields.name ?? p.id) })),
    });
  }
  if (shortDesc.length > 0) {
    groups.push({
      type: 'LOW_QUALITY_TITLE_AND_DESCRIPTION',
      severity: 'OPPORTUNITY',
      title: 'Short product descriptions',
      description: 'Descriptions shorter than 20 characters reduce product discovery.',
      number_of_affected_entities: shortDesc.length,
      affected_channels: ['da', 'shops', 'marketplace'],
      affected_entity: 'product_item',
      call_to_action: 'Expand product descriptions with relevant details.',
      sample_affected_entities: shortDesc.slice(0, 5).map((p) => ({ id: p.id, name: String(p.fields.name ?? p.id) })),
    });
  }
  if (outOfStock.length > 0) {
    groups.push({
      type: 'DA_VISIBILITY_ISSUES',
      severity: 'OPPORTUNITY',
      title: 'Items marked out of stock',
      description: 'Out of stock items are excluded from dynamic ad delivery.',
      number_of_affected_entities: outOfStock.length,
      affected_channels: ['da', 'shops'],
      affected_entity: 'product_item',
      call_to_action: 'Restock or update availability.',
      sample_affected_entities: outOfStock.slice(0, 5).map((p) => ({ id: p.id, name: String(p.fields.name ?? p.id) })),
    });
  }

  return groups.filter((g) => {
    if (filters.severities && filters.severities.size > 0 && !filters.severities.has(g.severity)) return false;
    if (filters.types && filters.types.size > 0 && !filters.types.has(g.type)) return false;
    if (filters.affectedEntities && filters.affectedEntities.size > 0 && !filters.affectedEntities.has(g.affected_entity)) return false;
    if (filters.affectedChannels && filters.affectedChannels.size > 0) {
      if (!g.affected_channels.some((ch) => filters.affectedChannels?.has(ch))) return false;
    }
    return true;
  });
}
