// Controllable clock source so tests never sleep and timestamps stay deterministic.
export type ClockRewindListener = (nowMs: number, previousMs: number) => void;

export interface Clock {
  nowMs(): number;
  nowSeconds(): number;
  nowIso(): string;
  advanceMs(ms: number): void;
  setNowMs(ms: number): void;
  onRewind?(listener: ClockRewindListener): () => void;
}

/** Keeps timestamps in `(cutoffMs, nowMs]` (or `[cutoffMs, nowMs]` when inclusive), dropping future entries. */
export function pruneWindowTimestamps(
  timestamps: readonly number[],
  cutoffMs: number,
  nowMs: number,
  inclusiveCutoff = false,
): number[] {
  return timestamps.filter((ts) => Number.isFinite(ts) && ts <= nowMs && (inclusiveCutoff ? ts >= cutoffMs : ts > cutoffMs));
}

/** Returns a window end capped to at most `durationMs` from `nowMs` if opened in the future. */
export function cappedWindowEnd(openedAtMs: number, durationMs: number, nowMs: number): number {
  return Math.min(openedAtMs, nowMs) + durationMs;
}

function notifyRewind(listeners: Set<ClockRewindListener>, nowMs: number, prevMs: number): void {
  if (nowMs >= prevMs) return;
  for (const listener of listeners) listener(nowMs, prevMs);
}

export class SystemClock implements Clock {
  #offsetMs = 0;
  readonly #rewindListeners = new Set<ClockRewindListener>();

  nowMs(): number {
    return Date.now() + this.#offsetMs;
  }

  nowSeconds(): number {
    return Math.floor(this.nowMs() / 1000);
  }

  nowIso(): string {
    return new Date(this.nowMs()).toISOString().replace(/\.\d{3}Z$/, '+0000');
  }

  advanceMs(ms: number): void {
    const prev = this.nowMs();
    this.#offsetMs += ms;
    notifyRewind(this.#rewindListeners, this.nowMs(), prev);
  }

  setNowMs(ms: number): void {
    const prev = this.nowMs();
    this.#offsetMs = ms - Date.now();
    notifyRewind(this.#rewindListeners, this.nowMs(), prev);
  }

  onRewind(listener: ClockRewindListener): () => void {
    this.#rewindListeners.add(listener);
    return () => { this.#rewindListeners.delete(listener); };
  }
}

export class FakeClock implements Clock {
  #nowMs: number;
  readonly #rewindListeners = new Set<ClockRewindListener>();

  constructor(initialMs = Date.UTC(2026, 0, 1, 12, 0, 0)) {
    this.#nowMs = initialMs;
  }

  nowMs(): number {
    return this.#nowMs;
  }

  nowSeconds(): number {
    return Math.floor(this.#nowMs / 1000);
  }

  nowIso(): string {
    return new Date(this.#nowMs).toISOString().replace(/\.\d{3}Z$/, '+0000');
  }

  advanceMs(ms: number): void {
    if (!Number.isFinite(ms)) {
      throw new Error(`Invalid clock advance: ${String(ms)}`);
    }
    const prev = this.#nowMs;
    this.#nowMs += ms;
    notifyRewind(this.#rewindListeners, this.#nowMs, prev);
  }

  setNowMs(ms: number): void {
    if (!Number.isFinite(ms)) {
      throw new Error(`Invalid clock time: ${String(ms)}`);
    }
    const prev = this.#nowMs;
    this.#nowMs = ms;
    notifyRewind(this.#rewindListeners, this.#nowMs, prev);
  }

  onRewind(listener: ClockRewindListener): () => void {
    this.#rewindListeners.add(listener);
    return () => { this.#rewindListeners.delete(listener); };
  }
}
