// Bounded in-process event stream and SSE broadcaster for the control API and UI.
import type { ServerResponse } from 'node:http';
import type { Clock } from './clock.ts';
import type { IdSource } from './ids.ts';
import type { SimEvent } from './types.ts';

const MAX_BUFFER = 500;

export class EventBus {
  readonly #buffer: SimEvent[] = [];
  readonly #listeners = new Set<(event: SimEvent) => void>();
  readonly #sseClients = new Set<ServerResponse>();
  readonly #clock: Clock;
  readonly #ids: IdSource;

  constructor(clock: Clock, ids: IdSource) {
    this.#clock = clock;
    this.#ids = ids;
  }

  emit(type: string, data: Record<string, unknown>): SimEvent {
    const event: SimEvent = {
      id: this.#ids.nextOpaque('evt'),
      type,
      timestamp: this.#clock.nowMs(),
      data,
    };
    this.#buffer.push(event);
    if (this.#buffer.length > MAX_BUFFER) {
      this.#buffer.splice(0, this.#buffer.length - MAX_BUFFER);
    }
    for (const listener of this.#listeners) {
      listener(event);
    }
    const frame = `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of this.#sseClients) {
      if (!res.destroyed && !res.writableEnded) {
        res.write(frame);
      } else {
        this.#sseClients.delete(res);
      }
    }
    return event;
  }

  list(limit = 100): SimEvent[] {
    const capped = Math.max(1, Math.min(limit, MAX_BUFFER));
    return this.#buffer.slice(-capped);
  }

  subscribe(listener: (event: SimEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  attachSse(res: ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    this.#sseClients.add(res);
    res.on('close', () => {
      this.#sseClients.delete(res);
    });
  }

  clear(): void {
    this.#buffer.length = 0;
  }

  close(): void {
    for (const res of this.#sseClients) {
      if (!res.destroyed && !res.writableEnded) {
        res.end();
      }
    }
    this.#sseClients.clear();
  }
}
