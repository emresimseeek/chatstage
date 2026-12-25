// Outbound SIP-over-TLS client with outbound allowlist checks, DNS pinning, and CA verification.
// docs: business-messaging/whatsapp/calling/sip.md#security
import { lookup as dnsLookup } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { isIP, type LookupFunction } from 'node:net';
import { connect as tlsConnect, rootCertificates, type TLSSocket } from 'node:tls';
import { isBlockedOutboundIp, isHostAllowed } from '../../../core/outbound.ts';
import type { SimContext } from '../../../core/types.ts';
import { createSipStreamParser, serializeSipMessage, type SipMessage } from './message.ts';

export interface SipTlsConnection {
  send(msg: SipMessage): void;
  close(): void;
  isOpen(): boolean;
  onMessage(handler: (msg: SipMessage) => void): void;
  onClose(handler: (err?: Error) => void): void;
}

export interface SipTlsConnectError {
  code: 'blocked' | 'dns' | 'tls' | 'connect' | 'timeout';
  message: string;
}

function buildCaList(trustPaths: readonly string[]): string[] | undefined {
  if (trustPaths.length === 0) return undefined;
  const extra = trustPaths.map((p) => readFileSync(p, 'utf8'));
  return [...rootCertificates, ...extra];
}

function describeTlsError(err: Error, hostname: string, port: number): SipTlsConnectError {
  const code = (err as NodeJS.ErrnoException).code ?? '';
  const msg = err.message ?? String(err);
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID' || /altnames|hostname/i.test(msg)) {
    return { code: 'tls', message: `TLS certificate name does not match SIP server '${hostname}' (${msg})` };
  }
  if (code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || code === 'SELF_SIGNED_CERT_IN_CHAIN' || code === 'DEPTH_ZERO_SELF_SIGNED_CERT') {
    return { code: 'tls', message: `TLS certificate for SIP server '${hostname}:${port}' is not trusted (${msg})` };
  }
  if (code === 'CERT_HAS_EXPIRED' || code === 'CERT_NOT_YET_VALID') {
    return { code: 'tls', message: `TLS certificate for SIP server '${hostname}:${port}' is expired or not yet valid` };
  }
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return { code: 'connect', message: `Could not connect to SIP server '${hostname}:${port}' (${code})` };
  }
  if (/ERR_SSL|TLS|SSL|certificate/i.test(`${code} ${msg}`)) {
    return { code: 'tls', message: `TLS handshake failed with SIP server '${hostname}:${port}' (${msg})` };
  }
  return { code: 'connect', message: `SIP connection to '${hostname}:${port}' failed (${msg})` };
}

export function recordSipFailureActivity(
  ctx: SimContext,
  input: { business: string; contact: string; kind: string; error: string; target?: string },
): void {
  ctx.store.appendActivity({
    id: `sip-act-${ctx.ids.nextId()}`,
    channel: 'whatsapp',
    business: input.business,
    contact: input.contact,
    direction: 'to_app',
    kind: input.kind,
    at: ctx.clock.nowMs(),
    field: 'calls',
    method: 'SIP',
    path: input.target ?? null,
    http_status: null,
    duration_ms: null,
    attempts: 1,
    state: 'failed',
    error: input.error,
    request: null,
    response: null,
    delivery_id: null,
  });
}

async function lookupWithTimeout(hostname: string, timeoutMs: number): Promise<Array<{ address: string; family: 4 | 6 }>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      dnsLookup(hostname, { all: true, verbatim: true }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(Object.assign(new Error(`DNS lookup for SIP server '${hostname}' timed out`), { kind: 'dns' }));
        }, Math.max(100, timeoutMs));
        timer.unref?.();
      }),
    ]);
    return result.map((r) => ({ address: r.address, family: (r.family === 6 ? 6 : 4) as 4 | 6 }));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function resolveAndValidateSipTarget(
  ctx: SimContext,
  hostnameRaw: string,
  port: number,
  timeoutMs: number,
): Promise<{ pinnedAddress?: string; pinnedFamily?: 4 | 6 }> {
  const hostname = hostnameRaw.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) throw Object.assign(new Error('SIP server hostname is empty'), { kind: 'blocked' });
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw Object.assign(new Error(`Invalid SIP server port: ${port}`), { kind: 'blocked' });
  }
  if (ctx.config.mode === 'local') return {};
  const allowedByList = isHostAllowed(hostname, ctx.config.outboundHosts);
  const ipKind = isIP(hostname);
  const records = ipKind === 4 || ipKind === 6
    ? [{ address: hostname, family: ipKind as 4 | 6 }]
    : await lookupWithTimeout(hostname, timeoutMs);
  if (records.length === 0) {
    throw Object.assign(new Error(`SIP server '${hostname}' did not resolve to any address`), { kind: 'dns' });
  }
  if (!allowedByList) {
    for (const rec of records) {
      if (isBlockedOutboundIp(rec.address)) {
        throw Object.assign(
          new Error(`SIP server '${hostname}' resolves to blocked address '${rec.address}'`),
          { kind: 'blocked' },
        );
      }
    }
  }
  return { pinnedAddress: records[0]!.address, pinnedFamily: records[0]!.family };
}

export async function connectSipTls(
  ctx: SimContext,
  opts: {
    hostname: string;
    port: number;
    maxMessageBytes: number;
    timeoutMs: number;
    idleTimeoutMs?: number;
    extraCaPem?: string[];
  },
): Promise<{ conn?: SipTlsConnection; error?: SipTlsConnectError }> {
  const hostname = opts.hostname.trim().replace(/^\[|\]$/g, '');
  let target: { pinnedAddress?: string; pinnedFamily?: 4 | 6 };
  try {
    target = await resolveAndValidateSipTarget(ctx, hostname, opts.port, opts.timeoutMs);
  } catch (err) {
    const kind = (err as { kind?: string }).kind;
    const message = err instanceof Error ? err.message : String(err);
    return { error: { code: kind === 'dns' ? 'dns' : 'blocked', message } };
  }

  let ca: string[] | undefined;
  try {
    const base = buildCaList(ctx.config.trustPaths);
    if (opts.extraCaPem && opts.extraCaPem.length > 0) {
      ca = [...(base ?? rootCertificates), ...opts.extraCaPem];
    } else {
      ca = base;
    }
  } catch (err) {
    return { error: { code: 'tls', message: `Failed to load trusted CA file: ${err instanceof Error ? err.message : String(err)}` } };
  }

  const customLookup: LookupFunction | undefined = target.pinnedAddress
    ? (_host, lookupOpts, cb) => {
        if (lookupOpts.all) cb(null, [{ address: target.pinnedAddress!, family: target.pinnedFamily ?? 4 }]);
        else cb(null, target.pinnedAddress!, target.pinnedFamily ?? 4);
      }
    : undefined;

  return new Promise((resolve) => {
    let settled = false;
    let open = false;
    const messageHandlers: Array<(msg: SipMessage) => void> = [];
    const closeHandlers: Array<(err?: Error) => void> = [];

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve({ error: { code: 'timeout', message: `TLS connection to SIP server '${hostname}:${opts.port}' timed out` } });
      }
    }, Math.max(100, opts.timeoutMs));
    timer.unref?.();

    const socket: TLSSocket = tlsConnect({
      host: hostname,
      port: opts.port,
      servername: hostname,
      rejectUnauthorized: true,
      ...(ca ? { ca } : {}),
      ...(customLookup ? { lookup: customLookup } : {}),
    });

    const parser = createSipStreamParser(
      opts.maxMessageBytes,
      (msg) => { for (const h of messageHandlers) h(msg); },
      () => { socket.destroy(new Error('Invalid or oversized SIP message')); },
    );

    socket.on('secureConnect', () => {
      if (settled) return;
      settled = true;
      open = true;
      clearTimeout(timer);
      const idleMs = opts.idleTimeoutMs ?? 120_000;
      socket.setTimeout(idleMs, () => {
        open = false;
        socket.destroy();
      });
      resolve({
        conn: {
          send(msg: SipMessage): void {
            if (!open || socket.destroyed) return;
            socket.write(serializeSipMessage(msg));
          },
          close(): void {
            open = false;
            if (!socket.destroyed) {
              socket.end();
              const destroyTimer = setTimeout(() => {
                if (!socket.destroyed) socket.destroy();
              }, 1000);
              destroyTimer.unref?.();
            }
          },
          isOpen(): boolean {
            return open && !socket.destroyed;
          },
          onMessage(handler): void {
            messageHandlers.push(handler);
          },
          onClose(handler): void {
            closeHandlers.push(handler);
          },
        },
      });
    });

    socket.on('data', (chunk: Buffer) => parser(chunk));

    socket.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ error: describeTlsError(err, hostname, opts.port) });
        return;
      }
      open = false;
      for (const h of closeHandlers) h(err);
    });

    socket.on('close', () => {
      const wasOpen = open;
      open = false;
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ error: { code: 'connect', message: `SIP server '${hostname}:${opts.port}' closed the connection during TLS handshake` } });
        return;
      }
      if (wasOpen) {
        for (const h of closeHandlers) h();
      }
    });
  });
}
