// WABA analytics fields and edges: analytics, conversation_analytics, pricing_analytics, template_analytics.
// docs: business-messaging/whatsapp/analytics.md
import { resolveLocale, unknownObject, type ErrorLocale } from '../../core/errors.ts';
import { parseFields, type FieldSelection } from '../../core/fields.ts';
import type { GraphObject, OutgoingResponse, RequestContext, SimContext } from '../../core/types.ts';
import { waExactError, waUserError } from './errors.ts';
import { normalizeDigits, TYPE_MESSAGE, TYPE_WABA } from './state.ts';
import type { WaMessageRecord } from './types.ts';

const DAY_SEC = 24 * 60 * 60;
const HALF_HOUR_SEC = 30 * 60;
const MAX_LOOKBACK_DAYS = 365;
const TEMPLATE_MAX_LOOKBACK_DAYS = 90;

const ANALYTICS_GRANULARITIES = ['HALF_HOUR', 'DAY', 'MONTH'] as const;
const CONVERSATION_GRANULARITIES = ['HALF_HOUR', 'DAILY', 'MONTHLY'] as const;
const PRICING_GRANULARITIES = ['DAILY', 'HALF_HOUR', 'MONTHLY'] as const;
const TEMPLATE_GRANULARITIES = ['DAILY'] as const;

interface ParsedAnalyticsArgs {
  start: number;
  end: number;
  granularity: string;
  phoneNumbers: string[];
  countryCodes: string[];
  productTypes: number[];
  metricTypes: string[];
  dimensions: string[];
  categories: string[];
  pricingTypes: string[];
  directions: string[];
  templateIds: string[];
}

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseListArg(args: readonly string[] | undefined): string[] {
  if (!args || args.length === 0) return [];
  const joined = args.join(',');
  const trimmed = joined.trim();
  if (!trimmed || trimmed === '[]') return [];
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) return parsed.map((v) => String(v).trim()).filter(Boolean);
    } catch {
      return trimmed.slice(1, -1).split(',').map(stripQuotes).filter(Boolean);
    }
  }
  return args.map(stripQuotes).filter(Boolean);
}

function extractSelectionArgs(ctx: RequestContext, fieldName: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const rawFields = ctx.req.query.get('fields') ?? (typeof ctx.req.params.fields === 'string' ? ctx.req.params.fields : undefined);
  const selections: FieldSelection[] = parseFields(rawFields);
  const sel = selections.find((s) => s.name === fieldName);
  if (sel) {
    for (const mod of sel.modifiers) {
      map.set(mod.name, mod.args);
    }
  }
  // Also allow query params for edge endpoints (e.g. GET /{waba}/template_analytics?start=...).
  for (const [k, v] of ctx.req.query.entries()) {
    if (k === 'fields' || k === 'access_token' || k === 'locale') continue;
    if (!map.has(k)) map.set(k, [v]);
  }
  return map;
}

function parseUnixOrDate(raw: string, isEnd: boolean): number | null {
  const trimmed = stripQuotes(raw);
  if (/^\d+$/.test(trimmed)) {
    const n = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(n) ? n : null;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const ms = Date.parse(`${trimmed}T00:00:00Z`);
    if (Number.isNaN(ms)) return null;
    return Math.floor(ms / 1000) + (isEnd ? DAY_SEC : 0);
  }
  return null;
}

function invalidGranularityError(value: string, validValues: readonly string[]): never {
  throw waExactError(`Invalid value '${value}' for parameter 'granularity'. Valid values: ${validValues.join(', ')}`);
}

function lookbackExceededError(locale: ErrorLocale, days: number, isTemplateAnalytics: boolean): never {
  if (isTemplateAnalytics) {
    throw waUserError({
      code: 100,
      subcode: 4182005,
      message: 'Invalid parameter',
      locale,
      errorDataString: '',
      userTitle: {
        en: 'Wrong Start Time',
        tr: 'Başlangıç Zamanı Yanlış',
      },
      userMsg: {
        en: `Start time must be within the query window of the last ${days} days.`,
        tr: `Başlangıç zamanı, son ${days} günün sorgu süresi içinde olmalıdır.`,
      },
    });
  }
  throw waUserError({
    code: 100,
    subcode: 2388336,
    message: 'Invalid parameter',
    locale,
    errorDataString: '',
    userTitle: {
      en: 'Lookback range exceeded',
      tr: 'İnceleme aralığı aşıldı',
    },
    userMsg: {
      en: `Insights can only include the past ${days} days. Please choose a start date within this range.`,
      tr: `İstatistikler sadece son ${days} günü içerebilir. Lütfen bu aralık dahilinde bir başlangıç tarihi seçin.`,
    },
  });
}

function parseAndValidateArgs(
  ctx: RequestContext,
  fieldName: string,
  validGranularities: readonly string[],
  maxLookbackDays: number,
  requireTemplateIds: boolean,
  options?: { caseInsensitiveGranularity?: boolean; skipLookback?: boolean },
): ParsedAnalyticsArgs {
  const locale = resolveLocale(ctx.req);
  const args = extractSelectionArgs(ctx, fieldName);
  const granRaw = stripQuotes(args.get('granularity')?.[0] ?? '');
  if (!granRaw) {
    throw waExactError("(#100) The parameter granularity is required.");
  }
  const granNormalized = options?.caseInsensitiveGranularity ? granRaw.toUpperCase() : granRaw;
  if (!validGranularities.includes(granNormalized)) {
    invalidGranularityError(granRaw, validGranularities);
  }
  const startRaw = args.get('start')?.[0];
  const endRaw = args.get('end')?.[0];
  if (startRaw === undefined) throw waExactError('(#100) The parameter start is required.');
  if (endRaw === undefined) throw waExactError('(#100) The parameter end is required.');
  const start = parseUnixOrDate(startRaw, false);
  const end = parseUnixOrDate(endRaw, true);
  if (start === null || end === null) {
    throw waExactError('(#100) Parameters start and end must be valid UNIX timestamps or YYYY-MM-DD dates.');
  }
  const nowSec = ctx.clock.nowSeconds();
  if (!options?.skipLookback && nowSec - start > maxLookbackDays * DAY_SEC) {
    lookbackExceededError(locale, maxLookbackDays, fieldName === 'template_analytics');
  }
  if (end < start) {
    throw waExactError('(#100) Parameter end must be greater than or equal to start.');
  }
  const templateIds = parseListArg(args.get('template_ids'));
  if (requireTemplateIds) {
    if (templateIds.length === 0) {
      throw waExactError('(#100) The parameter template_ids is required.');
    }
    if (templateIds.length > 10) {
      throw waExactError('(#100) template_ids supports at most 10 template IDs.');
    }
  }
  return {
    start,
    end,
    granularity: granNormalized,
    phoneNumbers: parseListArg(args.get('phone_numbers')).map(normalizeDigits).filter(Boolean),
    countryCodes: parseListArg(args.get('country_codes')).map((c) => c.toUpperCase()),
    productTypes: parseListArg(args.get('product_types')).map((p) => Number.parseInt(p, 10)).filter(Number.isFinite),
    metricTypes: parseListArg(args.get('metric_types')).map((m) => m.toUpperCase()),
    dimensions: parseListArg(args.get('dimensions')).map((d) => d.toUpperCase()),
    categories: parseListArg(args.get('conversation_categories') ?? args.get('pricing_categories')).map((c) => c.toUpperCase()),
    pricingTypes: parseListArg(args.get('pricing_types') ?? args.get('conversation_types')).map((t) => t.toUpperCase()),
    directions: parseListArg(args.get('conversation_directions')).map((d) => d.toUpperCase()),
    templateIds,
  };
}

function getWabaMessages(ctx: SimContext, wabaId: string, args: ParsedAnalyticsArgs): {
  phones: GraphObject[];
  phoneDigitsById: Map<string, string>;
  messages: WaMessageRecord[];
} {
  const allPhones = ctx.store.listConnected(wabaId, 'phone_numbers');
  const phoneDigitsById = new Map<string, string>();
  const allowedIds = new Set<string>();
  const wantedSet = new Set(args.phoneNumbers);
  for (const p of allPhones) {
    const digits = normalizeDigits(String(p.fields.display_phone_number ?? p.id));
    phoneDigitsById.set(p.id, digits);
    if (wantedSet.size === 0 || wantedSet.has(digits)) {
      allowedIds.add(p.id);
    }
  }
  const messages = ctx.store
    .listObjects(TYPE_MESSAGE, 5000)
    .map((o) => o.fields as unknown as WaMessageRecord)
    .filter((m) => {
      if (!allowedIds.has(m.business)) return false;
      const sec = Math.floor(m.at / 1000);
      return sec >= args.start && sec <= args.end;
    });
  return { phones: allPhones, phoneDigitsById, messages };
}

function bucketStartEnd(tsSec: number, granularity: string): { start: number; end: number } {
  if (granularity === 'HALF_HOUR') {
    const start = Math.floor(tsSec / HALF_HOUR_SEC) * HALF_HOUR_SEC;
    return { start, end: start + HALF_HOUR_SEC };
  }
  if (granularity === 'MONTH' || granularity === 'MONTHLY') {
    const d = new Date(tsSec * 1000);
    const start = Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000);
    const end = Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000);
    return { start, end };
  }
  const start = Math.floor(tsSec / DAY_SEC) * DAY_SEC;
  return { start, end: start + DAY_SEC };
}

function isDeliveredStatus(status: string | undefined): boolean {
  return status === 'delivered' || status === 'read' || status === 'played';
}

function isSentStatus(status: string | undefined): boolean {
  return status === 'sent' || isDeliveredStatus(status);
}

export function computeWabaAnalytics(ctx: RequestContext, waba: GraphObject): Record<string, unknown> {
  const args = parseAndValidateArgs(ctx, 'analytics', ANALYTICS_GRANULARITIES, MAX_LOOKBACK_DAYS, false);
  const { phones, phoneDigitsById, messages } = getWabaMessages(ctx, waba.id, args);
  const buckets = new Map<string, { start: number; end: number; sent: number; delivered: number }>();

  for (const m of messages) {
    if (args.productTypes.length > 0) {
      const pt = m.direction === 'in' ? 100 : (m.type === 'template' ? 0 : 2);
      if (!args.productTypes.includes(pt)) continue;
    }
    const { start, end } = bucketStartEnd(Math.floor(m.at / 1000), args.granularity);
    const key = `${start}:${end}`;
    const entry = buckets.get(key) ?? { start, end, sent: 0, delivered: 0 };
    if (m.direction === 'out') {
      if (isSentStatus(m.status)) entry.sent += 1;
      if (isDeliveredStatus(m.status)) entry.delivered += 1;
    }
    buckets.set(key, entry);
  }
  const dataPoints = [...buckets.values()].sort((a, b) => a.start - b.start);
  const outPhones = args.phoneNumbers.length > 0
    ? args.phoneNumbers
    : phones.map((p) => phoneDigitsById.get(p.id) ?? p.id);
  return {
    phone_numbers: outPhones,
    country_codes: args.countryCodes.length > 0 ? args.countryCodes : ['US'],
    granularity: args.granularity,
    data_points: dataPoints,
  };
}

function computeGroupedAnalytics(
  ctx: RequestContext,
  waba: GraphObject,
  fieldName: 'conversation_analytics' | 'pricing_analytics',
  validGranularities: readonly string[],
): Record<string, unknown> | undefined {
  const args = parseAndValidateArgs(ctx, fieldName, validGranularities, MAX_LOOKBACK_DAYS, false, {
    skipLookback: fieldName === 'conversation_analytics',
  });
  const { phoneDigitsById, messages } = getWabaMessages(ctx, waba.id, args);
  const isPricing = fieldName === 'pricing_analytics';
  const dimSet = new Set(args.dimensions);
  const groups = new Map<string, Record<string, unknown>>();

  for (const m of messages) {
    if (m.direction !== 'out' || !isDeliveredStatus(m.status)) continue;
    const category = (m.category ?? 'service').toUpperCase();
    if (args.categories.length > 0 && !args.categories.includes(category)) continue;
    const pricingType = category === 'SERVICE' ? 'FREE_CUSTOMER_SERVICE' : 'REGULAR';
    if (args.pricingTypes.length > 0 && !args.pricingTypes.includes(pricingType)) continue;
    const country = 'US';
    if (args.countryCodes.length > 0 && !args.countryCodes.includes(country)) continue;
    const phoneDigits = phoneDigitsById.get(m.business) ?? m.business;
    const { start, end } = bucketStartEnd(Math.floor(m.at / 1000), args.granularity);

    const dims: Record<string, unknown> = {};
    if (dimSet.has('PHONE')) dims.phone_number = phoneDigits;
    if (dimSet.has('COUNTRY')) dims.country = country;
    if (isPricing) {
      if (dimSet.has('PRICING_CATEGORY')) dims.pricing_category = category;
      if (dimSet.has('PRICING_TYPE')) dims.pricing_type = pricingType;
      if (dimSet.has('TIER') && pricingType === 'REGULAR') {
        dims.tier = category === 'MARKETING' ? '0:MAX' : '0:750000';
      }
    } else {
      if (dimSet.has('CONVERSATION_CATEGORY')) dims.conversation_category = category;
      if (dimSet.has('CONVERSATION_TYPE')) dims.conversation_type = pricingType === 'FREE_CUSTOMER_SERVICE' ? 'FREE_TIER' : 'REGULAR';
      if (dimSet.has('CONVERSATION_DIRECTION')) dims.conversation_direction = 'BUSINESS_INITIATED';
    }
    const key = `${start}:${end}:${JSON.stringify(dims)}`;
    const existing = groups.get(key) ?? {
      start,
      end,
      ...dims,
      ...(isPricing ? { volume: 0, cost: 0 } : { conversation: 0, cost: 0 }),
    };
    const countKey = isPricing ? 'volume' : 'conversation';
    existing[countKey] = Number(existing[countKey] ?? 0) + 1;
    const unitCost = pricingType === 'REGULAR' ? 0.01 : 0;
    existing.cost = Number((Number(existing.cost ?? 0) + unitCost).toFixed(4));
    groups.set(key, existing);
  }
  const wantCost = args.metricTypes.length === 0 || args.metricTypes.includes('COST');
  const wantCount = args.metricTypes.length === 0 || args.metricTypes.includes(isPricing ? 'VOLUME' : 'CONVERSATION');
  const dataPoints = [...groups.values()]
    .sort((a, b) => Number(a.start) - Number(b.start))
    .map((dp) => {
      const copy = { ...dp };
      if (!wantCost) delete copy.cost;
      if (!wantCount) delete copy[isPricing ? 'volume' : 'conversation'];
      return copy;
    });
  if (!isPricing && dataPoints.length === 0) {
    // Observed on the real API, December 2026: conversation_analytics returns empty (omitted) instead of a lookback error.
    return undefined;
  }
  return { data: [{ data_points: dataPoints }] };
}

export function computeConversationAnalytics(ctx: RequestContext, waba: GraphObject): Record<string, unknown> | undefined {
  return computeGroupedAnalytics(ctx, waba, 'conversation_analytics', CONVERSATION_GRANULARITIES);
}

export function computePricingAnalytics(ctx: RequestContext, waba: GraphObject): Record<string, unknown> | undefined {
  return computeGroupedAnalytics(ctx, waba, 'pricing_analytics', PRICING_GRANULARITIES);
}

export function computeTemplateAnalytics(ctx: RequestContext, waba: GraphObject): Record<string, unknown> {
  const args = parseAndValidateArgs(ctx, 'template_analytics', TEMPLATE_GRANULARITIES, TEMPLATE_MAX_LOOKBACK_DAYS, true, {
    caseInsensitiveGranularity: true,
  });
  const { messages } = getWabaMessages(ctx, waba.id, args);
  const wanted = new Set(args.templateIds);
  const buckets = new Map<string, { template_id: string; start: number; end: number; sent: number; delivered: number; read: number; clicked: number }>();

  for (const m of messages) {
    if (m.direction !== 'out' || m.type !== 'template' || !m.template_id || !wanted.has(m.template_id)) continue;
    const { start, end } = bucketStartEnd(Math.floor(m.at / 1000), 'DAILY');
    const key = `${m.template_id}:${start}`;
    const entry = buckets.get(key) ?? { template_id: m.template_id, start, end, sent: 0, delivered: 0, read: 0, clicked: 0 };
    if (isSentStatus(m.status)) entry.sent += 1;
    if (isDeliveredStatus(m.status)) entry.delivered += 1;
    if (m.status === 'read') entry.read += 1;
    entry.clicked += m.click_count ?? 0;
    buckets.set(key, entry);
  }
  const want = (metric: string): boolean => args.metricTypes.length === 0 || args.metricTypes.includes(metric);
  const dataPoints = [...buckets.values()].map((dp) => {
    const out: Record<string, unknown> = { template_id: dp.template_id, start: dp.start, end: dp.end };
    if (want('SENT')) out.sent = dp.sent;
    if (want('DELIVERED')) out.delivered = dp.delivered;
    if (want('READ')) out.read = dp.read;
    if (dp.clicked > 0 || args.metricTypes.includes('CLICKED')) {
      out.clicked = [{ type: 'url_button', count: dp.clicked }];
    }
    if (want('COST')) {
      const spent = Number((dp.delivered * 0.01).toFixed(4));
      out.cost = [
        { type: 'amount_spent', value: spent },
        { type: 'cost_per_delivered', value: dp.delivered > 0 ? 0.01 : 0 },
      ];
    }
    return out;
  });
  return { data: [{ granularity: 'DAILY', product_type: 'cloud_api', data_points: dataPoints }] };
}

export function handleWabaAnalyticsEdge(
  ctx: RequestContext,
  pathParams: Record<string, string>,
  kind: 'conversation_analytics' | 'pricing_analytics' | 'template_analytics',
): OutgoingResponse {
  const wabaId = pathParams.wabaId ?? '';
  const waba = ctx.store.getObject(wabaId);
  if (!waba || waba.type !== TYPE_WABA) {
    throw unknownObject(wabaId);
  }
  const body = kind === 'conversation_analytics'
    ? (computeConversationAnalytics(ctx, waba) ?? { data: [] })
    : kind === 'pricing_analytics'
      ? (computePricingAnalytics(ctx, waba) ?? { data: [] })
      : computeTemplateAnalytics(ctx, waba);
  return { status: 200, body };
}
