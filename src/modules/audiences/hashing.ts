// Hashing and normalization validation for Custom Audience user uploads.
// docs: ads-commerce/marketing-api/audiences/guides/custom-audiences.md
// docs: ads-commerce/marketing-api/reference/custom-audience/users.md

export const MAX_USERS_PER_REQUEST = 10_000;
export const MAX_INVALID_SAMPLES = 100;

export const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

/** Schema keys that must be normalized and SHA-256 hex hashed (lowercase). */
export const HASHED_SCHEMA_KEYS = new Set([
  'EMAIL',
  'EMAIL_SHA256',
  'PHONE',
  'PHONE_SHA256',
  'GEN',
  'DOBY',
  'DOBM',
  'DOBD',
  'LN',
  'FN',
  'FI',
  'CT',
  'ST',
  'ZIP',
  'COUNTRY',
]);

/** Schema keys that must NOT be hashed or are non-PII metadata/identifiers. */
export const UNHASHED_SCHEMA_KEYS = new Set([
  'EXTERN_ID',
  'MADID',
  'MOBILE_ADVERTISER_ID',
  'PAGEUID',
  'UID',
  'APP_UID',
  'IG_UID',
  'LOOKALIKE_VALUE',
  'DATA_PROCESSING_OPTIONS',
  'DATA_PROCESSING_OPTIONS_COUNTRY',
  'DATA_PROCESSING_OPTIONS_STATE',
]);

export const ALL_SCHEMA_KEYS = new Set([...HASHED_SCHEMA_KEYS, ...UNHASHED_SCHEMA_KEYS]);

export interface ParsedPayload {
  schema: string[];
  isSingleKey: boolean;
  isRaw: boolean;
  data: unknown[];
  pageIds: string[];
  appIds: string[];
  igAccountIds: string[];
}

export interface ValidationOutcome {
  acceptedKeys: string[];
  numReceived: number;
  numInvalidEntries: number;
  invalidEntrySamples: Record<string, string>;
  hasValueColumn: boolean;
  lduCount: number;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function parseJsonField(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  const code = trimmed.codePointAt(0);
  if (code === 0x7b || code === 0x5b) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

function toStringList(raw: unknown): string[] {
  const parsed = parseJsonField(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.map((item) => String(item).trim()).filter((s) => s.length > 0);
}

export function parseUploadPayload(rawPayload: unknown): { ok: true; payload: ParsedPayload } | { ok: false; error: string } {
  const parsed = parseJsonField(rawPayload);
  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'payload must be a JSON object containing schema and data' };
  }
  const rawSchema = parseJsonField(parsed.schema);
  let schema: string[] = [];
  let isSingleKey = false;
  if (typeof rawSchema === 'string' && rawSchema.trim().length > 0) {
    schema = [rawSchema.trim()];
    isSingleKey = true;
  } else if (Array.isArray(rawSchema) && rawSchema.length > 0) {
    schema = rawSchema.map((k) => String(k).trim()).filter((k) => k.length > 0);
  } else {
    return { ok: false, error: 'payload.schema is required' };
  }

  for (const key of schema) {
    if (!ALL_SCHEMA_KEYS.has(key) && !key.includes('_')) {
      return { ok: false, error: `Unsupported schema key: ${key}` };
    }
  }

  const data = parseJsonField(parsed.data);
  if (!Array.isArray(data)) {
    return { ok: false, error: 'payload.data must be an array' };
  }
  if (data.length > MAX_USERS_PER_REQUEST) {
    return { ok: false, error: `payload.data exceeds maximum of ${MAX_USERS_PER_REQUEST} records per request` };
  }

  const rawFlag = parsed.is_raw;
  const isRaw = rawFlag === true || rawFlag === 'true' || rawFlag === 1 || rawFlag === '1';

  return {
    ok: true,
    payload: {
      schema,
      isSingleKey,
      isRaw,
      data,
      pageIds: toStringList(parsed.page_ids),
      appIds: toStringList(parsed.app_ids),
      igAccountIds: toStringList(parsed.ig_account_ids),
    },
  };
}

function validateCell(key: string, value: unknown, isRaw: boolean): { ok: true; keyPart: string; isLdu?: boolean } | { ok: false; reason: string } {
  if (key === 'LOOKALIKE_VALUE') {
    const n = typeof value === 'number' ? value : Number(String(value));
    if (!Number.isFinite(n) || n < 0) {
      return { ok: false, reason: 'LOOKALIKE_VALUE must be a non-negative number' };
    }
    return { ok: true, keyPart: '' };
  }
  if (key === 'DATA_PROCESSING_OPTIONS') {
    if (!Array.isArray(value)) return { ok: false, reason: 'DATA_PROCESSING_OPTIONS must be an array' };
    const isLdu = value.some((item) => String(item) === 'LDU');
    return { ok: true, keyPart: '', isLdu };
  }
  if (key === 'DATA_PROCESSING_OPTIONS_COUNTRY' || key === 'DATA_PROCESSING_OPTIONS_STATE') {
    const n = typeof value === 'number' ? value : Number(String(value));
    if (!Number.isInteger(n) || n < 0) return { ok: false, reason: `${key} must be a non-negative integer` };
    return { ok: true, keyPart: '' };
  }
  const str = typeof value === 'string' ? value : String(value ?? '');
  if (str === '') {
    return { ok: true, keyPart: '' };
  }
  if (key === 'MADID' || key === 'MOBILE_ADVERTISER_ID') {
    if (SHA256_HEX_RE.test(str)) {
      return { ok: false, reason: 'MADID must not be hashed' };
    }
    if (!/^[a-z0-9-]{8,64}$/.test(str)) {
      return { ok: false, reason: 'MADID must be lowercase with hyphens' };
    }
    return { ok: true, keyPart: `${key}:${str}` };
  }
  if (key === 'EXTERN_ID' || key === 'PAGEUID' || key === 'UID' || key === 'APP_UID' || key === 'IG_UID') {
    return { ok: true, keyPart: `${key}:${str}` };
  }
  if (HASHED_SCHEMA_KEYS.has(key) || (key.includes('_') && !isRaw)) {
    if (!SHA256_HEX_RE.test(str)) {
      return { ok: false, reason: `Value for ${key} is not a lowercase SHA-256 hex digest` };
    }
    return { ok: true, keyPart: `${key}:${str}` };
  }
  return { ok: true, keyPart: `${key}:${str}` };
}

export function validateUploadBatch(payload: ParsedPayload): ValidationOutcome {
  const acceptedKeys: string[] = [];
  const invalidEntrySamples: Record<string, string> = {};
  let numInvalidEntries = 0;
  let lduCount = 0;
  const hasValueColumn = payload.schema.includes('LOOKALIKE_VALUE');

  for (let i = 0; i < payload.data.length; i += 1) {
    const rawRow = payload.data[i];
    const row = payload.isSingleKey && !Array.isArray(rawRow) ? [rawRow] : rawRow;
    if (!Array.isArray(row)) {
      numInvalidEntries += 1;
      if (Object.keys(invalidEntrySamples).length < MAX_INVALID_SAMPLES) {
        invalidEntrySamples[String(i)] = 'Each row must be an array matching payload.schema';
      }
      continue;
    }
    if (row.length < payload.schema.length) {
      numInvalidEntries += 1;
      if (Object.keys(invalidEntrySamples).length < MAX_INVALID_SAMPLES) {
        invalidEntrySamples[String(i)] = `Row length ${row.length} does not match schema length ${payload.schema.length}`;
      }
      continue;
    }

    let rowError: string | null = null;
    const parts: string[] = [];
    let rowLdu = false;
    for (let col = 0; col < payload.schema.length; col += 1) {
      const key = payload.schema[col] ?? '';
      const result = validateCell(key, row[col], payload.isRaw);
      if (!result.ok) {
        rowError = result.reason;
        break;
      }
      if (result.isLdu) rowLdu = true;
      if (result.keyPart) parts.push(result.keyPart);
    }

    if (rowError || parts.length === 0) {
      numInvalidEntries += 1;
      if (Object.keys(invalidEntrySamples).length < MAX_INVALID_SAMPLES) {
        invalidEntrySamples[String(i)] = rowError ?? 'Row has no matching identifier values';
      }
      continue;
    }
    if (rowLdu) lduCount += 1;
    acceptedKeys.push(parts.join('|'));
  }

  return {
    acceptedKeys,
    numReceived: payload.data.length,
    numInvalidEntries,
    invalidEntrySamples,
    hasValueColumn,
    lduCount,
  };
}
