// Single source of truth for outward-facing simulator URLs.
// Priority:
//   1. Configured explicit public address (CHATSTAGE_PUBLIC_URL / CHATSTAGE_HTTP_PUBLIC_URL)
//   2. Origin the application used for its Graph API calls (current request or last observed)
//   3. Listening address (actual bound host and port)
import type { IncomingRequest, SimConfig, SimContext } from './types.ts';

function normalizeBase(url: string): string {
  return url.replace(/\/+$/, '');
}

function parseOrigin(scheme: 'http' | 'https', hostHeader: string | undefined): string | null {
  const trimmed = hostHeader?.trim();
  if (!trimmed) return null;
  // Reject values containing path, query, fragment, whitespace, or userinfo.
  if (/[/?#@\s]/.test(trimmed)) return null;
  try {
    const parsed = new URL(`${scheme}://${trimmed}`);
    if (parsed.protocol !== `${scheme}:`) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function isTrustedProxy(remoteAddress: string, trustedProxies: readonly string[]): boolean {
  if (trustedProxies.length === 0) return false;
  if (trustedProxies.includes('*')) return true;
  if (trustedProxies.includes(remoteAddress)) return true;
  if (remoteAddress.startsWith('::ffff:')) {
    return trustedProxies.includes(remoteAddress.slice(7));
  }
  return false;
}

export function extractRequestOrigin(req: IncomingRequest, config: SimConfig): string | null {
  const trusted = isTrustedProxy(req.remoteAddress, config.trustedProxies);
  const fwdProto = trusted ? req.headers['x-forwarded-proto']?.split(',')[0]?.trim().toLowerCase() : undefined;
  const scheme: 'http' | 'https' =
    fwdProto === 'https' ? 'https' : fwdProto === 'http' ? 'http' : req.isHttps ? 'https' : 'http';
  const fwdHost = trusted ? req.headers['x-forwarded-host']?.split(',')[0]?.trim() : undefined;
  return parseOrigin(scheme, fwdHost || req.headers.host);
}

export function captureRequestOrigin(ctx: SimContext, req: IncomingRequest): void {
  const origin = extractRequestOrigin(req, ctx.config);
  if (origin) {
    ctx.lastAppOrigin = origin;
  }
}

function listeningBaseUrl(config: SimConfig, preferHttps: boolean): string {
  const listenHost = config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host;
  const hostPart = listenHost.includes(':') && !listenHost.startsWith('[') ? `[${listenHost}]` : listenHost;
  if (preferHttps && config.enableHttps && config.httpsPort > 0) {
    return `https://${hostPart}:${config.httpsPort}`;
  }
  return `http://${hostPart}:${config.httpPort}`;
}

export function resolvePublicBaseUrl(
  ctx: SimContext,
  options?: { req?: IncomingRequest; preferHttps?: boolean },
): string {
  const { config } = ctx;
  const preferHttps = options?.preferHttps ?? options?.req?.isHttps ?? (config.mode === 'server' && config.enableHttps);
  if (preferHttps && config.explicitPublicUrl) {
    return normalizeBase(config.explicitPublicUrl);
  }
  if (!preferHttps && config.explicitHttpPublicUrl) {
    return normalizeBase(config.explicitHttpPublicUrl);
  }
  if (config.explicitPublicUrl) {
    return normalizeBase(config.explicitPublicUrl);
  }
  if (options?.req) {
    const reqOrigin = extractRequestOrigin(options.req, config);
    if (reqOrigin) return reqOrigin;
  }
  if (ctx.lastAppOrigin) {
    return normalizeBase(ctx.lastAppOrigin);
  }
  return listeningBaseUrl(config, preferHttps);
}

export function toRelativeSimMediaUrl(url: string): string {
  if (!url) return '';
  if (url.startsWith('/_sim/media/')) return url;
  if (/^https?:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      if (parsed.pathname.startsWith('/_sim/media/')) {
        return `${parsed.pathname}${parsed.search}${parsed.hash}`;
      }
    } catch {
      return url;
    }
  }
  return url;
}

export function toAbsoluteUrl(
  ctx: SimContext,
  url: string,
  options?: { req?: IncomingRequest; preferHttps?: boolean },
): string {
  if (!url) return '';
  const normalized = toRelativeSimMediaUrl(url);
  if (/^https?:\/\//i.test(normalized)) return normalized;
  const base = resolvePublicBaseUrl(ctx, options);
  return normalized.startsWith('/') ? `${base}${normalized}` : `${base}/${normalized}`;
}
