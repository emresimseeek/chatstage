// Environment-driven runtime configuration (CHATSTAGE_*).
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
  throw new Error(`Invalid CHATSTAGE_MODE value: ${raw} (expected 'local' or 'server')`);
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  const v = raw.trim().toLowerCase();
  if (v === '1' || v === 'true' || v === 'yes') return true;
  if (v === '0' || v === 'false' || v === 'no') return false;
  return fallback;
}

function parsePortRange(raw: string | undefined, name: string): { start: number; end: number } | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const match = /^(\d{1,5})\s*-\s*(\d{1,5})$/.exec(raw.trim());
  if (!match?.[1] || !match[2]) {
    throw new Error(`Invalid port range for ${name}: ${raw} (expected start-end)`);
  }
  const start = Number.parseInt(match[1], 10);
  const end = Number.parseInt(match[2], 10);
  if (start < 1 || end > 65535 || start > end) {
    throw new Error(`Invalid port range for ${name}: ${raw} (must satisfy 1 <= start <= end <= 65535)`);
  }
  return { start, end };
}

function parseIceServers(raw: string | undefined): IceServerConfig[] {
  if (raw === undefined || raw.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('CHATSTAGE_ICE_SERVERS must be valid JSON');
  }
  if (!Array.isArray(parsed)) {
    throw new Error('CHATSTAGE_ICE_SERVERS must be a JSON array');
  }
  const out: IceServerConfig[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Each CHATSTAGE_ICE_SERVERS entry must be an object');
    }
    const rec = item as Record<string, unknown>;
    const urls = rec.urls;
    const validUrls =
      (typeof urls === 'string' && urls.trim().length > 0) ||
      (Array.isArray(urls) && urls.length > 0 && urls.every((u) => typeof u === 'string' && u.trim().length > 0));
    if (!validUrls) {
      throw new Error('Each CHATSTAGE_ICE_SERVERS entry requires non-empty urls');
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
    requestLogMaxRows: parsePositiveInt(env.CHATSTAGE_RETENTION_REQUEST_LOG_MAX, 10_000, 'CHATSTAGE_RETENTION_REQUEST_LOG_MAX'),
    requestLogMaxAgeMs: parsePositiveInt(env.CHATSTAGE_RETENTION_REQUEST_LOG_DAYS, 7, 'CHATSTAGE_RETENTION_REQUEST_LOG_DAYS') * DAY_MS,
    webhookMaxRows: parsePositiveInt(env.CHATSTAGE_RETENTION_WEBHOOK_MAX, 5_000, 'CHATSTAGE_RETENTION_WEBHOOK_MAX'),
    webhookMaxAgeMs: parsePositiveInt(env.CHATSTAGE_RETENTION_WEBHOOK_DAYS, 7, 'CHATSTAGE_RETENTION_WEBHOOK_DAYS') * DAY_MS,
    messageMaxRows: parsePositiveInt(env.CHATSTAGE_RETENTION_MESSAGE_MAX, 10_000, 'CHATSTAGE_RETENTION_MESSAGE_MAX'),
    messageMaxAgeMs: parsePositiveInt(env.CHATSTAGE_RETENTION_MESSAGE_DAYS, 30, 'CHATSTAGE_RETENTION_MESSAGE_DAYS') * DAY_MS,
    mediaMaxBytes: parsePositiveInt(env.CHATSTAGE_RETENTION_MEDIA_MAX_MB, 200, 'CHATSTAGE_RETENTION_MEDIA_MAX_MB') * 1024 * 1024,
    mediaMaxAgeMs: parsePositiveInt(env.CHATSTAGE_RETENTION_MEDIA_DAYS, 30, 'CHATSTAGE_RETENTION_MEDIA_DAYS') * DAY_MS,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SimConfig {
  const mode = parseMode(env.CHATSTAGE_MODE);
  const host = env.CHATSTAGE_HOST?.trim() || (mode === 'server' ? '0.0.0.0' : '127.0.0.1');
  const httpPort = parsePort(env.CHATSTAGE_HTTP_PORT, 4700);
  const httpsPort = parsePort(env.CHATSTAGE_HTTPS_PORT, 4743);
  const enableHttps = mode === 'server' ? parseBool(env.CHATSTAGE_HTTPS_ENABLED, false) : true;
  const dataDir = env.CHATSTAGE_DATA ? resolve(env.CHATSTAGE_DATA) : resolve(import.meta.dirname, '..', '..', 'data');
  const publicHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const explicitPublicUrl = env.CHATSTAGE_PUBLIC_URL?.trim();
  const explicitHttpPublicUrl = env.CHATSTAGE_HTTP_PUBLIC_URL?.trim();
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
  const controlFrom = parseList(env.CHATSTAGE_CONTROL_FROM, ['127.0.0.1', '::1', '::ffff:127.0.0.1']);
  const publicGraphOnly = parseBool(env.CHATSTAGE_PUBLIC_GRAPH_ONLY, false);
  const screenHosts = parseList(env.CHATSTAGE_SCREEN_HOST, []).map((h) => h.toLowerCase());
  const passwordFile = env.CHATSTAGE_PASSWORD_FILE?.trim() ? resolve(env.CHATSTAGE_PASSWORD_FILE.trim()) : undefined;
  const controlKeyFile = env.CHATSTAGE_CONTROL_KEY_FILE?.trim() ? resolve(env.CHATSTAGE_CONTROL_KEY_FILE.trim()) : undefined;
  const maxBodyMb = parsePositiveInt(env.CHATSTAGE_MAX_BODY_MB, 25, 'CHATSTAGE_MAX_BODY_MB');
  const outboundTimeoutMs = parsePositiveInt(env.CHATSTAGE_OUTBOUND_TIMEOUT_MS, 5000, 'CHATSTAGE_OUTBOUND_TIMEOUT_MS');
  const outboundMaxMb = parsePositiveInt(env.CHATSTAGE_OUTBOUND_MAX_MB, 10, 'CHATSTAGE_OUTBOUND_MAX_MB');
  const sipPortRaw = env.CHATSTAGE_SIP_PORT?.trim();
  const sipPort = sipPortRaw ? parsePort(sipPortRaw, 5061) : undefined;
  const sipHost = env.CHATSTAGE_SIP_HOST?.trim() || undefined;
  const sipMediaPorts = parsePortRange(env.CHATSTAGE_SIP_MEDIA_PORTS, 'CHATSTAGE_SIP_MEDIA_PORTS');
  const sipMediaAddress = env.CHATSTAGE_SIP_MEDIA_ADDRESS?.trim() || undefined;
  const sipMaxConnections = parsePositiveInt(env.CHATSTAGE_SIP_MAX_CONNECTIONS, 128, 'CHATSTAGE_SIP_MAX_CONNECTIONS');
  const sipMaxDialogs = parsePositiveInt(env.CHATSTAGE_SIP_MAX_DIALOGS, 256, 'CHATSTAGE_SIP_MAX_DIALOGS');
  const sipMaxMessageBytes = parsePositiveInt(env.CHATSTAGE_SIP_MAX_MESSAGE_BYTES, 64 * 1024, 'CHATSTAGE_SIP_MAX_MESSAGE_BYTES');

  return {
    mode,
    host,
    httpPort,
    httpsPort,
    enableHttps,
    publicUrl,
    httpPublicUrl,
    ...(explicitPublicUrl ? { explicitPublicUrl: explicitPublicUrl.replace(/\/+$/, '') } : {}),
    ...(explicitHttpPublicUrl ? { explicitHttpPublicUrl: explicitHttpPublicUrl.replace(/\/+$/, '') } : {}),
    tlsNames: parseList(env.CHATSTAGE_TLS_NAMES, defaultTlsNames),
    caOutPath: env.CHATSTAGE_CA_OUT ? resolve(env.CHATSTAGE_CA_OUT) : join(dataDir, 'ca.pem'),
    trustPaths: parseList(env.CHATSTAGE_TRUST, []),
    dataDir,
    controlFrom,
    trustedProxies: parseList(env.CHATSTAGE_TRUSTED_PROXIES, []),
    publicGraphOnly,
    screenHosts,
    ...(passwordFile ? { passwordFile } : {}),
    ...(controlKeyFile ? { controlKeyFile } : {}),
    outboundHosts: parseList(env.CHATSTAGE_OUTBOUND_HOSTS, []).map((h) => h.toLowerCase()),
    outboundTimeoutMs,
    outboundMaxBytes: outboundMaxMb * 1024 * 1024,
    ...(sipPort !== undefined ? { sipPort } : {}),
    ...(sipHost ? { sipHost } : {}),
    ...(sipMediaPorts ? { sipMediaPorts } : {}),
    ...(sipMediaAddress ? { sipMediaAddress } : {}),
    sipMaxConnections,
    sipMaxDialogs,
    sipMaxMessageBytes,
    iceServers: parseIceServers(env.CHATSTAGE_ICE_SERVERS),
    retention: parseRetention(env),
    sessionTtlMs: SESSION_TTL_MS,
    maxBodyBytes: maxBodyMb * 1024 * 1024,
    maxBatchSize: 50,
    webhookTimeoutMs: outboundTimeoutMs,
    logRequests: env.CHATSTAGE_LOG_REQUESTS !== '0',
  };
}
