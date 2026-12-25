// Usage header calculation backed by the clock-driven rolling rate limit engine.
// docs: ads-commerce/marketing-api/overview/rate-limiting.md
// docs: business-messaging/whatsapp/about-the-platform.md
import type { Clock } from './clock.ts';
import { RateLimitManager, type LimitCheckResult } from './limits.ts';

export interface AppUsageSnapshot {
  call_count: number;
  total_cputime: number;
  total_time: number;
}

export interface UsageTrackerOptions {
  clock?: Clock;
}

export interface UsageCheckOptions {
  appId: string | undefined;
  accountId?: string;
  useCaseType?: string;
  nodeType?: string;
  skipBucEnforcement?: boolean;
  wabaActive?: boolean;
  enforce?: boolean;
  adsAccessTier?: 'development_access' | 'standard_access';
  bucLimitOverride?: number;
}

export class UsageTracker {
  readonly limits: RateLimitManager;

  constructor(options: UsageTrackerOptions = {}) {
    const clock = options.clock;
    this.limits = new RateLimitManager(clock ? () => clock.nowMs() : () => Date.now());
  }

  record(appId: string | undefined, accountId?: string): AppUsageSnapshot {
    const key = appId ?? 'anonymous';
    const appRes = this.limits.consumeRolling('graph_app', `graph_app:${key}`);
    if (accountId) {
      this.limits.consumeRolling('buc_pages', `buc:${accountId}`);
    }
    return {
      call_count: appRes.pct,
      total_cputime: Math.min(100, Math.floor(appRes.pct * 0.4)),
      total_time: Math.min(100, Math.floor(appRes.pct * 0.6)),
    };
  }

  #resolveBuc(
    accountId: string,
    useCaseType?: string,
    nodeType?: string,
    wabaActive?: boolean,
  ): { ruleKey: string; bucType: string; isAdAccount: boolean } {
    const isAdAccount = accountId.startsWith('act_') || nodeType === 'AdAccount';
    const isWa = nodeType === 'WhatsAppBusinessAccount' || nodeType === 'WhatsAppBusinessPhoneNumber';
    const isIg = nodeType === 'IGUser';
    if (isAdAccount) {
      const bucType = useCaseType ?? 'ads_management';
      const ruleKey = bucType === 'ads_insights'
        ? 'buc_ads_insights'
        : bucType === 'custom_audience'
          ? 'buc_custom_audience'
          : 'buc_ads_management';
      return { ruleKey, bucType, isAdAccount: true };
    }
    if (isWa) {
      return {
        ruleKey: wabaActive ? 'buc_waba_active' : 'buc_waba',
        bucType: useCaseType ?? 'whatsapp_business_management',
        isAdAccount: false,
      };
    }
    if (isIg) {
      return { ruleKey: 'buc_instagram', bucType: useCaseType ?? 'instagram', isAdAccount: false };
    }
    return { ruleKey: 'buc_pages', bucType: useCaseType ?? 'pages', isAdAccount: false };
  }

  headers(
    appId: string | undefined,
    accountId?: string,
    useCaseType?: string,
    nodeType?: string,
    options?: Partial<UsageCheckOptions>,
  ): Record<string, string> {
    const appKey = appId ?? 'anonymous';
    const appRes = this.#consumeOrThrow('graph_app', `graph_app:${appKey}`, Boolean(options?.enforce));
    const appUsage: AppUsageSnapshot = {
      call_count: appRes.pct,
      total_cputime: Math.min(100, Math.floor(appRes.pct * 0.4)),
      total_time: Math.min(100, Math.floor(appRes.pct * 0.6)),
    };
    const out: Record<string, string> = {
      'X-App-Usage': JSON.stringify(appUsage),
    };
    if (accountId) {
      const { ruleKey, bucType, isAdAccount } = this.#resolveBuc(accountId, useCaseType, nodeType, options?.wabaActive);
      const shouldEnforce = Boolean(options?.enforce && !options?.skipBucEnforcement);
      const bucRes = this.#consumeOrThrow(ruleKey, `buc:${accountId}`, shouldEnforce, options?.bucLimitOverride);
      const tier = options?.adsAccessTier ?? 'development_access';
      out['X-Business-Use-Case-Usage'] = JSON.stringify({
        [accountId]: [
          {
            type: bucType,
            call_count: bucRes.pct,
            total_cputime: Math.min(100, Math.floor(bucRes.pct * 0.4)),
            total_time: Math.min(100, Math.floor(bucRes.pct * 0.6)),
            estimated_time_to_regain_access: bucRes.estimatedMinutes,
            ...(isAdAccount ? { ads_api_access_tier: tier } : {}),
          },
        ],
      });
      if (isAdAccount) {
        out['X-Ad-Account-Usage'] = JSON.stringify({
          acc_id_util_pct: bucRes.pct,
          reset_time_duration: Math.max(0, Math.ceil(bucRes.retryAfterMs / 1000) || Math.ceil(bucRes.windowMs / 1000)),
          ads_api_access_tier: tier,
        });
      }
      if (!bucRes.allowed && shouldEnforce) {
        const err = this.limits.toGraphError(bucRes);
        out['Retry-After'] = String(Math.max(1, Math.ceil(bucRes.retryAfterMs / 1000)));
        throw Object.assign(err, { responseHeaders: out });
      }
    }
    return out;
  }

  #consumeOrThrow(ruleKey: string, bucketKey: string, enforce: boolean, limitOverride?: number): LimitCheckResult {
    // Also honour manual "exhaust" on the default rule bucket so the UI can trip any rule at once.
    const defaultExhaust = this.limits.peek(`${ruleKey}:default`);
    if (enforce && defaultExhaust && !defaultExhaust.allowed && this.limits.isRuleEnabled(ruleKey)) {
      const err = this.limits.toGraphError(defaultExhaust);
      throw Object.assign(err, {
        responseHeaders: {
          'X-App-Usage': JSON.stringify({ call_count: 100, total_cputime: 40, total_time: 60 }),
          'Retry-After': String(Math.max(1, Math.ceil(defaultExhaust.retryAfterMs / 1000))),
        },
      });
    }
    const res = this.limits.consumeRolling(ruleKey, bucketKey, limitOverride ? { limit: limitOverride } : undefined);
    if (enforce && !res.allowed) {
      if (ruleKey === 'graph_app') {
        const err = this.limits.toGraphError(res);
        throw Object.assign(err, {
          responseHeaders: {
            'X-App-Usage': JSON.stringify({ call_count: 100, total_cputime: 40, total_time: 60 }),
            'Retry-After': String(Math.max(1, Math.ceil(res.retryAfterMs / 1000))),
          },
        });
      }
    }
    return res;
  }

  /** Checks a named rule (respecting both the specific bucket and the UI's `:default` exhaust trigger). */
  checkNamedLimit(
    ruleKey: string,
    bucketKey: string,
    opts?: { limit?: number; windowMs?: number; dryRun?: boolean; customMessage?: string; errorData?: Record<string, unknown> },
  ): LimitCheckResult {
    const defaultPeek = this.limits.peek(`${ruleKey}:default`);
    if (defaultPeek && !defaultPeek.allowed && this.limits.isRuleEnabled(ruleKey)) {
      return defaultPeek;
    }
    return this.limits.consumeRolling(ruleKey, bucketKey, opts);
  }

  routeOptions(
    store: { listObjects(t?: string, l?: number): Array<{ id: string }>; listConnected(id: string, e: string): Array<{ id: string; fields: Record<string, unknown> }> },
    nodeId: string | undefined,
    edge: string | undefined,
    nodeTypeName: string | undefined,
  ): { skipBucEnforcement: boolean; wabaActive: boolean; enforce: boolean; useCaseType?: string } {
    const selfManaged = (nodeTypeName === 'WhatsAppBusinessPhoneNumber' && edge === 'messages')
      || ((nodeTypeName === 'Page' || nodeTypeName === 'IGUser') && (edge === 'messages' || edge === 'conversations' || edge === 'messenger_profile' || edge === 'custom_user_settings' || edge === 'media_publish'))
      || nodeTypeName === 'AdAccount' || (nodeId?.startsWith('act_') ?? false);
    let wabaActive = false;
    if ((nodeTypeName === 'WhatsAppBusinessAccount' || nodeTypeName === 'WhatsAppBusinessPhoneNumber') && nodeId) {
      const wabaId = nodeTypeName === 'WhatsAppBusinessAccount' ? nodeId
        : store.listObjects('WhatsAppBusinessAccount', 50).find((w) => store.listConnected(w.id, 'phone_numbers').some((p) => p.id === nodeId))?.id;
      if (wabaId) wabaActive = store.listConnected(wabaId, 'phone_numbers').some((p) => p.fields.status === 'CONNECTED');
    }
    const useCaseType = edge === 'insights' ? 'ads_insights' : (nodeId?.startsWith('act_') && edge === 'customaudiences') ? 'custom_audience' : undefined;
    return { skipBucEnforcement: selfManaged, wabaActive, enforce: true, ...(useCaseType ? { useCaseType } : {}) };
  }

  reset(): void {
    this.limits.resetAll();
  }
}
