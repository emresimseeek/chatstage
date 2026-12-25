// Compiles Meta's SDK codegen specs, OpenAPI WhatsApp paths, and spec/additions/*.json
// into compact JSON files under chatstage/spec/. Preserves Meta's licence notices.
// No YAML dependency: extracts only structural paths, methods, parameter names and enum values.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

interface RawParam {
  name: string;
  required?: boolean;
  type: string;
}

interface RawApi {
  method: string;
  endpoint?: string;
  name?: string;
  return?: string;
  params?: RawParam[];
}

interface RawField {
  name: string;
  type: string;
}

interface RawNodeSpec {
  apis?: RawApi[];
  fields?: RawField[];
}

interface RawEnumEntry {
  name: string;
  values: string[];
}

interface CompiledApi {
  method: string;
  endpoint: string;
  name?: string;
  return?: string;
  params: Array<{ name: string; required: boolean; type: string }>;
}

interface CompiledObject {
  fields: Record<string, string>;
  apis: CompiledApi[];
}

interface AdditionFile {
  note?: string;
  sources?: string[];
  enums?: Record<string, string[]>;
  objects?: Record<string, { fields?: Record<string, string>; apis?: CompiledApi[] }>;
}

interface OpenApiPathEntry {
  path: string;
  methods: Record<string, { operationId?: string; params: string[] }>;
}

const ROOT = resolve(import.meta.dirname, '..');
const REF_DIR = process.env.CHATSTAGE_REFERENCE
  ? resolve(process.env.CHATSTAGE_REFERENCE)
  : resolve(ROOT, 'reference');
const CODEGEN_DIR = join(REF_DIR, 'spec', 'facebook-business-sdk-codegen');
const SPECS_DIR = join(CODEGEN_DIR, 'api_specs', 'specs');
const OPENAPI_DIR = join(REF_DIR, 'spec', 'openapi');
const OPENAPI_FILE = join(OPENAPI_DIR, 'business-messaging-api_v23.0.yaml');
const OUT_DIR = join(ROOT, 'spec');
const ADDITIONS_DIR = join(OUT_DIR, 'additions');

function readJson<T>(filePath: string): T {
  return JSON.parse(readFileSync(filePath, 'utf8')) as T;
}

function loadSourceOne(): {
  version: string;
  objects: Record<string, CompiledObject>;
  enums: Record<string, string[]>;
} {
  const version = readFileSync(join(SPECS_DIR, 'version.txt'), 'utf8').trim();
  const files = readdirSync(SPECS_DIR)
    .filter((f) => f.endsWith('.json') && f !== 'enum_types.json')
    .sort();

  const objects: Record<string, CompiledObject> = {};
  for (const file of files) {
    const typeName = file.slice(0, -5);
    const raw = readJson<RawNodeSpec>(join(SPECS_DIR, file));
    const fields: Record<string, string> = {};
    for (const field of raw.fields ?? []) {
      fields[field.name] = field.type;
    }
    const apis: CompiledApi[] = (raw.apis ?? []).map((api) => ({
      method: api.method.toUpperCase(),
      endpoint: (api.endpoint ?? '').replace(/^\/+/, ''),
      ...(api.name ? { name: api.name } : {}),
      ...(api.return ? { return: api.return } : {}),
      params: (api.params ?? [])
        .map((p) => ({
          name: p.name,
          required: Boolean(p.required),
          type: p.type,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }));
    apis.sort((a, b) => a.endpoint.localeCompare(b.endpoint) || a.method.localeCompare(b.method));
    objects[typeName] = { fields: sortRecord(fields), apis };
  }

  const rawEnums = readJson<RawEnumEntry[]>(join(SPECS_DIR, 'enum_types.json'));
  const enums: Record<string, string[]> = {};
  for (const entry of rawEnums) {
    enums[entry.name] = [...entry.values];
  }
  return { version, objects, enums: sortRecord(enums) };
}

function sortRecord<T>(record: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of Object.keys(record).sort()) {
    const value = record[key];
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseOpenApiPaths(yamlText: string): { version: string; paths: OpenApiPathEntry[] } {
  const lines = yamlText.split(/\r?\n/);
  let version = 'v23.0';
  let inInfo = false;
  let inPaths = false;
  let currentPath: OpenApiPathEntry | null = null;
  let currentMethod: string | null = null;
  let inParams = false;
  const paths: OpenApiPathEntry[] = [];

  for (const line of lines) {
    if (line === 'info:') {
      inInfo = true;
      continue;
    }
    if (inInfo && /^[a-z]/.test(line)) {
      inInfo = false;
    }
    if (inInfo) {
      const m = /^  version:\s*(.+)$/.exec(line);
      if (m?.[1]) {
        version = unquote(m[1]);
      }
    }
    if (line === 'paths:') {
      inPaths = true;
      continue;
    }
    if (!inPaths) {
      continue;
    }
    if (/^[a-z]/.test(line)) {
      break;
    }
    const pathMatch = /^  (\/[^:]*):\s*$/.exec(line);
    if (pathMatch?.[1]) {
      currentPath = { path: pathMatch[1], methods: {} };
      paths.push(currentPath);
      currentMethod = null;
      inParams = false;
      continue;
    }
    const methodMatch = /^    (get|post|put|patch|delete):\s*$/i.exec(line);
    if (methodMatch?.[1] && currentPath) {
      currentMethod = methodMatch[1].toUpperCase();
      currentPath.methods[currentMethod] = { params: [] };
      inParams = false;
      continue;
    }
    if (!currentPath || !currentMethod) {
      continue;
    }
    const methodObj = currentPath.methods[currentMethod];
    if (!methodObj) {
      continue;
    }
    const opMatch = /^      operationId:\s*(.+)$/.exec(line);
    if (opMatch?.[1]) {
      methodObj.operationId = unquote(opMatch[1]);
      continue;
    }
    if (/^      parameters:\s*$/.test(line)) {
      inParams = true;
      continue;
    }
    if (/^      [a-zA-Z]/.test(line)) {
      inParams = false;
      continue;
    }
    if (inParams) {
      const nameMatch = /^      -\s+name:\s*(.+)$/.exec(line);
      if (nameMatch?.[1]) {
        const paramName = unquote(nameMatch[1]);
        if (!methodObj.params.includes(paramName)) {
          methodObj.params.push(paramName);
        }
      }
    }
  }
  return { version, paths };
}

function mergeAdditions(
  objects: Record<string, CompiledObject>,
  enums: Record<string, string[]>,
): string[] {
  if (!existsSync(ADDITIONS_DIR)) {
    return [];
  }
  const applied: string[] = [];
  const files = readdirSync(ADDITIONS_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort();

  for (const file of files) {
    applied.push(`spec/additions/${file}`);
    const addition = readJson<AdditionFile>(join(ADDITIONS_DIR, file));
    for (const [enumName, values] of Object.entries(addition.enums ?? {})) {
      enums[enumName] = [...values];
    }
    for (const [objName, patch] of Object.entries(addition.objects ?? {})) {
      const existing = objects[objName] ?? { fields: {}, apis: [] };
      for (const [fieldName, fieldType] of Object.entries(patch.fields ?? {})) {
        existing.fields[fieldName] = fieldType;
      }
      for (const api of patch.apis ?? []) {
        const method = api.method.toUpperCase();
        const endpoint = api.endpoint.replace(/^\/+/, '');
        const idx = existing.apis.findIndex((a) => a.method === method && a.endpoint === endpoint);
        const normalized: CompiledApi = {
          method,
          endpoint,
          ...(api.return ? { return: api.return } : {}),
          params: [...api.params].sort((a, b) => a.name.localeCompare(b.name)),
        };
        if (idx >= 0) {
          existing.apis[idx] = normalized;
        } else {
          existing.apis.push(normalized);
        }
      }
      existing.fields = sortRecord(existing.fields);
      existing.apis.sort((a, b) => a.endpoint.localeCompare(b.endpoint) || a.method.localeCompare(b.method));
      objects[objName] = existing;
    }
  }
  return applied;
}

function copyLicenses(): void {
  const sdkLicense = join(CODEGEN_DIR, 'LICENSE');
  if (existsSync(sdkLicense)) {
    copyFileSync(sdkLicense, join(OUT_DIR, 'LICENSE-META-SPEC.txt'));
  }
  const openApiLicense = join(OPENAPI_DIR, 'LICENSE');
  if (existsSync(openApiLicense)) {
    copyFileSync(openApiLicense, join(OUT_DIR, 'LICENSE-META-OPENAPI.txt'));
  }
}

function main(): void {
  if (!existsSync(SPECS_DIR)) {
    throw new Error(`Missing specification directory: ${SPECS_DIR}. Run scripts/fetch-reference.sh or set CHATSTAGE_REFERENCE.`);
  }
  mkdirSync(OUT_DIR, { recursive: true });

  const sourceOne = loadSourceOne();
  const additions = mergeAdditions(sourceOne.objects, sourceOne.enums);
  const sortedObjects = sortRecord(sourceOne.objects);
  const sortedEnums = sortRecord(sourceOne.enums);

  let openApiVersion = 'unknown';
  let openApiPaths: OpenApiPathEntry[] = [];
  if (existsSync(OPENAPI_FILE)) {
    const parsed = parseOpenApiPaths(readFileSync(OPENAPI_FILE, 'utf8'));
    openApiVersion = parsed.version;
    openApiPaths = parsed.paths;
  }

  let edgeCount = 0;
  let fieldCount = 0;
  for (const obj of Object.values(sortedObjects)) {
    edgeCount += obj.apis.length;
    fieldCount += Object.keys(obj.fields).length;
  }

  const meta = {
    version: sourceOne.version,
    openApiVersion,
    objectCount: Object.keys(sortedObjects).length,
    edgeCount,
    fieldCount,
    enumCount: Object.keys(sortedEnums).length,
    openApiPathCount: openApiPaths.length,
    additions,
    sources: [
      'facebook-business-sdk-codegen/api_specs/specs',
      'openapi/business-messaging-api_v23.0.yaml',
    ],
    licenses: ['LICENSE-META-SPEC.txt', 'LICENSE-META-OPENAPI.txt'],
  };

  writeFileSync(join(OUT_DIR, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  writeFileSync(join(OUT_DIR, 'objects.json'), JSON.stringify(sortedObjects), 'utf8');
  writeFileSync(join(OUT_DIR, 'enums.json'), JSON.stringify(sortedEnums), 'utf8');
  writeFileSync(join(OUT_DIR, 'whatsapp-paths.json'), `${JSON.stringify(openApiPaths, null, 2)}\n`, 'utf8');
  copyLicenses();

  console.log(
    `Compiled ${meta.objectCount} objects, ${meta.edgeCount} edges, ${meta.fieldCount} fields, ` +
      `${meta.enumCount} enums, ${meta.openApiPathCount} OpenAPI paths (${meta.version} / ${meta.openApiVersion}).`,
  );
}

main();
