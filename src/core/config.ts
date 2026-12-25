// Environment-driven runtime configuration (META_SIM_*).
import { join, resolve } from 'node:path';
import type { SimConfig } from './types.ts';

function parsePort(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid port value: ${value}`);
  }
  return parsed;
}

function parseList(value: string | undefined, fallback: string[]): string[] {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SimConfig {
  const host = env.META_SIM_HOST?.trim() || '127.0.0.1';
  const httpPort = parsePort(env.META_SIM_HTTP_PORT, 4700);
  const httpsPort = parsePort(env.META_SIM_HTTPS_PORT, 4743);
  const dataDir = env.META_SIM_DATA ? resolve(env.META_SIM_DATA) : resolve(import.meta.dirname, '..', '..', 'data');
  const publicHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const publicUrl = (env.META_SIM_PUBLIC_URL?.trim() || `https://${publicHost}:${httpsPort}`).replace(/\/+$/, '');
  const httpPublicUrl = (env.META_SIM_HTTP_PUBLIC_URL?.trim() || `http://${publicHost}:${httpPort}`).replace(/\/+$/, '');
  const defaultTlsNames = [
    'localhost',
    '127.0.0.1',
    'graph.facebook.com',
    'graph.instagram.com',
    'graph-video.facebook.com',
    'lookaside.fbsbx.com',
  ];
  const tlsNames = parseList(env.META_SIM_TLS_NAMES, defaultTlsNames);
  const caOutPath = env.META_SIM_CA_OUT ? resolve(env.META_SIM_CA_OUT) : join(dataDir, 'ca.pem');
  const trustPaths = parseList(env.META_SIM_TRUST, []);
  const controlFrom = parseList(env.META_SIM_CONTROL_FROM, ['127.0.0.1', '::1', '::ffff:127.0.0.1']);

  return {
    host,
    httpPort,
    httpsPort,
    publicUrl,
    httpPublicUrl,
    tlsNames,
    caOutPath,
    trustPaths,
    dataDir,
    controlFrom,
    maxBodyBytes: parsePort(env.META_SIM_MAX_BODY_MB, 25) * 1024 * 1024 || 25 * 1024 * 1024,
    maxBatchSize: 50,
    webhookTimeoutMs: 5000,
    logRequests: env.META_SIM_LOG_REQUESTS !== '0',
  };
}
