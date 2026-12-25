export interface AggregatedMetrics {
  spend: number;
  impressions: number;
  clicks: number;
  results: number;
  resultType: string;
}
export declare function currencyOffset(currency?: string): number;
export declare function formatMoney(amount: number | string, currency?: string): string;
export declare function formatMinorBudget(minor: number | string | undefined, currency?: string): string;
export declare function formatCount(val: number | string | undefined): string;
export declare function pickPrimaryResult(actions: Array<{ action_type?: string; value?: string | number }> | undefined): { type: string; count: number };
export declare function aggregateInsightRows(rows: Array<Record<string, unknown>>): AggregatedMetrics;
export declare function indexInsightsBy(rows: Array<Record<string, unknown>>, idField: string): Map<string, AggregatedMetrics>;
export declare function statusTone(raw: string | undefined): '' | 'warn' | 'danger';
export declare function formatStatusLabel(raw: string | undefined): string;
export declare function maskSecret(value: string | undefined): string;
export declare function extractDomain(urlRaw: string | undefined): string;
