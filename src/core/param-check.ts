// Data-driven parameter validation runner shared across modules.
// Formats paths in Graph bracket notation (e.g. message[attachment][type]) matching the real API.
import { GraphError } from './errors.ts';

export type ParamCheckType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'object'
  | 'array'
  | 'url'
  | 'https_fqdn';

export interface ParamErrorSpec {
  status?: number;
  code?: number;
  subcode?: number;
  type?: string;
  message?: string | ((bracketPath: string, value: unknown) => string);
  userTitle?: string;
  userMessage?: string;
  isTransient?: boolean;
  omitWwwAuthenticate?: boolean;
  errorData?: Record<string, unknown>;
}

export interface ParamFieldRule extends ParamErrorSpec {
  /** Dot-separated path; use `*` to validate every element of an array (e.g. `whitelisted_domains.*`). */
  path: string;
  /** Expected value type. */
  expected?: ParamCheckType;
  /** When true, the field must be defined and non-empty (for strings). */
  required?: boolean;
  /** Optional guard deciding whether this rule applies. */
  when?: (root: Record<string, unknown>, parent: Record<string, unknown>) => boolean;
  /** Allowed string values. */
  enum?: readonly string[];
  /** Case-insensitive enum matching (default false). */
  enumCaseInsensitive?: boolean;
  /** Allowed object keys; any extra key triggers `Invalid keys "..." were found in param "..."`. */
  allowedKeys?: readonly string[];
  /** Override param label in unknown-key error message. */
  unknownKeyParam?: string;
  minLength?: number;
  maxLength?: number;
  maxUtf8Bytes?: number;
  minItems?: number;
  maxItems?: number;
  min?: number;
  max?: number;
  /** Whether auto-generated missing-parameter message ends with a period. */
  trailingPeriod?: boolean;
  /** Whether empty string counts as missing when `required` is true (default true). */
  disallowEmptyString?: boolean;
}

export interface ParamExclusiveRule extends ParamErrorSpec {
  keys: readonly string[];
  /** If true, require at least one of the keys when checking (default false). */
  requireOne?: boolean;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function toBracketPath(segments: readonly string[]): string {
  if (segments.length === 0) return '';
  let out = segments[0]!;
  for (let i = 1; i < segments.length; i += 1) {
    out += `[${segments[i]}]`;
  }
  return out;
}

function buildError(spec: ParamErrorSpec, bracketPath: string, value: unknown, fallbackMessage: string): GraphError {
  const code = spec.code ?? 100;
  const rawMsg = typeof spec.message === 'function'
    ? spec.message(bracketPath, value)
    : (spec.message ?? fallbackMessage);
  const message = rawMsg.startsWith(`(#${code})`) || rawMsg.startsWith('(') || code === 1
    ? rawMsg
    : `(#${code}) ${rawMsg}`;
  return new GraphError({
    status: spec.status ?? 400,
    code,
    subcode: spec.subcode,
    type: spec.type ?? 'OAuthException',
    message,
    userTitle: spec.userTitle,
    userMessage: spec.userMessage,
    isTransient: spec.isTransient,
    omitWwwAuthenticate: spec.omitWwwAuthenticate,
    errorData: spec.errorData,
  });
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isValidHttpsFqdn(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === 'https:'
      && parsed.hostname.length > 0
      && parsed.hostname !== 'localhost'
      && !/^\d+\.\d+\.\d+\.\d+$/.test(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function checkType(rule: ParamFieldRule, bracketPath: string, value: unknown): void {
  const expected = rule.expected;
  if (!expected) return;
  if (expected === 'string' && typeof value !== 'string') {
    throw buildError(rule, bracketPath, value, `Param ${bracketPath} must be a string`);
  }
  if (expected === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) {
    throw buildError(rule, bracketPath, value, `Param ${bracketPath} must be a number`);
  }
  if (expected === 'boolean' && typeof value !== 'boolean') {
    throw buildError(rule, bracketPath, value, `Param ${bracketPath} must be a boolean`);
  }
  if (expected === 'object' && !isPlainObject(value)) {
    throw buildError(rule, bracketPath, value, `Param ${bracketPath} must be an object`);
  }
  if (expected === 'array' && !Array.isArray(value)) {
    throw buildError(rule, bracketPath, value, `Param ${bracketPath} must be an array`);
  }
  if (expected === 'url' && (typeof value !== 'string' || !isValidHttpUrl(value))) {
    throw buildError(rule, bracketPath, value, `Param ${bracketPath} is not a valid URI.`);
  }
  if (expected === 'https_fqdn' && (typeof value !== 'string' || !isValidHttpsFqdn(value))) {
    throw buildError(rule, bracketPath, value, `Param ${bracketPath} is not a valid URI.`);
  }
}

function checkConstraints(rule: ParamFieldRule, bracketPath: string, value: unknown): void {
  if (rule.enum) {
    const str = String(value);
    const matches = rule.enumCaseInsensitive
      ? rule.enum.some((e) => e.toLowerCase() === str.toLowerCase())
      : rule.enum.includes(str);
    if (!matches) {
      throw buildError(
        rule,
        bracketPath,
        value,
        `Param ${bracketPath} must be one of {${rule.enum.join(', ')}} - got "${str}".`,
      );
    }
  }
  if (rule.allowedKeys && isPlainObject(value)) {
    const allowed = new Set(rule.allowedKeys);
    const extra = Object.keys(value).filter((k) => !allowed.has(k));
    if (extra.length > 0) {
      const label = rule.unknownKeyParam ?? bracketPath;
      throw buildError(
        rule,
        bracketPath,
        extra,
        `Invalid keys "${extra.join(', ')}" were found in param "${label}".`,
      );
    }
  }
  if (typeof value === 'string') {
    if (rule.minLength !== undefined && value.length < rule.minLength) {
      throw buildError(rule, bracketPath, value, `Length of param ${bracketPath} must be greater than or equal to ${rule.minLength}`);
    }
    if (rule.maxLength !== undefined && value.length > rule.maxLength) {
      throw buildError(rule, bracketPath, value, `Length of param ${bracketPath} must be less than or equal to ${rule.maxLength}`);
    }
    if (rule.maxUtf8Bytes !== undefined && Buffer.byteLength(value, 'utf8') > rule.maxUtf8Bytes) {
      throw buildError(rule, bracketPath, value, `Length of param ${bracketPath} must be less than or equal to ${rule.maxUtf8Bytes} bytes`);
    }
  }
  if (Array.isArray(value)) {
    if (rule.minItems !== undefined && value.length < rule.minItems) {
      throw buildError(rule, bracketPath, value, `param ${bracketPath} has too few elements.`);
    }
    if (rule.maxItems !== undefined && value.length > rule.maxItems) {
      throw buildError(rule, bracketPath, value, `param ${bracketPath} has too many elements.`);
    }
  }
  if (typeof value === 'number') {
    if (rule.min !== undefined && value < rule.min) {
      throw buildError(rule, bracketPath, value, `Param ${bracketPath} must be at least ${rule.min}`);
    }
    if (rule.max !== undefined && value > rule.max) {
      throw buildError(rule, bracketPath, value, `Param ${bracketPath} must be at most ${rule.max}`);
    }
  }
}

function walkRule(
  root: Record<string, unknown>,
  current: unknown,
  parts: readonly string[],
  index: number,
  trace: readonly string[],
  rule: ParamFieldRule,
): void {
  const seg = parts[index];
  if (seg === undefined) return;
  const isLast = index === parts.length - 1;

  if (seg === '*') {
    if (!Array.isArray(current)) return;
    for (let i = 0; i < current.length; i += 1) {
      const nextTrace = [...trace, String(i)];
      const item = current[i];
      if (isLast) {
        const bracketPath = toBracketPath(nextTrace);
        checkType(rule, bracketPath, item);
        checkConstraints(rule, bracketPath, item);
      } else {
        walkRule(root, item, parts, index + 1, nextTrace, rule);
      }
    }
    return;
  }

  if (!isPlainObject(current)) return;
  const nextTrace = [...trace, seg];
  const value = current[seg];

  if (isLast) {
    if (rule.when && !rule.when(root, current)) return;
    const bracketPath = toBracketPath(nextTrace);
    const emptyStr = rule.disallowEmptyString !== false && typeof value === 'string' && value.trim().length === 0;
    const missing = value === undefined || value === null || emptyStr;
    if (missing) {
      if (rule.required) {
        const dot = rule.trailingPeriod ? '.' : '';
        throw buildError(rule, bracketPath, value, `The parameter ${bracketPath} is required${dot}`);
      }
      return;
    }
    checkType(rule, bracketPath, value);
    checkConstraints(rule, bracketPath, value);
    return;
  }

  if (value === undefined || value === null) return;
  walkRule(root, value, parts, index + 1, nextTrace, rule);
}

/** Runs a table of field rules against a parsed request body/object. */
export function runParamChecks(root: Record<string, unknown>, rules: readonly ParamFieldRule[]): void {
  for (const rule of rules) {
    const parts = rule.path.split('.').filter(Boolean);
    if (parts.length === 0) continue;
    walkRule(root, root, parts, 0, [], rule);
  }
}

/** Runs a table of mutual-exclusivity rules against an object. */
export function runExclusiveChecks(root: Record<string, unknown>, rules: readonly ParamExclusiveRule[]): void {
  for (const rule of rules) {
    const present = rule.keys.filter((k) => root[k] !== undefined && root[k] !== null && root[k] !== '');
    if (present.length > 1) {
      throw buildError(rule, present.join(','), present, `Only one of ${rule.keys.join(', ')} can be specified`);
    }
    if (rule.requireOne && present.length === 0) {
      throw buildError(rule, rule.keys.join(','), null, `One of ${rule.keys.join(', ')} is required`);
    }
  }
}
