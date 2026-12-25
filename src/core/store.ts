// SQLite storage for meta-sim using node:sqlite.
// This is the only file in the repository allowed to contain SQL statements.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type {
  AppRecord,
  GranularScope,
  GraphObject,
  MediaRecord,
  SubscribedAppRecord,
  TokenRecord,
  TokenType,
  WebhookDelivery,
  WebhookSubscription,
} from './types.ts';

type SqlRow = Record<string, SQLInputValue | Uint8Array | undefined>;

function asString(row: SqlRow, key: string): string {
  const val = row[key];
  return typeof val === 'string' ? val : String(val ?? '');
}

function asOptionalString(row: SqlRow, key: string): string | undefined {
  const val = row[key];
  return typeof val === 'string' ? val : undefined;
}

function asNumber(row: SqlRow, key: string): number {
  const val = row[key];
  return typeof val === 'number' ? val : Number(val ?? 0);
}

function asNullableNumber(row: SqlRow, key: string): number | null {
  const val = row[key];
  if (val === null || val === undefined) return null;
  return typeof val === 'number' ? val : Number(val);
}

function asBuffer(row: SqlRow, key: string): Buffer {
  const val = row[key];
  if (Buffer.isBuffer(val)) return val;
  if (val instanceof Uint8Array) return Buffer.from(val);
  return Buffer.alloc(0);
}

function parseJsonRecord(raw: string): Record<string, unknown> {
  const parsed = JSON.parse(raw) as unknown;
  if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return {};
}

function parseStringArray(raw: string): string[] {
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) return [];
  return parsed.map((item) => String(item));
}

function parseGranularScopes(raw: string | undefined): GranularScope[] | undefined {
  if (!raw) return undefined;
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) return undefined;
  return parsed.filter((item): item is GranularScope => item !== null && typeof item === 'object' && typeof (item as Record<string, unknown>).scope === 'string');
}

function parseOptionalRecord(raw: string | undefined): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  const parsed = JSON.parse(raw) as unknown;
  if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return undefined;
}

function toTokenType(raw: string): TokenType {
  if (raw === 'app' || raw === 'user' || raw === 'page' || raw === 'system_user' || raw === 'instagram_user') {
    return raw;
  }
  return 'user';
}

function toDeliveryStatus(raw: string): WebhookDelivery['status'] {
  if (raw === 'pending' || raw === 'delivered' || raw === 'failed' || raw === 'dropped') {
    return raw;
  }
  return 'pending';
}

export class SimStore {
  readonly #db: DatabaseSync;
  readonly dbPath: string;

  constructor(dbPath = ':memory:') {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.#db = new DatabaseSync(dbPath);
    this.#initSchema();
  }

  #initSchema(): void {
    this.#db.exec([
      'PRAGMA journal_mode = WAL;',
      'PRAGMA foreign_keys = OFF;',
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
    ].join('\n'));
    this.#migrateTokensColumns();
  }

  #migrateTokensColumns(): void {
    const rows = this.#db.prepare('PRAGMA table_info(tokens)').all() as SqlRow[];
    const cols = new Set(rows.map((r) => asString(r, 'name')));
    if (!cols.has('granular_scopes')) {
      this.#db.exec('ALTER TABLE tokens ADD COLUMN granular_scopes TEXT;');
    }
    if (!cols.has('data_access_expires_at')) {
      this.#db.exec('ALTER TABLE tokens ADD COLUMN data_access_expires_at INTEGER;');
    }
    if (!cols.has('metadata')) {
      this.#db.exec('ALTER TABLE tokens ADD COLUMN metadata TEXT;');
    }
  }

  reset(): void {
    this.#db.exec([
      'DELETE FROM objects;', 'DELETE FROM connections;', 'DELETE FROM apps;', 'DELETE FROM tokens;',
      'DELETE FROM subscriptions;', 'DELETE FROM subscribed_apps;', 'DELETE FROM webhook_deliveries;', 'DELETE FROM media;',
    ].join('\n'));
  }

  close(): void {
    this.#db.close();
  }

  putObject(obj: GraphObject): GraphObject {
    const stmt = this.#db.prepare(`
      INSERT INTO objects (id, type, fields, created, updated, deleted)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        type = excluded.type,
        fields = excluded.fields,
        updated = excluded.updated,
        deleted = excluded.deleted
    `);
    stmt.run(
      obj.id,
      obj.type,
      JSON.stringify({ ...obj.fields, id: obj.id }),
      obj.created,
      obj.updated,
      obj.deleted ? 1 : 0,
    );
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
      ? this.#db.prepare(
          'SELECT id, type, fields, created, updated, deleted FROM objects WHERE type = ? AND deleted = 0 ORDER BY created ASC, id ASC LIMIT ?',
        ).all(type, capped)
      : this.#db.prepare(
          'SELECT id, type, fields, created, updated, deleted FROM objects WHERE deleted = 0 ORDER BY created ASC, id ASC LIMIT ?',
        ).all(capped)) as SqlRow[];
    return rows.map((r) => this.#rowToObject(r));
  }

  deleteObject(id: string, nowMs: number): boolean {
    const res = this.#db.prepare('UPDATE objects SET deleted = 1, updated = ? WHERE id = ? AND deleted = 0').run(nowMs, id);
    return Number(res.changes) > 0;
  }

  #rowToObject(row: SqlRow): GraphObject {
    return {
      id: asString(row, 'id'),
      type: asString(row, 'type'),
      fields: parseJsonRecord(asString(row, 'fields')),
      created: asNumber(row, 'created'),
      updated: asNumber(row, 'updated'),
      deleted: asNumber(row, 'deleted') !== 0,
    };
  }

  connect(fromId: string, edge: string, toId: string): void {
    const maxRow = this.#db.prepare(
      'SELECT MAX(position) AS max_pos FROM connections WHERE from_id = ? AND edge = ?',
    ).get(fromId, edge) as SqlRow | undefined;
    const nextPos = maxRow && maxRow.max_pos !== null && maxRow.max_pos !== undefined
      ? asNumber(maxRow, 'max_pos') + 1
      : 0;
    this.#db.prepare(
      'INSERT OR IGNORE INTO connections (from_id, edge, to_id, position) VALUES (?, ?, ?, ?)',
    ).run(fromId, edge, toId, nextPos);
  }

  disconnect(fromId: string, edge: string, toId: string): boolean {
    const res = this.#db.prepare('DELETE FROM connections WHERE from_id = ? AND edge = ? AND to_id = ?').run(fromId, edge, toId);
    return Number(res.changes) > 0;
  }

  listConnected(fromId: string, edge: string): GraphObject[] {
    const rows = this.#db.prepare(`
      SELECT o.id, o.type, o.fields, o.created, o.updated, o.deleted
      FROM connections c
      JOIN objects o ON o.id = c.to_id
      WHERE c.from_id = ? AND c.edge = ? AND o.deleted = 0
      ORDER BY c.position ASC, o.id ASC
    `).all(fromId, edge) as SqlRow[];
    return rows.map((r) => this.#rowToObject(r));
  }

  putApp(app: AppRecord): void {
    this.#db.prepare(`
      INSERT INTO apps (id, name, secret, created) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, secret = excluded.secret
    `).run(app.id, app.name, app.secret, app.created);
  }

  getApp(id: string): AppRecord | null {
    const row = this.#db.prepare('SELECT id, name, secret, created FROM apps WHERE id = ?').get(id) as SqlRow | undefined;
    if (!row) return null;
    return { id: asString(row, 'id'), name: asString(row, 'name'), secret: asString(row, 'secret'), created: asNumber(row, 'created') };
  }

  listApps(): AppRecord[] {
    const rows = this.#db.prepare('SELECT id, name, secret, created FROM apps ORDER BY created ASC').all() as SqlRow[];
    return rows.map((row) => ({
      id: asString(row, 'id'),
      name: asString(row, 'name'),
      secret: asString(row, 'secret'),
      created: asNumber(row, 'created'),
    }));
  }

  putToken(token: TokenRecord): void {
    this.#db.prepare(`
      INSERT INTO tokens (token, app_id, type, user_id, page_id, scopes, granular_scopes, data_access_expires_at, metadata, expires_at, is_valid, issued_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(token) DO UPDATE SET
        scopes = excluded.scopes,
        granular_scopes = excluded.granular_scopes,
        data_access_expires_at = excluded.data_access_expires_at,
        metadata = excluded.metadata,
        expires_at = excluded.expires_at,
        is_valid = excluded.is_valid
    `).run(
      token.token,
      token.appId,
      token.type,
      token.userId ?? null,
      token.pageId ?? null,
      JSON.stringify(token.scopes),
      token.granularScopes ? JSON.stringify(token.granularScopes) : null,
      token.dataAccessExpiresAt ?? null,
      token.metadata ? JSON.stringify(token.metadata) : null,
      token.expiresAt,
      token.isValid ? 1 : 0,
      token.issuedAt,
    );
  }

  getToken(token: string): TokenRecord | null {
    const row = this.#db.prepare(
      'SELECT token, app_id, type, user_id, page_id, scopes, granular_scopes, data_access_expires_at, metadata, expires_at, is_valid, issued_at FROM tokens WHERE token = ?',
    ).get(token) as SqlRow | undefined;
    if (!row) return null;
    return this.#rowToToken(row);
  }

  listTokens(): TokenRecord[] {
    const rows = this.#db.prepare(
      'SELECT token, app_id, type, user_id, page_id, scopes, granular_scopes, data_access_expires_at, metadata, expires_at, is_valid, issued_at FROM tokens ORDER BY issued_at ASC',
    ).all() as SqlRow[];
    return rows.map((r) => this.#rowToToken(r));
  }

  #rowToToken(row: SqlRow): TokenRecord {
    const userId = asOptionalString(row, 'user_id');
    const pageId = asOptionalString(row, 'page_id');
    const granularScopes = parseGranularScopes(asOptionalString(row, 'granular_scopes'));
    const dataAccessRaw = row.data_access_expires_at;
    const dataAccessExpiresAt = dataAccessRaw === null || dataAccessRaw === undefined ? undefined : Number(dataAccessRaw);
    const metadata = parseOptionalRecord(asOptionalString(row, 'metadata'));
    return {
      token: asString(row, 'token'),
      appId: asString(row, 'app_id'),
      type: toTokenType(asString(row, 'type')),
      ...(userId ? { userId } : {}),
      ...(pageId ? { pageId } : {}),
      scopes: parseStringArray(asString(row, 'scopes')),
      ...(granularScopes ? { granularScopes } : {}),
      ...(dataAccessExpiresAt !== undefined ? { dataAccessExpiresAt } : {}),
      ...(metadata ? { metadata } : {}),
      expiresAt: asNullableNumber(row, 'expires_at'),
      isValid: asNumber(row, 'is_valid') !== 0,
      issuedAt: asNumber(row, 'issued_at'),
    };
  }

  putSubscription(sub: WebhookSubscription): void {
    this.#db.prepare(`
      INSERT INTO subscriptions (app_id, object, callback_url, verify_token, fields, active, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(app_id, object) DO UPDATE SET
        callback_url = excluded.callback_url,
        verify_token = excluded.verify_token,
        fields = excluded.fields,
        active = excluded.active,
        updated_at = excluded.updated_at
    `).run(sub.appId, sub.object, sub.callbackUrl, sub.verifyToken, JSON.stringify(sub.fields), sub.active ? 1 : 0, sub.updatedAt);
  }

  getSubscriptions(appId: string, object?: string): WebhookSubscription[] {
    const rows = (object
      ? this.#db.prepare(
          'SELECT app_id, object, callback_url, verify_token, fields, active, updated_at FROM subscriptions WHERE app_id = ? AND object = ?',
        ).all(appId, object)
      : this.#db.prepare(
          'SELECT app_id, object, callback_url, verify_token, fields, active, updated_at FROM subscriptions WHERE app_id = ? ORDER BY object ASC',
        ).all(appId)) as SqlRow[];
    return rows.map((row) => ({
      appId: asString(row, 'app_id'),
      object: asString(row, 'object'),
      callbackUrl: asString(row, 'callback_url'),
      verifyToken: asString(row, 'verify_token'),
      fields: parseStringArray(asString(row, 'fields')),
      active: asNumber(row, 'active') !== 0,
      updatedAt: asNumber(row, 'updated_at'),
    }));
  }

  deleteSubscription(appId: string, object: string): boolean {
    const res = this.#db.prepare('DELETE FROM subscriptions WHERE app_id = ? AND object = ?').run(appId, object);
    return Number(res.changes) > 0;
  }

  putSubscribedApp(rec: SubscribedAppRecord): void {
    this.#db.prepare(`
      INSERT INTO subscribed_apps (object_id, app_id, subscribed_fields, override_callback_uri, verify_token, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(object_id, app_id) DO UPDATE SET
        subscribed_fields = excluded.subscribed_fields,
        override_callback_uri = excluded.override_callback_uri,
        verify_token = excluded.verify_token,
        updated_at = excluded.updated_at
    `).run(rec.objectId, rec.appId, JSON.stringify(rec.subscribedFields), rec.overrideCallbackUri ?? null, rec.verifyToken ?? null, rec.updatedAt);
  }

  getSubscribedApps(objectId: string): SubscribedAppRecord[] {
    const rows = this.#db.prepare(
      'SELECT object_id, app_id, subscribed_fields, override_callback_uri, verify_token, updated_at FROM subscribed_apps WHERE object_id = ? ORDER BY app_id ASC',
    ).all(objectId) as SqlRow[];
    return rows.map((row) => {
      const override = asOptionalString(row, 'override_callback_uri');
      const verify = asOptionalString(row, 'verify_token');
      return {
        objectId: asString(row, 'object_id'),
        appId: asString(row, 'app_id'),
        subscribedFields: parseStringArray(asString(row, 'subscribed_fields')),
        ...(override ? { overrideCallbackUri: override } : {}),
        ...(verify ? { verifyToken: verify } : {}),
        updatedAt: asNumber(row, 'updated_at'),
      };
    });
  }

  deleteSubscribedApp(objectId: string, appId?: string): boolean {
    const res = appId
      ? this.#db.prepare('DELETE FROM subscribed_apps WHERE object_id = ? AND app_id = ?').run(objectId, appId)
      : this.#db.prepare('DELETE FROM subscribed_apps WHERE object_id = ?').run(objectId);
    return Number(res.changes) > 0;
  }

  putWebhookDelivery(delivery: WebhookDelivery): void {
    this.#db.prepare(`
      INSERT INTO webhook_deliveries
        (id, app_id, object, object_id, field, callback_url, payload, signature, attempt, status, http_status, error, next_retry_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        attempt = excluded.attempt,
        status = excluded.status,
        http_status = excluded.http_status,
        error = excluded.error,
        next_retry_at = excluded.next_retry_at,
        updated_at = excluded.updated_at
    `).run(
      delivery.id, delivery.appId, delivery.object, delivery.objectId, delivery.field,
      delivery.callbackUrl, delivery.payload, delivery.signature, delivery.attempt, delivery.status,
      delivery.httpStatus, delivery.error, delivery.nextRetryAt, delivery.createdAt, delivery.updatedAt,
    );
  }

  getWebhookDelivery(id: string): WebhookDelivery | null {
    const row = this.#db.prepare(
      'SELECT id, app_id, object, object_id, field, callback_url, payload, signature, attempt, status, http_status, error, next_retry_at, created_at, updated_at FROM webhook_deliveries WHERE id = ?',
    ).get(id) as SqlRow | undefined;
    return row ? this.#rowToDelivery(row) : null;
  }

  listWebhookDeliveries(limit = 200): WebhookDelivery[] {
    const capped = Math.max(1, Math.min(limit, 1000));
    const rows = this.#db.prepare(
      'SELECT id, app_id, object, object_id, field, callback_url, payload, signature, attempt, status, http_status, error, next_retry_at, created_at, updated_at FROM webhook_deliveries ORDER BY created_at DESC LIMIT ?',
    ).all(capped) as SqlRow[];
    return rows.map((r) => this.#rowToDelivery(r));
  }

  #rowToDelivery(row: SqlRow): WebhookDelivery {
    return {
      id: asString(row, 'id'),
      appId: asString(row, 'app_id'),
      object: asString(row, 'object'),
      objectId: asString(row, 'object_id'),
      field: asString(row, 'field'),
      callbackUrl: asString(row, 'callback_url'),
      payload: asString(row, 'payload'),
      signature: asString(row, 'signature'),
      attempt: asNumber(row, 'attempt'),
      status: toDeliveryStatus(asString(row, 'status')),
      httpStatus: asNullableNumber(row, 'http_status'),
      error: asOptionalString(row, 'error') ?? null,
      nextRetryAt: asNullableNumber(row, 'next_retry_at'),
      createdAt: asNumber(row, 'created_at'),
      updatedAt: asNumber(row, 'updated_at'),
    };
  }

  putMedia(media: MediaRecord): void {
    this.#db.prepare(`
      INSERT INTO media (id, owner_id, mime_type, sha256, file_size, data, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(media.id, media.ownerId, media.mimeType, media.sha256, media.fileSize, media.data, media.createdAt);
  }

  getMedia(id: string): MediaRecord | null {
    const row = this.#db.prepare(
      'SELECT id, owner_id, mime_type, sha256, file_size, data, created_at FROM media WHERE id = ?',
    ).get(id) as SqlRow | undefined;
    if (!row) return null;
    return {
      id: asString(row, 'id'),
      ownerId: asString(row, 'owner_id'),
      mimeType: asString(row, 'mime_type'),
      sha256: asString(row, 'sha256'),
      fileSize: asNumber(row, 'file_size'),
      data: asBuffer(row, 'data'),
      createdAt: asNumber(row, 'created_at'),
    };
  }
}
