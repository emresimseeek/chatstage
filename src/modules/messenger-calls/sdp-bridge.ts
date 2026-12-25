// Bounded waiter queue linking Graph HTTP call requests to browser WebRTC SDP answers.
// Waiting requests never hold a lock and complete immediately on answer, cancel, disconnect, or timeout.
import { synthesizeFallbackSdpAnswer } from '../../core/sdp.ts';
import type { SimContext } from '../../core/types.ts';
import {
  MAX_PENDING_SDP_WAITERS,
  SDP_WAIT_TIMEOUT_MS,
  type PendingSdpKind,
  type StoredMessengerCall,
} from './types.ts';

export interface SdpAnswerResult {
  sdp: string;
  sdp_renegotiation?: string;
  media: boolean;
}

interface PendingWaiter {
  requestId: string;
  callId: string;
  kind: PendingSdpKind;
  offerSdp: string;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: SdpAnswerResult) => void;
  settled: boolean;
}

const waitersByRequest = new Map<string, PendingWaiter>();
const waitersByCall = new Map<string, Set<string>>();

function removeWaiter(waiter: PendingWaiter): void {
  clearTimeout(waiter.timer);
  waitersByRequest.delete(waiter.requestId);
  const set = waitersByCall.get(waiter.callId);
  if (set) {
    set.delete(waiter.requestId);
    if (set.size === 0) waitersByCall.delete(waiter.callId);
  }
}

function settleWaiter(waiter: PendingWaiter, result: SdpAnswerResult): boolean {
  if (waiter.settled) return false;
  waiter.settled = true;
  removeWaiter(waiter);
  waiter.resolve(result);
  return true;
}

export function canAcceptWaiter(): boolean {
  return waitersByRequest.size < MAX_PENDING_SDP_WAITERS;
}

export function waitForBrowserSdpAnswer(
  ctx: SimContext,
  call: StoredMessengerCall,
  kind: PendingSdpKind,
  offerSdp: string,
  onStart?: (requestId: string) => void,
  timeoutMs = SDP_WAIT_TIMEOUT_MS,
): { requestId: string; promise: Promise<SdpAnswerResult>; cancel: () => void } {
  const requestId = `sdp_${ctx.ids.nextId()}`;
  const fallback = (): SdpAnswerResult => ({
    sdp: synthesizeFallbackSdpAnswer(offerSdp),
    media: false,
  });

  if (!canAcceptWaiter()) {
    onStart?.(requestId);
    return {
      requestId,
      promise: Promise.resolve(fallback()),
      cancel: () => {},
    };
  }

  let cancelFn = () => {};
  const promise = new Promise<SdpAnswerResult>((resolve) => {
    const waiter: PendingWaiter = {
      requestId,
      callId: call.id,
      kind,
      offerSdp,
      timer: setTimeout(() => {
        settleWaiter(waiter, fallback());
      }, timeoutMs),
      resolve,
      settled: false,
    };
    waiter.timer.unref?.();
    waitersByRequest.set(requestId, waiter);
    let set = waitersByCall.get(call.id);
    if (!set) {
      set = new Set<string>();
      waitersByCall.set(call.id, set);
    }
    set.add(requestId);
    cancelFn = () => {
      settleWaiter(waiter, fallback());
    };
    onStart?.(requestId);
  });

  return { requestId, promise, cancel: cancelFn };
}

export function resolveBrowserSdpAnswer(
  callId: string,
  requestId: string,
  sdp: string,
  sdpRenegotiation?: string,
): boolean {
  const waiter = waitersByRequest.get(requestId);
  if (!waiter || waiter.callId !== callId) return false;
  return settleWaiter(waiter, {
    sdp,
    ...(sdpRenegotiation ? { sdp_renegotiation: sdpRenegotiation } : {}),
    media: true,
  });
}

export function cancelPendingWaitersForCall(callId: string): void {
  const set = waitersByCall.get(callId);
  if (!set) return;
  for (const reqId of [...set]) {
    const waiter = waitersByRequest.get(reqId);
    if (!waiter) continue;
    settleWaiter(waiter, {
      sdp: synthesizeFallbackSdpAnswer(waiter.offerSdp),
      media: false,
    });
  }
}

export function hasPendingWaiter(callId: string, requestId: string): boolean {
  const waiter = waitersByRequest.get(requestId);
  return waiter !== undefined && waiter.callId === callId && !waiter.settled;
}
