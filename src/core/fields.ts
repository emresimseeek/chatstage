// Parser for Graph API field expansion expressions:
// e.g. `id,name,adsets.limit(5).after(cursor){id,name,ads.limit(2){id}}`.
import { duplicateFieldError, fieldSyntaxError, invalidParameter } from './errors.ts';

export interface FieldModifier {
  name: string;
  args: string[];
}

export interface FieldSelection {
  name: string;
  modifiers: FieldModifier[];
  subfields?: FieldSelection[];
}

const MAX_DEPTH = 12;
const MAX_FIELDS = 200;

class FieldParser {
  readonly #input: string;
  #pos = 0;
  #total = 0;

  constructor(input: string) {
    this.#input = input;
  }

  parseList(depth: number, stopAtBrace: boolean): FieldSelection[] {
    if (depth > MAX_DEPTH) {
      throw invalidParameter('Field expansion exceeds maximum nesting depth', 'fields');
    }
    const items: FieldSelection[] = [];
    const seen = new Set<string>();
    this.#skipWs();
    if (stopAtBrace && this.#peek() === '}') {
      return items;
    }
    while (this.#pos < this.#input.length) {
      this.#skipWs();
      const { item, nameEndPos } = this.#parseItem(depth);
      if (seen.has(item.name)) {
        throw duplicateFieldError(item.name, nameEndPos, this.#input);
      }
      seen.add(item.name);
      items.push(item);
      this.#total += 1;
      if (this.#total > MAX_FIELDS) {
        throw invalidParameter('Too many fields requested', 'fields');
      }
      this.#skipWs();
      const ch = this.#peek();
      if (ch === ',') {
        this.#pos += 1;
        continue;
      }
      if (stopAtBrace && ch === '}') {
        return items;
      }
      if (ch === undefined) {
        if (stopAtBrace) {
          throw fieldSyntaxError('"}"', 'end of string', this.#pos, this.#input);
        }
        return items;
      }
      throw fieldSyntaxError('","', `"${ch}"`, this.#pos, this.#input);
    }
    if (stopAtBrace) {
      throw fieldSyntaxError('"}"', 'end of string', this.#pos, this.#input);
    }
    return items;
  }

  #parseItem(depth: number): { item: FieldSelection; nameEndPos: number } {
    const name = this.#readIdent();
    if (name.length === 0) {
      const ch = this.#peek();
      throw fieldSyntaxError('field name', ch ? `"${ch}"` : 'end of string', this.#pos, this.#input);
    }
    const nameEndPos = this.#pos;
    const modifiers: FieldModifier[] = [];
    while (this.#peek() === '.') {
      this.#pos += 1;
      const modName = this.#readIdent();
      if (modName.length === 0) {
        const ch = this.#peek();
        throw fieldSyntaxError('modifier name', ch ? `"${ch}"` : 'end of string', this.#pos, this.#input);
      }
      const args: string[] = [];
      if (this.#peek() === '(') {
        this.#pos += 1;
        args.push(...this.#readArgs());
      }
      modifiers.push({ name: modName, args });
    }
    this.#skipWs();
    let subfields: FieldSelection[] | undefined;
    if (this.#peek() === '{') {
      this.#pos += 1;
      subfields = this.parseList(depth + 1, true);
      if (this.#peek() !== '}') {
        const ch = this.#peek();
        throw fieldSyntaxError('"}"', ch ? `"${ch}"` : 'end of string', this.#pos, this.#input);
      }
      this.#pos += 1;
    }
    return { item: { name, modifiers, ...(subfields ? { subfields } : {}) }, nameEndPos };
  }

  #readArgs(): string[] {
    const start = this.#pos;
    let depth = 1;
    while (this.#pos < this.#input.length && depth > 0) {
      const ch = this.#input[this.#pos];
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      this.#pos += 1;
    }
    if (depth !== 0) {
      throw fieldSyntaxError('")"', 'end of string', this.#pos, this.#input);
    }
    const raw = this.#input.slice(start, this.#pos - 1).trim();
    if (raw.length === 0) {
      return [];
    }
    return raw.split(',').map((part) => part.trim());
  }

  #readIdent(): string {
    const start = this.#pos;
    while (this.#pos < this.#input.length) {
      const ch = this.#input[this.#pos] ?? '';
      if (/[A-Za-z0-9_]/.test(ch)) {
        this.#pos += 1;
      } else {
        break;
      }
    }
    return this.#input.slice(start, this.#pos);
  }

  #skipWs(): void {
    while (this.#pos < this.#input.length && /\s/.test(this.#input[this.#pos] ?? '')) {
      this.#pos += 1;
    }
  }

  #peek(): string | undefined {
    return this.#input[this.#pos];
  }
}

export function parseFields(raw: string | null | undefined): FieldSelection[] {
  if (!raw || raw.trim().length === 0) {
    return [];
  }
  return new FieldParser(raw.trim()).parseList(0, false);
}

export function getModifier(selection: FieldSelection, name: string): FieldModifier | undefined {
  return selection.modifiers.find((m) => m.name === name);
}

export function tryGetNumericModifier(selection: FieldSelection, name: string): { valid: boolean; value?: number } {
  const mod = getModifier(selection, name);
  const arg = mod?.args[0];
  if (arg === undefined) {
    return { valid: true };
  }
  const parsed = Number.parseInt(arg, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || !/^\d+$/.test(arg)) {
    return { valid: false };
  }
  return { valid: true, value: parsed };
}

import type { GraphObject, IncomingRequest, Params, RequestContext } from './types.ts';

export function getNumericModifier(selection: FieldSelection, name: string): number | undefined {
  const res = tryGetNumericModifier(selection, name);
  if (!res.valid) {
    return undefined;
  }
  return res.value;
}

export function formatFieldSelection(selection: FieldSelection): string {
  const mods = selection.modifiers
    .map((m) => (m.args.length > 0 ? `${m.name}(${m.args.join(',')})` : m.name))
    .join('.');
  const prefix = mods.length > 0 ? `${selection.name}.${mods}` : selection.name;
  if (!selection.subfields || selection.subfields.length === 0) {
    return prefix;
  }
  return `${prefix}{${formatFieldSelections(selection.subfields)}}`;
}

export function formatFieldSelections(selections: readonly FieldSelection[]): string {
  return selections.map((s) => formatFieldSelection(s)).join(',');
}

export function buildNestedEdgeRequest(
  ctx: RequestContext,
  obj: GraphObject,
  sel: FieldSelection,
): IncomingRequest {
  const query = new URLSearchParams();
  const params: Params = {};
  for (const key of ['access_token', 'appsecret_proof'] as const) {
    const qv = ctx.req.query.get(key);
    const pv = typeof ctx.req.params[key] === 'string' ? ctx.req.params[key] : undefined;
    const val = qv ?? pv;
    if (val !== undefined) {
      query.set(key, val);
      params[key] = val;
    }
  }
  for (const mod of sel.modifiers) {
    const val = mod.args.join(',');
    query.set(mod.name, val);
    params[mod.name] = val;
  }
  if (sel.subfields && sel.subfields.length > 0) {
    const subFields = formatFieldSelections(sel.subfields);
    query.set('fields', subFields);
    params.fields = subFields;
  }
  const path = `/${ctx.req.version}/${encodeURIComponent(obj.id)}/${encodeURIComponent(sel.name)}`;
  return {
    method: 'GET',
    rawMethod: 'GET',
    host: ctx.req.host,
    path,
    version: ctx.req.version,
    explicitVersion: ctx.req.explicitVersion,
    segments: [obj.id, sel.name],
    query,
    headers: { ...ctx.req.headers },
    params,
    files: [],
    rawBody: Buffer.alloc(0),
    remoteAddress: ctx.req.remoteAddress,
    isHttps: ctx.req.isHttps,
    isBatchItem: true,
  };
}
