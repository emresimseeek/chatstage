// Zero-dependency local product peer for trying WhatsApp Business Calling webhooks with WebRTC.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { join } from 'node:path';

const PORT = Number.parseInt(process.env.PORT ?? '4800', 10);
const HOST = process.env.HOST ?? '127.0.0.1';
const CHATSTAGE_URL = (process.env.CHATSTAGE_URL ?? 'http://127.0.0.1:4700').replace(/\/$/, '');
const APP_SECRET = process.env.APP_SECRET ?? 'sim-app-secret-0001';
const VERIFY_TOKEN = process.env.VERIFY_TOKEN ?? 'sim-verify-token-0001';
const ACCESS_TOKEN = process.env.ACCESS_TOKEN ?? 'sim-system-token-0001';
const PHONE_ID = process.env.PHONE_ID ?? '100000000070';

const HTML = readFileSync(join(import.meta.dirname, 'index.html'));
const sseClients = new Set();
const recentEvents = [];
const MAX_EVENTS = 100;

function broadcast(event) {
  recentEvents.push(event);
  if (recentEvents.length > MAX_EVENTS) recentEvents.shift();
  const frame = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of sseClients) {
    if (!res.destroyed && !res.writableEnded) res.write(frame);
    else sseClients.delete(res);
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        req.destroy(new Error('Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function verifySignature(raw, header) {
  if (!header || !header.startsWith('sha256=')) return false;
  const expected = 'sha256=' + createHmac('sha256', APP_SECRET).update(raw).digest('hex');
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function proxyToSim(method, path, bodyObj) {
  return new Promise((resolve, reject) => {
    const target = new URL(`${CHATSTAGE_URL}${path}`);
    const payload = bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined;
    const req = httpRequest(
      target,
      {
        method,
        headers: {
          Authorization: `Bearer ${ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode ?? 500, text });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function sendJson(res, status, obj) {
  const data = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) });
  res.end(data);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);
  const method = (req.method ?? 'GET').toUpperCase();

  if (url.pathname === '/' && method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(HTML);
    return;
  }

  if (url.pathname === '/events' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    for (const evt of recentEvents) res.write(`data: ${JSON.stringify(evt)}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  if (url.pathname === '/webhook' && method === 'GET') {
    const mode = url.searchParams.get('hub.mode');
    const token = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge') ?? '';
    if (mode === 'subscribe' && token === VERIFY_TOKEN) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(challenge);
      return;
    }
    res.writeHead(403);
    res.end('Verification failed');
    return;
  }

  if (url.pathname === '/webhook' && method === 'POST') {
    const raw = await readBody(req);
    const sigOk = verifySignature(raw, String(req.headers['x-hub-signature-256'] ?? ''));
    if (!sigOk) {
      sendJson(res, 401, { error: 'Invalid X-Hub-Signature-256' });
      return;
    }
    const payload = JSON.parse(raw.toString('utf8'));
    broadcast({ receivedAt: Date.now(), payload });
    sendJson(res, 200, { ok: true });
    return;
  }

  if (url.pathname === '/api/calls' && method === 'POST') {
    const raw = await readBody(req);
    const body = JSON.parse(raw.toString('utf8'));
    const out = await proxyToSim('POST', `/${PHONE_ID}/calls`, body);
    res.writeHead(out.status, { 'Content-Type': 'application/json' });
    res.end(out.text);
    return;
  }

  if (url.pathname === '/api/config' && method === 'GET') {
    sendJson(res, 200, { simUrl: CHATSTAGE_URL, phoneId: PHONE_ID });
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, HOST, () => {
  console.log(`call-peer listening on http://${HOST}:${PORT} -> ${CHATSTAGE_URL}`);
});
