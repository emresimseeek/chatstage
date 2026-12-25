// Writes conformance summary to stdout, docs/conformance.md, and tmp/findings.md.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { CheckResult } from './types.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..');

function impactRank(impact: CheckResult['impact']): number {
  if (impact === 'high') return 0;
  if (impact === 'medium') return 1;
  return 2;
}

export interface ReportMeta {
  readonly commit: string;
  readonly sdkVersion: string;
  readonly durationMs: number;
  readonly netViolations: readonly string[];
}

export function buildCountsByModule(results: readonly CheckResult[]): Array<{
  module: string;
  total: number;
  passed: number;
  failed: number;
}> {
  const map = new Map<string, { total: number; passed: number; failed: number }>();
  for (const r of results) {
    const cur = map.get(r.module) ?? { total: 0, passed: 0, failed: 0 };
    cur.total += 1;
    if (r.passed) cur.passed += 1;
    else cur.failed += 1;
    map.set(r.module, cur);
  }
  return [...map.entries()]
    .map(([module, c]) => ({ module, ...c }))
    .sort((a, b) => a.module.localeCompare(b.module));
}

export function writeConformanceReport(results: readonly CheckResult[], meta: ReportMeta): void {
  const counts = buildCountsByModule(results);
  const total = results.length;
  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed);

  const lines: string[] = [
    '# Conformance report',
    '',
    `Checked commit: \`${meta.commit}\` | SDK: \`facebook-nodejs-business-sdk@${meta.sdkVersion}\` (devDependency only, Meta Platform License) | Runtime: ${(meta.durationMs / 1000).toFixed(2)}s`,
    '',
    '## Summary',
    '',
    `- Total checks: ${total}`,
    `- Passed: ${passed}`,
    `- Failed: ${failed.length}`,
    `- Non-loopback requests blocked: ${meta.netViolations.length}`,
    '',
    '## Counts by module',
    '',
    '| Module | Total | Passed | Failed |',
    '| --- | ---: | ---: | ---: |',
  ];
  for (const c of counts) {
    lines.push(`| ${c.module} | ${c.total} | ${c.passed} | ${c.failed} |`);
  }

  lines.push('', '## Failed checks (known differences)', '');
  if (failed.length === 0) {
    lines.push('None.');
  } else {
    for (const f of failed) {
      lines.push(`- \`[${f.suite}/${f.module}]\` ${f.name} (doc: \`${f.docPage}\`) — expected: ${f.expected ?? 'n/a'}; actual: ${f.actual ?? 'n/a'}`);
    }
  }

  lines.push('', '## SDK license note', '');
  lines.push('`facebook-nodejs-business-sdk@27.0.0` is installed strictly as a development dependency for local conformance checks under Meta\'s Platform License (non-exclusive, royalty-free use in connection with Facebook web services and APIs). It is not imported by `src/` or shipped at runtime.');
  lines.push('');

  const outPath = resolve(REPO_ROOT, 'docs', 'conformance.md');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, lines.join('\n'), 'utf8');
}

export function writeFindingsFile(results: readonly CheckResult[], meta: ReportMeta): void {
  const failed = results.filter((r) => !r.passed);
  const byModule = new Map<string, CheckResult[]>();
  for (const f of failed) {
    const list = byModule.get(f.module) ?? [];
    list.push(f);
    byModule.set(f.module, list);
  }

  const lines: string[] = [
    '# Conformance findings',
    '',
    `Commit: \`${meta.commit}\` | Failed: ${failed.length} / ${results.length} | Blocked non-loopback: ${meta.netViolations.length}`,
    '',
  ];

  if (meta.netViolations.length > 0) {
    lines.push('## Critical: Non-loopback requests attempted', '');
    for (const v of meta.netViolations) lines.push(`- ${v}`);
    lines.push('');
  }

  const sortedModules = [...byModule.entries()].sort((a, b) => {
    const minA = Math.min(...a[1].map((x) => impactRank(x.impact)));
    const minB = Math.min(...b[1].map((x) => impactRank(x.impact)));
    return minA - minB || b[1].length - a[1].length;
  });

  for (const [mod, items] of sortedModules) {
    items.sort((a, b) => impactRank(a.impact) - impactRank(b.impact));
    lines.push(`## Module: ${mod} (${items.length})`, '');
    for (const f of items) {
      const sev = (f.impact ?? 'medium').toUpperCase();
      lines.push(`### [${sev}] ${f.name} (\`${f.suite}\`)`);
      lines.push(`- Page: \`${f.docPage}\``);
      if (f.request) lines.push(`- Request: ${f.request}`);
      if (f.expected) lines.push(`- Expected: ${f.expected}`);
      if (f.actual) lines.push(`- Actual: ${f.actual}`);
      if (f.notes) lines.push(`- Notes: ${f.notes}`);
      lines.push('');
    }
  }

  if (failed.length === 0) {
    lines.push('No findings: all conformance checks passed.', '');
  }

  const outPath = resolve(REPO_ROOT, 'tmp', 'findings.md');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, lines.join('\n'), 'utf8');
}
