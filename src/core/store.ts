// SQLite storage for chatstage using node:sqlite.
// This is the only file in the repository allowed to contain SQL statements.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type {
  ActivityRecord, AppRecord, GranularScope, GraphObject, MediaRecord, RetentionConfig,
  SubscribedAppRecord, TokenRecord, TokenType, WebhookDelivery, WebhookSubscription,
} from './types.ts';

type SqlRow = Record<string, SQLInputValue | Uint8Array | undefined>;

export const CURRENT_SCHEMA_VERSION = 5;
const MESSAGE_TYPES = ['WhatsAppMessage', 'MessengerMessage', 'InstagramSimMessage'] as const;

export interface SessionRecord { tokenHash: string; createdAt: number; expiresAt: number; lastSeenAt: number; remoteAddr: string; }
export interface RequestLogRecord { id: number; method: string; path: string; status: number; durationMs: number; createdAt: number; }
export interface PruneResult { requestLogs: number; webhookDeliveries: number; messages: number; media: number; sessions: number; }

const asStr = (r: SqlRow, k: string): string => (typeof r[k] === 'string' ? (r[k] as string) : String(r[k] ?? ''));
const asOptStr = (r: SqlRow, k: string): string | undefined => (typeof r[k] === 'string' ? (r[k] as string) : undefined);
const asNum = (r: SqlRow, k: string): number => (typeof r[k] === 'number' ? (r[k] as number) : Number(r[k] ?? 0));
const asNullNum = (r: SqlRow, k: string): number | null => (r[k] === null || r[k] === undefined ? null : Number(r[k]));
const asBuf = (r: SqlRow, k: string): Buffer => Buffer.isBuffer(r[k]) ? (r[k] as Buffer) : r[k] instanceof Uint8Array ? Buffer.from(r[k] as Uint8Array) : Buffer.alloc(0);
const parseRecord = (raw: string): Record<string, unknown> => { const p = JSON.parse(raw) as unknown; return p !== null && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : {}; };
const parseStrArr = (raw: string): string[] => { const p = JSON.parse(raw) as unknown; return Array.isArray(p) ? p.map((i) => String(i)) : []; };
const parseGranular = (raw: string | undefined): GranularScope[] | undefined => { if (!raw) return undefined; const p = JSON.parse(raw) as unknown; return Array.isArray(p) ? p.filter((i): i is GranularScope => i !== null && typeof i === 'object' && typeof (i as Record<string, unknown>).scope === 'string') : undefined; };
const parseOptRecord = (raw: string | undefined): Record<string, unknown> | undefined => { if (!raw) return undefined; const p = JSON.parse(raw) as unknown; return p !== null && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : undefined; };
const toTokenType = (raw: string): TokenType => raw === 'app' || raw === 'user' || raw === 'page' || raw === 'system_user' || raw === 'instagram_user' ? raw : 'user';
const toDeliveryStatus = (raw: string): WebhookDelivery['status'] => raw === 'pending' || raw === 'delivered' || raw === 'failed' || raw === 'dropped' ? raw : 'pending';
const toChannel = (raw: string): ActivityRecord['channel'] => raw === 'messenger' || raw === 'instagram' ? raw : 'whatsapp';
const toActivityState = (raw: string): ActivityRecord['state'] => raw === 'pending' || raw === 'failed' || raw === 'skipped' ? raw : 'ok';

const MIGRATION_1_SQL = [
  'CREATE TABLE IF NOT EXISTS objects (id TEXT PRIMARY KEY, type TEXT NOT NULL, fields TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);',
  'CREATE INDEX IF NOT EXISTS idx_objects_type ON objects(type, deleted);',
  'CREATE TABLE IF NOT EXISTS connections (from_id TEXT NOT NULL, edge TEXT NOT NULL, to_id TEXT NOT NULL, position INTEGER NOT NULL, PRIMARY KEY (from_id, edge, to_id));',
  'CREATE INDEX IF NOT EXISTS idx_connections_edge ON connections(from_id, edge, position);',
  'CREATE TABLE IF NOT EXISTS apps (id TEXT PRIMARY KEY, name TEXT NOT NULL, secret TEXT NOT NULL, created INTEGER NOT NULL);',
  'CREATE TABLE IF NOT EXISTS tokens (token TEXT PRIMARY KEY, app_id TEXT NOT NULL, type TEXT NOT NULL, user_id TEXT, page_id TEXT, scopes TEXT NOT NULL, granular_scopes TEXT, data_access_expires_at INTEGER, metadata TEXT, expires_at INTEGER, is_valid INTEGER NOT NULL DEFAULT 1, issued_at INTEGER NOT NULL);',
  'CREATE TABLE IF NOT EXISTS subscriptions (app_id TEXT NOT NULL, object TEXT NOT NULL, callback_url TEXT NOT NULL, verify_token TEXT NOT NULL, fields TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL, PRIMARY KEY (app_id, object));',
  'CREATE TABLE IF NOT EXISTS subscribed_apps (object_id TEXT NOT NULL, app_id TEXT NOT NULL, subscribed_fields TEXT NOT NULL, override_callback_uri TEXT, verify_token TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY (object_id, app_id));',
  'CREATE TABLE IF NOT EXISTS webhook_deliveries (id TEXT PRIMARY KEY, app_id TEXT NOT NULL, object TEXT NOT NULL, object_id TEXT NOT NULL, field TEXT NOT NULL, callback_url TEXT NOT NULL, payload TEXT NOT NULL, signature TEXT NOT NULL, attempt INTEGER NOT NULL, status TEXT NOT NULL, http_status INTEGER, error TEXT, next_retry_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);',
  'CREATE INDEX IF NOT EXISTS idx_deliveries_created ON webhook_deliveries(created_at DESC);',
  'CREATE TABLE IF NOT EXISTS media (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, mime_type TEXT NOT NULL, sha256 TEXT NOT NULL, file_size INTEGER NOT NULL, data BLOB NOT NULL, created_at INTEGER NOT NULL);',
].join('\n');

const MIGRATION_2_SQL = [
  'CREATE INDEX IF NOT EXISTS idx_objects_type_created ON objects(type, created ASC);',
  'CREATE INDEX IF NOT EXISTS idx_media_created ON media(created_at ASC);',
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);',
  'CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, remote_addr TEXT NOT NULL);',
  'CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at ASC);',
  'CREATE TABLE IF NOT EXISTS request_log (id INTEGER PRIMARY KEY AUTOINCREMENT, method TEXT NOT NULL, path TEXT NOT NULL, status INTEGER NOT NULL, duration_ms REAL NOT NULL, created_at INTEGER NOT NULL);',
  'CREATE INDEX IF NOT EXISTS idx_request_log_created ON request_log(created_at ASC);',
].join('\n');

const MIGRATION_3_SQL = [
  'ALTER TABLE objects ADD COLUMN stored_at INTEGER NOT NULL DEFAULT 0;',
  'ALTER TABLE media ADD COLUMN stored_at INTEGER NOT NULL DEFAULT 0;',
  'ALTER TABLE webhook_deliveries ADD COLUMN stored_at INTEGER NOT NULL DEFAULT 0;',
  'CREATE INDEX IF NOT EXISTS idx_objects_type_stored ON objects(type, stored_at ASC);',
  'CREATE INDEX IF NOT EXISTS idx_media_stored ON media(stored_at ASC);',
  'CREATE INDEX IF NOT EXISTS idx_deliveries_stored ON webhook_deliveries(stored_at ASC);',
].join('\n');

const MIGRATION_4_SQL = [
  'ALTER TABLE webhook_deliveries ADD COLUMN response_body TEXT;',
  'ALTER TABLE webhook_deliveries ADD COLUMN response_time_ms INTEGER;',
].join('\n');

const MIGRATION_5_SQL = [
  'CREATE TABLE IF NOT EXISTS activity_log (id TEXT PRIMARY KEY, channel TEXT NOT NULL, business TEXT NOT NULL, contact TEXT NOT NULL, direction TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, field TEXT, method TEXT, path TEXT, http_status INTEGER, duration_ms INTEGER, attempts INTEGER, state TEXT NOT NULL, error TEXT, request TEXT, response TEXT, delivery_id TEXT);',
  'CREATE INDEX IF NOT EXISTS idx_activity_conv ON activity_log(channel, business, contact, at DESC, id DESC);',
  'CREATE INDEX IF NOT EXISTS idx_activity_at ON activity_log(at ASC, id ASC);',
].join('\n');

export class SimStore {
  readonly #db: DatabaseSync;
  readonly dbPath: string;
  readonly #realNow: () => number;

  constructor(dbPath = ':memory:', realNow: () => number = () => Date.now()) {
    this.dbPath = dbPath;
    this.#realNow = realNow;
    if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
    this.#db = new DatabaseSync(dbPath);
    this.#initSchema();
  }

  #initSchema(): void {
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = OFF;');
    const verRow = this.#db.prepare('PRAGMA user_version').get() as SqlRow | undefined;
    const version = asNum(verRow ?? {}, 'user_version');
    if (version > CURRENT_SCHEMA_VERSION) {
      this.#db.close();
      throw new Error(`Database schema version ${version} is newer than supported version ${CURRENT_SCHEMA_VERSION}`);
    }
    if (version < 1) {
      this.#db.exec(MIGRATION_1_SQL);
      this.#migrateTokensColumns();
      this.#db.exec('PRAGMA user_version = 1;');
    }
    if (version < 2) {
      this.#db.exec(MIGRATION_2_SQL);
      this.#db.exec('PRAGMA user_version = 2;');
    }
    if (version < 3) {
      this.#migrateStoredAt();
      this.#db.exec('PRAGMA user_version = 3;');
    }
    if (version < 4) {
      this.#migrateDeliveryResponse();
      this.#db.exec('PRAGMA user_version = 4;');
    }
    if (version < 5) {
      this.#db.exec(MIGRATION_5_SQL);
      this.#db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
    }
  }

  #migrateDeliveryResponse(): void {
    const hasCol = (col: string): boolean =>
      (this.#db.prepare('PRAGMA table_info(webhook_deliveries)').all() as SqlRow[]).some((r) => asStr(r, 'name') === col);
    const stmts = MIGRATION_4_SQL.split('\n');
    if (!hasCol('response_body')) this.#db.exec(stmts[0]!);
    if (!hasCol('response_time_ms')) this.#db.exec(stmts[1]!);
  }

  #migrateStoredAt(): void {
    const hasCol = (table: string): boolean =>
      (this.#db.prepare(`PRAGMA table_info(${table})`).all() as SqlRow[]).some((r) => asStr(r, 'name') === 'stored_at');
    const stmts = MIGRATION_3_SQL.split('\n');
    if (!hasCol('objects')) this.#db.exec(stmts[0]!);
    if (!hasCol('media')) this.#db.exec(stmts[1]!);
    if (!hasCol('webhook_deliveries')) this.#db.exec(stmts[2]!);
    const now = this.#realNow();
    this.#db.prepare('UPDATE objects SET stored_at = ? WHERE stored_at = 0').run(now);
    this.#db.prepare('UPDATE media SET stored_at = ? WHERE stored_at = 0').run(now);
    this.#db.prepare('UPDATE webhook_deliveries SET stored_at = ? WHERE stored_at = 0').run(now);
    this.#db.exec(stmts.slice(3).join('\n'));
  }

  #migrateTokensColumns(): void {
    const rows = this.#db.prepare('PRAGMA table_info(tokens)').all() as SqlRow[];
    const cols = new Set(rows.map((r) => asStr(r, 'name')));
    if (!cols.has('granular_scopes')) this.#db.exec('ALTER TABLE tokens ADD COLUMN granular_scopes TEXT;');
    if (!cols.has('data_access_expires_at')) this.#db.exec('ALTER TABLE tokens ADD COLUMN data_access_expires_at INTEGER;');
    if (!cols.has('metadata')) this.#db.exec('ALTER TABLE tokens ADD COLUMN metadata TEXT;');
  }

  schemaVersion(): number {
    const row = this.#db.prepare('PRAGMA user_version').get() as SqlRow | undefined;
    return asNum(row ?? {}, 'user_version');
  }

  ping(): boolean {
    try {
      const row = this.#db.prepare('SELECT 1 AS ok').get() as SqlRow | undefined;
      return asNum(row ?? {}, 'ok') === 1;
    } catch {
      return false;
    }
  }

  backupTo(destPath: string): void {
    mkdirSync(dirname(destPath), { recursive: true });
    this.#db.prepare('VACUUM INTO ?').run(destPath);
  }

  /** Wipes simulated data while keeping server metadata (secrets) and active login sessions. */
  reset(): void {
    this.#db.exec('DELETE FROM objects; DELETE FROM connections; DELETE FROM apps; DELETE FROM tokens; DELETE FROM subscriptions; DELETE FROM subscribed_apps; DELETE FROM webhook_deliveries; DELETE FROM media; DELETE FROM request_log; DELETE FROM activity_log;');
  }

  close(): void { this.#db.close(); }

  getMeta(key: string): string | null {
    const row = this.#db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as SqlRow | undefined;
    return row ? asStr(row, 'value') : null;
  }
  setMeta(key: string, value: string): void {
    this.#db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }
  deleteMeta(key: string): boolean {
    return Number(this.#db.prepare('DELETE FROM meta WHERE key = ?').run(key).changes) > 0;
  }

  putSession(s: SessionRecord): void {
    this.#db.prepare(
      'INSERT INTO sessions (token_hash, created_at, expires_at, last_seen_at, remote_addr) VALUES (?, ?, ?, ?, ?) ON CONFLICT(token_hash) DO UPDATE SET expires_at = excluded.expires_at, last_seen_at = excluded.last_seen_at',
    ).run(s.tokenHash, s.createdAt, s.expiresAt, s.lastSeenAt, s.remoteAddr);
  }
  getSession(tokenHash: string): SessionRecord | null {
    const row = this.#db.prepare('SELECT token_hash, created_at, expires_at, last_seen_at, remote_addr FROM sessions WHERE token_hash = ?').get(tokenHash) as SqlRow | undefined;
    return row ? { tokenHash: asStr(row, 'token_hash'), createdAt: asNum(row, 'created_at'), expiresAt: asNum(row, 'expires_at'), lastSeenAt: asNum(row, 'last_seen_at'), remoteAddr: asStr(row, 'remote_addr') } : null;
  }
  deleteSession(tokenHash: string): boolean {
    return Number(this.#db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash).changes) > 0;
  }
  clearSessions(): void { this.#db.exec('DELETE FROM sessions;'); }

  appendRequestLog(method: string, path: string, status: number, durationMs: number, createdAt: number): void {
    this.#db.prepare('INSERT INTO request_log (method, path, status, duration_ms, created_at) VALUES (?, ?, ?, ?, ?)').run(method, path, status, durationMs, createdAt);
  }
  listRequestLog(limit = 200): RequestLogRecord[] {
    const capped = Math.max(1, Math.min(limit, 1000));
    const rows = this.#db.prepare('SELECT id, method, path, status, duration_ms, created_at FROM request_log ORDER BY id DESC LIMIT ?').all(capped) as SqlRow[];
    return rows.map((r) => ({ id: asNum(r, 'id'), method: asStr(r, 'method'), path: asStr(r, 'path'), status: asNum(r, 'status'), durationMs: asNum(r, 'duration_ms'), createdAt: asNum(r, 'created_at') }));
  }

  /** Removes expired and over-limit records in small bounded steps using real wall-clock time. */
  prune(limits: RetentionConfig, realNowMs = this.#realNow(), step = 200): PruneResult {
    const cap = Math.max(1, Math.min(step, 500));
    const sessions = Number(this.#db.prepare('DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE expires_at <= ? LIMIT ?)').run(realNowMs, cap).changes);
    const reqAge = Number(this.#db.prepare('DELETE FROM request_log WHERE id IN (SELECT id FROM request_log WHERE created_at < ? ORDER BY id ASC LIMIT ?)').run(realNowMs - limits.requestLogMaxAgeMs, cap).changes);
    const reqCnt = this.#pruneExcessRows('request_log', 'id', limits.requestLogMaxRows, cap);
    const whAge = Number(this.#db.prepare('DELETE FROM webhook_deliveries WHERE id IN (SELECT id FROM webhook_deliveries WHERE stored_at < ? ORDER BY stored_at ASC LIMIT ?)').run(realNowMs - limits.webhookMaxAgeMs, cap).changes);
    const whCnt = this.#pruneExcessRows('webhook_deliveries', 'id', limits.webhookMaxRows, cap);
    const messages = this.#pruneMessages(limits, realNowMs, cap);
    const media = this.#pruneMedia(limits, realNowMs, cap);
    return { requestLogs: reqAge + reqCnt, webhookDeliveries: whAge + whCnt, messages, media, sessions };
  }

  #pruneExcessRows(table: 'request_log' | 'webhook_deliveries', pk: string, maxRows: number, step: number): number {
    const countRow = this.#db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as SqlRow | undefined;
    const excess = asNum(countRow ?? {}, 'cnt') - maxRows;
    if (excess <= 0) return 0;
    const take = Math.min(excess, step);
    const order = table === 'request_log' ? 'id ASC' : 'stored_at ASC, id ASC';
    return Number(this.#db.prepare(`DELETE FROM ${table} WHERE ${pk} IN (SELECT ${pk} FROM ${table} ORDER BY ${order} LIMIT ?)`).run(take).changes);
  }

  #pruneMessages(limits: RetentionConfig, realNowMs: number, step: number): number {
    const ph = MESSAGE_TYPES.map(() => '?').join(',');
    const aged = Number(this.#db.prepare(`DELETE FROM objects WHERE id IN (SELECT id FROM objects WHERE type IN (${ph}) AND stored_at < ? ORDER BY stored_at ASC LIMIT ?)`).run(...MESSAGE_TYPES, realNowMs - limits.messageMaxAgeMs, step).changes);
    const countRow = this.#db.prepare(`SELECT COUNT(*) AS cnt FROM objects WHERE type IN (${ph})`).get(...MESSAGE_TYPES) as SqlRow | undefined;
    const excess = asNum(countRow ?? {}, 'cnt') - limits.messageMaxRows;
    if (excess <= 0) return aged;
    const take = Math.min(excess, step);
    const over = Number(this.#db.prepare(`DELETE FROM objects WHERE id IN (SELECT id FROM objects WHERE type IN (${ph}) ORDER BY stored_at ASC, id ASC LIMIT ?)`).run(...MESSAGE_TYPES, take).changes);
    return aged + over;
  }

  #pruneMedia(limits: RetentionConfig, realNowMs: number, step: number): number {
    let deleted = Number(this.#db.prepare('DELETE FROM media WHERE id IN (SELECT id FROM media WHERE stored_at < ? ORDER BY stored_at ASC LIMIT ?)').run(realNowMs - limits.mediaMaxAgeMs, step).changes);
    const sizeRow = this.#db.prepare('SELECT COALESCE(SUM(file_size), 0) AS total FROM media').get() as SqlRow | undefined;
    let total = asNum(sizeRow ?? {}, 'total');
    if (total <= limits.mediaMaxBytes) return deleted;
    const oldest = this.#db.prepare('SELECT id, file_size FROM media ORDER BY stored_at ASC, id ASC LIMIT ?').all(step) as SqlRow[];
    for (const row of oldest) {
      if (total <= limits.mediaMaxBytes) break;
      this.#db.prepare('DELETE FROM media WHERE id = ?').run(asStr(row, 'id'));
      total -= asNum(row, 'file_size');
      deleted += 1;
    }
    return deleted;
  }

  putObject(obj: GraphObject): GraphObject {
    this.#db.prepare(
      'INSERT INTO objects (id, type, fields, created, updated, deleted, stored_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET type = excluded.type, fields = excluded.fields, updated = excluded.updated, deleted = excluded.deleted',
    ).run(obj.id, obj.type, JSON.stringify({ ...obj.fields, id: obj.id }), obj.created, obj.updated, obj.deleted ? 1 : 0, this.#realNow());
    return obj;
  }

  getObject(id: string, includeDeleted = false): GraphObject | null {
    const sql = includeDeleted
      ? 'SELECT id, type, fields, created, updated, deleted FROM objects WHERE id = ?'
      : 'SELECT id, type, fields, created, updated, deleted FROM objects WHERE id = ? AND deleted = 0';
    const row = this.#db.prepare(sql).get(id) as SqlRow | undefined;
    return row ? this.#rowToObject(row) : null;
  }

  listObjects(type?: string, limit = 500): GraphObject[] {
    const capped = Math.max(1, Math.min(limit, 5000));
    const rows = (type
      ? this.#db.prepare('SELECT id, type, fields, created, updated, deleted FROM objects WHERE type = ? AND deleted = 0 ORDER BY created ASC, id ASC LIMIT ?').all(type, capped)
      : this.#db.prepare('SELECT id, type, fields, created, updated, deleted FROM objects WHERE deleted = 0 ORDER BY created ASC, id ASC LIMIT ?').all(capped)) as SqlRow[];
    return rows.map((r) => this.#rowToObject(r));
  }

  deleteObject(id: string, nowMs: number): boolean {
    return Number(this.#db.prepare('UPDATE objects SET deleted = 1, updated = ? WHERE id = ? AND deleted = 0').run(nowMs, id).changes) > 0;
  }

  #rowToObject(row: SqlRow): GraphObject {
    return { id: asStr(row, 'id'), type: asStr(row, 'type'), fields: parseRecord(asStr(row, 'fields')), created: asNum(row, 'created'), updated: asNum(row, 'updated'), deleted: asNum(row, 'deleted') !== 0 };
  }

  connect(fromId: string, edge: string, toId: string): void {
    const maxRow = this.#db.prepare('SELECT MAX(position) AS max_pos FROM connections WHERE from_id = ? AND edge = ?').get(fromId, edge) as SqlRow | undefined;
    const nextPos = maxRow && maxRow.max_pos !== null && maxRow.max_pos !== undefined ? asNum(maxRow, 'max_pos') + 1 : 0;
    this.#db.prepare('INSERT OR IGNORE INTO connections (from_id, edge, to_id, position) VALUES (?, ?, ?, ?)').run(fromId, edge, toId, nextPos);
  }
  disconnect(fromId: string, edge: string, toId: string): boolean {
    return Number(this.#db.prepare('DELETE FROM connections WHERE from_id = ? AND edge = ? AND to_id = ?').run(fromId, edge, toId).changes) > 0;
  }
  listConnected(fromId: string, edge: string): GraphObject[] {
    const rows = this.#db.prepare(
      'SELECT o.id, o.type, o.fields, o.created, o.updated, o.deleted FROM connections c JOIN objects o ON o.id = c.to_id WHERE c.from_id = ? AND c.edge = ? AND o.deleted = 0 ORDER BY c.position ASC, o.id ASC',
    ).all(fromId, edge) as SqlRow[];
    return rows.map((r) => this.#rowToObject(r));
  }

  putApp(app: AppRecord): void {
    this.#db.prepare('INSERT INTO apps (id, name, secret, created) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, secret = excluded.secret').run(app.id, app.name, app.secret, app.created);
  }
  getApp(id: string): AppRecord | null {
    const row = this.#db.prepare('SELECT id, name, secret, created FROM apps WHERE id = ?').get(id) as SqlRow | undefined;
    return row ? { id: asStr(row, 'id'), name: asStr(row, 'name'), secret: asStr(row, 'secret'), created: asNum(row, 'created') } : null;
  }
  listApps(): AppRecord[] {
    return (this.#db.prepare('SELECT id, name, secret, created FROM apps ORDER BY created ASC').all() as SqlRow[])
      .map((r) => ({ id: asStr(r, 'id'), name: asStr(r, 'name'), secret: asStr(r, 'secret'), created: asNum(r, 'created') }));
  }
  deleteApp(id: string): boolean {
    const deleted = Number(this.#db.prepare('DELETE FROM apps WHERE id = ?').run(id).changes) > 0;
    this.#db.prepare('DELETE FROM tokens WHERE app_id = ?').run(id);
    this.#db.prepare('DELETE FROM subscriptions WHERE app_id = ?').run(id);
    this.#db.prepare('DELETE FROM subscribed_apps WHERE app_id = ?').run(id);
    return deleted;
  }

  putToken(token: TokenRecord): void {
    this.#db.prepare(
      'INSERT INTO tokens (token, app_id, type, user_id, page_id, scopes, granular_scopes, data_access_expires_at, metadata, expires_at, is_valid, issued_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(token) DO UPDATE SET scopes = excluded.scopes, granular_scopes = excluded.granular_scopes, data_access_expires_at = excluded.data_access_expires_at, metadata = excluded.metadata, expires_at = excluded.expires_at, is_valid = excluded.is_valid',
    ).run(
      token.token, token.appId, token.type, token.userId ?? null, token.pageId ?? null,
      JSON.stringify(token.scopes), token.granularScopes ? JSON.stringify(token.granularScopes) : null,
      token.dataAccessExpiresAt ?? null, token.metadata ? JSON.stringify(token.metadata) : null,
      token.expiresAt, token.isValid ? 1 : 0, token.issuedAt,
    );
  }
  deleteToken(token: string): boolean {
    return Number(this.#db.prepare('DELETE FROM tokens WHERE token = ?').run(token).changes) > 0;
  }
  clampFutureTokens(nowSec: number): number {
    return Number(this.#db.prepare(
      `UPDATE tokens SET
        expires_at = CASE
          WHEN expires_at IS NOT NULL AND expires_at > issued_at THEN ? + (expires_at - issued_at)
          WHEN expires_at IS NOT NULL AND expires_at > ? THEN ?
          ELSE expires_at
        END,
        data_access_expires_at = CASE
          WHEN data_access_expires_at IS NOT NULL AND data_access_expires_at > issued_at THEN ? + (data_access_expires_at - issued_at)
          WHEN data_access_expires_at IS NOT NULL AND data_access_expires_at > ? THEN ?
          ELSE data_access_expires_at
        END,
        issued_at = ?
      WHERE issued_at > ?`,
    ).run(nowSec, nowSec, nowSec, nowSec, nowSec, nowSec, nowSec, nowSec).changes);
  }
  getToken(token: string): TokenRecord | null {
    const row = this.#db.prepare('SELECT token, app_id, type, user_id, page_id, scopes, granular_scopes, data_access_expires_at, metadata, expires_at, is_valid, issued_at FROM tokens WHERE token = ?').get(token) as SqlRow | undefined;
    return row ? this.#rowToToken(row) : null;
  }
  listTokens(): TokenRecord[] {
    return (this.#db.prepare('SELECT token, app_id, type, user_id, page_id, scopes, granular_scopes, data_access_expires_at, metadata, expires_at, is_valid, issued_at FROM tokens ORDER BY issued_at ASC').all() as SqlRow[]).map((r) => this.#rowToToken(r));
  }
  #rowToToken(row: SqlRow): TokenRecord {
    const userId = asOptStr(row, 'user_id');
    const pageId = asOptStr(row, 'page_id');
    const granularScopes = parseGranular(asOptStr(row, 'granular_scopes'));
    const da = row.data_access_expires_at;
    const dataAccessExpiresAt = da === null || da === undefined ? undefined : Number(da);
    const metadata = parseOptRecord(asOptStr(row, 'metadata'));
    return {
      token: asStr(row, 'token'), appId: asStr(row, 'app_id'), type: toTokenType(asStr(row, 'type')),
      ...(userId ? { userId } : {}), ...(pageId ? { pageId } : {}), scopes: parseStrArr(asStr(row, 'scopes')),
      ...(granularScopes ? { granularScopes } : {}), ...(dataAccessExpiresAt !== undefined ? { dataAccessExpiresAt } : {}),
      ...(metadata ? { metadata } : {}), expiresAt: asNullNum(row, 'expires_at'), isValid: asNum(row, 'is_valid') !== 0, issuedAt: asNum(row, 'issued_at'),
    };
  }

  putSubscription(sub: WebhookSubscription): void {
    this.#db.prepare(
      'INSERT INTO subscriptions (app_id, object, callback_url, verify_token, fields, active, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(app_id, object) DO UPDATE SET callback_url = excluded.callback_url, verify_token = excluded.verify_token, fields = excluded.fields, active = excluded.active, updated_at = excluded.updated_at',
    ).run(sub.appId, sub.object, sub.callbackUrl, sub.verifyToken, JSON.stringify(sub.fields), sub.active ? 1 : 0, sub.updatedAt);
  }
  getSubscriptions(appId: string, object?: string): WebhookSubscription[] {
    const rows = (object
      ? this.#db.prepare('SELECT app_id, object, callback_url, verify_token, fields, active, updated_at FROM subscriptions WHERE app_id = ? AND object = ?').all(appId, object)
      : this.#db.prepare('SELECT app_id, object, callback_url, verify_token, fields, active, updated_at FROM subscriptions WHERE app_id = ? ORDER BY object ASC').all(appId)) as SqlRow[];
    return rows.map((r) => ({ appId: asStr(r, 'app_id'), object: asStr(r, 'object'), callbackUrl: asStr(r, 'callback_url'), verifyToken: asStr(r, 'verify_token'), fields: parseStrArr(asStr(r, 'fields')), active: asNum(r, 'active') !== 0, updatedAt: asNum(r, 'updated_at') }));
  }
  deleteSubscription(appId: string, object: string): boolean {
    return Number(this.#db.prepare('DELETE FROM subscriptions WHERE app_id = ? AND object = ?').run(appId, object).changes) > 0;
  }

  putSubscribedApp(rec: SubscribedAppRecord): void {
    this.#db.prepare(
      'INSERT INTO subscribed_apps (object_id, app_id, subscribed_fields, override_callback_uri, verify_token, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(object_id, app_id) DO UPDATE SET subscribed_fields = excluded.subscribed_fields, override_callback_uri = excluded.override_callback_uri, verify_token = excluded.verify_token, updated_at = excluded.updated_at',
    ).run(rec.objectId, rec.appId, JSON.stringify(rec.subscribedFields), rec.overrideCallbackUri ?? null, rec.verifyToken ?? null, rec.updatedAt);
  }
  getSubscribedApps(objectId: string): SubscribedAppRecord[] {
    const rows = this.#db.prepare('SELECT object_id, app_id, subscribed_fields, override_callback_uri, verify_token, updated_at FROM subscribed_apps WHERE object_id = ? ORDER BY app_id ASC').all(objectId) as SqlRow[];
    return rows.map((r) => {
      const ov = asOptStr(r, 'override_callback_uri');
      const vt = asOptStr(r, 'verify_token');
      return { objectId: asStr(r, 'object_id'), appId: asStr(r, 'app_id'), subscribedFields: parseStrArr(asStr(r, 'subscribed_fields')), ...(ov ? { overrideCallbackUri: ov } : {}), ...(vt ? { verifyToken: vt } : {}), updatedAt: asNum(r, 'updated_at') };
    });
  }
  deleteSubscribedApp(objectId: string, appId?: string): boolean {
    return Number((appId
      ? this.#db.prepare('DELETE FROM subscribed_apps WHERE object_id = ? AND app_id = ?').run(objectId, appId)
      : this.#db.prepare('DELETE FROM subscribed_apps WHERE object_id = ?').run(objectId)).changes) > 0;
  }

  putWebhookDelivery(d: WebhookDelivery): void {
    this.#db.prepare(
      'INSERT INTO webhook_deliveries (id, app_id, object, object_id, field, callback_url, payload, signature, attempt, status, http_status, response_body, response_time_ms, error, next_retry_at, created_at, updated_at, stored_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET attempt = excluded.attempt, status = excluded.status, http_status = excluded.http_status, response_body = excluded.response_body, response_time_ms = excluded.response_time_ms, error = excluded.error, next_retry_at = excluded.next_retry_at, created_at = MIN(created_at, excluded.created_at), updated_at = excluded.updated_at',
    ).run(
      d.id, d.appId, d.object, d.objectId, d.field, d.callbackUrl, d.payload, d.signature, d.attempt, d.status,
      d.httpStatus, d.responseBody ?? null, d.responseTimeMs ?? null, d.error, d.nextRetryAt, d.createdAt, d.updatedAt, this.#realNow(),
    );
  }
  getWebhookDelivery(id: string): WebhookDelivery | null {
    const row = this.#db.prepare('SELECT id, app_id, object, object_id, field, callback_url, payload, signature, attempt, status, http_status, response_body, response_time_ms, error, next_retry_at, created_at, updated_at FROM webhook_deliveries WHERE id = ?').get(id) as SqlRow | undefined;
    return row ? this.#rowToDelivery(row) : null;
  }
  listWebhookDeliveries(limit = 200): WebhookDelivery[] {
    const capped = Math.max(1, Math.min(limit, 1000));
    return (this.#db.prepare('SELECT id, app_id, object, object_id, field, callback_url, payload, signature, attempt, status, http_status, response_body, response_time_ms, error, next_retry_at, created_at, updated_at FROM webhook_deliveries ORDER BY created_at DESC LIMIT ?').all(capped) as SqlRow[]).map((r) => this.#rowToDelivery(r));
  }
  listDueWebhookDeliveries(nowMs: number, limit = 200): WebhookDelivery[] {
    const capped = Math.max(1, Math.min(limit, 500));
    return (this.#db.prepare("SELECT id, app_id, object, object_id, field, callback_url, payload, signature, attempt, status, http_status, response_body, response_time_ms, error, next_retry_at, created_at, updated_at FROM webhook_deliveries WHERE status = 'pending' AND next_retry_at IS NOT NULL AND next_retry_at <= ? ORDER BY next_retry_at ASC LIMIT ?").all(nowMs, capped) as SqlRow[]).map((r) => this.#rowToDelivery(r));
  }
  listFuturePendingWebhookDeliveries(nowMs: number, limit = 500): WebhookDelivery[] {
    const capped = Math.max(1, Math.min(limit, 500));
    return (this.#db.prepare("SELECT id, app_id, object, object_id, field, callback_url, payload, signature, attempt, status, http_status, response_body, response_time_ms, error, next_retry_at, created_at, updated_at FROM webhook_deliveries WHERE status = 'pending' AND (created_at > ? OR (next_retry_at IS NOT NULL AND next_retry_at > ?)) ORDER BY next_retry_at ASC LIMIT ?").all(nowMs, nowMs, capped) as SqlRow[]).map((r) => this.#rowToDelivery(r));
  }
  countPendingWebhookDeliveries(): number {
    const row = this.#db.prepare("SELECT COUNT(*) AS cnt FROM webhook_deliveries WHERE status = 'pending'").get() as SqlRow | undefined;
    return asNum(row ?? {}, 'cnt');
  }
  #rowToDelivery(r: SqlRow): WebhookDelivery {
    return {
      id: asStr(r, 'id'), appId: asStr(r, 'app_id'), object: asStr(r, 'object'), objectId: asStr(r, 'object_id'), field: asStr(r, 'field'),
      callbackUrl: asStr(r, 'callback_url'), payload: asStr(r, 'payload'), signature: asStr(r, 'signature'), attempt: asNum(r, 'attempt'),
      status: toDeliveryStatus(asStr(r, 'status')), httpStatus: asNullNum(r, 'http_status'),
      responseBody: asOptStr(r, 'response_body') ?? null, responseTimeMs: asNullNum(r, 'response_time_ms'),
      error: asOptStr(r, 'error') ?? null,
      nextRetryAt: asNullNum(r, 'next_retry_at'), createdAt: asNum(r, 'created_at'), updatedAt: asNum(r, 'updated_at'),
    };
  }

  putMedia(m: MediaRecord): void {
    this.#db.prepare('INSERT INTO media (id, owner_id, mime_type, sha256, file_size, data, created_at, stored_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(m.id, m.ownerId, m.mimeType, m.sha256, m.fileSize, m.data, m.createdAt, this.#realNow());
  }
  updateMediaData(id: string, mimeType: string, sha256: string, fileSize: number, data: Buffer): boolean {
    return Number(
      this.#db.prepare('UPDATE media SET mime_type = ?, sha256 = ?, file_size = ?, data = ? WHERE id = ?').run(mimeType, sha256, fileSize, data, id).changes,
    ) > 0;
  }
  getMedia(id: string): MediaRecord | null {
    const row = this.#db.prepare('SELECT id, owner_id, mime_type, sha256, file_size, data, created_at FROM media WHERE id = ?').get(id) as SqlRow | undefined;
    return row ? { id: asStr(row, 'id'), ownerId: asStr(row, 'owner_id'), mimeType: asStr(row, 'mime_type'), sha256: asStr(row, 'sha256'), fileSize: asNum(row, 'file_size'), data: asBuf(row, 'data'), createdAt: asNum(row, 'created_at') } : null;
  }

  appendActivity(row: ActivityRecord, maxRows = 2000): void {
    this.#db.prepare(
      'INSERT INTO activity_log (id, channel, business, contact, direction, kind, at, field, method, path, http_status, duration_ms, attempts, state, error, request, response, delivery_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state, http_status = excluded.http_status, duration_ms = excluded.duration_ms, attempts = excluded.attempts, error = excluded.error, response = excluded.response',
    ).run(row.id, row.channel, row.business, row.contact, row.direction, row.kind, row.at, row.field, row.method, row.path, row.http_status, row.duration_ms, row.attempts, row.state, row.error, row.request, row.response, row.delivery_id);
    const cnt = asNum((this.#db.prepare('SELECT COUNT(*) AS cnt FROM activity_log').get() as SqlRow | undefined) ?? {}, 'cnt');
    if (cnt > maxRows) {
      this.#db.prepare('DELETE FROM activity_log WHERE id IN (SELECT id FROM activity_log ORDER BY at ASC, id ASC LIMIT ?)').run(cnt - maxRows);
    }
  }
  listActivityForConversation(channel: string, business: string, contact: string, limit = 500): ActivityRecord[] {
    const cap = Math.max(1, Math.min(limit, 2000));
    const rows = this.#db.prepare(
      'SELECT id, channel, business, contact, direction, kind, at, field, method, path, http_status, duration_ms, attempts, state, error, request, response, delivery_id FROM activity_log WHERE channel = ? AND business = ? AND contact = ? ORDER BY at DESC, id DESC LIMIT ?',
    ).all(channel, business, contact, cap) as SqlRow[];
    return rows.map((r) => ({
      id: asStr(r, 'id'), channel: toChannel(asStr(r, 'channel')), business: asStr(r, 'business'),
      contact: asStr(r, 'contact'), direction: asStr(r, 'direction') === 'to_app' ? 'to_app' : 'from_app',
      kind: asStr(r, 'kind'), at: asNum(r, 'at'), field: asOptStr(r, 'field') ?? null, method: asOptStr(r, 'method') ?? null,
      path: asOptStr(r, 'path') ?? null, http_status: asNullNum(r, 'http_status'), duration_ms: asNullNum(r, 'duration_ms'),
      attempts: asNullNum(r, 'attempts'), state: toActivityState(asStr(r, 'state')),
      error: asOptStr(r, 'error') ?? null, request: asOptStr(r, 'request') ?? null, response: asOptStr(r, 'response') ?? null, delivery_id: asOptStr(r, 'delivery_id') ?? null,
    }));
  }
}
