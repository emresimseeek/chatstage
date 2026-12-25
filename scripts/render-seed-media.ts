// Renders the SVG sources in scripts/seed-media-svg.ts into raster files under seed/media/.
// Uses a local Chromium/Chrome/Edge binary over CDP with zero npm dependencies.
// Usage: node scripts/render-seed-media.ts   (optional: CHROME_PATH=/path/to/chrome)
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildSeedAssetSpecs, type SeedAssetSpec } from './seed-media-svg.ts';

const OUT_DIR = resolve(import.meta.dirname, '..', 'seed', 'media');
const JPEG_QUALITY = 85;
const CANDIDATE_BROWSERS = [
  process.env.CHROME_PATH ?? '',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

function findBrowser(): string {
  for (const candidate of CANDIDATE_BROWSERS) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  throw new Error('No Chromium/Chrome/Edge binary found. Set CHROME_PATH to your browser executable.');
}

async function waitForJson<T>(url: string, timeoutMs = 15000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return (await res.json()) as T;
    } catch {
      // Wait for browser debugging endpoint to start listening.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CdpSession {
  readonly #ws: WebSocket;
  readonly #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  #nextId = 0;

  constructor(wsUrl: string) {
    this.#ws = new WebSocket(wsUrl);
    this.#ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data)) as { id?: number; result?: unknown; error?: { message?: string } };
      if (typeof msg.id !== 'number') return;
      const waiter = this.#pending.get(msg.id);
      if (!waiter) return;
      this.#pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(msg.error.message ?? 'CDP error'));
      else waiter.resolve(msg.result);
    });
  }

  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.#ws.addEventListener('open', () => res(), { once: true });
      this.#ws.addEventListener('error', () => rej(new Error('CDP WebSocket failed')), { once: true });
    });
  }

  call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.#nextId;
    return new Promise<T>((res, rej) => {
      this.#pending.set(id, { resolve: (v) => res(v as T), reject: rej });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.#ws.close();
  }
}

async function renderOne(cdp: CdpSession, spec: SeedAssetSpec): Promise<Buffer> {
  await cdp.call('Emulation.setDeviceMetricsOverride', {
    width: spec.width,
    height: spec.height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.call('Emulation.setDefaultBackgroundColorOverride', {
    color: spec.format === 'png' ? { r: 0, g: 0, b: 0, a: 0 } : { r: 255, g: 255, b: 255, a: 1 },
  });
  const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;padding:0;overflow:hidden;width:${spec.width}px;height:${spec.height}px;background:transparent;}svg{display:block;width:${spec.width}px;height:${spec.height}px;}</style>${spec.svg}`;
  const frame = await cdp.call<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
  await cdp.call('Page.setDocumentContent', { frameId: frame.frameTree.frame.id, html });
  await cdp.call('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))', awaitPromise: true });
  const shot = await cdp.call<{ data: string }>('Page.captureScreenshot', {
    format: spec.format,
    ...(spec.format === 'jpeg' ? { quality: JPEG_QUALITY } : {}),
    fromSurface: true,
    clip: { x: 0, y: 0, width: spec.width, height: spec.height, scale: 1 },
  });
  return Buffer.from(shot.data, 'base64');
}

async function main(): Promise<void> {
  const browser = findBrowser();
  const profileDir = mkdtempSync(join(tmpdir(), 'chatstage-render-'));
  const port = 9311;
  mkdirSync(OUT_DIR, { recursive: true });
  const proc = spawn(browser, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${port}`,
    'about:blank',
  ], { stdio: 'ignore' });

  let cdp: CdpSession | null = null;
  try {
    const targets = await waitForJson<Array<{ type: string; webSocketDebuggerUrl?: string }>>(`http://127.0.0.1:${port}/json/list`);
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!pageTarget?.webSocketDebuggerUrl) throw new Error('No page target exposed by browser');
    cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.call('Page.enable');

    const specs = buildSeedAssetSpecs();
    let totalBytes = 0;
    for (const spec of specs) {
      const buf = await renderOne(cdp, spec);
      writeFileSync(join(OUT_DIR, spec.filename), buf);
      totalBytes += buf.length;
      console.log(`${spec.filename}: ${spec.width}x${spec.height} ${spec.format} (${buf.length} bytes)`);
    }
    console.log(`Total: ${specs.length} files, ${(totalBytes / 1024).toFixed(1)} KB`);
  } finally {
    cdp?.close();
    const exited = new Promise<void>((resolveExit) => {
      if (proc.exitCode !== null || proc.killed) {
        proc.once('exit', () => resolveExit());
        setTimeout(resolveExit, 1500);
        return;
      }
      proc.once('exit', () => resolveExit());
      setTimeout(resolveExit, 1500);
    });
    proc.kill();
    await exited;
    try {
      rmSync(profileDir, { recursive: true, force: true });
    } catch {
      // Ignore locked temp profile files on Windows during teardown.
    }
  }
}

await main();
