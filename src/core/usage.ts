// Usage header calculation following Meta's rate-limit header format.
// docs: ads-commerce/marketing-api/overview/rate-limiting.md
export interface AppUsageSnapshot {
  call_count: number;
  total_cputime: number;
  total_time: number;
}

export class UsageTracker {
  readonly #appCounts = new Map<string, number>();
  readonly #accountCounts = new Map<string, number>();

  record(appId: string | undefined, accountId?: string): AppUsageSnapshot {
    const key = appId ?? 'anonymous';
    const next = (this.#appCounts.get(key) ?? 0) + 1;
    this.#appCounts.set(key, next);
    if (accountId) {
      this.#accountCounts.set(accountId, (this.#accountCounts.get(accountId) ?? 0) + 1);
    }
    const callCount = Math.min(100, Math.floor((next / 200) * 100));
    return {
      call_count: callCount,
      total_cputime: Math.min(100, Math.floor(callCount * 0.4)),
      total_time: Math.min(100, Math.floor(callCount * 0.6)),
    };
  }

  headers(
    appId: string | undefined,
    accountId?: string,
    useCaseType?: string,
    nodeType?: string,
  ): Record<string, string> {
    const appUsage = this.record(appId, accountId);
    const out: Record<string, string> = {
      'X-App-Usage': JSON.stringify(appUsage),
    };
    if (accountId) {
      const acctCalls = this.#accountCounts.get(accountId) ?? 0;
      const pct = Math.min(100, Math.floor((acctCalls / 60) * 100));
      const isAdAccount = accountId.startsWith('act_') || nodeType === 'AdAccount';
      const isWa = nodeType === 'WhatsAppBusinessAccount' || nodeType === 'WhatsAppBusinessPhoneNumber';
      const bucType = useCaseType ?? (isAdAccount ? 'ads_management' : isWa ? 'whatsapp_business_management' : 'pages');
      out['X-Business-Use-Case-Usage'] = JSON.stringify({
        [accountId]: [
          {
            type: bucType,
            call_count: pct,
            total_cputime: Math.min(100, Math.floor(pct * 0.4)),
            total_time: Math.min(100, Math.floor(pct * 0.6)),
            estimated_time_to_regain_access: pct >= 100 ? 5 : 0,
            ...(isAdAccount ? { ads_api_access_tier: 'development_access' } : {}),
          },
        ],
      });
      if (isAdAccount) {
        out['X-Ad-Account-Usage'] = JSON.stringify({
          acc_id_util_pct: pct,
          reset_time_duration: 300,
          ads_api_access_tier: 'development_access',
        });
      }
    }
    return out;
  }

  reset(): void {
    this.#appCounts.clear();
    this.#accountCounts.clear();
  }
}
