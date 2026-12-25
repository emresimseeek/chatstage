// Makes a local X.509 v3 certificate authority, kept between starts, and a server certificate for each start.
// Built solely from Node's node:crypto / node:net APIs and RFC 5280 DER encoding rules.
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign, X509Certificate, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isIPv4, isIPv6 } from 'node:net';
import { dirname, join } from 'node:path';

export interface TlsMaterial {
  caPem: string;
  certPem: string;
  keyPem: string;
}

const TAG_BOOLEAN = 0x01;
const TAG_INTEGER = 0x02;
const TAG_BIT_STRING = 0x03;
const TAG_OCTET_STRING = 0x04;
const TAG_OID = 0x06;
const TAG_UTF8_STRING = 0x0c;
const TAG_UTC_TIME = 0x17;
const TAG_GENERALIZED_TIME = 0x18;
const TAG_SEQUENCE = 0x30;
const TAG_SET = 0x31;

function encodeLength(len: number): Buffer {
  if (len < 0x80) {
    return Buffer.from([len]);
  }
  const out: number[] = [];
  let rem = len;
  while (rem > 0) {
    out.unshift(rem & 0xff);
    rem = Math.floor(rem / 256);
  }
  return Buffer.from([0x80 | out.length, ...out]);
}

function derNode(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeLength(content.length), content]);
}

function derSeq(...items: Buffer[]): Buffer {
  return derNode(TAG_SEQUENCE, Buffer.concat(items));
}

function derSet(...items: Buffer[]): Buffer {
  return derNode(TAG_SET, Buffer.concat(items));
}

function derContext(index: number, inner: Buffer): Buffer {
  return derNode(0xa0 + index, inner);
}

function derBool(value: boolean): Buffer {
  return derNode(TAG_BOOLEAN, Buffer.from([value ? 0xff : 0x00]));
}

function derInt(raw: Buffer): Buffer {
  let offset = 0;
  while (offset < raw.length - 1 && raw[offset] === 0) {
    offset += 1;
  }
  const slice = raw.subarray(offset);
  const first = slice[0] ?? 0;
  const body = (first & 0x80) !== 0 ? Buffer.concat([Buffer.from([0x00]), slice]) : slice;
  return derNode(TAG_INTEGER, body);
}

function derBits(bytes: Buffer, unused = 0): Buffer {
  return derNode(TAG_BIT_STRING, Buffer.concat([Buffer.from([unused]), bytes]));
}

function derOid(dotted: string): Buffer {
  const parts = dotted.split('.').map((p) => Number.parseInt(p, 10));
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  const encoded: number[] = [40 * a + b];
  for (let i = 2; i < parts.length; i += 1) {
    let val = parts[i] ?? 0;
    const stack: number[] = [val & 0x7f];
    val = Math.floor(val / 128);
    while (val > 0) {
      stack.unshift((val & 0x7f) | 0x80);
      val = Math.floor(val / 128);
    }
    encoded.push(...stack);
  }
  return derNode(TAG_OID, Buffer.from(encoded));
}

function derTime(epochMs: number): Buffer {
  const d = new Date(epochMs);
  const pad = (n: number, width = 2): string => String(n).padStart(width, '0');
  const year = d.getUTCFullYear();
  const body =
    `${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
  if (year < 2050) {
    return derNode(TAG_UTC_TIME, Buffer.from(`${pad(year % 100)}${body}`, 'ascii'));
  }
  return derNode(TAG_GENERALIZED_TIME, Buffer.from(`${pad(year, 4)}${body}`, 'ascii'));
}

function derDistinguishedName(cn: string): Buffer {
  return derSeq(derSet(derSeq(derOid('2.5.4.3'), derNode(TAG_UTF8_STRING, Buffer.from(cn, 'utf8')))));
}

function derExtension(oidStr: string, critical: boolean, value: Buffer): Buffer {
  const parts = critical
    ? [derOid(oidStr), derBool(true), derNode(TAG_OCTET_STRING, value)]
    : [derOid(oidStr), derNode(TAG_OCTET_STRING, value)];
  return derSeq(...parts);
}

function encodeIpv6(addr: string): Buffer {
  const halves = addr.split('::');
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - left.length - right.length;
  const groups = [...left, ...Array<string>(Math.max(0, missing)).fill('0'), ...right];
  const buf = Buffer.alloc(16);
  for (let i = 0; i < 8; i += 1) {
    const val = Number.parseInt(groups[i] ?? '0', 16);
    buf.writeUInt16BE(val, i * 2);
  }
  return buf;
}

function encodeSanExtension(entries: readonly string[]): Buffer {
  const dnsPattern = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
  const encoded: Buffer[] = [];
  for (const entry of entries) {
    if (isIPv4(entry)) {
      const octets = entry.split('.').map((part) => Number.parseInt(part, 10));
      encoded.push(derNode(0x87, Buffer.from(octets)));
    } else if (isIPv6(entry)) {
      encoded.push(derNode(0x87, encodeIpv6(entry)));
    } else if (dnsPattern.test(entry)) {
      encoded.push(derNode(0x82, Buffer.from(entry, 'ascii')));
    } else {
      throw new Error(`Invalid TLS subject alternative name: ${entry}`);
    }
  }
  return derSeq(...encoded);
}

function computeSki(pub: KeyObject): Buffer {
  const jwk = pub.export({ format: 'jwk' });
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string') {
    throw new Error('Expected EC public key with x and y coordinates');
  }
  const uncompressed = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(jwk.x, 'base64url'),
    Buffer.from(jwk.y, 'base64url'),
  ]);
  return createHash('sha1').update(uncompressed).digest();
}

function toPem(label: string, der: Buffer): string {
  const b64 = der.toString('base64');
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 64) {
    lines.push(b64.slice(i, i + 64));
  }
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

function positiveSerial(): Buffer {
  const serial = randomBytes(16);
  serial[0] = ((serial[0] ?? 0) & 0x7f) | 0x01;
  return serial;
}

const ECDSA_SHA256_ALG = derSeq(derOid('1.2.840.10045.4.3.2'));

function signCertificate(input: {
  issuer: string;
  subject: string;
  notBefore: number;
  notAfter: number;
  subjectKey: KeyObject;
  issuerKey: KeyObject;
  extensions: Buffer[];
}): string {
  const tbs = derSeq(
    derContext(0, derInt(Buffer.from([0x02]))),
    derInt(positiveSerial()),
    ECDSA_SHA256_ALG,
    derDistinguishedName(input.issuer),
    derSeq(derTime(input.notBefore), derTime(input.notAfter)),
    derDistinguishedName(input.subject),
    input.subjectKey.export({ type: 'spki', format: 'der' }),
    derContext(3, derSeq(...input.extensions)),
  );
  const sig = sign('sha256', tbs, input.issuerKey);
  return toPem('CERTIFICATE', derSeq(tbs, ECDSA_SHA256_ALG, derBits(sig)));
}

const DAY_MS = 24 * 60 * 60 * 1000;
const CA_LIFETIME_MS = 365 * DAY_MS;
/** An authority with less time left than this is replaced at the start. */
const CA_RENEW_MS = 31 * DAY_MS;
const LEAF_LIFETIME_MS = 30 * DAY_MS;
/** A server certificate with less time left than this is replaced at the start. */
const LEAF_RENEW_MS = 7 * DAY_MS;

interface Authority {
  name: string;
  pem: string;
  cert: X509Certificate;
  privateKey: KeyObject;
  ski: Buffer;
}

/** The authority of an earlier start, so that products which already trust it keep working; null when there is no usable one. */
function readAuthority(certPath: string, keyPath: string, nowMs: number): Authority | null {
  if (!existsSync(certPath) || !existsSync(keyPath)) return null;
  const pem = readFileSync(certPath, 'utf8');
  const cert = new X509Certificate(pem);
  const privateKey = createPrivateKey(readFileSync(keyPath, 'utf8'));
  if (Date.parse(cert.validTo) - nowMs < CA_RENEW_MS || !cert.checkPrivateKey(privateKey)) return null;
  return { name: cert.subject.replace(/^CN=/, ''), pem, cert, privateKey, ski: computeSki(cert.publicKey) };
}

function createAuthority(nowMs: number): Authority {
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const ski = computeSki(pair.publicKey);
  const name = `chatstage local CA ${randomBytes(4).toString('hex')}`;
  const pem = signCertificate({
    issuer: name,
    subject: name,
    notBefore: nowMs - 60 * 60 * 1000,
    notAfter: nowMs + CA_LIFETIME_MS,
    subjectKey: pair.publicKey,
    issuerKey: pair.privateKey,
    extensions: [
      derExtension('2.5.29.19', true, derSeq(derBool(true))),
      derExtension('2.5.29.15', true, derBits(Buffer.from([0x06]), 1)),
      derExtension('2.5.29.14', false, derNode(TAG_OCTET_STRING, ski)),
    ],
  });
  return { name, pem, cert: new X509Certificate(pem), privateKey: pair.privateKey, ski };
}

function normalizeSanValue(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  return isIPv6(trimmed) ? encodeIpv6(trimmed).toString('hex') : trimmed;
}

function certMatchesNames(cert: X509Certificate, names: readonly string[]): boolean {
  if (!cert.subjectAltName) return false;
  const present = new Set(
    cert.subjectAltName
      .split(',')
      .map((part) => part.trim().replace(/^(?:DNS|IP Address):/i, ''))
      .filter((v) => v.length > 0)
      .map(normalizeSanValue),
  );
  const wanted = new Set(names.map(normalizeSanValue));
  if (present.size !== wanted.size) return false;
  for (const name of wanted) {
    if (!present.has(name)) return false;
  }
  return true;
}

function readLeaf(
  certPath: string,
  keyPath: string,
  authority: Authority,
  names: readonly string[],
  nowMs: number,
): { certPem: string; keyPem: string } | null {
  if (!existsSync(certPath) || !existsSync(keyPath)) return null;
  try {
    const certPem = readFileSync(certPath, 'utf8');
    const keyPem = readFileSync(keyPath, 'utf8');
    const cert = new X509Certificate(certPem);
    const privateKey = createPrivateKey(keyPem);
    if (Date.parse(cert.validTo) - nowMs < LEAF_RENEW_MS) return null;
    if (!cert.checkPrivateKey(privateKey) || !cert.verify(authority.cert.publicKey)) return null;
    if (!certMatchesNames(cert, names)) return null;
    return { certPem, keyPem };
  } catch {
    return null;
  }
}

/** The authority kept in `dir` (`authority.pem`, `authority.key`), made at the first start; without `dir` a new one each time. */
function authorityFor(dir: string | undefined, nowMs: number): Authority {
  if (dir === undefined) return createAuthority(nowMs);
  const certPath = join(dir, 'authority.pem');
  const keyPath = join(dir, 'authority.key');
  const kept = readAuthority(certPath, keyPath, nowMs);
  if (kept) return kept;
  const fresh = createAuthority(nowMs);
  mkdirSync(dir, { recursive: true });
  writeFileSync(keyPath, fresh.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), { encoding: 'utf8', mode: 0o600 });
  writeFileSync(certPath, fresh.pem, 'utf8');
  return fresh;
}

export function createLocalTls(names: readonly string[], caOutPath?: string, nowMs = Date.now(), authorityDir?: string): TlsMaterial {
  if (names.length === 0) {
    throw new Error('At least one TLS name or IP address is required');
  }
  const authority = authorityFor(authorityDir, nowMs);
  const caPem = authority.pem;
  if (caOutPath) {
    mkdirSync(dirname(caOutPath), { recursive: true });
    writeFileSync(caOutPath, caPem, 'utf8');
  }
  const leafCertPath = authorityDir ? join(authorityDir, 'server.pem') : undefined;
  const leafKeyPath = authorityDir ? join(authorityDir, 'server.key') : undefined;
  if (leafCertPath && leafKeyPath) {
    const kept = readLeaf(leafCertPath, leafKeyPath, authority, names, nowMs);
    if (kept) return { caPem, ...kept };
  }

  const leafPair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const leafSki = computeSki(leafPair.publicKey);
  const certPem = signCertificate({
    issuer: authority.name,
    subject: names[0] ?? 'localhost',
    notBefore: nowMs - 60 * 60 * 1000,
    notAfter: nowMs + LEAF_LIFETIME_MS,
    subjectKey: leafPair.publicKey,
    issuerKey: authority.privateKey,
    extensions: [
      derExtension('2.5.29.19', true, derSeq()),
      derExtension('2.5.29.15', true, derBits(Buffer.from([0x80]), 7)),
      derExtension('2.5.29.37', false, derSeq(derOid('1.3.6.1.5.5.7.3.1'))),
      derExtension('2.5.29.17', false, encodeSanExtension(names)),
      derExtension('2.5.29.14', false, derNode(TAG_OCTET_STRING, leafSki)),
      derExtension('2.5.29.35', false, derSeq(derNode(0x80, authority.ski))),
    ],
  });
  const keyPem = leafPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  if (leafCertPath && leafKeyPath && authorityDir) {
    mkdirSync(authorityDir, { recursive: true });
    writeFileSync(leafKeyPath, keyPem, { encoding: 'utf8', mode: 0o600 });
    writeFileSync(leafCertPath, certPem, 'utf8');
  }
  return { caPem, certPem, keyPem };
}
