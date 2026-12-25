// Hard loopback-only network guard installed before loading the SDK or running checks.
// Any attempt to reach a host other than loopback throws immediately and is recorded.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const violations: string[] = [];
let installed = false;

export function isLoopbackHost(host: string | undefined | null): boolean {
  if (!host) return true;
  const cleaned = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (cleaned === '' || cleaned === 'localhost' || cleaned === '127.0.0.1' || cleaned === '::1') {
    return true;
  }
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(cleaned)) return true;
  if (cleaned === '::ffff:127.0.0.1') return true;
  return false;
}

function extractHost(input: unknown): string | null {
  if (typeof input === 'string') {
    try {
      return new URL(input).hostname;
    } catch {
      return input;
    }
  }
  if (input instanceof URL) return input.hostname;
  if (typeof input === 'object' && input !== null) {
    const rec = input as Record<string, unknown>;
    if (typeof rec['hostname'] === 'string' && rec['hostname'].length > 0) return rec['hostname'];
    if (typeof rec['host'] === 'string' && rec['host'].length > 0) {
      const h = rec['host'];
      if (h.startsWith('[')) {
        const end = h.indexOf(']');
        return end > 0 ? h.slice(1, end) : h;
      }
      return h.split(':')[0] ?? h;
    }
  }
  return null;
}

function recordViolation(kind: string, target: string): Error {
  const msg = `Blocked non-loopback ${kind} to "${target}"`;
  violations.push(msg);
  return new Error(msg);
}

export function getNetViolations(): readonly string[] {
  return violations;
}

export function installNetGuard(): void {
  if (installed) return;
  installed = true;

  const origHttpRequest = http.request.bind(http);
  const origHttpsRequest = https.request.bind(https);
  const origHttpGet = http.get.bind(http);
  const origHttpsGet = https.get.bind(https);
  const origFetch = globalThis.fetch.bind(globalThis);
  const origLookup = dns.lookup.bind(dns);
  const origSocketConnect = net.Socket.prototype.connect;

  http.request = function guardedHttpRequest(...args: Parameters<typeof http.request>): http.ClientRequest {
    const host = extractHost(args[0]);
    if (!isLoopbackHost(host)) throw recordViolation('http.request', String(host));
    return origHttpRequest(...args);
  } as typeof http.request;

  https.request = function guardedHttpsRequest(...args: Parameters<typeof https.request>): http.ClientRequest {
    const host = extractHost(args[0]);
    if (!isLoopbackHost(host)) throw recordViolation('https.request', String(host));
    return origHttpsRequest(...args);
  } as typeof https.request;

  http.get = function guardedHttpGet(...args: Parameters<typeof http.get>): http.ClientRequest {
    const host = extractHost(args[0]);
    if (!isLoopbackHost(host)) throw recordViolation('http.get', String(host));
    return origHttpGet(...args);
  } as typeof http.get;

  https.get = function guardedHttpsGet(...args: Parameters<typeof https.get>): http.ClientRequest {
    const host = extractHost(args[0]);
    if (!isLoopbackHost(host)) throw recordViolation('https.get', String(host));
    return origHttpsGet(...args);
  } as typeof https.get;

  globalThis.fetch = function guardedFetch(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
    const target = input instanceof Request ? input.url : input;
    const host = extractHost(target);
    if (!isLoopbackHost(host)) {
      return Promise.reject(recordViolation('fetch', String(host)));
    }
    return origFetch(input, init);
  };

  dns.lookup = function guardedLookup(
    hostname: string,
    ...rest: unknown[]
  ): void {
    if (!isLoopbackHost(hostname)) {
      const err = recordViolation('dns.lookup', hostname);
      const cb = rest[rest.length - 1];
      if (typeof cb === 'function') {
        process.nextTick(() => (cb as (e: Error) => void)(err));
        return;
      }
      throw err;
    }
    (origLookup as (...a: unknown[]) => void)(hostname, ...rest);
  } as typeof dns.lookup;

  net.Socket.prototype.connect = function guardedConnect(
    this: net.Socket,
    ...args: unknown[]
  ): net.Socket {
    const first = args[0];
    const opt = Array.isArray(first) ? first[0] : first;
    if (typeof opt === 'object' && opt !== null && !('path' in opt && typeof (opt as { path?: unknown }).path === 'string')) {
      const host = extractHost(opt);
      if (host && !isLoopbackHost(host)) {
        const err = recordViolation('net.connect', host);
        process.nextTick(() => this.destroy(err));
        return this;
      }
    }
    return (origSocketConnect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect;
}
