// Structural repository checks run by `npm run check`:
// 1. Source files <= 500 lines.
// 2. Functions <= 100 lines.
// 3. No imports across sibling modules under src/modules/<name>/.
// 4. SQL statements only in src/core/store.ts.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const MAX_FILE_LINES = 500;
const MAX_FN_LINES = 100;
const IGNORE_DIRS = new Set(['node_modules', '.git', 'reference', 'data', 'tmp', 'spec']);
const SQL_PATTERN = /\b(SELECT\s+.+\s+FROM|INSERT\s+(OR\s+IGNORE\s+)?INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+TABLE|CREATE\s+INDEX)\b/;

function walkTs(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (IGNORE_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walkTs(full, out);
    } else if (entry.endsWith('.ts') || entry.endsWith('.mjs')) {
      out.push(full);
    }
  }
  return out;
}

function checkFunctionLengths(filePath: string, rel: string, lines: readonly string[], errors: string[]): void {
  const fnStart = /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(/;
  const methodStart = /^\s{2}(?:async\s+)?(#?[A-Za-z0-9_]+)\s*\([^)]*\)\s*(?::[^{;]+)?\{\s*$/;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const match = fnStart.exec(line) ?? methodStart.exec(line);
    if (!match) {
      i += 1;
      continue;
    }
    const name = match[1] ?? 'anonymous';
    if (name === 'if' || name === 'for' || name === 'while' || name === 'switch' || name === 'catch') {
      i += 1;
      continue;
    }
    let braceLine = i;
    while (braceLine < lines.length && !(lines[braceLine] ?? '').includes('{')) {
      braceLine += 1;
    }
    let depth = 0;
    let end = braceLine;
    for (; end < lines.length; end += 1) {
      const text = lines[end] ?? '';
      for (const ch of text) {
        if (ch === '{') depth += 1;
        else if (ch === '}') depth -= 1;
      }
      if (depth === 0 && end >= braceLine) {
        break;
      }
    }
    const length = end - i + 1;
    if (length > MAX_FN_LINES) {
      errors.push(`${rel}:${i + 1} function '${name}' is ${length} lines (limit ${MAX_FN_LINES})`);
    }
    i = end + 1;
  }
  void filePath;
}

function checkModuleImports(rel: string, content: string, errors: string[]): void {
  const m = /^src\/modules\/([^/]+)\//.exec(rel);
  if (!m?.[1]) return;
  const ownModule = m[1];
  const importRegex = /(?:from|import\s*\()\s*['"]([^'"]+)['"]/g;
  for (const match of content.matchAll(importRegex)) {
    const target = match[1] ?? '';
    const resolved = resolve(ROOT, rel, '..', target).replace(/\\/g, '/');
    const targetMod = /\/src\/modules\/([^/]+)\//.exec(resolved);
    if (targetMod?.[1] && targetMod[1] !== ownModule) {
      errors.push(`${rel}: imports across modules (${ownModule} -> ${targetMod[1]} via '${target}')`);
    }
  }
}

function main(): void {
  const scanRoots = ['src', 'seed', 'scripts', 'test'].map((d) => join(ROOT, d));
  const files: string[] = [];
  for (const root of scanRoots) {
    try {
      walkTs(root, files);
    } catch {
      // Directory may not exist yet.
    }
  }

  const errors: string[] = [];
  for (const file of files) {
    const rel = relative(ROOT, file).replace(/\\/g, '/');
    const content = readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/);
    if (lines.length > MAX_FILE_LINES) {
      errors.push(`${rel}: ${lines.length} lines (limit ${MAX_FILE_LINES})`);
    }
    checkFunctionLengths(file, rel, lines, errors);
    checkModuleImports(rel, content, errors);
    if (rel !== 'src/core/store.ts' && rel !== 'scripts/check.ts' && !rel.startsWith('test/')) {
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i] ?? '';
        if (line.trim().startsWith('//')) continue;
        if (SQL_PATTERN.test(line)) {
          errors.push(`${rel}:${i + 1}: SQL statement outside src/core/store.ts`);
        }
      }
    }
  }

  if (errors.length > 0) {
    for (const err of errors) {
      console.error(`ERROR: ${err}`);
    }
    process.exit(1);
  }
  console.log(`check OK (${files.length} files checked)`);
}

main();
