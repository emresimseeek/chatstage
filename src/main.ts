// Entry point: reads CHATSTAGE_* settings and starts HTTP (and optional HTTPS) listeners.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from './core/config.ts';
import { SequentialIdSource } from './core/ids.ts';
import { createSimServer } from './core/server.ts';
import { checkNodeVersion, formatStartupError } from './core/startup-error.ts';

const SHUTDOWN_DEADLINE_MS = 10_000;
const ID_COUNTER_FILE = 'id-counter.txt';
const ID_BLOCK_STEP = 1_000_000n;

function allocateClockIdStart(dataDir: string, current = 0n): bigint {
  mkdirSync(dataDir, { recursive: true });
  const counterPath = join(dataDir, ID_COUNTER_FILE);
  let stored = 0n;
  try {
    const raw = readFileSync(counterPath, 'utf8').trim();
    if (/^\d+$/.test(raw)) stored = BigInt(raw);
  } catch {
    // First start in this data directory.
  }
  const floor = stored > current ? stored : current;
  const clockStart = BigInt(Date.now()) * 1000n;
  const next = clockStart > floor + ID_BLOCK_STEP ? clockStart : floor + ID_BLOCK_STEP;
  writeFileSync(counterPath, `${next.toString()}\n`, 'utf8');
  return next;
}

let activeDataDir: string | undefined;

async function main(): Promise<void> {
  checkNodeVersion();
  const config = loadConfig();
  activeDataDir = config.dataDir;
  const ids = new SequentialIdSource(allocateClockIdStart(config.dataDir), {
    randomOpaque: config.mode === 'server',
    nextResetStart: (cur) => allocateClockIdStart(config.dataDir, cur),
  });
  const server = await createSimServer({ config, ids });
  console.log(`chatstage (${server.config.mode} mode) listening on ${server.config.host}:${server.httpPort}`);
  console.log(`Spec loaded: ${server.context.spec.meta.version} (${server.context.spec.meta.objectCount} objects)`);
  const publicHost = server.config.host === '0.0.0.0' || server.config.host === '::' ? '127.0.0.1' : server.config.host;
  const httpBase = `http://${publicHost}:${server.httpPort}`;
  console.log(`Screen: ${httpBase}`);
  console.log(server.httpsServer ? `API:    ${httpBase} (HTTPS: https://${publicHost}:${server.httpsPort})` : `API:    ${httpBase}`);
  console.log(server.caPem ? `CA:     ${httpBase}/ca.pem` : 'CA:     none (HTTPS disabled)');

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.log(`Received ${signal}, shutting down...`);
    const forceTimer = setTimeout(() => {
      console.error('Shutdown timed out, forcing exit');
      process.exit(1);
    }, SHUTDOWN_DEADLINE_MS);
    forceTimer.unref?.();
    try {
      await server.close();
      clearTimeout(forceTimer);
      process.exit(0);
    } catch (err) {
      clearTimeout(forceTimer);
      console.error('Shutdown error:', err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  };
  process.on('SIGINT', () => { void shutdown('SIGINT'); });
  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
}

main().catch((err) => {
  console.error(`chatstage failed to start: ${formatStartupError(err, { dataDir: activeDataDir })}`);
  process.exit(1);
});
