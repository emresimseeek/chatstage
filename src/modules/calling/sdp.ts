// RFC 8866 SDP validation and normalization for WhatsApp Business Calling.
// docs: business-messaging/whatsapp/calling/reference.md#sdp-overview-and-sample-sdp-structures
// docs: business-messaging/whatsapp/calling/user-initiated-calls.md#dtmf-clock-rate
import { MAX_SDP_BYTES, callingError } from './types.ts';

export type SdpType = 'offer' | 'answer';

interface ParsedAudioSection {
  headerIndex: number;
  headerLine: string;
  transport: string;
  payloadTypes: string[];
  endIndex: number;
}

const SHA256_FP_RE = /^a=fingerprint:sha-256\s+([0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){31})$/;
const RTPMAP_RE = /^a=rtpmap:(\d+)\s+([^/\s]+)\/(\d+)(?:\/(\d+))?$/i;
const CANDIDATE_RE = /^a=candidate:\S+\s+\d+\s+(?:udp|tcp)\s+\d+\s+\S+\s+\d+\s+typ\s+\S+/i;

function splitLines(sdp: string): string[] {
  return sdp.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
}

function findAudioSection(lines: readonly string[]): ParsedAudioSection | null {
  let headerIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if ((lines[i] ?? '').startsWith('m=audio ')) {
      headerIndex = i;
      break;
    }
  }
  if (headerIndex < 0) return null;
  let endIndex = lines.length;
  for (let i = headerIndex + 1; i < lines.length; i += 1) {
    if ((lines[i] ?? '').startsWith('m=')) {
      endIndex = i;
      break;
    }
  }
  const headerLine = lines[headerIndex] ?? '';
  const parts = headerLine.split(/\s+/);
  const transport = parts[2] ?? '';
  const payloadTypes = parts.slice(3);
  return { headerIndex, headerLine, transport, payloadTypes, endIndex };
}

function failSdp(details: string): never {
  throw callingError(400, 100, '(#100) Invalid SDP', details);
}

function validateRequiredSessionLines(lines: readonly string[]): void {
  const hasV0 = lines.some((l) => l === 'v=0');
  const hasOrigin = lines.some((l) => l.startsWith('o='));
  const hasSessionName = lines.some((l) => l.startsWith('s='));
  const hasTiming = lines.some((l) => l.startsWith('t='));
  if (!hasV0) failSdp('SDP must contain v=0 per RFC 8866.');
  if (!hasOrigin) failSdp('SDP must contain an origin (o=) line per RFC 8866.');
  if (!hasSessionName) failSdp('SDP must contain a session name (s=) line per RFC 8866.');
  if (!hasTiming) failSdp('SDP must contain a timing (t=) line per RFC 8866.');
}

function validateSetupRole(lines: readonly string[], sdpType: SdpType): void {
  const setupLine = lines.find((l) => l.startsWith('a=setup:'));
  if (!setupLine) failSdp('SDP must contain a=setup attribute for DTLS role negotiation.');
  const role = setupLine.slice('a=setup:'.length).trim().toLowerCase();
  if (role !== 'actpass' && role !== 'active' && role !== 'passive') {
    failSdp(`Invalid a=setup role '${role}'. Expected actpass, active, or passive.`);
  }
  if (sdpType === 'offer' && role !== 'actpass') {
    failSdp(`SDP offer must use a=setup:actpass (got '${role}').`);
  }
  if (sdpType === 'answer' && role !== 'active' && role !== 'passive') {
    failSdp(`SDP answer must use a=setup:active or a=setup:passive (got '${role}').`);
  }
}

function validateIceAndFingerprint(lines: readonly string[]): void {
  const ufrag = lines.find((l) => l.startsWith('a=ice-ufrag:'));
  const pwd = lines.find((l) => l.startsWith('a=ice-pwd:'));
  if (!ufrag || ufrag.slice('a=ice-ufrag:'.length).trim().length === 0) {
    failSdp('SDP must contain a non-empty a=ice-ufrag attribute.');
  }
  if (!pwd || pwd.slice('a=ice-pwd:'.length).trim().length === 0) {
    failSdp('SDP must contain a non-empty a=ice-pwd attribute.');
  }
  const fp = lines.find((l) => l.startsWith('a=fingerprint:'));
  if (!fp) {
    failSdp('SDP must contain a=fingerprint:sha-256 for DTLS-SRTP.');
  }
  if (!SHA256_FP_RE.test(fp)) {
    failSdp('SDP DTLS fingerprint must use sha-256 with 32 colon-separated hex bytes.');
  }
  const candidates = lines.filter((l) => l.startsWith('a=candidate:'));
  if (candidates.length === 0) {
    failSdp('SDP must include ICE candidates in the body (trickle ICE is not supported).');
  }
  for (const cand of candidates) {
    if (!CANDIDATE_RE.test(cand)) {
      failSdp(`Invalid ICE candidate line: ${cand}`);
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

function normalizeAudioAttributes(
  lines: string[],
  section: ParsedAudioSection,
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
    } else if (codec === 'telephone-event' && rate === '48000') {
      // docs: calling/user-initiated-calls.md ("does not support 48000 clock rate for DTMF")
      removedPts.add(pt);
    }
  }

  if (!hasOpus) {
    failSdp('SDP audio section must include the Opus codec (opus/48000/2).');
  }

  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (line.startsWith('a=ice-options:')) {
      const tokens = line.slice('a=ice-options:'.length).split(/\s+/).filter((t) => t.length > 0 && t.toLowerCase() !== 'trickle');
      if (tokens.length > 0) {
        out.push(`a=ice-options:${tokens.join(' ')}`);
      }
      continue;
    }
    if (line === 'a=end-of-candidates') continue;
    if (line.startsWith('a=fingerprint:sha-256 ')) {
      out.push(`a=fingerprint:sha-256 ${line.slice('a=fingerprint:sha-256 '.length).toUpperCase()}`);
      continue;
    }
    if (i === section.headerIndex) {
      const parts = line.split(/\s+/);
      const keptPts = section.payloadTypes.filter((pt) => !removedPts.has(pt));
      if (!hasDtmf8000) {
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
  if (!hasDtmf8000) {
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

function findNextMediaIndex(lines: readonly string[], start: number): number {
  for (let i = start; i < lines.length; i += 1) {
    if ((lines[i] ?? '').startsWith('m=')) return i;
  }
  return lines.length;
}

export function validateAndNormalizeSdp(rawSdp: unknown, sdpType: SdpType): string {
  if (typeof rawSdp !== 'string' || rawSdp.trim().length === 0) {
    failSdp('session.sdp must be a non-empty RFC 8866 SDP string.');
  }
  if (Buffer.byteLength(rawSdp, 'utf8') > MAX_SDP_BYTES) {
    failSdp(`SDP exceeds maximum size of ${MAX_SDP_BYTES} bytes.`);
  }
  const lines = splitLines(rawSdp);
  validateRequiredSessionLines(lines);

  const audio = findAudioSection(lines);
  if (!audio) {
    failSdp('SDP must contain an m=audio media section.');
  }
  if (audio.transport !== 'UDP/TLS/RTP/SAVPF') {
    failSdp(`Unsupported audio transport '${audio.transport}'. Expected UDP/TLS/RTP/SAVPF.`);
  }
  if (audio.payloadTypes.length === 0) {
    failSdp('SDP m=audio line must list at least one payload type.');
  }

  validateIceAndFingerprint(lines);
  validateSetupRole(lines, sdpType);

  const normalizedLines = normalizeAudioAttributes(lines, audio);
  return `${normalizedLines.join('\r\n')}\r\n`;
}

export function sdpsMatch(a: string, b: string): boolean {
  return a.replace(/\r\n/g, '\n').trim() === b.replace(/\r\n/g, '\n').trim();
}
