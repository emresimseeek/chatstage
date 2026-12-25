// Synchronous and asynchronous (AdReportRun) Ads Insights API.
// docs: ads-commerce/marketing-api/insights.md
// docs: ads-commerce/marketing-api/insights/breakdowns.md
// docs: ads-commerce/marketing-api/insights/error-codes.md
import { unknownObject, unsupportedRequest } from '../../core/errors.ts';
import { paginate, parsePagingParams } from '../../core/paging.ts';
import type { GraphObject, OutgoingResponse, RequestContext } from '../../core/types.ts';
import {
  SUPPORTED_ACTION_BREAKDOWNS,
  SUPPORTED_BREAKDOWNS,
  SUPPORTED_DATE_PRESETS,
  UNAVAILABLE_FIELDS_WITH_BREAKDOWNS,
  adsError,
} from './constants.ts';
import {
  applyAdsHeadersAndThrottle,
  asString,
  formatDateUtc,
  formatIsoTime,
  parseJsonParam,
  parseRecord,
  parseStringList,
} from './helpers.ts';
import {
  BREAKDOWN_VALUES,
  breakdownWeights,
  ensureUpToCurrentClock,
  listLedgerRows,
  splitIntegerByWeights,
  type DailyMetrics,
} from './simulation.ts';

const INSIGHT_PARENT_TYPES = new Set(['AdAccount', 'Campaign', 'AdSet', 'Ad', 'AdReportRun']);
const DEFAULT_INSIGHT_FIELDS = ['account_id', 'campaign_id', 'adset_id', 'ad_id', 'impressions', 'spend', 'clicks', 'reach'];

interface InsightFilter {
  field: string;
  operator: string;
  value: unknown;
}

function resolveDateRange(ctx: RequestContext): { since: string; until: string } {
  const now = ctx.clock.nowMs();
  const dayMs = 24 * 3600 * 1000;
  const timeRangeRaw = parseRecord(ctx.req.query.get('time_range') ?? ctx.req.params.time_range);
  if (timeRangeRaw) {
    const since = asString(timeRangeRaw.since);
    const until = asString(timeRangeRaw.until);
    if (!since || !until || !/^\d{4}-\d{2}-\d{2}$/.test(since) || !/^\d{4}-\d{2}-\d{2}$/.test(until) || since > until) {
      throw adsError({
        code: 100,
        message: '(#100) Invalid time_range. Use {"since":"YYYY-MM-DD","until":"YYYY-MM-DD"} with since <= until.',
        userTitle: 'Invalid time range',
        userMessage: 'Specify valid since and until dates in YYYY-MM-DD format.',
        blame: [['time_range']],
      });
    }
    return { since, until };
  }

  const preset = (asString(ctx.req.query.get('date_preset') ?? ctx.req.params.date_preset) ?? 'last_30d').toLowerCase();
  if (!SUPPORTED_DATE_PRESETS.has(preset)) {
    throw adsError({
      code: 100,
      message: `(#100) Param date_preset must be one of {${[...SUPPORTED_DATE_PRESETS].join(', ')}} - got "${preset}".`,
      userTitle: 'Invalid date preset',
      userMessage: `Choose a valid date_preset instead of '${preset}'.`,
      blame: [['date_preset']],
    });
  }
  const today = formatDateUtc(now);
  switch (preset) {
    case 'today': return { since: today, until: today };
    case 'yesterday': {
      const y = formatDateUtc(now - dayMs);
      return { since: y, until: y };
    }
    case 'last_3d': return { since: formatDateUtc(now - 2 * dayMs), until: today };
    case 'last_7d': return { since: formatDateUtc(now - 6 * dayMs), until: today };
    case 'last_14d': return { since: formatDateUtc(now - 13 * dayMs), until: today };
    case 'last_28d': return { since: formatDateUtc(now - 27 * dayMs), until: today };
    case 'last_90d': return { since: formatDateUtc(now - 89 * dayMs), until: today };
    case 'maximum':
    case 'data_maximum': return { since: formatDateUtc(now - 365 * dayMs), until: today };
    default: return { since: formatDateUtc(now - 29 * dayMs), until: today };
  }
}

function validateBreakdownsAndFields(fields: readonly string[], breakdowns: readonly string[], actionBreakdowns: readonly string[]): void {
  for (const b of breakdowns) {
    if (!SUPPORTED_BREAKDOWNS.has(b)) {
      throw adsError({
        code: 2,
        subcode: 1504041,
        message: `(#2) Invalid breakdown '${b}'. No data is available for the requested metrics and breakdowns.`,
        userTitle: 'Invalid breakdown',
        userMessage: `Breakdown '${b}' is not supported.`,
        blame: [['breakdowns']],
      });
    }
  }
  for (const ab of actionBreakdowns) {
    if (!SUPPORTED_ACTION_BREAKDOWNS.has(ab)) {
      throw adsError({
        code: 100,
        message: `(#100) Param action_breakdowns must be one of {${[...SUPPORTED_ACTION_BREAKDOWNS].join(', ')}} - got "${ab}".`,
        userTitle: 'Invalid action breakdown',
        userMessage: `Action breakdown '${ab}' is not supported.`,
        blame: [['action_breakdowns']],
      });
    }
  }
  if (breakdowns.length > 0) {
    for (const f of fields) {
      if (UNAVAILABLE_FIELDS_WITH_BREAKDOWNS.has(f)) {
        throw adsError({
          code: 100,
          message: `(#100) Field '${f}' cannot be requested with breakdowns.`,
          userTitle: 'Incompatible field and breakdown',
          userMessage: `Remove '${f}' or remove breakdowns from the query.`,
          blame: [['fields'], ['breakdowns']],
        });
      }
    }
  }
}

function defaultLevel(parent: GraphObject): 'account' | 'campaign' | 'adset' | 'ad' {
  if (parent.type === 'Ad') return 'ad';
  if (parent.type === 'AdSet') return 'adset';
  if (parent.type === 'Campaign') return 'campaign';
  return 'account';
}

function groupBucketDate(date: string, increment: string): string {
  if (increment === 'all_days') return 'ALL';
  if (increment === 'monthly') return date.slice(0, 7);
  return date;
}

function expandMetricsByBreakdowns(metrics: DailyMetrics, breakdowns: readonly string[]): Array<{ dims: Record<string, string>; m: DailyMetrics }> {
  const activeDims = breakdowns.filter((b) => BREAKDOWN_VALUES[b]);
  if (activeDims.length === 0) return [{ dims: {}, m: metrics }];

  let buckets: Array<{ dims: Record<string, string>; m: DailyMetrics }> = [{ dims: {}, m: metrics }];
  for (const dim of activeDims) {
    const values = BREAKDOWN_VALUES[dim] ?? ['unknown'];
    const next: Array<{ dims: Record<string, string>; m: DailyMetrics }> = [];
    for (const b of buckets) {
      const weights = breakdownWeights(`${metrics.adId}:${metrics.date}:${dim}:${JSON.stringify(b.dims)}`, values.length);
      const spend = splitIntegerByWeights(b.m.spendCents, weights);
      const imps = splitIntegerByWeights(b.m.impressions, weights);
      const reach = splitIntegerByWeights(b.m.reach, weights);
      const clicks = splitIntegerByWeights(b.m.clicks, weights);
      const links = splitIntegerByWeights(b.m.linkClicks, weights);
      const purchases = splitIntegerByWeights(b.m.purchases, weights);
      const purchaseVal = splitIntegerByWeights(b.m.purchaseValueCents, weights);
      const leads = splitIntegerByWeights(b.m.leads, weights);
      const convs = splitIntegerByWeights(b.m.conversations, weights);
      const views = splitIntegerByWeights(b.m.videoViews, weights);

      for (let i = 0; i < values.length; i += 1) {
        const val = values[i] ?? 'unknown';
        next.push({
          dims: { ...b.dims, [dim]: val },
          m: {
            ...b.m,
            spendCents: spend[i] ?? 0,
            impressions: imps[i] ?? 0,
            reach: reach[i] ?? 0,
            clicks: clicks[i] ?? 0,
            linkClicks: links[i] ?? 0,
            purchases: purchases[i] ?? 0,
            purchaseValueCents: purchaseVal[i] ?? 0,
            leads: leads[i] ?? 0,
            conversations: convs[i] ?? 0,
            videoViews: views[i] ?? 0,
          },
        });
      }
    }
    buckets = next;
  }
  return buckets;
}

function formatInsightRow(
  m: DailyMetrics,
  dims: Record<string, string>,
  fields: readonly string[],
  dateStart: string,
  dateStop: string,
  actionBreakdowns: readonly string[],
  attributionWindows: readonly string[],
): Record<string, unknown> {
  const offset = m.currencyOffset || 100;
  const spend = m.spendCents / offset;
  const purchaseValue = m.purchaseValueCents / offset;
  const ctr = m.impressions > 0 ? (m.clicks / m.impressions) * 100 : 0;
  const cpc = m.clicks > 0 ? spend / m.clicks : 0;
  const cpm = m.impressions > 0 ? (spend / m.impressions) * 1000 : 0;
  const cpp = m.reach > 0 ? (spend / m.reach) * 1000 : 0;
  const frequency = m.reach > 0 ? m.impressions / m.reach : 0;

  const actions: Array<Record<string, string>> = [];
  const actionValues: Array<Record<string, string>> = [];
  const withWindow = (entry: Record<string, string>): Record<string, string> => {
    for (const w of attributionWindows) {
      entry[w] = entry.value ?? '0';
    }
    if (actionBreakdowns.includes('action_reaction')) entry.action_reaction = 'like';
    if (actionBreakdowns.includes('action_device')) entry.action_device = 'iphone';
    if (actionBreakdowns.includes('action_destination')) entry.action_destination = 'website';
    return entry;
  };
  if (m.linkClicks > 0) actions.push(withWindow({ action_type: 'link_click', value: String(m.linkClicks) }));
  if (m.purchases > 0) {
    actions.push(withWindow({ action_type: 'purchase', value: String(m.purchases) }));
    actionValues.push(withWindow({ action_type: 'purchase', value: purchaseValue.toFixed(2) }));
  }
  if (m.leads > 0) actions.push(withWindow({ action_type: 'lead', value: String(m.leads) }));
  if (m.conversations > 0) actions.push(withWindow({ action_type: 'onsite_conversion.messaging_conversation_started_7d', value: String(m.conversations) }));
  if (m.videoViews > 0) actions.push(withWindow({ action_type: 'video_view', value: String(m.videoViews) }));

  const row: Record<string, unknown> = {
    date_start: dateStart,
    date_stop: dateStop,
    ...dims,
  };
  const fieldSet = new Set(fields);
  const paCreatorOnly = dims.pa_creator_ig_handle !== undefined;
  const wants = (name: string): boolean => fieldSet.has(name);

  if (wants('account_id')) row.account_id = m.accountId.replace(/^act_/, '');
  if (wants('account_name')) row.account_name = m.accountName;
  if (wants('campaign_id')) row.campaign_id = m.campaignId;
  if (wants('campaign_name')) row.campaign_name = m.campaignName;
  if (wants('adset_id')) row.adset_id = m.adsetId;
  if (wants('adset_name')) row.adset_name = m.adsetName;
  if (wants('ad_id')) row.ad_id = m.adId;
  if (wants('ad_name')) row.ad_name = m.adName;
  if (wants('impressions')) row.impressions = String(m.impressions);
  if (wants('reach')) row.reach = String(m.reach);
  if (wants('inline_link_clicks')) row.inline_link_clicks = String(m.linkClicks);
  if (!paCreatorOnly) {
    if (wants('spend')) row.spend = spend.toFixed(offset === 1 ? 0 : 2);
    if (wants('clicks')) row.clicks = String(m.clicks);
    if (wants('ctr')) row.ctr = ctr.toFixed(6);
    if (wants('cpc')) row.cpc = cpc.toFixed(4);
    if (wants('cpm')) row.cpm = cpm.toFixed(4);
    if (wants('cpp')) row.cpp = cpp.toFixed(4);
    if (wants('frequency')) row.frequency = frequency.toFixed(4);
    if (wants('actions')) row.actions = actions;
    if (wants('action_values')) row.action_values = actionValues;
    if (wants('cost_per_action_type')) {
      row.cost_per_action_type = actions.map((a) => ({
        action_type: a.action_type,
        value: (Number(a.value) > 0 ? spend / Number(a.value) : 0).toFixed(4),
      }));
    }
    if (wants('purchase_roas')) {
      row.purchase_roas = spend > 0 ? [{ action_type: 'omni_purchase', value: (purchaseValue / spend).toFixed(4) }] : [];
    }
  }
  return row;
}

function applyFiltering(rows: Record<string, unknown>[], rawFiltering: unknown): Record<string, unknown>[] {
  const parsed = parseJsonParam(rawFiltering);
  if (!Array.isArray(parsed) || parsed.length === 0) return rows;
  return rows.filter((row) => {
    for (const item of parsed) {
      const f = item as InsightFilter;
      const val = row[f.field];
      const numVal = Number(val);
      const target = f.value;
      switch (f.operator) {
        case 'EQUAL': if (String(val) !== String(target)) return false; break;
        case 'NOT_EQUAL': if (String(val) === String(target)) return false; break;
        case 'GREATER_THAN': if (!(numVal > Number(target))) return false; break;
        case 'GREATER_THAN_OR_EQUAL': if (!(numVal >= Number(target))) return false; break;
        case 'LESS_THAN': if (!(numVal < Number(target))) return false; break;
        case 'LESS_THAN_OR_EQUAL': if (!(numVal <= Number(target))) return false; break;
        case 'IN': if (!Array.isArray(target) || !target.map(String).includes(String(val))) return false; break;
        case 'NOT_IN': if (Array.isArray(target) && target.map(String).includes(String(val))) return false; break;
        case 'CONTAIN': if (!String(val ?? '').toLowerCase().includes(String(target).toLowerCase())) return false; break;
        default: break;
      }
    }
    return true;
  });
}

function applySorting(rows: Record<string, unknown>[], rawSort: unknown): Record<string, unknown>[] {
  const sorts = parseStringList(rawSort);
  if (sorts.length === 0) return rows;
  const spec = sorts[0] ?? '';
  const m = /^(.+)_(ascending|descending)$/.exec(spec);
  if (!m?.[1] || !m[2]) return rows;
  const field = m[1];
  const dir = m[2] === 'descending' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const av = a[field];
    const bv = b[field];
    const an = Number(av);
    const bn = Number(bv);
    if (Number.isFinite(an) && Number.isFinite(bn)) return (an - bn) * dir;
    return String(av ?? '').localeCompare(String(bv ?? '')) * dir;
  });
}

function computeInsightRows(ctx: RequestContext, parent: GraphObject): { rows: Record<string, unknown>[]; since: string; until: string } {
  ensureUpToCurrentClock(ctx);
  const { since, until } = resolveDateRange(ctx);
  const rawFields = parseStringList(ctx.req.query.get('fields') ?? ctx.req.params.fields);
  const fields = rawFields.length > 0 ? rawFields : DEFAULT_INSIGHT_FIELDS;
  const breakdowns = parseStringList(ctx.req.query.get('breakdowns') ?? ctx.req.params.breakdowns);
  const actionBreakdowns = parseStringList(ctx.req.query.get('action_breakdowns') ?? ctx.req.params.action_breakdowns);
  const attributionWindows = parseStringList(ctx.req.query.get('action_attribution_windows') ?? ctx.req.params.action_attribution_windows);
  const increment = asString(ctx.req.query.get('time_increment') ?? ctx.req.params.time_increment) ?? 'all_days';
  const level = asString(ctx.req.query.get('level') ?? ctx.req.params.level) ?? defaultLevel(parent);

  validateBreakdownsAndFields(fields, breakdowns, actionBreakdowns);

  const ledger = listLedgerRows(ctx, {
    ...(parent.type === 'AdAccount' ? { accountId: parent.id } : {}),
    ...(parent.type === 'Campaign' ? { campaignId: parent.id } : {}),
    ...(parent.type === 'AdSet' ? { adsetId: parent.id } : {}),
    ...(parent.type === 'Ad' ? { adId: parent.id } : {}),
    since,
    until,
  });

  const grouped = new Map<string, { dims: Record<string, string>; m: DailyMetrics; minDate: string; maxDate: string }>();
  for (const row of ledger) {
    const bucketDate = groupBucketDate(row.date, increment);
    const entityKey = level === 'ad' ? row.adId : level === 'adset' ? row.adsetId : level === 'campaign' ? row.campaignId : row.accountId;
    const expanded = expandMetricsByBreakdowns(row, breakdowns);
    for (const part of expanded) {
      const key = `${entityKey}|${bucketDate}|${JSON.stringify(part.dims)}`;
      const existing = grouped.get(key);
      if (!existing) {
        grouped.set(key, { dims: part.dims, m: { ...part.m }, minDate: row.date, maxDate: row.date });
      } else {
        existing.m.spendCents += part.m.spendCents;
        existing.m.impressions += part.m.impressions;
        existing.m.reach += part.m.reach;
        existing.m.clicks += part.m.clicks;
        existing.m.linkClicks += part.m.linkClicks;
        existing.m.purchases += part.m.purchases;
        existing.m.purchaseValueCents += part.m.purchaseValueCents;
        existing.m.leads += part.m.leads;
        existing.m.conversations += part.m.conversations;
        existing.m.videoViews += part.m.videoViews;
        if (row.date < existing.minDate) existing.minDate = row.date;
        if (row.date > existing.maxDate) existing.maxDate = row.date;
      }
    }
  }

  let rows = [...grouped.values()].map((entry) =>
    formatInsightRow(
      entry.m,
      entry.dims,
      fields,
      increment === 'all_days' ? since : entry.minDate,
      increment === 'all_days' ? until : entry.maxDate,
      actionBreakdowns,
      attributionWindows,
    ),
  );
  rows = applyFiltering(rows, ctx.req.query.get('filtering') ?? ctx.req.params.filtering);
  rows = applySorting(rows, ctx.req.query.get('sort') ?? ctx.req.params.sort);
  return { rows, since, until };
}

export function handleInsights(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const id = pathParams.id ?? '';
  const parent = ctx.store.getObject(id);
  if (!parent) throw unknownObject(id);
  if (!INSIGHT_PARENT_TYPES.has(parent.type)) {
    throw unsupportedRequest(ctx.req.method, `${id}/insights`);
  }

  const accountId = parent.type === 'AdAccount' ? parent.id : asString(parent.fields.account_id);
  applyAdsHeadersAndThrottle(ctx, accountId, 'insights');

  if (parent.type === 'AdReportRun') {
    const stored = Array.isArray(parent.fields._rows) ? (parent.fields._rows as Record<string, unknown>[]) : [];
    const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
    return { status: 200, body: paginate(stored, parsePagingParams(ctx.req.query, ctx.req.params), baseUrl, ctx.req.query) };
  }

  const { rows, since, until } = computeInsightRows(ctx, parent);
  if (ctx.req.method === 'POST') {
    const reportRunId = ctx.ids.nextId();
    const now = ctx.clock.nowMs();
    const runObj: GraphObject = {
      id: reportRunId,
      type: 'AdReportRun',
      fields: {
        id: reportRunId,
        account_id: (accountId ?? '').replace(/^act_/, ''),
        async_status: 'Job Completed',
        async_percent_completion: 100,
        is_running: false,
        date_start: since,
        date_stop: until,
        time_ref: ctx.clock.nowSeconds(),
        time_completed: ctx.clock.nowSeconds(),
        friendly_name: asString(ctx.req.params.export_name) ?? 'Async Insights Report',
        _rows: rows,
      },
      created: now,
      updated: now,
      deleted: false,
    };
    ctx.store.putObject(runObj);
    return { status: 200, body: { report_run_id: reportRunId } };
  }

  const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
  return { status: 200, body: paginate(rows, parsePagingParams(ctx.req.query, ctx.req.params), baseUrl, ctx.req.query) };
}

export function formatReportRunMeta(obj: GraphObject): Record<string, unknown> {
  return {
    id: obj.id,
    account_id: obj.fields.account_id,
    async_status: obj.fields.async_status,
    async_percent_completion: obj.fields.async_percent_completion,
    is_running: obj.fields.is_running,
    date_start: obj.fields.date_start,
    date_stop: obj.fields.date_stop,
    time_ref: obj.fields.time_ref,
    time_completed: obj.fields.time_completed,
    created_time: formatIsoTime(obj.created),
  };
}
