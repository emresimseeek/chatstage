// Control API helpers for WhatsApp Flows lookup/data exchange and URL button click tracking.
// docs: business-messaging/whatsapp/flows/guides/implementingyourflowendpoint.md
import { outboundRequest } from '../../core/outbound.ts';
import type { OutgoingResponse, RequestContext } from '../../core/types.ts';
import { controlError } from './errors.ts';
import { getFlow, getMessage, saveMessage, TYPE_FLOW, TYPE_PHONE } from './state.ts';
import type { WaFlowRecord } from './types.ts';

function findFlowByIdOrName(ctx: RequestContext, idOrName: string): WaFlowRecord | null {
  const byId = getFlow(ctx, idOrName);
  if (byId) return byId;
  const target = idOrName.trim().toLowerCase();
  if (!target) return null;
  const all = ctx.store.listObjects(TYPE_FLOW, 500);
  for (const obj of all) {
    const flow = obj.fields as unknown as WaFlowRecord;
    if (typeof flow.name === 'string' && flow.name.toLowerCase() === target) {
      return flow;
    }
  }
  return null;
}

export function handleGetFlowControl(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const idOrName = pathParams.id ?? '';
  const flow = findFlowByIdOrName(ctx, idOrName);
  if (!flow) return controlError(404, 'not_found', `Flow '${idOrName}' not found`);
  return {
    status: 200,
    body: {
      id: flow.id,
      waba_id: flow.waba_id,
      name: flow.name,
      status: flow.status,
      categories: flow.categories,
      flow_json: flow.flow_json ?? null,
      endpoint_uri: flow.endpoint_uri ?? null,
    },
  };
}

export async function handleFlowExchangeControl(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): Promise<OutgoingResponse> {
  const idOrName = pathParams.id ?? '';
  const flow = findFlowByIdOrName(ctx, idOrName);
  if (!flow) return controlError(404, 'not_found', `Flow '${idOrName}' not found`);
  if (!flow.endpoint_uri) {
    return controlError(400, 'no_endpoint', `Flow '${flow.name}' has no endpoint_uri configured.`);
  }
  const payload = {
    version: typeof ctx.req.params.version === 'string' ? ctx.req.params.version : '3.0',
    action: typeof ctx.req.params.action === 'string' ? ctx.req.params.action : 'data_exchange',
    ...(typeof ctx.req.params.screen === 'string' && ctx.req.params.screen ? { screen: ctx.req.params.screen } : {}),
    data: ctx.req.params.data && typeof ctx.req.params.data === 'object' && !Array.isArray(ctx.req.params.data)
      ? ctx.req.params.data
      : {},
    flow_token: typeof ctx.req.params.flow_token === 'string' ? ctx.req.params.flow_token : 'unused',
  };
  const body = JSON.stringify(payload);
  const res = await outboundRequest({
    mode: ctx.config.mode,
    allowHosts: ctx.config.outboundHosts,
    method: 'POST',
    url: flow.endpoint_uri,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(body, 'utf8')),
    },
    body,
    timeoutMs: ctx.config.outboundTimeoutMs,
    maxBytes: ctx.config.outboundMaxBytes,
    maxRedirects: 0,
  });
  const text = res.body.toString('utf8');
  let parsed: Record<string, unknown> | null = null;
  if (text) {
    try {
      const val = JSON.parse(text) as unknown;
      if (val && typeof val === 'object' && !Array.isArray(val)) parsed = val as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }
  const ok = res.status !== null && res.status >= 200 && res.status < 300;
  return {
    status: 200,
    body: {
      ok,
      http_status: res.status,
      error: res.error,
      endpoint_uri: flow.endpoint_uri,
      screen: typeof parsed?.screen === 'string' ? parsed.screen : null,
      data: parsed?.data && typeof parsed.data === 'object' ? parsed.data : {},
      raw_body: text.slice(0, 512),
    },
  };
}

export function handleRecordClickControl(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const business = pathParams.business ?? '';
  const phone = ctx.store.getObject(business);
  if (!phone || phone.type !== TYPE_PHONE) return controlError(404, 'not_found', 'Phone not found');
  const msg = getMessage(ctx, pathParams.id ?? '');
  if (!msg || msg.business !== business) return controlError(404, 'not_found', 'Message not found');
  const nextCount = (msg.click_count ?? 0) + 1;
  const updated = { ...msg, click_count: nextCount };
  saveMessage(ctx, updated);
  ctx.events.emit('chat.click', {
    channel: 'whatsapp',
    business,
    contact: msg.contact,
    message_id: msg.id,
    click_count: nextCount,
    url: typeof ctx.req.params.url === 'string' ? ctx.req.params.url : undefined,
  });
  return { status: 200, body: { ok: true, id: msg.id, click_count: nextCount } };
}
