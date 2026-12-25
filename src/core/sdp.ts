// Shared RFC 4566 / RFC 8866 SDP validation, normalization, and fallback answer synthesis.
import { createHash } from 'node:crypto';
import { GraphError } from './errors.ts';

export type SdpType = 'offer' | 'answer';

export interface SdpValidationOptions {
  maxBytes?: number;
  requireCandidates?: boolean;
  stripTrickle?: boolean;
  ensureDtmf8000?: boolean;
  stripDtmf48000?: boolean;
  requireBundle?: boolean;
  onError?: (details: string) => never;
}

interface ParsedMediaSection {
  kind: string;
  headerIndex: number;
  headerLine: string;
  transport: string;
  payloadTypes: string[];
  endIndex: number;
}

const DEFAULT_MAX_SDP_BYTES = 64 * 1024;
const SHA256_FP_RE = /^a=fingerprint:sha-256\s+([0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){31})$/;
const RTPMAP_RE = /^a=rtpmap:(\d+)\s+([^/\s]+)\/(\d+)(?:\/(\d+))?$/i;
const CANDIDATE_RE = /^a=candidate:\S+\s+\d+\s+(?:udp|tcp)\s+\d+\s+\S+\s+\d+\s+typ\s+\S+/i;

function defaultFailSdp(details: string): never {
  throw new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message: '(#100) Invalid SDP',
    errorData: { details },
  });
}

function splitLines(sdp: string): string[] {
  return sdp.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
}

function parseMediaSections(lines: readonly string[]): ParsedMediaSection[] {
  const sections: ParsedMediaSection[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (!line.startsWith('m=')) continue;
    const parts = line.split(/\s+/);
    const kind = (parts[0] ?? '').slice(2).toLowerCase();
    sections.push({
      kind,
      headerIndex: i,
      headerLine: line,
      transport: parts[2] ?? '',
      payloadTypes: parts.slice(3),
      endIndex: lines.length,
    });
  }
  for (let i = 0; i < sections.length - 1; i += 1) {
    const cur = sections[i];
    const next = sections[i + 1];
    if (cur && next) cur.endIndex = next.headerIndex;
  }
  return sections;
}

function findAudioSection(lines: readonly string[]): ParsedMediaSection | null {
  return parseMediaSections(lines).find((s) => s.kind === 'audio') ?? null;
}

function validateRequiredSessionLines(lines: readonly string[], fail: (details: string) => never): void {
  if (!lines.some((l) => l === 'v=0')) fail('SDP must contain v=0 per RFC 8866.');
  if (!lines.some((l) => l.startsWith('o='))) fail('SDP must contain an origin (o=) line per RFC 8866.');
  if (!lines.some((l) => l.startsWith('s='))) fail('SDP must contain a session name (s=) line per RFC 8866.');
  if (!lines.some((l) => l.startsWith('t='))) fail('SDP must contain a timing (t=) line per RFC 8866.');
}

function validateSetupRole(lines: readonly string[], sdpType: SdpType, fail: (details: string) => never): void {
  const setupLine = lines.find((l) => l.startsWith('a=setup:'));
  if (!setupLine) fail('SDP must contain a=setup attribute for DTLS role negotiation.');
  const role = setupLine.slice('a=setup:'.length).trim().toLowerCase();
  if (role !== 'actpass' && role !== 'active' && role !== 'passive') {
    fail(`Invalid a=setup role '${role}'. Expected actpass, active, or passive.`);
  }
  if (sdpType === 'offer' && role !== 'actpass') {
    fail(`SDP offer must use a=setup:actpass (got '${role}').`);
  }
  if (sdpType === 'answer' && role !== 'active' && role !== 'passive') {
    fail(`SDP answer must use a=setup:active or a=setup:passive (got '${role}').`);
  }
}

function validateIceAndFingerprint(
  lines: readonly string[],
  requireCandidates: boolean,
  fail: (details: string) => never,
): void {
  const ufrag = lines.find((l) => l.startsWith('a=ice-ufrag:'));
  const pwd = lines.find((l) => l.startsWith('a=ice-pwd:'));
  if (!ufrag || ufrag.slice('a=ice-ufrag:'.length).trim().length === 0) {
    fail('SDP must contain a non-empty a=ice-ufrag attribute.');
  }
  if (!pwd || pwd.slice('a=ice-pwd:'.length).trim().length === 0) {
    fail('SDP must contain a non-empty a=ice-pwd attribute.');
  }
  const fp = lines.find((l) => l.startsWith('a=fingerprint:'));
  if (!fp) {
    fail('SDP must contain a=fingerprint:sha-256 for DTLS-SRTP.');
  }
  if (!SHA256_FP_RE.test(fp)) {
    fail('SDP DTLS fingerprint must use sha-256 with 32 colon-separated hex bytes.');
  }
  const candidates = lines.filter((l) => l.startsWith('a=candidate:'));
  if (requireCandidates && candidates.length === 0) {
    fail('SDP must include ICE candidates in the body (trickle ICE is not supported).');
  }
  for (const cand of candidates) {
    if (!CANDIDATE_RE.test(cand)) {
      fail(`Invalid ICE candidate line: ${cand}`);
    }
  }
}

function pickFreePayloadType(used: Set<string>): string {
  if (!used.has('126')) return '126';
  for (let pt = 96; pt <= 127; pt += 1) {
    const key = String(pt);
    if (!used.has(key)) return key;
  }
  return '126';
}

function findNextMediaIndex(lines: readonly string[], start: number): number {
  for (let i = start; i < lines.length; i += 1) {
    if ((lines[i] ?? '').startsWith('m=')) return i;
  }
  return lines.length;
}

function normalizeAudioAttributes(
  lines: string[],
  section: ParsedMediaSection,
  opts: {
    stripTrickle: boolean;
    ensureDtmf8000: boolean;
    stripDtmf48000: boolean;
  },
  fail: (details: string) => never,
): string[] {
  const removedPts = new Set<string>();
  let hasOpus = false;
  let hasDtmf8000 = false;
  let hasRtcpMux = false;
  const usedPts = new Set<string>(section.payloadTypes);

  for (let i = section.headerIndex + 1; i < section.endIndex; i += 1) {
    const line = lines[i] ?? '';
    if (line === 'a=rtcp-mux') hasRtcpMux = true;
    const rtpmap = RTPMAP_RE.exec(line);
    if (!rtpmap) continue;
    const pt = rtpmap[1] ?? '';
    const codec = (rtpmap[2] ?? '').toLowerCase();
    const rate = rtpmap[3] ?? '';
    const channels = rtpmap[4];
    if (codec === 'opus' && rate === '48000' && (channels === undefined || channels === '2')) {
      hasOpus = true;
    } else if (codec === 'telephone-event' && rate === '8000') {
      hasDtmf8000 = true;
    } else if (opts.stripDtmf48000 && codec === 'telephone-event' && rate === '48000') {
      removedPts.add(pt);
    }
  }

  if (!hasOpus) {
    fail('SDP audio section must include the Opus codec (opus/48000/2).');
  }

  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (opts.stripTrickle && line.startsWith('a=ice-options:')) {
      const tokens = line.slice('a=ice-options:'.length).split(/\s+/).filter((t) => t.length > 0 && t.toLowerCase() !== 'trickle');
      if (tokens.length > 0) {
        out.push(`a=ice-options:${tokens.join(' ')}`);
      }
      continue;
    }
    if (opts.stripTrickle && line === 'a=end-of-candidates') continue;
    if (line.startsWith('a=fingerprint:sha-256 ')) {
      out.push(`a=fingerprint:sha-256 ${line.slice('a=fingerprint:sha-256 '.length).toUpperCase()}`);
      continue;
    }
    if (i === section.headerIndex) {
      const parts = line.split(/\s+/);
      const keptPts = section.payloadTypes.filter((pt) => !removedPts.has(pt));
      if (opts.ensureDtmf8000 && !hasDtmf8000) {
        keptPts.push(pickFreePayloadType(usedPts));
      }
      out.push(`${parts[0]} ${parts[1]} ${parts[2]} ${keptPts.join(' ')}`);
      continue;
    }
    const fmtp = /^a=fmtp:(\d+)\s/.exec(line);
    const rtpmap = RTPMAP_RE.exec(line);
    const rtcpFb = /^a=rtcp-fb:(\d+)\s/.exec(line);
    const pt = rtpmap?.[1] ?? fmtp?.[1] ?? rtcpFb?.[1];
    if (pt && removedPts.has(pt)) continue;
    out.push(line);
  }

  const insertions: string[] = [];
  if (!hasRtcpMux) insertions.push('a=rtcp-mux');
  if (opts.ensureDtmf8000 && !hasDtmf8000) {
    const dtmfPt = pickFreePayloadType(usedPts);
    insertions.push(`a=rtpmap:${dtmfPt} telephone-event/8000`);
  }
  if (insertions.length > 0) {
    const insertAt = out.findIndex((l) => l.startsWith('m=audio '));
    const afterAudio = insertAt >= 0 ? findNextMediaIndex(out, insertAt + 1) : out.length;
    out.splice(afterAudio, 0, ...insertions);
  }
  return out;
}

export function validateAndNormalizeSdp(
  rawSdp: unknown,
  sdpType: SdpType,
  options: SdpValidationOptions = {},
): string {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_SDP_BYTES;
  const requireCandidates = options.requireCandidates ?? true;
  const stripTrickle = options.stripTrickle ?? true;
  const ensureDtmf8000 = options.ensureDtmf8000 ?? true;
  const stripDtmf48000 = options.stripDtmf48000 ?? true;
  const requireBundle = options.requireBundle ?? false;
  const fail = options.onError ?? defaultFailSdp;

  if (typeof rawSdp !== 'string' || rawSdp.trim().length === 0) {
    throw fail('session.sdp must be a non-empty RFC 8866 SDP string.');
  }
  const sdpStr: string = rawSdp;
  if (Buffer.byteLength(sdpStr, 'utf8') > maxBytes) {
    throw fail(`SDP exceeds maximum size of ${maxBytes} bytes.`);
  }
  const lines = splitLines(sdpStr);
  validateRequiredSessionLines(lines, fail);

  const audio = findAudioSection(lines);
  if (!audio) {
    throw fail('SDP must contain an m=audio media section.');
  }
  if (audio.transport !== 'UDP/TLS/RTP/SAVPF') {
    throw fail(`Unsupported audio transport '${audio.transport}'. Expected UDP/TLS/RTP/SAVPF.`);
  }
  if (audio.payloadTypes.length === 0) {
    throw fail('SDP m=audio line must list at least one payload type.');
  }
  if (requireBundle && !lines.some((l) => /^a=group:BUNDLE\b/i.test(l))) {
    throw fail('SDP offer must include a=group:BUNDLE.');
  }

  validateIceAndFingerprint(lines, requireCandidates, fail);
  validateSetupRole(lines, sdpType, fail);

  const normalizedLines = normalizeAudioAttributes(
    lines,
    audio,
    { stripTrickle, ensureDtmf8000, stripDtmf48000 },
    fail,
  );
  return `${normalizedLines.join('\r\n')}\r\n`;
}

export function sdpsMatch(a: string, b: string): boolean {
  return a.replace(/\r\n/g, '\n').trim() === b.replace(/\r\n/g, '\n').trim();
}

export function sdpHasVideo(sdp: string): boolean {
  return splitLines(sdp).some((l) => l.startsWith('m=video '));
}

/** Synthesizes a formally valid RFC 4566/8866 SDP answer from an offer when no WebRTC browser answers in time. */
export function synthesizeFallbackSdpAnswer(offerSdp: string): string {
  const lines = splitLines(offerSdp);
  const sections = parseMediaSections(lines);
  const digest = createHash('sha256').update(offerSdp).digest();
  const fingerprint = [...digest].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(':');
  const ufrag = digest.subarray(0, 6).toString('base64url').replace(/[^A-Za-z0-9]/g, 'A').slice(0, 8) || 'simufrag';
  const pwd = digest.subarray(6, 24).toString('base64url').replace(/[^A-Za-z0-9]/g, 'B').padEnd(22, 'x').slice(0, 24);
  const originLine = lines.find((l) => l.startsWith('o=')) ?? 'o=- 1 2 IN IP4 127.0.0.1';
  const mids: string[] = [];
  const mediaBlocks: string[] = [];

  for (let idx = 0; idx < sections.length; idx += 1) {
    const section = sections[idx];
    if (!section) continue;
    const body = lines.slice(section.headerIndex + 1, section.endIndex);
    const midLine = body.find((l) => l.startsWith('a=mid:'));
    const mid = midLine ? midLine.slice('a=mid:'.length).trim() : String(idx);
    mids.push(mid);
    const chosen = section.payloadTypes[0] ?? '111';
    const rtpmapLine = body.find((l) => l.startsWith(`a=rtpmap:${chosen} `))
      ?? (section.kind === 'audio' ? `a=rtpmap:${chosen} opus/48000/2` : `a=rtpmap:${chosen} VP8/90000`);
    const msidLine = body.find((l) => l.startsWith('a=msid:'));
    mediaBlocks.push(
      `m=${section.kind} 9 ${section.transport || 'UDP/TLS/RTP/SAVPF'} ${chosen}`,
      'c=IN IP4 127.0.0.1',
      'a=rtcp:9 IN IP4 127.0.0.1',
      'a=candidate:1 1 udp 2122260223 127.0.0.1 9 typ host generation 0',
      `a=ice-ufrag:${ufrag}`,
      `a=ice-pwd:${pwd}`,
      `a=fingerprint:sha-256 ${fingerprint}`,
      'a=setup:passive',
      `a=mid:${mid}`,
      'a=sendrecv',
      ...(msidLine ? [msidLine] : []),
      'a=rtcp-mux',
      rtpmapLine,
    );
  }

  const out = [
    'v=0',
    originLine.replace(/(\s+)(\d+)(\s+IN\s+)/, (_m, a: string, v: string, b: string) => `${a}${Number.parseInt(v, 10) + 1}${b}`),
    's=-',
    't=0 0',
    ...(mids.length > 0 ? [`a=group:BUNDLE ${mids.join(' ')}`] : []),
    'a=msid-semantic: WMS',
    'a=ice-lite',
    ...mediaBlocks,
  ];
  return `${out.join('\r\n')}\r\n`;
}
