// Parameter validation against the compiled Graph API specification and enum tables.
// docs: ads-commerce/marketing-api/error-reference.md
import { invalidEnum, invalidParameter, missingParameter } from './errors.ts';
import { unwrapListType, type SpecApi, type SpecRegistry } from './spec.ts';
import type { Params } from './types.ts';

/** Standard Graph query/control parameters allowed on every endpoint. */
export const UNIVERSAL_PARAMS = new Set([
  'access_token',
  'appsecret_proof',
  'fields',
  'limit',
  'after',
  'before',
  'offset',
  'summary',
  'default_summary',
  'pretty',
  'format',
  'debug',
  'method',
  'suppress_http_code',
  'metadata',
  'date_format',
  'locale',
  'filtering',
  'sort',
  'ids',
  'batch',
  'include_headers',
  'omit_response_on_success',
]);

function coerceJsonIfString(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return value;
    }
  }
  return value;
}

export interface ValidateParamsOptions {
  /** Skip checking required parameters (e.g. when a handler enforces custom state checks first). */
  skipRequired?: boolean;
  /** Only validate the listed parameters. */
  onlyParams?: readonly string[];
  /** Skip validating the listed parameters. */
  skipParams?: readonly string[];
  /** Do not throw for missing required parameters in this list. */
  ignoreMissing?: readonly string[];
}

function coerceListValue(value: unknown, inner: string, spec: SpecRegistry): unknown {
  const parsed = coerceJsonIfString(value);
  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (typeof parsed === 'string') {
    const trimmed = parsed.trim();
    if (trimmed.length === 0) {
      return [];
    }
    if (spec.getEnum(inner) || inner === 'string') {
      return trimmed.split(',').map((item) => item.trim()).filter(Boolean);
    }
    return [parsed];
  }
  return parsed;
}

function validateScalar(paramName: string, value: unknown, typeName: string, spec: SpecRegistry): unknown {
  const enumValues = spec.getEnum(typeName);
  if (enumValues) {
    const str = String(value);
    const lower = str.toLowerCase();
    // Observed on real API: enum matching is case-insensitive while errors report spec casing.
    if (!enumValues.some((entry) => entry.toLowerCase() === lower)) {
      throw invalidEnum(paramName, value, enumValues);
    }
    return str;
  }
  switch (typeName) {
    case 'string':
    case 'file':
      return typeof value === 'string' ? value : String(value);
    case 'bool':
    case 'boolean': {
      if (typeof value === 'boolean') return value;
      if (value === 'true' || value === '1') return true;
      if (value === 'false' || value === '0') return false;
      throw invalidParameter(`Parameter ${paramName} must be a boolean`, paramName);
    }
    case 'int':
    case 'unsigned int':
    case 'int64': {
      const n = typeof value === 'number' ? value : Number(String(value));
      if (!Number.isFinite(n) || !Number.isInteger(n)) {
        throw invalidParameter(`Parameter ${paramName} must be an integer`, paramName);
      }
      if (typeName === 'unsigned int' && n < 0) {
        throw invalidParameter(`Parameter ${paramName} must be a non-negative integer`, paramName);
      }
      return n;
    }
    case 'float':
    case 'double': {
      const n = typeof value === 'number' ? value : Number(String(value));
      if (!Number.isFinite(n)) {
        throw invalidParameter(`Parameter ${paramName} must be a number`, paramName);
      }
      return n;
    }
    case 'datetime':
      return value;
    case 'map':
    case 'Object': {
      const parsed = coerceJsonIfString(value);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw invalidParameter(`Parameter ${paramName} must be an object`, paramName);
      }
      return parsed;
    }
    default:
      return value;
  }
}

export function validateParams(
  api: SpecApi,
  rawParams: Params,
  spec: SpecRegistry,
  options?: ValidateParamsOptions,
): Params {
  const paramMap = new Map(api.params.map((p) => [p.name, p]));
  const onlySet = options?.onlyParams ? new Set(options.onlyParams) : null;
  const skipSet = options?.skipParams ? new Set(options.skipParams) : null;
  const ignoreMissingSet = options?.ignoreMissing ? new Set(options.ignoreMissing) : null;
  const normalized: Params = {};

  if (!options?.skipRequired) {
    for (const param of api.params) {
      if (onlySet && !onlySet.has(param.name)) continue;
      if (skipSet && skipSet.has(param.name)) continue;
      if (ignoreMissingSet && ignoreMissingSet.has(param.name)) continue;
      if (param.required && (rawParams[param.name] === undefined || rawParams[param.name] === null || rawParams[param.name] === '')) {
        throw missingParameter(param.name);
      }
    }
  }

  for (const [key, value] of Object.entries(rawParams)) {
    if (UNIVERSAL_PARAMS.has(key)) {
      continue;
    }
    if (onlySet && !onlySet.has(key)) continue;
    if (skipSet && skipSet.has(key)) continue;
    const def = paramMap.get(key);
    if (!def) {
      // Observed on real API (GET and POST): unknown top-level parameters are ignored.
      continue;
    }
    if (value === undefined || value === null) {
      continue;
    }
    const { isList, inner } = unwrapListType(def.type);
    if (isList) {
      const parsed = coerceListValue(value, inner, spec);
      if (!Array.isArray(parsed)) {
        throw invalidParameter(`Parameter ${key} must be a JSON array`, key);
      }
      normalized[key] = parsed.map((item, idx) => validateScalar(`${key}[${idx}]`, item, inner, spec));
    } else {
      normalized[key] = validateScalar(key, value, inner, spec);
    }
  }

  return normalized;
}

/** Validates request params against the compiled spec API for a node (`endpoint === ''`) or edge. */
export function validateEndpointParams(
  spec: SpecRegistry,
  typeName: string,
  endpoint: string,
  method: string,
  rawParams: Params,
  options?: ValidateParamsOptions,
): Params | null {
  const api = endpoint === '' ? spec.getNodeApi(typeName, method) : spec.getEdge(typeName, endpoint, method);
  if (!api) {
    return null;
  }
  return validateParams(api, rawParams, spec, options);
}

export function isValidateOnly(params: Params): boolean {
  const raw = params.execution_options;
  if (Array.isArray(raw)) {
    return raw.includes('validate_only');
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        return Array.isArray(parsed) && parsed.includes('validate_only');
      } catch {
        return false;
      }
    }
    return trimmed === 'validate_only';
  }
  return false;
}
