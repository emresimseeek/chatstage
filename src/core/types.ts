// Shared engine and module contracts for chatstage.
// Every module under src/modules/<name>/ depends on these types only.
import type { Clock } from './clock.ts';
import type { FaultManager } from './faults.ts';
import type { IdSource } from './ids.ts';
import type { EventBus } from './events.ts';
import type { SpecRegistry } from './spec.ts';
import type { SimStore } from './store.ts';
import type { UsageTracker } from './usage.ts';
import type { WebhookDispatcher } from './webhooks.ts';

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type Params = Record<string, unknown>;

export interface UploadedFile {
  fieldName: string;
  filename: string;
  contentType: string;
  data: Buffer;
}

export interface GraphObject {
  id: string;
  type: string;
  fields: Record<string, unknown>;
  created: number;
  updated: number;
  deleted: boolean;
}

export interface AppRecord {
  id: string;
  name: string;
  secret: string;
  created: number;
}

export type TokenType = 'app' | 'user' | 'page' | 'system_user' | 'instagram_user';

export interface GranularScope {
  scope: string;
  target_ids?: string[];
}

export interface TokenRecord {
  token: string;
  appId: string;
  type: TokenType;
  userId?: string;
  pageId?: string;
  scopes: string[];
  granularScopes?: GranularScope[];
  dataAccessExpiresAt?: number | null;
  metadata?: Record<string, unknown>;
  expiresAt: number | null;
  isValid: boolean;
  issuedAt: number;
}

export interface WebhookSubscription {
  appId: string;
  object: string;
  callbackUrl: string;
  verifyToken: string;
  fields: string[];
  active: boolean;
  updatedAt: number;
}

export interface SubscribedAppRecord {
  objectId: string;
  appId: string;
  subscribedFields: string[];
  overrideCallbackUri?: string;
  verifyToken?: string;
  updatedAt: number;
}

export interface WebhookDelivery {
  id: string;
  appId: string;
  object: string;
  objectId: string;
  field: string;
  callbackUrl: string;
  payload: string;
  signature: string;
  attempt: number;
  status: 'pending' | 'delivered' | 'failed' | 'dropped';
  httpStatus: number | null;
  responseBody?: string | null;
  responseTimeMs?: number | null;
  error: string | null;
  nextRetryAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface WebhookSkipReason {
  id: string;
  appId: string | null;
  object: string;
  objectId: string;
  field: string;
  reasonCode: string;
  message: string;
  fixRoute: string;
  at: number;
}

export interface MediaRecord {
  id: string;
  ownerId: string;
  mimeType: string;
  sha256: string;
  fileSize: number;
  data: Buffer;
  createdAt: number;
}

export interface SimEvent {
  id: string;
  type: string;
  timestamp: number;
  data: Record<string, unknown>;
}

export interface ActivityRecord {
  id: string;
  channel: 'whatsapp' | 'messenger' | 'instagram';
  business: string;
  contact: string;
  direction: 'to_app' | 'from_app';
  kind: string;
  at: number;
  field: string | null;
  method: string | null;
  path: string | null;
  http_status: number | null;
  duration_ms: number | null;
  attempts: number | null;
  state: 'ok' | 'pending' | 'failed' | 'skipped';
  error: string | null;
  request: string | null;
  response: string | null;
  delivery_id: string | null;
}

export interface GraphCallRecord {
  req: IncomingRequest;
  res: OutgoingResponse;
  durationMs: number;
  at: number;
  token: TokenRecord | null;
  app: AppRecord | null;
}

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface RetentionConfig {
  requestLogMaxRows: number;
  requestLogMaxAgeMs: number;
  webhookMaxRows: number;
  webhookMaxAgeMs: number;
  messageMaxRows: number;
  messageMaxAgeMs: number;
  mediaMaxBytes: number;
  mediaMaxAgeMs: number;
}

export interface SimConfig {
  mode: 'local' | 'server';
  host: string;
  httpPort: number;
  httpsPort: number;
  enableHttps: boolean;
  publicUrl: string;
  httpPublicUrl: string;
  explicitPublicUrl?: string;
  explicitHttpPublicUrl?: string;
  tlsNames: string[];
  caOutPath: string;
  trustPaths: string[];
  dataDir: string;
  controlFrom: string[];
  trustedProxies: string[];
  publicGraphOnly: boolean;
  screenHosts: string[];
  passwordFile?: string;
  controlKeyFile?: string;
  outboundHosts: string[];
  outboundTimeoutMs: number;
  outboundMaxBytes: number;
  sipPort?: number;
  sipHost?: string;
  sipMediaPorts?: { start: number; end: number };
  sipMediaAddress?: string;
  sipMaxConnections?: number;
  sipMaxDialogs?: number;
  sipMaxMessageBytes?: number;
  iceServers: IceServerConfig[];
  retention: RetentionConfig;
  sessionTtlMs: number;
  maxBodyBytes: number;
  maxBatchSize: number;
  webhookTimeoutMs: number;
  logRequests: boolean;
}

export interface SimContext {
  config: SimConfig;
  spec: SpecRegistry;
  store: SimStore;
  clock: Clock;
  ids: IdSource;
  events: EventBus;
  webhooks: WebhookDispatcher;
  faults: FaultManager;
  usage: UsageTracker;
  /** Last HTTP(S) origin used by the application on Graph API calls. */
  lastAppOrigin?: string;
  /** Signs outward-facing /_sim/media/<id> URLs in server mode. */
  signMediaQuery?: (mediaId: string, ttlSeconds?: number) => { exp: number; sig: string };
  /** Reset handler registered by server to re-run seed after wiping store. */
  resetWorld?: (mode?: 'full' | 'minimal') => 'full' | 'minimal';
  /** Optional observer called after a Graph API response is produced. */
  onGraphCall?: (call: GraphCallRecord) => void;
}

export interface IncomingRequest {
  method: string;
  rawMethod: string;
  host: string;
  path: string;
  version: string;
  explicitVersion: boolean;
  segments: string[];
  query: URLSearchParams;
  headers: Record<string, string>;
  params: Params;
  files: UploadedFile[];
  rawBody: Buffer;
  remoteAddress: string;
  isHttps: boolean;
  isBatchItem?: boolean;
}

export interface OutgoingResponse {
  status: number;
  headers?: Record<string, string>;
  body: unknown;
  raw?: Buffer;
  contentType?: string;
}

export interface RequestContext extends SimContext {
  req: IncomingRequest;
  token: TokenRecord | null;
  app: AppRecord | null;
  traceId: string;
  responseHeaders: Record<string, string>;
  /** Dispatches a synthetic Graph request internally (used by batch). */
  dispatchGraph?: (sub: IncomingRequest) => Promise<OutgoingResponse>;
}

export type RouteHandler = (
  ctx: RequestContext,
  pathParams: Record<string, string>,
) => Promise<OutgoingResponse> | OutgoingResponse;

export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | '*';
  /** Pattern relative to version prefix, e.g. `/oauth/access_token`, `/me/accounts`, `/:id/subscribed_apps`. */
  pattern: string;
  /** Optional predicate checked when pattern matches; return false to fall through to next route or generic engine. */
  match?: (ctx: RequestContext, pathParams: Record<string, string>) => boolean;
  /** If true, handler may be called without a valid access token. */
  public?: boolean;
  /** Required token scope(s) if authenticated. */
  scopes?: string[];
  /** Marks edge coverage as simulated (e.g. `Page/subscribed_apps`). */
  coverage?: string[];
  handler: RouteHandler;
}

export interface NodeHooks {
  beforeRead?(ctx: RequestContext, object: GraphObject, fields: readonly string[]): void;
  beforeCreate?(ctx: RequestContext, params: Params): Params;
  afterCreate?(ctx: RequestContext, object: GraphObject): Record<string, unknown> | void;
  beforeUpdate?(ctx: RequestContext, object: GraphObject, params: Params): Params | Promise<Params>;
  afterUpdate?(ctx: RequestContext, object: GraphObject): void;
  beforeDelete?(ctx: RequestContext, object: GraphObject): void;
  /** Default fields returned when the caller omits `?fields=`. */
  defaultFields?: readonly string[];
  /** Computed fields, asked only when the caller names them. */
  read?: Record<string, (ctx: RequestContext, object: GraphObject) => unknown>;
}

export interface SimModule {
  name: string;
  /** Exact routes that are not node/edge shaped, or that need their own handling. Checked before the generic engine. */
  routes?: Route[];
  /** Around the generic engine, by specification type or `Type/edge`. */
  hooks?: Record<string, NodeHooks>;
  /** Control calls under /_sim/<name>/... for the screen. */
  control?: Route[];
  /** One-time startup hook for event subscriptions (runs before seed, not re-run on reset). */
  init?(ctx: SimContext): void;
  /** Objects this module puts into a new world. */
  seed?(ctx: SimContext): void;
}
