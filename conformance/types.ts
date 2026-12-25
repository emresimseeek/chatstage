// Shared result and finding types for conformance suites.
export type SuiteGroup = 'sdk' | 'docs' | 'errors';

export interface CheckResult {
  readonly suite: SuiteGroup;
  readonly module: string;
  readonly name: string;
  readonly docPage: string;
  readonly passed: boolean;
  readonly request?: string;
  readonly expected?: string;
  readonly actual?: string;
  readonly impact?: 'high' | 'medium' | 'low';
  readonly notes?: string;
}

export interface WebhookRecord {
  readonly receivedAt: number;
  readonly path: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly rawBody: string;
  readonly json: unknown;
  readonly signatureValid: boolean | null;
}

export interface SeedInfo {
  readonly businessId: string;
  readonly appId: string;
  readonly appSecret: string;
  readonly userId: string;
  readonly pageId: string;
  readonly igUserId: string;
  readonly wabaId: string;
  readonly phoneId: string;
  readonly adAccountId: string;
  readonly customerOneId: string;
  readonly customerTwoId: string;
  readonly userToken: string;
  readonly pageToken: string;
  readonly systemToken: string;
}

export interface HttpReply {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
  readonly json: unknown;
}

export interface ConformanceEnv {
  readonly httpUrl: string;
  readonly httpsUrl: string;
  readonly webhookBaseUrl: string;
  readonly version: string;
  readonly seed: SeedInfo;
  readonly baseTimeMs: number;
  graph(method: string, path: string, opts?: GraphRequestOpts): Promise<HttpReply>;
  control(method: string, path: string, body?: unknown): Promise<HttpReply>;
  setClock(isoOrMs: string | number): Promise<void>;
  clearWebhooks(): void;
  getWebhooks(): readonly WebhookRecord[];
  waitForWebhook(predicate: (w: WebhookRecord) => boolean, timeoutMs?: number): Promise<WebhookRecord | null>;
}

export interface GraphRequestOpts {
  readonly token?: string | null;
  readonly query?: Record<string, string | number | boolean>;
  readonly body?: unknown;
  readonly form?: FormData;
  readonly rawBody?: string;
  readonly contentType?: string;
  readonly headers?: Record<string, string>;
  readonly versioned?: boolean;
}
