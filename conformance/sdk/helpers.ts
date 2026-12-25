// Loads Meta's official Business SDK and pins GRAPH and GRAPH_VIDEO to the local simulator.
import { createRequire } from 'node:module';
import type { CheckResult } from '../types.ts';

const require = createRequire(import.meta.url);

export interface SdkErrorLike {
  name?: string;
  message?: string;
  status?: number | null;
  response?: Record<string, unknown> | null;
  method?: string;
  url?: string;
}

export interface SdkCursorLike extends Array<SdkObjectLike> {
  paging?: { next?: string; previous?: string; cursors?: { before?: string; after?: string } };
  hasNext(): boolean;
  hasPrevious(): boolean;
  next(): Promise<SdkCursorLike>;
  previous(): Promise<SdkCursorLike>;
}

export interface SdkApiLike {
  call(
    method: string,
    path: string | string[],
    params?: Record<string, unknown>,
    files?: Record<string, unknown>,
    useMultipartFormData?: boolean,
    urlOverride?: string,
  ): Promise<Record<string, unknown>>;
}

export interface SdkBatchLike {
  add(
    method: string,
    relativePath: string | string[],
    params?: Record<string, unknown>,
    files?: Record<string, unknown>,
    successCallback?: (res: { body: unknown; code?: number; headers?: unknown }) => void,
    failureCallback?: (err: unknown) => void,
  ): unknown;
  execute(): Promise<unknown[]>;
}

export interface SdkObjectCtor {
  new (id?: string | null, data?: Record<string, unknown> | null, parentId?: string | null, api?: SdkApiLike): SdkObjectLike;
}

export interface SdkObjectLike {
  id: string;
  _data: Record<string, unknown>;
  read(fields?: string[], params?: Record<string, unknown>): Promise<SdkObjectLike>;
  update(params?: Record<string, unknown>): Promise<SdkObjectLike>;
  delete(params?: Record<string, unknown>): Promise<unknown>;
  createCopy(fields?: string[], params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  getInsights(fields?: string[], params?: Record<string, unknown>): Promise<SdkCursorLike>;
  getInsightsAsync(fields?: string[], params?: Record<string, unknown>): Promise<SdkObjectLike>;
  getCampaigns(fields?: string[], params?: Record<string, unknown>): Promise<SdkCursorLike>;
  createCampaign(fields?: string[], params?: Record<string, unknown>): Promise<SdkObjectLike>;
  createAdSet(fields?: string[], params?: Record<string, unknown>): Promise<SdkObjectLike>;
  createAdCreative(fields?: string[], params?: Record<string, unknown>): Promise<SdkObjectLike>;
  createAd(fields?: string[], params?: Record<string, unknown>): Promise<SdkObjectLike>;
  getOwnedPages(fields?: string[], params?: Record<string, unknown>): Promise<SdkCursorLike>;
  getAccounts(fields?: string[], params?: Record<string, unknown>): Promise<SdkCursorLike>;
  createCustomAudience(fields?: string[], params?: Record<string, unknown>): Promise<SdkObjectLike>;
  createUser(fields?: string[], params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  createLeadGenForm(fields?: string[], params?: Record<string, unknown>): Promise<SdkObjectLike>;
  getLeads(fields?: string[], params?: Record<string, unknown>): Promise<SdkCursorLike>;
  createOwnedProductCatalog(fields?: string[], params?: Record<string, unknown>): Promise<SdkObjectLike>;
  createItemsBatch(fields?: string[], params?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export interface SdkNamespace {
  FacebookAdsApi: {
    GRAPH: string;
    GRAPH_VIDEO: string;
    VERSION: string;
    SDK_VERSION: string;
    init(accessToken: string, locale?: string, crashLog?: boolean): SdkApiLike;
  };
  FacebookAdsApiBatch: new (api: SdkApiLike) => SdkBatchLike;
  CrashReporter: { disable?: () => void; enable?: () => void };
  Business: SdkObjectCtor;
  User: SdkObjectCtor;
  Page: SdkObjectCtor;
  AdAccount: SdkObjectCtor;
  Campaign: SdkObjectCtor;
  AdSet: SdkObjectCtor;
  AdCreative: SdkObjectCtor;
  Ad: SdkObjectCtor;
  AdReportRun: SdkObjectCtor;
  CustomAudience: SdkObjectCtor;
  LeadgenForm: SdkObjectCtor;
  ProductCatalog: SdkObjectCtor;
  EventRequest: new (accessToken: string, pixelId: string, events?: unknown[]) => {
    setEvents(events: unknown[]): unknown;
    setTestEventCode(code: string): unknown;
    execute(): Promise<Record<string, unknown>>;
  };
  ServerEvent: new () => {
    setEventName(name: string): unknown;
    setEventTime(t: number): unknown;
    setEventId(id: string): unknown;
    setEventSourceUrl(url: string): unknown;
    setActionSource(src: string): unknown;
    setUserData(ud: unknown): unknown;
    setCustomData(cd: unknown): unknown;
  };
  UserData: new () => {
    setEmails(emails: string[]): unknown;
    setPhones(phones: string[]): unknown;
    setClientIpAddress(ip: string): unknown;
    setClientUserAgent(ua: string): unknown;
  };
  CustomData: new () => {
    setCurrency(c: string): unknown;
    setValue(v: number): unknown;
    setContents(items: unknown[]): unknown;
  };
  Content: new () => {
    setId(id: string): unknown;
    setQuantity(q: number): unknown;
  };
}

let cachedSdk: SdkNamespace | null = null;

export function loadSdk(baseUrl: string): SdkNamespace {
  const sdk = cachedSdk ?? (require('facebook-nodejs-business-sdk') as SdkNamespace);
  cachedSdk = sdk;
  Object.defineProperty(sdk.FacebookAdsApi, 'GRAPH', { get: () => baseUrl, configurable: true });
  Object.defineProperty(sdk.FacebookAdsApi, 'GRAPH_VIDEO', { get: () => baseUrl, configurable: true });
  if (typeof sdk.CrashReporter?.disable === 'function') {
    sdk.CrashReporter.disable();
  }
  return sdk;
}

export function asSdkError(err: unknown): SdkErrorLike {
  if (typeof err === 'object' && err !== null) return err as SdkErrorLike;
  return { message: String(err) };
}

export function errSummary(err: unknown): string {
  const e = asSdkError(err);
  const resp = e.response && typeof e.response === 'object' ? JSON.stringify(e.response) : '';
  return `${e.name ?? 'Error'} status=${e.status ?? 'none'} msg=${e.message ?? ''}${resp ? ` body=${resp}` : ''}`;
}

export async function runCheck(
  results: CheckResult[],
  meta: Omit<CheckResult, 'passed' | 'expected' | 'actual'>,
  fn: () => Promise<{ ok: boolean; expected?: string; actual?: string; notes?: string }>,
): Promise<void> {
  try {
    const out = await fn();
    results.push({
      ...meta,
      passed: out.ok,
      expected: out.expected,
      actual: out.actual,
      notes: out.notes,
    });
  } catch (err) {
    results.push({
      ...meta,
      passed: false,
      expected: 'no exception',
      actual: errSummary(err),
    });
  }
}
