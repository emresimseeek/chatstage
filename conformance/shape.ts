// Strict JSON shape comparator for documented Meta API responses and webhook payloads.
// Reports missing keys, undocumented extra keys, wrong value kinds, and mismatched literals.

export type PrimitiveKind = 'string' | 'number' | 'integer' | 'boolean' | 'null';

export type Shape =
  | { readonly kind: 'prim'; readonly types: readonly PrimitiveKind[] }
  | { readonly kind: 'lit'; readonly values: readonly (string | number | boolean | null)[] }
  | { readonly kind: 'array'; readonly item: Shape; readonly minLength?: number }
  | {
      readonly kind: 'object';
      readonly props: Record<string, PropShape>;
      readonly allowExtra?: boolean;
    }
  | { readonly kind: 'any' }
  | { readonly kind: 'oneOf'; readonly options: readonly Shape[] };

export interface PropShape {
  readonly shape: Shape;
  readonly optional?: boolean;
}

export const S = {
  str: { kind: 'prim', types: ['string'] } as Shape,
  num: { kind: 'prim', types: ['number'] } as Shape,
  int: { kind: 'prim', types: ['integer'] } as Shape,
  bool: { kind: 'prim', types: ['boolean'] } as Shape,
  nil: { kind: 'prim', types: ['null'] } as Shape,
  strOrNum: { kind: 'prim', types: ['string', 'number'] } as Shape,
  strOrNull: { kind: 'prim', types: ['string', 'null'] } as Shape,
  any: { kind: 'any' } as Shape,
  lit: (...values: (string | number | boolean | null)[]): Shape => ({ kind: 'lit', values }),
  arr: (item: Shape, minLength?: number): Shape => ({ kind: 'array', item, minLength }),
  obj: (props: Record<string, Shape | PropShape>, allowExtra = false): Shape => {
    const normalized: Record<string, PropShape> = {};
    for (const [k, v] of Object.entries(props)) {
      if (isPropShape(v)) normalized[k] = v;
      else normalized[k] = { shape: v };
    }
    return { kind: 'object', props: normalized, allowExtra };
  },
  opt: (shape: Shape): PropShape => ({ shape, optional: true }),
  oneOf: (...options: Shape[]): Shape => ({ kind: 'oneOf', options }),
};

function isPropShape(v: Shape | PropShape): v is PropShape {
  return typeof v === 'object' && v !== null && 'shape' in v && !('kind' in v);
}

function matchesPrimitive(val: unknown, types: readonly PrimitiveKind[]): boolean {
  for (const t of types) {
    if (t === 'null' && val === null) return true;
    if (t === 'string' && typeof val === 'string') return true;
    if (t === 'boolean' && typeof val === 'boolean') return true;
    if (t === 'number' && typeof val === 'number' && Number.isFinite(val)) return true;
    if (t === 'integer' && typeof val === 'number' && Number.isInteger(val)) return true;
  }
  return false;
}

function describeType(val: unknown): string {
  if (val === null) return 'null';
  if (Array.isArray(val)) return `array(${val.length})`;
  if (typeof val === 'object') return `object{${Object.keys(val).join(',')}}`;
  return `${typeof val}(${JSON.stringify(val)})`;
}

export function checkShape(value: unknown, shape: Shape, path = '$'): string[] {
  switch (shape.kind) {
    case 'any':
      return [];
    case 'prim':
      if (!matchesPrimitive(value, shape.types)) {
        return [`${path}: expected ${shape.types.join('|')}, got ${describeType(value)}`];
      }
      return [];
    case 'lit':
      if (!shape.values.includes(value as string | number | boolean | null)) {
        return [`${path}: expected one of ${JSON.stringify(shape.values)}, got ${JSON.stringify(value)}`];
      }
      return [];
    case 'array': {
      if (!Array.isArray(value)) {
        return [`${path}: expected array, got ${describeType(value)}`];
      }
      const errs: string[] = [];
      if (shape.minLength !== undefined && value.length < shape.minLength) {
        errs.push(`${path}: expected at least ${shape.minLength} items, got ${value.length}`);
      }
      for (let i = 0; i < value.length; i += 1) {
        errs.push(...checkShape(value[i], shape.item, `${path}[${i}]`));
      }
      return errs;
    }
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return [`${path}: expected object, got ${describeType(value)}`];
      }
      const rec = value as Record<string, unknown>;
      const errs: string[] = [];
      for (const [key, prop] of Object.entries(shape.props)) {
        if (!(key in rec) || rec[key] === undefined) {
          if (!prop.optional) errs.push(`${path}.${key}: missing required key`);
          continue;
        }
        errs.push(...checkShape(rec[key], prop.shape, `${path}.${key}`));
      }
      if (!shape.allowExtra) {
        for (const key of Object.keys(rec)) {
          if (!(key in shape.props)) {
            errs.push(`${path}.${key}: undocumented extra key`);
          }
        }
      }
      return errs;
    }
    case 'oneOf': {
      for (const opt of shape.options) {
        if (checkShape(value, opt, path).length === 0) return [];
      }
      return [`${path}: matched none of ${shape.options.length} documented variants, got ${describeType(value)}`];
    }
  }
}

export function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

export function asString(val: unknown): string | null {
  return typeof val === 'string' ? val : null;
}

export function compactJson(val: unknown, maxLen = 260): string {
  try {
    const s = JSON.stringify(val);
    if (s.length <= maxLen) return s;
    return `${s.slice(0, maxLen)}...`;
  } catch {
    return String(val);
  }
}
