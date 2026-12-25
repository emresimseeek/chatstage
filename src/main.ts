// Entry point: reads META_SIM_* settings and starts HTTP (and optional HTTPS) listeners.
import { createSimServer } from './core/server.ts';

const SHUTDOWN_DEADLINE_MS = 10_000;

async function main(): Promise<void> {
  const server = await createSimServer();
  console.log(`meta-sim (${server.config.mode} mode) HTTP listening on http://${server.config.host}:${server.httpPort}`);
  if (server.httpsServer) {
    console.log(`meta-sim HTTPS listening on https://${server.config.host}:${server.httpsPort}`);
    console.log(`meta-sim CA certificate written to ${server.config.caOutPath}`);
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
  console.error(`meta-sim failed to start: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
