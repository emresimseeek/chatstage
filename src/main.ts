// Entry point: reads META_SIM_* settings and starts HTTP and HTTPS listeners.
import { createSimServer } from './core/server.ts';

async function main(): Promise<void> {
  const server = await createSimServer();
  console.log(`meta-sim HTTP listening on http://${server.config.host}:${server.httpPort}`);
  if (server.httpsServer) {
    console.log(`meta-sim HTTPS listening on https://${server.config.host}:${server.httpsPort}`);
    console.log(`meta-sim CA certificate written to ${server.config.caOutPath}`);
  }
  console.log(`Spec loaded: ${server.context.spec.meta.version} (${server.context.spec.meta.objectCount} objects)`);

  const shutdown = async (): Promise<void> => {
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });
}

void main();
