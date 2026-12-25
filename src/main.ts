// Entry point: reads CHATSTAGE_* settings and starts HTTP (and optional HTTPS) listeners.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from './core/config.ts';
import { SequentialIdSource } from './core/ids.ts';
import { createSimServer } from './core/server.ts';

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

async function main(): Promise<void> {
  const config = loadConfig();
  const ids = new SequentialIdSource(allocateClockIdStart(config.dataDir), {
    randomOpaque: config.mode === 'server',
    nextResetStart: (cur) => allocateClockIdStart(config.dataDir, cur),
  });
  const server = await createSimServer({ config, ids });
  console.log(`chatstage (${server.config.mode} mode) HTTP listening on http://${server.config.host}:${server.httpPort}`);
  if (server.httpsServer) {
    console.log(`chatstage HTTPS listening on https://${server.config.host}:${server.httpsPort}`);
    console.log(`chatstage CA certificate written to ${server.config.caOutPath}`);
  }
  console.log(`Public URL: ${server.config.publicUrl}`);
  console.log(`Spec loaded: ${server.context.spec.meta.version} (${server.context.spec.meta.objectCount} objects)`);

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
  console.error(`chatstage failed to start: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
