import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { uiSecurityHeaders } from '../../src/core/access.ts';
import { en } from '../../ui/i18n/en.js';
import { tr } from '../../ui/i18n/tr.js';
import { messagePreview } from '../../ui/lib/format.js';
import {
  callLineLabelKey,
  canClaimSdpRequest,
  deriveRemoteAnswerFromOffer,
  isAudioCallButtonExpired,
  isCallPromptExpired,
  isValidDtmfTone,
  messengerEndReasonKey,
  messengerHeaderCallState,
  pruneTabClaims,
  sdpHasVideoSection,
} from '../../ui/lib/messenger-call-helpers.js';

describe('messenger call ui helpers', () => {
  it('computes header call button visibility and disabled reason', () => {
    assert.deepEqual(
      messengerHeaderCallState(null, false),
      { visible: false, enabled: false, reasonKey: 'mcall.reason.no_contact' },
    );
    assert.deepEqual(
      messengerHeaderCallState({ icon_enabled: false, can_call: false, reason: 'icon_hidden' }, true),
      { visible: false, enabled: false, reasonKey: 'mcall.reason.icon_hidden' },
    );
    assert.deepEqual(
      messengerHeaderCallState({ icon_enabled: true, can_call: false, reason: 'outside_call_hours' }, true),
      { visible: true, enabled: false, reasonKey: 'mcall.reason.outside_call_hours' },
    );
    assert.deepEqual(
      messengerHeaderCallState({ icon_enabled: true, can_call: true, reason: null }, true),
      { visible: true, enabled: true, reasonKey: '' },
    );
  });

  it('maps end reasons and call line labels accurately', () => {
    assert.equal(messengerEndReasonKey({ end_reason: 'No_Answer_Timeout', answered_at: null }), 'mcall.end.noAnswer');
    assert.equal(messengerEndReasonKey({ end_reason: 'rejected', answered_at: null }), 'mcall.end.declined');
    assert.equal(messengerEndReasonKey({ end_reason: 'Hangup_Call', answered_at: 1000, media: true }), 'mcall.end.ended');
    assert.equal(messengerEndReasonKey({ end_reason: 'WebRTC_Error', answered_at: null }), 'mcall.end.failed');
    assert.equal(messengerEndReasonKey({ end_reason: 'Completed', answered_at: 1000, media: false }), 'mcall.end.noMedia');

    assert.equal(callLineLabelKey({ video: false, missed: true }), 'mcall.line.missedVoice');
    assert.equal(callLineLabelKey({ video: true, missed: true }), 'mcall.line.missedVideo');
    assert.equal(callLineLabelKey({ video: false, missed: false, end_reason: 'rejected' }), 'mcall.line.declinedVoice');
    assert.equal(callLineLabelKey({ video: true, missed: false, end_reason: 'Hangup_Call' }), 'mcall.line.video');
  });

  it('checks call_prompt and audio_call button expiry deterministically', () => {
    const start = Date.UTC(2026, 11, 1, 12, 0, 0);
    const day = 86_400_000;
    assert.equal(isCallPromptExpired({ ttl_days: 2 }, start, start + day), false);
    assert.equal(isCallPromptExpired({ ttl_days: 2 }, start, start + 3 * day), true);
    assert.equal(isCallPromptExpired({}, start, start + 30 * day), false);

    assert.equal(isAudioCallButtonExpired({ expires_in_days: 7 }, start, start + 6 * day), false);
    assert.equal(isAudioCallButtonExpired({ expires_in_days: 7 }, start, start + 8 * day), true);
    assert.equal(isAudioCallButtonExpired({ type: 'audio_call' }, start, start + 100 * day), false);
  });

  it('validates DTMF tones, SDP video detection, and single-tab claim pruning', () => {
    assert.equal(isValidDtmfTone('5'), true);
    assert.equal(isValidDtmfTone('*'), true);
    assert.equal(isValidDtmfTone('#'), true);
    assert.equal(isValidDtmfTone('A'), false);
    assert.equal(isValidDtmfTone('12'), false);

    assert.equal(sdpHasVideoSection('v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n'), false);
    assert.equal(sdpHasVideoSection('v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n'), true);

    const claims = { old: { tab: 'a', at: 100 }, live: { tab: 'b', at: 50_000 } };
    assert.deepEqual(pruneTabClaims(claims, 60_000, 30_000), { live: { tab: 'b', at: 50_000 } });
    assert.equal(canClaimSdpRequest(claims, 'live', 'a', 60_000, 30_000), false);
    assert.equal(canClaimSdpRequest(claims, 'live', 'b', 60_000, 30_000), true);
    assert.equal(canClaimSdpRequest(claims, 'old', 'a', 60_000, 30_000), true);
  });

  it('formats EN and TR chat list previews for call lines and templates', () => {
    const tEn = (k: string) => en[k] ?? k;
    const tTr = (k: string) => tr[k] ?? k;
    assert.equal(messagePreview({ type: 'call', call: { video: false, missed: true } }, tEn), 'Missed voice call');
    assert.equal(messagePreview({ type: 'call', call: { video: true, missed: true } }, tTr), 'Cevapsız görüntülü arama');
    assert.equal(messagePreview({ type: 'call', call: { video: false, missed: false, duration: 65 } }, tEn), 'Voice call (01:05)');
    assert.equal(messagePreview({ type: 'template', template: { template_type: 'calling_optin' } }, tTr), 'Arama izni isteği');
    assert.equal(messagePreview({ type: 'template', template: { template_type: 'call_prompt' } }, tEn), 'Call prompt');
  });

  it('allows microphone and camera for self in Permissions-Policy header', () => {
    const policy = uiSecurityHeaders()['Permissions-Policy'] ?? '';
    assert.match(policy, /\bmicrophone=\(self\)/);
    assert.match(policy, /\bcamera=\(self\)/);
  });

  it('derives a bundled SDP answer from a renegotiation offer reusing remote transport', () => {
    const remoteOffer = [
      'v=0',
      'o=- 12345 2 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      'a=group:BUNDLE 0',
      'm=audio 9 UDP/TLS/RTP/SAVPF 111',
      'c=IN IP4 127.0.0.1',
      'a=ice-ufrag:remu',
      'a=ice-pwd:remotepassword1234567890',
      'a=fingerprint:sha-256 AA:BB:CC',
      'a=candidate:1 1 udp 2122260224 127.0.0.1 50000 typ host',
      'a=setup:actpass',
      'a=mid:0',
      'a=sendrecv',
      'a=rtcp-mux',
      'a=rtpmap:111 opus/48000/2',
      '',
    ].join('\r\n');
    const localOffer = [
      'v=0',
      'o=- 99999 3 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      'a=group:BUNDLE 0 1',
      'm=audio 9 UDP/TLS/RTP/SAVPF 111',
      'a=mid:0',
      'a=setup:actpass',
      'a=sendrecv',
      'a=rtcp-mux',
      'a=rtpmap:111 opus/48000/2',
      'm=video 9 UDP/TLS/RTP/SAVPF 96',
      'a=mid:1',
      'a=setup:actpass',
      'a=sendonly',
      'a=rtcp-mux',
      'a=rtpmap:96 VP8/90000',
      '',
    ].join('\r\n');
    const answer = deriveRemoteAnswerFromOffer(localOffer, remoteOffer);
    assert.match(answer, /o=- 12345 3 IN IP4 127\.0\.0\.1/);
    assert.match(answer, /a=group:BUNDLE 0 1/);
    assert.match(answer, /a=ice-ufrag:remu/);
    assert.match(answer, /a=ice-pwd:remotepassword1234567890/);
    assert.match(answer, /a=fingerprint:sha-256 AA:BB:CC/);
    assert.match(answer, /a=candidate:1 1 udp 2122260224 127\.0\.0\.1 50000 typ host/);
    assert.match(answer, /m=video 9 UDP\/TLS\/RTP\/SAVPF 96/);
    assert.match(answer, /a=mid:1\r\na=recvonly/);
    assert.match(answer, /a=setup:passive/);
    assert.match(answer, /a=rtpmap:96 VP8\/90000/);
  });
});
