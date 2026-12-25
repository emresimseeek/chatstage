// Loader and lookup helpers for the compiled specification under chatstage/spec/.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface SpecParam {
  name: string;
  required: boolean;
  type: string;
}

export interface SpecApi {
  method: string;
  endpoint: string;
  name?: string;
  return?: string;
  params: SpecParam[];
}

export interface SpecObject {
  fields: Record<string, string>;
  apis: SpecApi[];
}

export interface SpecMeta {
  version: string;
  openApiVersion: string;
  objectCount: number;
  edgeCount: number;
  fieldCount: number;
  enumCount: number;
  openApiPathCount: number;
  additions: string[];
  sources: string[];
  licenses: string[];
}

export interface OpenApiPath {
  path: string;
  methods: Record<string, { operationId?: string; params: string[] }>;
}

export interface ParsedVersion {
  major: number;
  minor: number;
}

function parseVersionString(version: string): ParsedVersion | null {
  const m = /^v(\d+)\.(\d+)$/.exec(version);
  if (!m?.[1] || !m[2]) {
    return null;
  }
  return { major: Number.parseInt(m[1], 10), minor: Number.parseInt(m[2], 10) };
}

export class SpecRegistry {
  readonly meta: SpecMeta;
  readonly objects: Record<string, SpecObject>;
  readonly enums: Record<string, string[]>;
  readonly openApiPaths: OpenApiPath[];
  readonly latestVersion: string;
  readonly minVersion = 'v20.0';
  readonly #latestParsed: ParsedVersion;
  readonly #minParsed: ParsedVersion = { major: 20, minor: 0 };
  #allEdges: Set<string> | null = null;

  constructor(specDir = resolve(import.meta.dirname, '..', '..', 'spec')) {
    this.meta = JSON.parse(readFileSync(join(specDir, 'meta.json'), 'utf8')) as SpecMeta;
    this.objects = JSON.parse(readFileSync(join(specDir, 'objects.json'), 'utf8')) as Record<string, SpecObject>;
    this.enums = JSON.parse(readFileSync(join(specDir, 'enums.json'), 'utf8')) as Record<string, string[]>;
    this.openApiPaths = JSON.parse(
      readFileSync(join(specDir, 'whatsapp-paths.json'), 'utf8'),
    ) as OpenApiPath[];
    this.latestVersion = this.meta.version;
    this.#latestParsed = parseVersionString(this.latestVersion) ?? { major: 27, minor: 0 };
  }

  isSupportedVersion(version: string): boolean {
    const parsed = parseVersionString(version);
    if (!parsed) {
      return false;
    }
    const min = this.#minParsed;
    const max = this.#latestParsed;
    if (parsed.major < min.major || (parsed.major === min.major && parsed.minor < min.minor)) {
      return false;
    }
    if (parsed.major > max.major || (parsed.major === max.major && parsed.minor > max.minor)) {
      return false;
    }
    return true;
  }

  /** Returns true when the requested version is newer than the compiled specification (e.g. v99.0). */
  isFutureVersion(version: string): boolean {
    const parsed = parseVersionString(version);
    if (!parsed) {
      return true;
    }
    const max = this.#latestParsed;
    return parsed.major > max.major || (parsed.major === max.major && parsed.minor > max.minor);
  }

  getObject(typeName: string): SpecObject | undefined {
    return Object.hasOwn(this.objects, typeName) ? this.objects[typeName] : undefined;
  }

  getFieldType(typeName: string, fieldName: string): string | undefined {
    const obj = this.getObject(typeName);
    if (!obj) {
      return undefined;
    }
    return Object.hasOwn(obj.fields, fieldName) ? obj.fields[fieldName] : undefined;
  }

  hasField(typeName: string, fieldName: string): boolean {
    return this.getFieldType(typeName, fieldName) !== undefined;
  }

  getEdge(typeName: string, edge: string, method: string): SpecApi | undefined {
    const obj = this.getObject(typeName);
    if (!obj) {
      return undefined;
    }
    const upper = method.toUpperCase();
    return obj.apis.find((api) => api.endpoint === edge && api.method === upper);
  }

  getNodeApi(typeName: string, method: string): SpecApi | undefined {
    const obj = this.getObject(typeName);
    if (!obj) {
      return undefined;
    }
    const upper = method.toUpperCase();
    return obj.apis.find((api) => api.endpoint === '' && api.method === upper);
  }

  getEnum(enumName: string): readonly string[] | undefined {
    return Object.hasOwn(this.enums, enumName) ? this.enums[enumName] : undefined;
  }

  /** Returns true when an edge name is declared on any object type in the specification. */
  hasEdgeAnywhere(edge: string): boolean {
    if (!this.#allEdges) {
      this.#allEdges = new Set<string>();
      for (const obj of Object.values(this.objects)) {
        for (const api of obj.apis) {
          if (api.endpoint) {
            this.#allEdges.add(api.endpoint);
          }
        }
      }
    }
    return this.#allEdges.has(edge);
  }

  listAllEdges(): Array<{ objectType: string; method: string; endpoint: string; returnType?: string }> {
    const out: Array<{ objectType: string; method: string; endpoint: string; returnType?: string }> = [];
    for (const [objectType, spec] of Object.entries(this.objects)) {
      for (const api of spec.apis) {
        if (api.endpoint === '') {
          continue;
        }
        out.push({
          objectType,
          method: api.method,
          endpoint: api.endpoint,
          ...(api.return ? { returnType: api.return } : {}),
        });
      }
    }
    return out;
  }
}

/** Extracts the base object type from a spec type such as `list<AdSet>` or `AdSet`. */
export function unwrapListType(specType: string): { isList: boolean; inner: string } {
  const m = /^list<(.+)>$/.exec(specType);
  if (m?.[1]) {
    return { isList: true, inner: m[1].trim() };
  }
  return { isList: false, inner: specType.trim() };
}
