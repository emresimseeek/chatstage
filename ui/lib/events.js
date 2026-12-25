// SSE client for /_sim/events?stream=1 with exponential backoff and connection state.
const KNOWN_EVENTS = [
  'chat.message',
  'chat.status',
  'chat.typing',
  'chat.read',
  'call.changed',
  'messenger_call.changed',
  'messenger.call_permission_request',
  'ads.changed',
  'webhook.delivered',
  'webhook.failed',
  'webhook.pending',
  'webhook.dropped',
  'webhook.skipped',
  'activity.changed',
  'object.created',
  'object.updated',
  'object.deleted',
];

export class SimEventStream {
  constructor(url = '/_sim/events?stream=1') {
    this.url = url;
    this.es = null;
    this.status = 'connecting';
    this.attempt = 0;
    this.timer = null;
    this.closed = false;
    this.statusListeners = new Set();
    this.eventListeners = new Set();
  }

  onStatus(fn) {
    this.statusListeners.add(fn);
    fn(this.status);
    return () => this.statusListeners.delete(fn);
  }

  onEvent(fn) {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  #setStatus(next) {
    if (this.status === next) return;
    this.status = next;
    for (const fn of this.statusListeners) fn(next);
  }

  start() {
    this.closed = false;
    this.connect();
  }

  reconnectNow() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.attempt = 0;
    this.connect();
  }

  connect() {
    if (this.closed) return;
    if (this.es) {
      this.es.close();
      this.es = null;
    }
    this.#setStatus(this.attempt > 0 ? 'lost' : 'connecting');
    const es = new EventSource(this.url);
    this.es = es;

    es.onopen = () => {
      const wasReconnect = this.attempt > 0;
      this.attempt = 0;
      this.#setStatus('live');
      if (wasReconnect) {
        this.#dispatch({ type: '_reconnected', data: {} });
      }
    };

    const handleFrame = (ev) => {
      let parsed = null;
      try {
        parsed = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== 'object') return;
      this.#dispatch(parsed);
    };

    es.onmessage = handleFrame;
    for (const name of KNOWN_EVENTS) {
      es.addEventListener(name, handleFrame);
    }

    es.onerror = () => {
      if (this.es !== es) return;
      es.close();
      this.es = null;
      if (this.closed) return;
      this.#setStatus('lost');
      this.attempt += 1;
      const delay = Math.min(15000, 750 * (2 ** Math.min(this.attempt - 1, 5)));
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = null;
        this.connect();
      }, delay);
    };
  }

  #dispatch(event) {
    for (const fn of this.eventListeners) fn(event);
  }

  close() {
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.es) {
      this.es.close();
      this.es = null;
    }
  }
}
