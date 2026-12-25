// Growable chunk queue buffer avoiding repeated Buffer.concat on slow byte-by-byte streams.

export class ChunkBuffer {
  #chunks: Buffer[] = [];
  #headOffset = 0;
  #length = 0;

  get length(): number {
    return this.#length;
  }

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.#chunks.push(chunk);
    this.#length += chunk.length;
  }

  peekByte(index: number): number {
    let rem = index + this.#headOffset;
    for (const c of this.#chunks) {
      if (rem < c.length) return c[rem]!;
      rem -= c.length;
    }
    return -1;
  }

  indexOf(needle: Buffer): number {
    if (this.#length < needle.length) return -1;
    if (this.#chunks.length === 1) {
      const idx = this.#chunks[0]!.indexOf(needle, this.#headOffset);
      return idx === -1 ? -1 : idx - this.#headOffset;
    }
    const maxStart = this.#length - needle.length;
    for (let i = 0; i <= maxStart; i += 1) {
      let matched = true;
      for (let j = 0; j < needle.length; j += 1) {
        if (this.peekByte(i + j) !== needle[j]) {
          matched = false;
          break;
        }
      }
      if (matched) return i;
    }
    return -1;
  }

  read(count: number): Buffer {
    if (count === 0) return Buffer.alloc(0);
    if (this.#chunks.length > 0 && this.#chunks[0]!.length - this.#headOffset >= count) {
      const slice = this.#chunks[0]!.subarray(this.#headOffset, this.#headOffset + count);
      this.#headOffset += count;
      this.#length -= count;
      if (this.#headOffset >= this.#chunks[0]!.length) {
        this.#chunks.shift();
        this.#headOffset = 0;
      }
      return slice;
    }
    const out = Buffer.allocUnsafe(count);
    let written = 0;
    while (written < count && this.#chunks.length > 0) {
      const head = this.#chunks[0]!;
      const avail = head.length - this.#headOffset;
      const take = Math.min(avail, count - written);
      head.copy(out, written, this.#headOffset, this.#headOffset + take);
      written += take;
      this.#headOffset += take;
      this.#length -= take;
      if (this.#headOffset >= head.length) {
        this.#chunks.shift();
        this.#headOffset = 0;
      }
    }
    return out;
  }

  discard(count: number): void {
    let rem = count;
    while (rem > 0 && this.#chunks.length > 0) {
      const head = this.#chunks[0]!;
      const avail = head.length - this.#headOffset;
      if (rem < avail) {
        this.#headOffset += rem;
        this.#length -= rem;
        return;
      }
      rem -= avail;
      this.#length -= avail;
      this.#chunks.shift();
      this.#headOffset = 0;
    }
  }
}
