// Environment-driven runtime configuration (META_SIM_*).
import { join, resolve } from 'node:path';
import type { IceServerConfig, RetentionConfig, SimConfig } from './types.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function parsePort(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid port value: ${value}`);
  }
  return parsed;
}

function parsePositiveInt(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer for ${name}: ${value}`);
  }
  return parsed;
}

function parseList(value: string | undefined, fallback: string[]): string[] {
  if (value === undefined || value.trim() === '') return fallback;
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function parseMode(raw: string | undefined): 'local' | 'server' {
  const value = (raw ?? 'local').trim().toLowerCase();
  if (value === '' || value === 'local') return 'local';
  if (value === 'server') return 'server';
  throw new Error(`Invalid META_SIM_MODE value: ${raw} (expected 'local' or 'server')`);
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  const v = raw.trim().toLowerCase();
  if (v === '1' || v === 'true' || v === 'yes') return true;
  if (v === '0' || v === 'false' || v === 'no') return false;
  return fallback;
}

function parseIceServers(raw: string | undefined): IceServerConfig[] {
  if (raw === undefined || raw.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('META_SIM_ICE_SERVERS must be valid JSON');
  }
  if (!Array.isArray(parsed)) {
    throw new Error('META_SIM_ICE_SERVERS must be a JSON array');
  }
  const out: IceServerConfig[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Each META_SIM_ICE_SERVERS entry must be an object');
    }
    const rec = item as Record<string, unknown>;
    const urls = rec.urls;
    const validUrls =
      (typeof urls === 'string' && urls.trim().length > 0) ||
      (Array.isArray(urls) && urls.length > 0 && urls.every((u) => typeof u === 'string' && u.trim().length > 0));
    if (!validUrls) {
      throw new Error('Each META_SIM_ICE_SERVERS entry requires non-empty urls');
    }
    const entry: IceServerConfig = { urls: urls as string | string[] };
    if (typeof rec.username === 'string') entry.username = rec.username;
    if (typeof rec.credential === 'string') entry.credential = rec.credential;
    out.push(entry);
  }
  return out;
}

function parseRetention(env: NodeJS.ProcessEnv): RetentionConfig {
  return {
    requestLogMaxRows: parsePositiveInt(env.META_SIM_RETENTION_REQUEST_LOG_MAX, 10_000, 'META_SIM_RETENTION_REQUEST_LOG_MAX'),
    requestLogMaxAgeMs: parsePositiveInt(env.META_SIM_RETENTION_REQUEST_LOG_DAYS, 7, 'META_SIM_RETENTION_REQUEST_LOG_DAYS') * DAY_MS,
    webhookMaxRows: parsePositiveInt(env.META_SIM_RETENTION_WEBHOOK_MAX, 5_000, 'META_SIM_RETENTION_WEBHOOK_MAX'),
    webhookMaxAgeMs: parsePositiveInt(env.META_SIM_RETENTION_WEBHOOK_DAYS, 7, 'META_SIM_RETENTION_WEBHOOK_DAYS') * DAY_MS,
    messageMaxRows: parsePositiveInt(env.META_SIM_RETENTION_MESSAGE_MAX, 10_000, 'META_SIM_RETENTION_MESSAGE_MAX'),
    messageMaxAgeMs: parsePositiveInt(env.META_SIM_RETENTION_MESSAGE_DAYS, 30, 'META_SIM_RETENTION_MESSAGE_DAYS') * DAY_MS,
    mediaMaxBytes: parsePositiveInt(env.META_SIM_RETENTION_MEDIA_MAX_MB, 200, 'META_SIM_RETENTION_MEDIA_MAX_MB') * 1024 * 1024,
    mediaMaxAgeMs: parsePositiveInt(env.META_SIM_RETENTION_MEDIA_DAYS, 30, 'META_SIM_RETENTION_MEDIA_DAYS') * DAY_MS,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SimConfig {
  const mode = parseMode(env.META_SIM_MODE);
  const host = env.META_SIM_HOST?.trim() || (mode === 'server' ? '0.0.0.0' : '127.0.0.1');
  const httpPort = parsePort(env.META_SIM_HTTP_PORT, 4700);
  const httpsPort = parsePort(env.META_SIM_HTTPS_PORT, 4743);
  const enableHttps = mode === 'server' ? parseBool(env.META_SIM_HTTPS_ENABLED, false) : true;
  const dataDir = env.META_SIM_DATA ? resolve(env.META_SIM_DATA) : resolve(import.meta.dirname, '..', '..', 'data');
  const publicHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const explicitPublicUrl = env.META_SIM_PUBLIC_URL?.trim();
  const explicitHttpPublicUrl = env.META_SIM_HTTP_PUBLIC_URL?.trim();
  const defaultPublic = mode === 'server' && !enableHttps ? `http://${publicHost}:${httpPort}` : `https://${publicHost}:${httpsPort}`;
  const publicUrl = (explicitPublicUrl || defaultPublic).replace(/\/+$/, '');
  const httpPublicUrl = (
    explicitHttpPublicUrl ||
    (mode === 'server' && explicitPublicUrl ? explicitPublicUrl : `http://${publicHost}:${httpPort}`)
  ).replace(/\/+$/, '');
  const defaultTlsNames = [
    'localhost',
    '127.0.0.1',
    'graph.facebook.com',
    'graph.instagram.com',
    'graph-video.facebook.com',
    'lookaside.fbsbx.com',
  ];
  const controlFrom = parseList(env.META_SIM_CONTROL_FROM, ['127.0.0.1', '::1', '::ffff:127.0.0.1']);
  const publicGraphOnly = parseBool(env.META_SIM_PUBLIC_GRAPH_ONLY, false);
  const screenHosts = parseList(env.META_SIM_SCREEN_HOST, []).map((h) => h.toLowerCase());
  const passwordFile = env.META_SIM_PASSWORD_FILE?.trim() ? resolve(env.META_SIM_PASSWORD_FILE.trim()) : undefined;
  const controlKeyFile = env.META_SIM_CONTROL_KEY_FILE?.trim() ? resolve(env.META_SIM_CONTROL_KEY_FILE.trim()) : undefined;
  const maxBodyMb = parsePositiveInt(env.META_SIM_MAX_BODY_MB, 25, 'META_SIM_MAX_BODY_MB');
  const outboundTimeoutMs = parsePositiveInt(env.META_SIM_OUTBOUND_TIMEOUT_MS, 5000, 'META_SIM_OUTBOUND_TIMEOUT_MS');
  const outboundMaxMb = parsePositiveInt(env.META_SIM_OUTBOUND_MAX_MB, 10, 'META_SIM_OUTBOUND_MAX_MB');

  return {
    mode,
    host,
    httpPort,
    httpsPort,
    enableHttps,
    publicUrl,
    httpPublicUrl,
    tlsNames: parseList(env.META_SIM_TLS_NAMES, defaultTlsNames),
    caOutPath: env.META_SIM_CA_OUT ? resolve(env.META_SIM_CA_OUT) : join(dataDir, 'ca.pem'),
    trustPaths: parseList(env.META_SIM_TRUST, []),
    dataDir,
    controlFrom,
    trustedProxies: parseList(env.META_SIM_TRUSTED_PROXIES, []),
    publicGraphOnly,
    screenHosts,
    ...(passwordFile ? { passwordFile } : {}),
    ...(controlKeyFile ? { controlKeyFile } : {}),
    outboundHosts: parseList(env.META_SIM_OUTBOUND_HOSTS, []).map((h) => h.toLowerCase()),
    outboundTimeoutMs,
    outboundMaxBytes: outboundMaxMb * 1024 * 1024,
    iceServers: parseIceServers(env.META_SIM_ICE_SERVERS),
    retention: parseRetention(env),
    sessionTtlMs: SESSION_TTL_MS,
    maxBodyBytes: maxBodyMb * 1024 * 1024,
    maxBatchSize: 50,
    webhookTimeoutMs: outboundTimeoutMs,
    logRequests: env.META_SIM_LOG_REQUESTS !== '0',
  };
}
