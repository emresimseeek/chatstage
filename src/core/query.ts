// Query helpers for Graph API list edges: sort, filtering, suppress_http_code and version prefix checks.
import { invalidParameter } from './errors.ts';
import type { SpecRegistry } from './spec.ts';
import type { IncomingRequest } from './types.ts';

export interface ParsedSort {
  field: string;
  direction: 'ascending' | 'descending';
  normalized: string;
}

export interface FilterClause {
  field: string;
  operator: string;
  value: unknown;
}

export function isSuppressHttpCode(req: IncomingRequest): boolean {
  if (req.isBatchItem) return false;
  const q = req.query.get('suppress_http_code');
  if (q === '1' || q === 'true') return true;
  const p = req.params.suppress_http_code;
  return p === '1' || p === true || p === 'true';
}

export function isInvalidVersionSegment(segment: string, hasNextSegment: boolean): boolean {
  if (!hasNextSegment) return false;
  // Valid vNN.N prefixes are already stripped by parseVersionedPath.
  // Reject malformed version segments such as vx, vX, v1, v99.x without matching words like videos.
  return /^v(?:[0-9]+\.[A-Za-z0-9]*|[0-9]+|[A-Za-z]{1,2})$/.test(segment);
}

/** Validates and parses a Graph `sort` parameter (e.g. `field_ascending` or `field`). */
export function parseSortParam(
  raw: unknown,
  allowedFields?: ReadonlySet<string>,
): ParsedSort | null {
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim();
  if (text.length === 0) return null;
  const match = /^(.+)_(ascending|descending)$/i.exec(text);
  const field = match?.[1] ? match[1] : text;
  const direction: 'ascending' | 'descending' =
    match?.[2]?.toLowerCase() === 'descending' ? 'descending' : 'ascending';
  const normalized = `${field}_${direction}`;
  if (allowedFields && !allowedFields.has(field)) {
    throw invalidParameter(`Cannot sort by ${normalized}`);
  }
  return { field, direction, normalized };
}

/** Validates a Graph `filtering` parameter array and checks each clause against allowed fields/operators. */
export function parseFilteringParam(
  raw: unknown,
  allowedFields?: ReadonlySet<string>,
): FilterClause[] {
  if (raw === undefined || raw === null) return [];
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return [];
    try {
      parsed = JSON.parse(trimmed) as unknown;
    } catch {
      throw invalidParameter('param filtering must be an array.');
    }
  }
  if (!Array.isArray(parsed)) {
    throw invalidParameter('param filtering must be an array.');
  }
  const clauses: FilterClause[] = [];
  for (const item of parsed) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw invalidParameter('param filtering must be an array.');
    }
    const rec = item as Record<string, unknown>;
    const field = typeof rec.field === 'string' ? rec.field.trim() : '';
    const operator = typeof rec.operator === 'string' ? rec.operator.trim() : '';
    if (!field || !operator) {
      throw invalidParameter('param filtering must be an array.');
    }
    if (allowedFields && !allowedFields.has(field)) {
      throw invalidParameter(`Filtering field '${field}' with operation '${operator.toLowerCase()}' is not supported`);
    }
    clauses.push({ field, operator: operator.toUpperCase(), value: rec.value });
  }
  return clauses;
}

export function getSpecFieldSet(spec: SpecRegistry, typeName: string | undefined): ReadonlySet<string> | undefined {
  if (!typeName) return undefined;
  const obj = spec.getObject(typeName);
  if (!obj) return undefined;
  return new Set(Object.keys(obj.fields));
}

export function applySortClauses<T extends Record<string, unknown>>(rows: T[], sort: ParsedSort | null): T[] {
  if (!sort) return rows;
  const dir = sort.direction === 'descending' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const av = a[sort.field];
    const bv = b[sort.field];
    const an = Number(av);
    const bn = Number(bv);
    if (Number.isFinite(an) && Number.isFinite(bn)) return (an - bn) * dir;
    return String(av ?? '').localeCompare(String(bv ?? '')) * dir;
  });
}

export function applyFilterClauses<T extends Record<string, unknown>>(rows: T[], clauses: readonly FilterClause[]): T[] {
  if (clauses.length === 0) return rows;
  return rows.filter((row) =>
    clauses.every((f) => {
      const val = row[f.field];
      const numVal = Number(val);
      switch (f.operator) {
        case 'EQUAL': return String(val) === String(f.value);
        case 'NOT_EQUAL': return String(val) !== String(f.value);
        case 'GREATER_THAN': return numVal > Number(f.value);
        case 'GREATER_THAN_OR_EQUAL': return numVal >= Number(f.value);
        case 'LESS_THAN': return numVal < Number(f.value);
        case 'LESS_THAN_OR_EQUAL': return numVal <= Number(f.value);
        case 'IN': return Array.isArray(f.value) && f.value.map(String).includes(String(val));
        case 'NOT_IN': return !Array.isArray(f.value) || !f.value.map(String).includes(String(val));
        case 'CONTAIN': return String(val ?? '').toLowerCase().includes(String(f.value ?? '').toLowerCase());
        default: return true;
      }
    }),
  );
}
