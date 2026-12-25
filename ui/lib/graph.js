// Graph API client for the Ads and Business views using the active seeded user token.
// Discovers the token via /_sim/world so both local and server modes work seamlessly.
import { api } from './api.js';

const GRAPH_VERSION = 'v27.0';

export class GraphApiError extends Error {
  constructor(status, payload) {
    const err = payload?.error || {};
    super(err.message || `Graph API error (${status})`);
    this.status = status;
    this.code = err.code;
    this.subcode = err.error_subcode;
    this.type = err.type;
    this.userTitle = err.error_user_title;
    this.userMessage = err.error_user_msg;
    this.errorData = err.error_data;
    this.fbtraceId = err.fbtrace_id;
    this.raw = payload;
  }
}

let cachedToken = '';
let cachedWorld = null;

export function clearGraphCache() {
  cachedToken = '';
  cachedWorld = null;
}

export async function loadWorld(force = false) {
  if (!force && cachedWorld) return cachedWorld;
  const world = await api.world();
  cachedWorld = world;
  const tokens = Array.isArray(world?.tokens) ? world.tokens : [];
  const userTok = tokens.find((tok) => tok.type === 'user' && tok.isValid !== false)
    || tokens.find((tok) => tok.type === 'system_user' && tok.isValid !== false)
    || tokens[0];
  cachedToken = userTok?.token || '';
  return world;
}

export async function getUserToken(force = false) {
  if (!force && cachedToken) return cachedToken;
  await loadWorld(true);
  return cachedToken;
}

function buildQuery(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === '') continue;
    sp.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export async function graphRequest(method, path, { query, body, token } = {}) {
  const tok = token || await getUserToken();
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const fullPath = `/${GRAPH_VERSION}${cleanPath}${buildQuery(query)}`;
  const headers = { Accept: 'application/json' };
  if (tok) headers.Authorization = `Bearer ${tok}`;
  const opts = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(fullPath, opts);
  const text = await res.text();
  let json = null;
  if (text) {
    try { json = JSON.parse(text); } catch { json = null; }
  }
  if (!res.ok) {
    if (!token && res.status === 401 && cachedToken) {
      cachedToken = '';
    }
    throw new GraphApiError(res.status, json);
  }
  return json;
}

export const graph = {
  get: (path, query, token) => graphRequest('GET', path, { query, token }),
  post: (path, body, token) => graphRequest('POST', path, { body, token }),
  del: (path, query, token) => graphRequest('DELETE', path, { query, token }),
};

export function extractCursor(pagingNext) {
  if (!pagingNext || typeof pagingNext !== 'string') return '';
  try {
    const u = new URL(pagingNext, location.origin);
    return u.searchParams.get('after') || '';
  } catch {
    return '';
  }
}

export function bindInfiniteScroll(container, onNearBottom, thresholdPx = 120) {
  let busy = false;
  container.addEventListener('scroll', async () => {
    if (busy) return;
    if (container.scrollHeight - container.scrollTop - container.clientHeight <= thresholdPx) {
      busy = true;
      try { await onNearBottom(); } finally { busy = false; }
    }
  });
}

export async function copyToClipboard(text, okMsg = 'Copied') {
  const val = String(text || '');
  if (!val) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(val);
    } else {
      const ta = document.createElement('textarea');
      ta.value = val;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    return true;
  } catch {
    return false;
  }
  void okMsg;
}
