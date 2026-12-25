// Conversation activity recorder and reader for GET /_sim/activity.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { paginateControl } from '../core/chat/index.ts';
import { sendOutgoingResponse } from '../core/http.ts';
import type { ActivityRecord, GraphCallRecord, SimContext, WebhookDelivery, WebhookSkipReason } from '../core/types.ts';

type ChannelName = 'whatsapp' | 'messenger' | 'instagram';
const CHANNELS: readonly ChannelName[] = ['whatsapp', 'messenger', 'instagram'];
const MAX_ACTIVITY_ROWS = 2000;
const MAX_BODY_BYTES = 32 * 1024;
const SECRET_KEY_PATTERN = /^(access_token|appsecret_proof|app_secret|client_secret|verify_token|hub\.verify_token|token|authorization|cookie|set-cookie|page_access_token|x-hub-signature-256)$/i;

export interface ActivityView {
  id: string;
  direction: 'to_app' | 'from_app';
  kind: string;
  at: number;
  field: string | null;
  method: string | null;
  path: string | null;
  http_status: number | null;
  duration_ms: number | null;
  attempts: number | null;
  state: 'ok' | 'pending' | 'failed' | 'skipped';
  error: string | null;
  request: unknown;
  response: unknown;
  delivery_id: string | null;
}

function asRec(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

function asStr(val: unknown): string | null {
  return typeof val === 'string' && val.length > 0 ? val : null;
}

function parseMaybeJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  const first = trimmed.charCodeAt(0);
  if (first !== 123 && first !== 91) return raw;
  try { return JSON.parse(trimmed) as unknown; } catch { return raw; }
}

function scrubValue(val: unknown, depth = 0): unknown {
  if (depth > 8 || val === null || val === undefined) return val;
  if (typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map((item) => scrubValue(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (SECRET_KEY_PATTERN.test(k)) continue;
    out[k] = scrubValue(v, depth + 1);
  }
  return out;
}

function serializeCapped(val: unknown): string | null {
  if (val === undefined || val === null || val === '') return null;
  const scrubbed = scrubValue(val);
  let json: string;
  try {
    json = typeof scrubbed === 'string' ? scrubbed : JSON.stringify(scrubbed);
  } catch {
    return null;
  }
  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes <= MAX_BODY_BYTES) return json;
  const preview = Buffer.from(json, 'utf8').subarray(0, MAX_BODY_BYTES - 128).toString('utf8');
  return JSON.stringify({ _truncated: true, original_bytes: bytes, preview });
}

function sanitizePath(rawPath: string): string {
  const qIdx = rawPath.indexOf('?');
  if (qIdx < 0) return rawPath;
  const base = rawPath.slice(0, qIdx);
  const params = new URLSearchParams(rawPath.slice(qIdx + 1));
  for (const key of [...params.keys()]) {
    if (SECRET_KEY_PATTERN.test(key)) params.delete(key);
  }
  const rest = params.toString();
  return rest ? `${base}?${rest}` : base;
}

function extractRecipientId(raw: unknown): string | null {
  const parsed = parseMaybeJson(raw);
  const rec = asRec(parsed);
  return asStr(rec?.id);
}

function classifyWaCall(sim: SimContext, nodeId: string, edge: string, params: Record<string, unknown>): { business: string; contact: string; kind: string } | null {
  if (edge === 'messages') {
    const status = asStr(params.status);
    if (status === 'read') {
      const msgId = asStr(params.message_id);
      const msgObj = msgId ? sim.store.getObject(msgId) : null;
      const contact = asStr(msgObj?.fields.from) ?? asStr(msgObj?.fields.contact) ?? asStr(params.to);
      return contact ? { business: nodeId, contact, kind: 'mark_read' } : null;
    }
    const contact = asStr(params.to);
    if (!contact) return null;
    const type = asStr(params.type) ?? '';
    const audio = asRec(parseMaybeJson(params.audio));
    const kind = type === 'reaction' ? 'reaction'
      : type === 'template' ? 'template'
        : type === 'interactive' ? 'interactive'
          : type === 'location' ? 'location'
            : type === 'contacts' ? 'contacts'
              : type === 'audio' ? (audio?.voice === true ? 'voice' : 'media')
                : (type === 'image' || type === 'video' || type === 'document' || type === 'sticker') ? 'media'
                  : type === 'text' ? 'text' : 'message';
    return { business: nodeId, contact, kind };
  }
  if (edge === 'calls') {
    const callId = asStr(params.call_id);
    const callObj = callId ? sim.store.getObject(callId) : null;
    const contact = asStr(params.to) ?? asStr(callObj?.fields.from) ?? asStr(callObj?.fields.contact);
    return contact ? { business: nodeId, contact, kind: 'call' } : null;
  }
  if (edge === 'media') {
    const contact = asStr(params.to);
    return contact ? { business: nodeId, contact, kind: 'media_upload' } : null;
  }
  return null;
}

function classifyMessagingCall(sim: SimContext, edge: string, params: Record<string, unknown>): { contact: string; kind: string } | null {
  if (edge === 'calls') {
    const callId = asStr(params.call_id);
    const callObj = callId ? sim.store.getObject(callId) : null;
    const contact = extractRecipientId(params.recipient) ?? asStr(callObj?.fields.contact);
    return contact ? { contact, kind: 'call' } : null;
  }
  if (edge !== 'messages') return null;
  const contact = extractRecipientId(params.recipient);
  if (!contact) return null;
  const action = asStr(params.sender_action);
  if (action === 'mark_seen') return { contact, kind: 'mark_read' };
  if (action === 'typing_on' || action === 'typing_off') return { contact, kind: 'typing' };
  if (action === 'react' || action === 'unreact') return { contact, kind: 'reaction' };
  const msg = asRec(parseMaybeJson(params.message));
  const attachment = asRec(msg?.attachment);
  const attType = asStr(attachment?.type);
  if (attType === 'template') return { contact, kind: 'template' };
  if (attType === 'audio') return { contact, kind: 'voice' };
  if (attType === 'image' || attType === 'video' || attType === 'file') return { contact, kind: 'media' };
  if (msg?.quick_replies) return { contact, kind: 'interactive' };
  if (asStr(msg?.text)) return { contact, kind: 'text' };
  return { contact, kind: 'message' };
}

function resolveGraphCallTarget(sim: SimContext, call: GraphCallRecord): { channel: ChannelName; business: string; contact: string; kind: string } | null {
  const { req, token } = call;
  if (req.method !== 'POST' || req.segments.length !== 2) return null;
  const rawNode = req.segments[0] ?? '';
  const edge = req.segments[1] ?? '';
  if (edge !== 'messages' && edge !== 'calls' && edge !== 'media') return null;

  let nodeId = rawNode;
  if (rawNode === 'me') {
    nodeId = token?.type === 'page' && token.pageId ? token.pageId : (token?.userId ?? rawNode);
  }
  const obj = sim.store.getObject(nodeId);
  if (!obj) return null;
  if (obj.type === 'WhatsAppBusinessPhoneNumber') {
    const target = classifyWaCall(sim, obj.id, edge, req.params);
    return target ? { channel: 'whatsapp', ...target } : null;
  }
  if (obj.type === 'IGUser') {
    const target = classifyMessagingCall(sim, edge, req.params);
    return target ? { channel: 'instagram', business: obj.id, ...target } : null;
  }
  if (obj.type === 'Page') {
    const isIg = token?.type === 'instagram_user' || req.host === 'graph.instagram.com';
    const igId = isIg ? asStr(obj.fields.instagram_business_account) : null;
    const bizId = igId ?? obj.id;
    const target = classifyMessagingCall(sim, edge, req.params);
    return target ? { channel: isIg ? 'instagram' : 'messenger', business: bizId, ...target } : null;
  }
  return null;
}

export function recordGraphCall(sim: SimContext, call: GraphCallRecord): void {
  try {
    const target = resolveGraphCallTarget(sim, call);
    if (!target) return;
    const errRec = asRec(asRec(call.res.body)?.error);
    const id = sim.ids.nextOpaque('act');
    const row: ActivityRecord = {
      id,
      channel: target.channel,
      business: target.business,
      contact: target.contact,
      direction: 'from_app',
      kind: target.kind,
      at: call.at,
      field: null,
      method: call.req.method,
      path: sanitizePath(call.req.path),
      http_status: call.res.status,
      duration_ms: Math.max(0, Math.round(call.durationMs)),
      attempts: 1,
      state: call.res.status >= 200 && call.res.status < 300 ? 'ok' : 'failed',
      error: asStr(errRec?.message),
      request: serializeCapped(call.req.params),
      response: serializeCapped(call.res.body),
      delivery_id: null,
    };
    sim.store.appendActivity(row, MAX_ACTIVITY_ROWS);
    sim.events.emit('activity.changed', { id: row.id, channel: row.channel, business: row.business, contact: row.contact });
  } catch (err) {
    console.error(`[chatstage] failed to record activity: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function waKindFromMessage(msg: Record<string, unknown>): string {
  const type = asStr(msg.type) ?? '';
  if (type === 'audio') return asRec(msg.audio)?.voice === true ? 'voice' : 'media';
  if (type === 'image' || type === 'video' || type === 'document' || type === 'sticker') return 'media';
  if (type === 'location') return 'location';
  if (type === 'contacts') return 'contacts';
  if (type === 'reaction') return 'reaction';
  if (type === 'interactive' || type === 'button') return 'interactive';
  return 'message';
}

function kindFromField(field: string): string {
  if (field === 'calls') return 'call';
  if (field.includes('template')) return 'template';
  if (field === 'messaging_postbacks') return 'postback';
  if (field === 'message_reads' || field === 'messaging_seen') return 'read';
  if (field === 'message_deliveries') return 'delivered';
  if (field === 'message_edits' || field === 'message_edit') return 'edit';
  if (field === 'message_reactions' || field === 'messaging_reactions') return 'reaction';
  if (field === 'messages') return 'message';
  return 'other';
}

function messagingKind(m: Record<string, unknown>, field: string): string {
  if (asRec(m.message)?.is_deleted === true) return 'unsend';
  if (asRec(m.message_edit)) return 'edit';
  if (asRec(m.reaction)) return 'reaction';
  if (asRec(m.postback)) return 'postback';
  if (asRec(m.read)) return 'read';
  if (asRec(m.delivery)) return 'delivered';
  if (asRec(m.call) || field === 'calls') return 'call';
  const msg = asRec(m.message);
  if (msg) {
    const atts = Array.isArray(msg.attachments) ? msg.attachments : [];
    const first = asRec(atts[0]);
    const t = asStr(first?.type);
    if (t === 'audio') return 'voice';
    if (t === 'location') return 'location';
    if (t) return 'media';
    return 'message';
  }
  return kindFromField(field);
}

function parseDeliveryTarget(d: WebhookDelivery): { channel: ChannelName; business: string; contact: string; kind: string } | null {
  const payload = asRec(parseMaybeJson(d.payload));
  const entry = asRec(Array.isArray(payload?.entry) ? payload.entry[0] : null);
  if (d.object === 'whatsapp_business_account') {
    const change = asRec(Array.isArray(entry?.changes) ? entry.changes[0] : null);
    const val = asRec(change?.value);
    const business = asStr(asRec(val?.metadata)?.phone_number_id) ?? d.objectId;
    const msg = asRec(Array.isArray(val?.messages) ? val.messages[0] : null);
    if (msg) {
      const contact = asStr(msg.from);
      return contact ? { channel: 'whatsapp', business, contact, kind: waKindFromMessage(msg) } : null;
    }
    const status = asRec(Array.isArray(val?.statuses) ? val.statuses[0] : null);
    if (status) {
      const contact = asStr(status.recipient_id);
      const st = asStr(status.status) ?? 'other';
      const kind = st === 'sent' || st === 'delivered' || st === 'read' || st === 'failed' ? st : 'other';
      return contact ? { channel: 'whatsapp', business, contact, kind } : null;
    }
    const call = asRec(Array.isArray(val?.calls) ? val.calls[0] : null);
    if (call) {
      const contact = asStr(call.from) ?? asStr(call.to);
      return contact ? { channel: 'whatsapp', business, contact, kind: 'call' } : null;
    }
    return null;
  }
  if (d.object === 'page' || d.object === 'instagram') {
    const channel: ChannelName = d.object === 'instagram' ? 'instagram' : 'messenger';
    const business = asStr(entry?.id) ?? d.objectId;
    const m = asRec(Array.isArray(entry?.messaging) ? entry.messaging[0] : null);
    if (!m) return null;
    const sender = asStr(asRec(m.sender)?.id);
    const recipient = asStr(asRec(m.recipient)?.id);
    const contact = sender && sender !== business ? sender : recipient;
    return contact ? { channel, business, contact, kind: messagingKind(m, d.field) } : null;
  }
  return null;
}

function skipChannel(object: string): ChannelName | null {
  if (object === 'whatsapp_business_account') return 'whatsapp';
  if (object === 'page') return 'messenger';
  if (object === 'instagram') return 'instagram';
  return null;
}

function deliveryMatchesBusiness(sim: SimContext, channel: ChannelName, targetBusiness: string, queryBusiness: string): boolean {
  if (targetBusiness === queryBusiness) return true;
  if (channel === 'whatsapp') {
    const wabaPhones = sim.store.listConnected(targetBusiness, 'phone_numbers');
    return wabaPhones.some((p) => p.id === queryBusiness);
  }
  return false;
}

function deliveryToActivity(d: WebhookDelivery, kind: string): ActivityView {
  const state: ActivityView['state'] = d.status === 'delivered' ? 'ok' : d.status === 'dropped' ? 'skipped' : d.status;
  return {
    id: `wh:${d.id}`,
    direction: 'to_app',
    kind,
    at: d.updatedAt || d.createdAt,
    field: d.field,
    method: 'POST',
    path: sanitizePath(d.callbackUrl),
    http_status: d.httpStatus,
    duration_ms: d.responseTimeMs ?? null,
    attempts: d.attempt,
    state,
    error: d.error,
    request: parseMaybeJson(d.payload),
    response: d.responseBody ? parseMaybeJson(d.responseBody) : null,
    delivery_id: d.id,
  };
}

function skipToActivity(skip: WebhookSkipReason): ActivityView {
  return {
    id: `skip:${skip.id}`,
    direction: 'to_app',
    kind: kindFromField(skip.field),
    at: skip.at,
    field: skip.field,
    method: null,
    path: null,
    http_status: null,
    duration_ms: null,
    attempts: 0,
    state: 'skipped',
    error: skip.message,
    request: null,
    response: null,
    delivery_id: null,
  };
}

function dbRowToActivity(row: ActivityRecord): ActivityView {
  return {
    id: row.id,
    direction: row.direction,
    kind: row.kind,
    at: row.at,
    field: row.field,
    method: row.method,
    path: row.path,
    http_status: row.http_status,
    duration_ms: row.duration_ms,
    attempts: row.attempts,
    state: row.state,
    error: row.error,
    request: row.request !== null ? parseMaybeJson(row.request) : null,
    response: row.response !== null ? parseMaybeJson(row.response) : null,
    delivery_id: row.delivery_id,
  };
}

export function installActivityWebhookObserver(sim: SimContext): void {
  sim.events.subscribe((ev) => {
    try {
      if (ev.type === 'webhook.skipped') {
        const ch = skipChannel(String(ev.data.object ?? ''));
        if (!ch) return;
        sim.events.emit('activity.changed', {
          id: `skip:${String(ev.data.id ?? '')}`,
          channel: ch,
          business: String(ev.data.objectId ?? ''),
          contact: '',
        });
        return;
      }
      if (ev.type === 'webhook.delivered' || ev.type === 'webhook.pending' || ev.type === 'webhook.failed' || ev.type === 'webhook.dropped') {
        const delivId = asStr(ev.data.id);
        const deliv = delivId ? sim.store.getWebhookDelivery(delivId) : null;
        if (!deliv) return;
        const target = parseDeliveryTarget(deliv);
        if (!target) return;
        sim.events.emit('activity.changed', { id: `wh:${deliv.id}`, channel: target.channel, business: target.business, contact: target.contact });
      }
    } catch (err) {
      console.error(`[chatstage] activity webhook observer failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
}

export function handleActivityControl(
  sim: SimContext,
  _req: IncomingMessage,
  res: ServerResponse,
  method: string,
  subPath: string,
  url: URL,
): boolean {
  if (subPath !== '/activity' || method !== 'GET') return false;
  const channel = (url.searchParams.get('channel') ?? '').trim().toLowerCase();
  const business = (url.searchParams.get('business') ?? '').trim();
  const contact = (url.searchParams.get('contact') ?? '').trim();
  if (!CHANNELS.includes(channel as ChannelName) || !business || !contact) {
    res.statusCode = 400;
    sendOutgoingResponse(res, { status: 400, body: { error: { code: 'invalid_params', message: 'channel, business, and contact are required' } } });
    return true;
  }
  const ch = channel as ChannelName;
  const items: ActivityView[] = sim.store.listActivityForConversation(ch, business, contact, MAX_ACTIVITY_ROWS).map(dbRowToActivity);
  for (const d of sim.store.listWebhookDeliveries(1000)) {
    const target = parseDeliveryTarget(d);
    if (!target || target.channel !== ch || target.contact !== contact) continue;
    if (!deliveryMatchesBusiness(sim, ch, target.business, business)) continue;
    items.push(deliveryToActivity(d, target.kind));
  }
  for (const skip of sim.webhooks.listSkipped(200)) {
    if (skipChannel(skip.object) !== ch) continue;
    if (!deliveryMatchesBusiness(sim, ch, skip.objectId, business)) continue;
    items.push(skipToActivity(skip));
  }
  items.sort((a, b) => (b.at !== a.at ? b.at - a.at : b.id.localeCompare(a.id)));
  res.statusCode = 200;
  sendOutgoingResponse(res, { status: 200, body: paginateControl(items, url.searchParams) });
  return true;
}
