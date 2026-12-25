// Unified conversation list across WhatsApp, Messenger, and Instagram for GET /_sim/chats.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { paginateControl } from '../core/chat/index.ts';
import { sendOutgoingResponse } from '../core/http.ts';
import { matchPattern } from '../core/router.ts';
import type { OutgoingResponse, SimContext, SimModule } from '../core/types.ts';

type ChannelName = 'whatsapp' | 'messenger' | 'instagram';
const CHANNELS: readonly ChannelName[] = ['whatsapp', 'messenger', 'instagram'];
const MAX_FETCH_PAGES = 20;

interface BusinessInfo { id: string; name: string; }
interface ContactInfo { id: string; name: string; handle: string; picture: string; }
interface LastMessageInfo { type: string; text: string; at: number; from: 'customer' | 'business'; }

export interface UnifiedChatRow {
  channel: ChannelName;
  business: BusinessInfo;
  contact: ContactInfo;
  last: LastMessageInfo | null;
  unread: number;
}

function asRec(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

function asStr(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  sendOutgoingResponse(res, { status, body });
}

async function invokeModuleGet(
  sim: SimContext,
  mod: SimModule,
  patternPath: string,
  query: URLSearchParams,
): Promise<OutgoingResponse | null> {
  const segments = patternPath.split('/').filter(Boolean);
  for (const route of mod.control ?? []) {
    if (route.method !== 'GET' && route.method !== '*') continue;
    const matched = matchPattern(route.pattern, segments);
    if (!matched) continue;
    return await route.handler(
      {
        ...sim,
        req: {
          method: 'GET',
          rawMethod: 'GET',
          host: '127.0.0.1',
          path: `/_sim/${mod.name}${patternPath}`,
          version: sim.spec.latestVersion,
          explicitVersion: false,
          segments,
          query,
          headers: {},
          params: {},
          files: [],
          rawBody: Buffer.alloc(0),
          remoteAddress: '127.0.0.1',
          isHttps: false,
        },
        token: null,
        app: null,
        traceId: sim.ids.nextTraceId(),
        responseHeaders: {},
      },
      matched,
    );
  }
  return null;
}

async function fetchAllPages(sim: SimContext, mod: SimModule, patternPath: string): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_FETCH_PAGES; page += 1) {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const res = await invokeModuleGet(sim, mod, patternPath, query);
    if (!res || res.status !== 200) break;
    const body = asRec(res.body);
    const data = Array.isArray(body?.data) ? body.data : [];
    for (const item of data) {
      const rec = asRec(item);
      if (rec) items.push(rec);
    }
    const next = typeof body?.next === 'string' && body.next.length > 0 ? body.next : null;
    if (!next || next === cursor) break;
    cursor = next;
  }
  return items;
}

function extractLastMessage(raw: unknown): LastMessageInfo | null {
  const msg = asRec(raw);
  if (!msg) return null;
  const media = asRec(msg.media);
  const template = asRec(msg.template);
  const location = asRec(msg.location);
  const text = asStr(msg.text)
    || asStr(media?.caption)
    || asStr(media?.filename)
    || asStr(template?.body)
    || asStr(template?.name)
    || asStr(location?.name)
    || '';
  return {
    type: asStr(msg.type, 'text'),
    text,
    at: typeof msg.at === 'number' && Number.isFinite(msg.at) ? msg.at : 0,
    from: msg.direction === 'out' ? 'business' : 'customer',
  };
}

async function collectChannelRows(sim: SimContext, mod: SimModule, channel: ChannelName): Promise<UnifiedChatRow[]> {
  const businessRaw = await fetchAllPages(sim, mod, '/businesses');
  const businesses: BusinessInfo[] = businessRaw
    .map((b) => ({ id: asStr(b.id), name: asStr(b.name, asStr(b.id)) }))
    .filter((b) => b.id.length > 0);
  if (businesses.length === 0) return [];

  const contactsRaw = await fetchAllPages(sim, mod, '/contacts');
  const contactMap = new Map<string, ContactInfo>();
  for (const c of contactsRaw) {
    const id = asStr(c.id);
    if (!id) continue;
    contactMap.set(id, {
      id,
      name: asStr(c.name, id),
      handle: asStr(c.handle, id),
      picture: asStr(c.picture),
    });
  }

  const rows: UnifiedChatRow[] = [];
  const seenContacts = new Set<string>();
  for (const biz of businesses) {
    const chats = await fetchAllPages(sim, mod, `/chats/${encodeURIComponent(biz.id)}`);
    for (const chat of chats) {
      const contactId = asStr(chat.contact);
      if (!contactId) continue;
      seenContacts.add(contactId);
      const contact = contactMap.get(contactId) ?? { id: contactId, name: contactId, handle: contactId, picture: '' };
      rows.push({
        channel,
        business: biz,
        contact,
        last: extractLastMessage(chat.last_message),
        unread: typeof chat.unread === 'number' && Number.isFinite(chat.unread) ? chat.unread : 0,
      });
    }
  }

  const fallbackBiz = businesses[0]!;
  for (const contact of contactMap.values()) {
    if (seenContacts.has(contact.id)) continue;
    rows.push({ channel, business: fallbackBiz, contact, last: null, unread: 0 });
  }
  return rows;
}

function matchesQuery(row: UnifiedChatRow, q: string): boolean {
  if (!q) return true;
  const hay = [row.contact.name, row.contact.handle, row.contact.id, row.business.name, row.last?.text ?? ''];
  return hay.some((field) => field.toLowerCase().includes(q));
}

function compareRows(a: UnifiedChatRow, b: UnifiedChatRow): number {
  const aHas = a.last !== null;
  const bHas = b.last !== null;
  if (aHas && bHas) {
    if (b.last!.at !== a.last!.at) return b.last!.at - a.last!.at;
    return a.contact.name.localeCompare(b.contact.name, 'en', { sensitivity: 'base' });
  }
  if (aHas) return -1;
  if (bHas) return 1;
  const nameCmp = a.contact.name.localeCompare(b.contact.name, 'en', { sensitivity: 'base' });
  if (nameCmp !== 0) return nameCmp;
  const chCmp = a.channel.localeCompare(b.channel);
  return chCmp !== 0 ? chCmp : a.contact.id.localeCompare(b.contact.id);
}

export async function handleChatsControl(
  sim: SimContext,
  modules: readonly SimModule[],
  _req: IncomingMessage,
  res: ServerResponse,
  method: string,
  subPath: string,
  url: URL,
): Promise<boolean> {
  if (subPath !== '/chats' || method !== 'GET') return false;
  const channelParam = (url.searchParams.get('channel') ?? '').trim().toLowerCase();
  let selected: readonly ChannelName[] = CHANNELS;
  if (channelParam) {
    if (!CHANNELS.includes(channelParam as ChannelName)) {
      sendJson(res, 400, { error: { code: 'invalid_channel', message: `Unsupported channel '${channelParam}'` } });
      return true;
    }
    selected = [channelParam as ChannelName];
  }
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
  const allRows: UnifiedChatRow[] = [];
  for (const ch of selected) {
    const mod = modules.find((m) => m.name === ch);
    if (!mod) continue;
    allRows.push(...(await collectChannelRows(sim, mod, ch)));
  }
  const filtered = allRows.filter((row) => matchesQuery(row, q)).sort(compareRows);
  sendJson(res, 200, paginateControl(filtered, url.searchParams));
  return true;
}
