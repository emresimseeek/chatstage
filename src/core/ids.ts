// Controllable ID generator for Graph object IDs, trace IDs and opaque identifiers.
// In server mode (randomOpaque: true), opaque identifiers use >= 128 bits from crypto.randomBytes.
import { randomBytes } from 'node:crypto';

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Generates unbiased random ASCII alphanumeric characters of the requested length. */
export function randomAlnum(length: number): string {
  const out: string[] = [];
  const limit = 256 - (256 % ALNUM.length); // 248 (exact multiple of 62)
  while (out.length < length) {
    const buf = randomBytes(Math.max(16, (length - out.length) * 2));
    for (let i = 0; i < buf.length && out.length < length; i += 1) {
      const b = buf[i]!;
      if (b < limit) out.push(ALNUM[b % ALNUM.length]!);
    }
  }
  return out.join('');
}

/** Generates a 32-character lowercase hexadecimal app secret (128 bits). */
export function generateAppSecret(): string {
  return randomBytes(16).toString('hex');
}

/** Generates a Meta-shaped access token: 'EAA' followed by 197 alphanumeric characters (200 chars total). */
export function generateAccessToken(): string {
  return `EAA${randomAlnum(197)}`;
}

export interface IdSource {
  nextId(prefix?: string): string;
  nextTraceId(): string;
  nextOpaque(label: string): string;
  reset(start?: bigint): void;
}

export interface SequentialIdSourceOptions {
  randomOpaque?: boolean;
  /** Optional monotonic floor provider used on reset() so live restarts/resets never repeat IDs. */
  nextResetStart?: (current: bigint) => bigint;
}

export class SequentialIdSource implements IdSource {
  #counter: bigint;
  #traceCounter = 0;
  readonly #randomOpaque: boolean;
  readonly #nextResetStart?: (current: bigint) => bigint;

  constructor(start = 1000000000000n, options: SequentialIdSourceOptions = {}) {
    this.#counter = start;
    this.#randomOpaque = Boolean(options.randomOpaque);
    this.#nextResetStart = options.nextResetStart;
  }

  get current(): bigint {
    return this.#counter;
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
    if (this.#randomOpaque) {
      return `${label}-${randomBytes(16).toString('hex')}`;
    }
    this.#counter += 1n;
    return `sim-${label}-${this.#counter.toString()}`;
  }

  reset(start?: bigint): void {
    if (start !== undefined) {
      this.#counter = start;
    } else if (this.#nextResetStart) {
      this.#counter = this.#nextResetStart(this.#counter);
    } else {
      this.#counter = 1000000000000n;
    }
    this.#traceCounter = 0;
  }
}
