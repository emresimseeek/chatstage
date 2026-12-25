// Controllable clock source so tests never sleep and timestamps stay deterministic.
export interface Clock {
  nowMs(): number;
  nowSeconds(): number;
  nowIso(): string;
  advanceMs(ms: number): void;
  setNowMs(ms: number): void;
}

export class SystemClock implements Clock {
  #offsetMs = 0;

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
    this.#offsetMs += ms;
  }

  setNowMs(ms: number): void {
    this.#offsetMs = ms - Date.now();
  }
}

export class FakeClock implements Clock {
  #nowMs: number;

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
    this.#nowMs += ms;
  }

  setNowMs(ms: number): void {
    if (!Number.isFinite(ms)) {
      throw new Error(`Invalid clock time: ${String(ms)}`);
    }
    this.#nowMs = ms;
  }
}
