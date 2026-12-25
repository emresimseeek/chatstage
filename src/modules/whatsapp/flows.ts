// WhatsApp Flows API handlers (create/list flows, upload/download assets, publish, deprecate).
// docs: business-messaging/whatsapp/flows/guides/flowsapi.md
import { internalError, invalidEnum, missingParameter, resolveLocale, unknownObject } from '../../core/errors.ts';
import type { OutgoingResponse, RequestContext } from '../../core/types.ts';
import { resolvePublicBaseUrl } from '../../core/url.ts';
import { waParamError, waUserError } from './errors.ts';
import { getFlow, listFlows, saveFlow, TYPE_WABA } from './state.ts';
import type { WaFlowRecord } from './types.ts';

// Exact order observed on the real API (December 2026).
const FLOW_CATEGORIES = [
  'SIGN_UP', 'SIGN_IN', 'APPOINTMENT_BOOKING', 'LEAD_GENERATION', 'SHOPPING',
  'CONTACT_US', 'CUSTOMER_SUPPORT', 'SURVEY', 'OTHER',
] as const;

export function handleWabaFlows(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const wabaId = pathParams.wabaId ?? '';
  const waba = ctx.store.getObject(wabaId);
  if (!waba || waba.type !== TYPE_WABA) throw unknownObject(wabaId);
  if (ctx.req.method === 'GET') {
    const data = listFlows(ctx, wabaId).map((f) => ({
      id: f.id,
      name: f.name,
      status: f.status,
      categories: f.categories,
      validation_errors: f.validation_errors,
    }));
    return { status: 200, body: { data } };
  }
  const name = typeof ctx.req.params.name === 'string' ? ctx.req.params.name.trim() : '';
  if (!name) throw missingParameter('name');
  // docs: business-messaging/whatsapp/flows/reference/error-codes & guides/flowsapi.md (migrate_flows 4233041)
  if (listFlows(ctx, wabaId).some((f) => f.name.toLowerCase() === name.toLowerCase())) {
    throw waUserError({
      subcode: 4233041,
      locale: resolveLocale(ctx.req),
      blameFieldSpecs: [['name']],
      userTitle: {
        en: 'Flow Name Already Exists',
        tr: 'Flow Adı Zaten Var',
      },
      userMsg: {
        en: "Flow name should be unique within one WhatsApp Business account. Confirm that you're creating the Flow on the correct account or use a different name for your Flow.",
        tr: 'Flow adı bir WhatsApp Business hesabında benzersiz olmalıdır. Doğru hesapta olduğunuzu doğrulayın veya farklı bir ad kullanın.',
      },
    });
  }
  let rawCats: unknown = ctx.req.params.categories;
  if (typeof rawCats === 'string' && rawCats.trim().startsWith('[')) {
    try { rawCats = JSON.parse(rawCats); } catch { /* validated below */ }
  }
  if (!Array.isArray(rawCats)) throw missingParameter('categories');
  // Real API returns 500 code 1 when categories is an empty array (observed December 2026).
  if (rawCats.length === 0) throw internalError();
  const categories = rawCats.map((entry, idx) => {
    const cat = String(entry);
    if (!FLOW_CATEGORIES.includes(cat as (typeof FLOW_CATEGORIES)[number])) {
      throw invalidEnum(`categories[${idx}]`, cat, FLOW_CATEGORIES);
    }
    return cat;
  });
  const flowJson = typeof ctx.req.params.flow_json === 'string' ? ctx.req.params.flow_json : undefined;
  const errors: Array<Record<string, unknown>> = [];
  if (flowJson) {
    try { JSON.parse(flowJson); } catch { errors.push({ error: 'INVALID_JSON', error_type: 'FLOW_JSON_ERROR', message: 'flow_json is not valid JSON.' }); }
  }
  const shouldPublish = ctx.req.params.publish === true && flowJson && errors.length === 0;
  const flow: WaFlowRecord = saveFlow(ctx, {
    id: ctx.ids.nextId(),
    waba_id: wabaId,
    name,
    categories,
    status: shouldPublish ? 'PUBLISHED' : 'DRAFT',
    validation_errors: errors,
    ...(flowJson ? { flow_json: flowJson } : {}),
    ...(typeof ctx.req.params.endpoint_uri === 'string' ? { endpoint_uri: ctx.req.params.endpoint_uri } : {}),
  });
  return { status: 200, body: { id: flow.id, success: true, validation_errors: flow.validation_errors } };
}

export function handleFlowAction(
  ctx: RequestContext,
  pathParams: Record<string, string>,
  action: 'assets' | 'publish' | 'deprecate',
): OutgoingResponse {
  const flow = getFlow(ctx, pathParams.flowId ?? '');
  if (!flow) throw unknownObject(pathParams.flowId ?? '');
  if (action === 'assets') {
    if (ctx.req.method === 'GET') {
      return {
        status: 200,
        body: {
          data: flow.flow_json
            ? [{ name: 'flow.json', asset_type: 'FLOW_JSON', download_url: `${resolvePublicBaseUrl(ctx, { req: ctx.req })}/${flow.id}/assets` }]
            : [],
        },
      };
    }
    const file = ctx.req.files[0];
    const jsonText = file ? file.data.toString('utf8') : (typeof ctx.req.params.file === 'string' ? ctx.req.params.file : '');
    const errors: Array<Record<string, unknown>> = [];
    try { JSON.parse(jsonText); } catch { errors.push({ error: 'INVALID_JSON', error_type: 'FLOW_JSON_ERROR', message: 'Invalid flow JSON file.' }); }
    saveFlow(ctx, { ...flow, flow_json: jsonText, validation_errors: errors });
    return { status: 200, body: { success: true, validation_errors: errors } };
  }
  if (action === 'publish') {
    if (flow.validation_errors.length > 0) throw waParamError('Cannot publish flow with validation errors.');
    saveFlow(ctx, { ...flow, status: 'PUBLISHED' });
    return { status: 200, body: { success: true } };
  }
  saveFlow(ctx, { ...flow, status: 'DEPRECATED' });
  return { status: 200, body: { success: true } };
}
