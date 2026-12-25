// Entrypoint for `npm run conformance`.
// Installs loopback-only network guard, starts chatstage on free ports with controlled clock,
// runs SDK, documented-example, and error-table suites, prints summary, and writes reports.
import { installNetGuard, getNetViolations } from './net-guard.ts';
installNetGuard();

import { execFileSync } from 'node:child_process';
import { runInstagramDocs } from './docs/instagram.ts';
import { runMessengerDocs } from './docs/messenger.ts';
import { runWhatsAppAssetsDocs } from './docs/whatsapp-assets.ts';
import { runWhatsAppMessagesDocs } from './docs/whatsapp-messages.ts';
import { runWhatsAppWebhooksDocs } from './docs/whatsapp-webhooks.ts';
import { runErrorTable } from './errors/table.ts';
import { buildCountsByModule, writeConformanceReport, writeFindingsFile } from './report.ts';
import { runAdsSdk } from './sdk/ads.ts';
import { runBatchPagingSdk } from './sdk/batch-paging.ts';
import { runBusinessPagesSdk } from './sdk/business-pages.ts';
import { runErrorSdk } from './sdk/errors.ts';
import { runGrowthSdk } from './sdk/growth.ts';
import { startSim } from './server.ts';
import type { CheckResult } from './types.ts';

const HARD_TIMEOUT_MS = 120_000;

function currentCommit(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

async function runAllSuites(results: CheckResult[]): Promise<void> {
  const sim = await startSim();
  try {
    await runBusinessPagesSdk(sim.env, results);
    await runAdsSdk(sim.env, results);
    await runBatchPagingSdk(sim.env, results);
    await runGrowthSdk(sim.env, results);
    await runErrorSdk(sim.env, results);

    await runWhatsAppMessagesDocs(sim.env, results);
    await runWhatsAppAssetsDocs(sim.env, results);
    await runWhatsAppWebhooksDocs(sim.env, results);
    await runMessengerDocs(sim.env, results);
    await runInstagramDocs(sim.env, results);

    await runErrorTable(sim.env, results);
  } finally {
    await sim.stop();
  }
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  const results: CheckResult[] = [];
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    console.error(`TIMEOUT: conformance exceeded ${HARD_TIMEOUT_MS / 1000}s`);
  }, HARD_TIMEOUT_MS);
  timer.unref();

  try {
    await Promise.race([
      runAllSuites(results),
      new Promise<void>((_, rej) => {
        const t = setTimeout(() => rej(new Error(`Hard timeout after ${HARD_TIMEOUT_MS / 1000}s`)), HARD_TIMEOUT_MS);
        t.unref();
      }),
    ]);
  } catch (err) {
    results.push({
      suite: 'sdk',
      module: 'runner',
      name: timedOut ? 'Conformance hard timeout' : 'Conformance runner error',
      docPage: 'conformance/run.ts',
      passed: false,
      actual: err instanceof Error ? err.message : String(err),
      impact: 'high',
    });
  } finally {
    clearTimeout(timer);
  }

  const netViolations = getNetViolations();
  const durationMs = Date.now() - startedAt;
  const commit = currentCommit();
  const meta = { commit, sdkVersion: '27.0.0', durationMs, netViolations };

  writeConformanceReport(results, meta);
  writeFindingsFile(results, meta);

  const failed = results.filter((r) => !r.passed);
  for (const f of failed) {
    console.log(`FAIL [${f.suite}/${f.module}] ${f.name}: ${f.actual ?? ''}`);
  }
  for (const v of netViolations) {
    console.log(`FAIL [net-guard] ${v}`);
  }

  const counts = buildCountsByModule(results);
  const passed = results.length - failed.length;
  console.log('');
  console.log(`Conformance @ ${commit}: ${passed}/${results.length} passed, ${failed.length} failed, ${netViolations.length} net-violations (${(durationMs / 1000).toFixed(2)}s)`);
  for (const c of counts) {
    console.log(`  ${c.module.padEnd(14)} ${c.passed}/${c.total} passed${c.failed > 0 ? ` (${c.failed} failed)` : ''}`);
  }
  console.log('Reports: docs/conformance.md, tmp/findings.md');

  if (failed.length > 0 || netViolations.length > 0) {
    process.exitCode = 1;
  }
}

await main();
