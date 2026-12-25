// Shared helpers for the Marketing API module: param parsing, account resolution,
// usage headers, deterministic PRNG, webhook emission and control settings.
// docs: ads-commerce/marketing-api/overview/rate-limiting.md
// docs: ads-commerce/marketing-api/ads-webhooks/ads-webhooks-overview.md
import { adAccountPermissionError, unknownObject } from '../../core/errors.ts';
import { computeAdsBucLimit } from '../../core/limit-rules.ts';
import type { GraphObject, RequestContext, SimContext } from '../../core/types.ts';
import { ACCOUNT_STATUS, CURRENCIES, adsError, type CurrencySpec } from './constants.ts';

export const ADS_SETTINGS_ID = 'sim_ads_settings';

export interface AdsSettings {
  seed: number;
  autoApproveAds: boolean;
  defaultReviewState: 'PENDING_REVIEW' | 'ACTIVE';
  throttleNextCall: boolean;
  throttleErrorCode: 4 | 17 | 613 | 80004;
  metricsNotice: string;
}

export const DEFAULT_ADS_SETTINGS: AdsSettings = {
  seed: 42024,
  autoApproveAds: false,
  defaultReviewState: 'PENDING_REVIEW',
  throttleNextCall: false,
  throttleErrorCode: 613,
  metricsNotice: 'All insights, reach estimates, and delivery metrics are invented from a deterministic local seed.',
};

export function asString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const t = value.trim();
    return t.length > 0 ? t : undefined;
  }
  return undefined;
}

export function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const n = Number(value.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

export function asInteger(value: unknown): number | undefined {
  const n = asNumber(value);
  if (n === undefined || !Number.isInteger(n)) return undefined;
  return n;
}

export function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return undefined;
}

export function parseJsonParam(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return value;
    }
  }
  return value;
}

export function parseRecord(value: unknown): Record<string, unknown> | undefined {
  const parsed = parseJsonParam(value);
  if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return undefined;
}

export function parseStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  const parsed = parseJsonParam(value);
  if (Array.isArray(parsed)) {
    return parsed.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

export function parseExecutionOptions(params: Record<string, unknown>): string[] {
  return parseStringList(params.execution_options).map((o) => o.toLowerCase());
}

export function isValidateOnly(params: Record<string, unknown>): boolean {
  return parseExecutionOptions(params).includes('validate_only');
}

export function getCurrencySpec(currency: unknown): CurrencySpec {
  const code = typeof currency === 'string' ? currency.toUpperCase() : 'USD';
  return CURRENCIES[code] ?? { code: 'USD', offset: 100, minDailyBudget: 100 };
}

export function computeMinDailyBudget(currency: unknown, bidAmount?: number): number {
  const spec = getCurrencySpec(currency);
  if (bidAmount !== undefined && bidAmount > 0) {
    return Math.max(spec.minDailyBudget, bidAmount * 5);
  }
  return spec.minDailyBudget;
}

export function normalizeAccountId(raw: string): string {
  return raw.startsWith('act_') ? raw : `act_${raw}`;
}

export function stripActPrefix(raw: string): string {
  return raw.startsWith('act_') ? raw.slice(4) : raw;
}

export function getAdAccountById(ctx: SimContext, rawId: string): GraphObject | null {
  const normalized = normalizeAccountId(rawId);
  const direct = ctx.store.getObject(normalized);
  if (direct && direct.type === 'AdAccount') return direct;
  const rawObj = ctx.store.getObject(rawId);
  if (rawObj && rawObj.type === 'AdAccount') return rawObj;
  return null;
}

export function requireAdAccount(ctx: RequestContext, rawId: string): GraphObject {
  const acct = getAdAccountById(ctx, rawId);
  if (!acct) {
    if (ctx.req.method === 'GET' && /^act_\d+$/.test(rawId)) {
      throw adAccountPermissionError();
    }
    throw unknownObject(rawId);
  }
  return acct;
}

export function assertAccountWritable(ctx: SimContext, account: GraphObject): void {
  const status = asInteger(account.fields.account_status) ?? ACCOUNT_STATUS.ACTIVE;
  if (ctx.faults.isAccountRestricted(account.id) || status === ACCOUNT_STATUS.DISABLED || status === ACCOUNT_STATUS.CLOSED) {
    throw adsError({
      status: 403,
      code: 1404163,
      message: `Account ${account.id} is disabled or restricted from advertising.`,
      userTitle: 'Ad account restricted',
      userMessage: 'This ad account cannot create or edit advertising objects while disabled or closed.',
    });
  }
}

export function getAdsSettings(ctx: SimContext): AdsSettings {
  const obj = ctx.store.getObject(ADS_SETTINGS_ID);
  if (!obj) return { ...DEFAULT_ADS_SETTINGS };
  return {
    seed: asInteger(obj.fields.seed) ?? DEFAULT_ADS_SETTINGS.seed,
    autoApproveAds: asBoolean(obj.fields.autoApproveAds) ?? DEFAULT_ADS_SETTINGS.autoApproveAds,
    defaultReviewState: obj.fields.defaultReviewState === 'ACTIVE' ? 'ACTIVE' : 'PENDING_REVIEW',
    throttleNextCall: asBoolean(obj.fields.throttleNextCall) ?? false,
    throttleErrorCode: toThrottleCode(obj.fields.throttleErrorCode),
    metricsNotice: DEFAULT_ADS_SETTINGS.metricsNotice,
  };
}

function toThrottleCode(raw: unknown): 4 | 17 | 613 | 80004 {
  if (raw === 4 || raw === 17 || raw === 613 || raw === 80004) return raw;
  return 613;
}

export function saveAdsSettings(ctx: SimContext, patch: Record<string, unknown>): AdsSettings {
  const current = getAdsSettings(ctx);
  const next: AdsSettings = {
    seed: asInteger(patch.seed) ?? current.seed,
    autoApproveAds: asBoolean(patch.autoApproveAds) ?? current.autoApproveAds,
    defaultReviewState: patch.defaultReviewState === 'ACTIVE'
      ? 'ACTIVE'
      : patch.defaultReviewState === 'PENDING_REVIEW'
        ? 'PENDING_REVIEW'
        : current.defaultReviewState,
    throttleNextCall: asBoolean(patch.throttleNextCall) ?? current.throttleNextCall,
    throttleErrorCode: patch.throttleErrorCode !== undefined
      ? toThrottleCode(asInteger(patch.throttleErrorCode))
      : current.throttleErrorCode,
    metricsNotice: DEFAULT_ADS_SETTINGS.metricsNotice,
  };
  const now = ctx.clock.nowMs();
  ctx.store.putObject({
    id: ADS_SETTINGS_ID,
    type: 'SimAdsSettings',
    fields: { ...next },
    created: ctx.store.getObject(ADS_SETTINGS_ID)?.created ?? now,
    updated: now,
    deleted: false,
  });
  return next;
}

export function applyAdsHeadersAndThrottle(
  ctx: RequestContext,
  accountId: string | undefined,
  kind: 'management' | 'insights' = 'management',
): void {
  const numericAccount = accountId ? stripActPrefix(accountId) : '0';
  const settings = getAdsSettings(ctx);
  const tier: 'development_access' | 'standard_access' = 'development_access';
  if (settings.throttleNextCall) {
    saveAdsSettings(ctx, { throttleNextCall: false });
    const code = settings.throttleErrorCode;
    const subcode = code === 613 ? 1487742 : code === 17 ? 2446079 : code === 4 ? 1504022 : undefined;
    ctx.responseHeaders['X-Business-Use-Case-Usage'] = JSON.stringify({
      [numericAccount]: [{ type: kind === 'insights' ? 'ads_insights' : 'ads_management', call_count: 100, total_cputime: 95, total_time: 98, estimated_time_to_regain_access: 5, ads_api_access_tier: tier }],
    });
    if (kind === 'insights') {
      ctx.responseHeaders['X-FB-Ads-Insights-Throttle'] = JSON.stringify({ app_id_util_pct: 100, acc_id_util_pct: 100, ads_api_access_tier: tier });
    }
    throw adsError({
      status: 429, code, subcode,
      message: `(#${code}) There have been too many calls from this ad-account. Wait a bit and try again.`,
      userTitle: 'Rate limit reached', userMessage: 'Too many Marketing API calls were made. Wait briefly and retry.', isTransient: true,
    });
  }

  const isWrite = ctx.req.method === 'POST' || ctx.req.method === 'DELETE' || ctx.req.method === 'PUT';
  const weight = isWrite ? 3 : 1;
  const appId = ctx.app?.id ?? 'default';
  const scoreRule = 'ads_score_dev';
  const scoreKey = `${scoreRule}:${accountId ?? numericAccount}`;
  const scoreDefault = ctx.usage.limits.peek(`${scoreRule}:default`);
  const scoreRes = scoreDefault && !scoreDefault.allowed && ctx.usage.limits.isRuleEnabled(scoreRule)
    ? scoreDefault
    : ctx.usage.limits.consumeScore(scoreRule, scoreKey, weight);
  const activeAds = accountId ? ctx.store.listConnected(accountId, 'ads').filter((a) => a.fields.status === 'ACTIVE').length : 0;
  const bucRuleKey = kind === 'insights' ? 'buc_ads_insights' : 'buc_ads_management';
  const bucLimit = computeAdsBucLimit(kind === 'insights' ? 'ads_insights' : 'ads_management', tier, activeAds);
  const bucRes = ctx.usage.checkNamedLimit(bucRuleKey, `${bucRuleKey}:${accountId ?? numericAccount}`, { limit: bucLimit });
  const qpsRes = isWrite && accountId
    ? ctx.usage.checkNamedLimit('ads_qps', `ads_qps:${appId}:${accountId}`)
    : null;
  const pct = Math.max(scoreRes.pct, bucRes.pct, qpsRes?.pct ?? 0);
  const estMin = Math.max(scoreRes.estimatedMinutes, bucRes.estimatedMinutes, qpsRes?.estimatedMinutes ?? 0);
  ctx.responseHeaders['X-Business-Use-Case-Usage'] = JSON.stringify({
    [numericAccount]: [{ type: kind === 'insights' ? 'ads_insights' : 'ads_management', call_count: pct, total_cputime: Math.min(100, Math.floor(pct * 0.5)), total_time: Math.min(100, Math.floor(pct * 0.7)), estimated_time_to_regain_access: estMin, ads_api_access_tier: tier }],
  });
  ctx.responseHeaders['X-Ad-Account-Usage'] = JSON.stringify({ acc_id_util_pct: pct, reset_time_duration: Math.max(0, Math.ceil(Math.max(scoreRes.retryAfterMs, bucRes.retryAfterMs) / 1000) || 300), ads_api_access_tier: tier });
  if (kind === 'insights') {
    ctx.responseHeaders['X-FB-Ads-Insights-Throttle'] = JSON.stringify({ app_id_util_pct: bucRes.pct, acc_id_util_pct: pct, ads_api_access_tier: tier });
  }
  const failed = !scoreRes.allowed ? scoreRes : !bucRes.allowed ? bucRes : (qpsRes && !qpsRes.allowed ? qpsRes : null);
  if (failed) {
    throw adsError({
      status: 429, code: failed.rule.code, subcode: failed.rule.subcode,
      message: `(#${failed.rule.code}) ${failed.rule.message}`,
      userTitle: 'Rate limit reached', userMessage: 'Too many Marketing API calls were made. Wait briefly and retry.', isTransient: true,
    });
  }
}

export function emitAdsChanged(ctx: SimContext, type: string, id: string): void {
  ctx.events.emit('ads.changed', { type, id });
}

export function emitAdAccountWebhook(
  ctx: SimContext,
  accountId: string,
  field: string,
  value: Record<string, unknown>,
): void {
  const actId = normalizeAccountId(accountId);
  const payload = {
    object: 'ad_account',
    entry: [{
      id: stripActPrefix(actId),
      time: ctx.clock.nowSeconds(),
      changes: [{ field, value }],
    }],
  };
  void ctx.webhooks.dispatch({
    object: 'ad_account',
    objectId: actId,
    field,
    payload,
  });
}

export function formatIsoTime(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+0000');
}

export function formatDateUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function parseTimeMs(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e12 ? raw : raw * 1000;
  }
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    return num > 1e12 ? num : num * 1000;
  }
  const normalized = trimmed.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? undefined : parsed;
}

export function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function createRng(seedInput: string): () => number {
  let state = hashSeed(seedInput) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
