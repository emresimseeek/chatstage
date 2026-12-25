// Controllable ID generator for Graph object IDs, trace IDs and opaque identifiers.
export interface IdSource {
  nextId(prefix?: string): string;
  nextTraceId(): string;
  nextOpaque(label: string): string;
  reset(start?: bigint): void;
}

export class SequentialIdSource implements IdSource {
  #counter: bigint;
  #traceCounter = 0;

  constructor(start = 1000000000000n) {
    this.#counter = start;
  }

  nextId(prefix = ''): string {
    this.#counter += 1n;
    return `${prefix}${this.#counter.toString()}`;
  }

  nextTraceId(): string {
    this.#traceCounter += 1;
    return `SIMTRACE${String(this.#traceCounter).padStart(8, '0')}`;
  }

  nextOpaque(label: string): string {
    this.#counter += 1n;
    return `sim-${label}-${this.#counter.toString()}`;
  }

  reset(start = 1000000000000n): void {
    this.#counter = start;
    this.#traceCounter = 0;
  }
}
