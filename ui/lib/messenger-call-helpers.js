// Pure helpers for Messenger calling UI state, labels, expiry, DTMF and tab claims.
const DAY_MS = 24 * 60 * 60 * 1000;
const DECLINED_REASONS = new Set(['rejected', 'Ignore_Call', 'declined']);
const NO_ANSWER_REASONS = new Set([
  'no_answer', 'No_Answer_Timeout', 'Incoming_Timeout', 'Inactive_Timeout',
]);
const FAILED_REASONS = new Set([
  'failed', 'WebRTC_Error', 'Client_Error', 'Connection_Dropped',
  'Signaling_Message_Failed', 'Microphone_Permission_Denied',
  'Camera_Permission_Denied', 'No_Permission', 'Version_Unsupported',
]);

export const DTMF_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];
export const DTMF_DURATION_MS = 500;
export const DTMF_GAP_MS = 100;

export function messengerHeaderCallState(callState, hasContact) {
  if (!hasContact) {
    return { visible: false, enabled: false, reasonKey: 'mcall.reason.no_contact' };
  }
  if (!callState) {
    return { visible: true, enabled: false, reasonKey: 'mcall.reason.unavailable' };
  }
  if (callState.icon_enabled === false) {
    return { visible: false, enabled: false, reasonKey: 'mcall.reason.icon_hidden' };
  }
  if (callState.can_call) {
    return { visible: true, enabled: true, reasonKey: '' };
  }
  const r = String(callState.reason || '').trim();
  const known = new Set([
    'feature_disabled', 'country_unsupported', 'audio_disabled',
    'icon_hidden', 'outside_call_hours',
  ]);
  return {
    visible: true,
    enabled: false,
    reasonKey: known.has(r) ? `mcall.reason.${r}` : 'mcall.reason.unavailable',
  };
}

export function messengerEndReasonKey(call) {
  if (!call) return 'mcall.end.ended';
  const reason = String(call.end_reason || '').trim();
  if (NO_ANSWER_REASONS.has(reason)) return 'mcall.end.noAnswer';
  if (DECLINED_REASONS.has(reason)) return 'mcall.end.declined';
  if (FAILED_REASONS.has(reason)) return 'mcall.end.failed';
  if (call.media === false && reason !== 'Hangup_Call' && call.answered_at !== null) {
    return 'mcall.end.noMedia';
  }
  if (reason === 'no_media') return 'mcall.end.noMedia';
  return 'mcall.end.ended';
}

export function isCallLineDeclined(callInfo) {
  if (!callInfo) return false;
  return DECLINED_REASONS.has(String(callInfo.end_reason || '').trim());
}

export function callLineLabelKey(callInfo) {
  const video = Boolean(callInfo?.video);
  if (isCallLineDeclined(callInfo)) {
    return video ? 'mcall.line.declinedVideo' : 'mcall.line.declinedVoice';
  }
  if (callInfo?.missed) {
    return video ? 'mcall.line.missedVideo' : 'mcall.line.missedVoice';
  }
  return video ? 'mcall.line.video' : 'mcall.line.voice';
}

export function isCallPromptExpired(tpl, msgAtMs, nowMs) {
  if (!tpl || !Number.isFinite(msgAtMs) || !Number.isFinite(nowMs)) return false;
  const days = Number(tpl.ttl_days);
  if (!Number.isFinite(days) || days <= 0) return false;
  return nowMs > msgAtMs + days * DAY_MS;
}

export function isAudioCallButtonExpired(button, msgAtMs, nowMs) {
  if (!button || !Number.isFinite(msgAtMs) || !Number.isFinite(nowMs)) return false;
  const days = Number(button.expires_in_days);
  if (!Number.isFinite(days) || days <= 0) return false;
  return nowMs > msgAtMs + days * DAY_MS;
}

export function isValidDtmfTone(tone) {
  const s = String(tone || '');
  return s.length === 1 && DTMF_KEYS.includes(s);
}

export function sdpHasVideoSection(sdp) {
  return typeof sdp === 'string' && /(?:^|\r?\n)m=video\s+\d+/i.test(sdp);
}

export function pruneTabClaims(claims, nowMs, ttlMs = 30_000) {
  const out = {};
  if (!claims || typeof claims !== 'object') return out;
  for (const [reqId, entry] of Object.entries(claims)) {
    if (entry && typeof entry.at === 'number' && nowMs - entry.at < ttlMs) {
      out[reqId] = entry;
    }
  }
  return out;
}

export function canClaimSdpRequest(claims, requestId, tabId, nowMs, ttlMs = 30_000) {
  if (!requestId || !tabId) return false;
  const active = pruneTabClaims(claims, nowMs, ttlMs);
  const existing = active[requestId];
  return !existing || existing.tab === tabId;
}

function splitSdpSections(sdp) {
  const lines = String(sdp || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter(Boolean);
  const session = [];
  const media = [];
  let current = null;
  for (const line of lines) {
    if (line.startsWith('m=')) {
      current = [line];
      media.push(current);
    } else if (current) {
      current.push(line);
    } else {
      session.push(line);
    }
  }
  return { session, media };
}

function invertDirection(dir) {
  if (dir === 'sendonly') return 'recvonly';
  if (dir === 'recvonly') return 'sendonly';
  if (dir === 'inactive') return 'inactive';
  return 'sendrecv';
}

// Derives a valid RFC 3264 SDP answer for a browser-generated renegotiation offer
// by reusing the remote peer's existing ICE/DTLS transport and candidates.
export function deriveRemoteAnswerFromOffer(localOfferSdp, lastRemoteSdp) {
  if (!localOfferSdp || !lastRemoteSdp) return '';
  const offer = splitSdpSections(localOfferSdp);
  const remote = splitSdpSections(lastRemoteSdp);
  if (offer.media.length === 0 || remote.media.length === 0) return '';

  const remoteAll = [...remote.session, ...remote.media[0]];
  const pickFirst = (arr, prefix) => arr.find((l) => l.startsWith(prefix)) || '';
  const iceUfrag = pickFirst(remoteAll, 'a=ice-ufrag:');
  const icePwd = pickFirst(remoteAll, 'a=ice-pwd:');
  const iceOptions = pickFirst(remoteAll, 'a=ice-options:');
  const fingerprints = remoteAll.filter((l) => l.startsWith('a=fingerprint:'));
  const candidates = remote.media[0].filter((l) => l.startsWith('a=candidate:'));
  const remoteOrigin = pickFirst(remote.session, 'o=');
  const originParts = remoteOrigin.split(/\s+/);
  const sessId = originParts[1] || '1';
  const prevVer = Number.parseInt(originParts[2] || '1', 10);
  const nextVer = Number.isFinite(prevVer) ? prevVer + 1 : 2;
  const remoteConn = pickFirst(remote.media[0], 'c=') || pickFirst(remote.session, 'c=') || 'c=IN IP4 0.0.0.0';

  if (!iceUfrag || !icePwd || fingerprints.length === 0) return '';

  const mids = offer.media.map((sec, i) => {
    const mLine = pickFirst(sec, 'a=mid:');
    return mLine ? mLine.slice(6).trim() : String(i);
  });

  const out = [
    'v=0',
    `o=- ${sessId} ${nextVer} IN IP4 127.0.0.1`,
    's=-',
    't=0 0',
    `a=group:BUNDLE ${mids.join(' ')}`,
    'a=msid-semantic: WMS',
  ];
  if (offer.session.includes('a=extmap-allow-mixed')) out.push('a=extmap-allow-mixed');

  offer.media.forEach((sec, idx) => {
    const mLine = sec[0];
    const offerSetup = (pickFirst(sec, 'a=setup:').slice(8) || 'actpass').trim();
    const answerSetup = offerSetup === 'passive' ? 'active' : 'passive';
    const mid = mids[idx];
    const rawDir = sec.find((l) => /^a=(sendrecv|sendonly|recvonly|inactive)$/.test(l)) || 'a=sendrecv';
    const answerDir = `a=${invertDirection(rawDir.slice(2))}`;

    out.push(mLine, remoteConn, iceUfrag, icePwd);
    if (iceOptions) out.push(iceOptions);
    for (const fp of fingerprints) out.push(fp);
    if (idx === 0) {
      for (const c of candidates) out.push(c);
    }
    out.push(`a=setup:${answerSetup}`, `a=mid:${mid}`, answerDir);
    if (sec.includes('a=rtcp-mux')) out.push('a=rtcp-mux');
    if (sec.includes('a=rtcp-rsize')) out.push('a=rtcp-rsize');
    for (const l of sec) {
      if (
        l.startsWith('a=extmap:')
        || l.startsWith('a=rtpmap:')
        || l.startsWith('a=rtcp-fb:')
        || l.startsWith('a=fmtp:')
      ) {
        out.push(l);
      }
    }
  });

  return `${out.join('\r\n')}\r\n`;
}
