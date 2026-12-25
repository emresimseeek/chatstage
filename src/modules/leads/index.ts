// Lead Ads module: LeadgenForm, Lead, test_leads, leadgen webhook delivery, control submit endpoint.
// docs: ads-commerce/marketing-api/guides/lead-ads/create.md
// docs: ads-commerce/marketing-api/guides/lead-ads/retrieving.md
// docs: ads-commerce/marketing-api/guides/lead-ads/testing-troubleshooting.md
// docs: ads-commerce/marketing-api/guides/lead-ads/quickstart/webhooks-integration.md
import { invalidParameter, unknownObject } from '../../core/errors.ts';
import { parseFields } from '../../core/fields.ts';
import { paginate, parsePagingParams } from '../../core/paging.ts';
import type { GraphObject, OutgoingResponse, Params, RequestContext, SimContext, SimModule } from '../../core/types.ts';
import {
  assertLeadsRetrieval,
  buildLeadgenWebhookPayload,
  FORM_STATUSES,
  matchesLeadFilters,
  normalizeDisclaimerResponses,
  normalizeFieldData,
  parseLeadFiltering,
  toIsoTimestamp,
  validateLeadFormParams,
  type LeadDisclaimerResponse,
  type LeadFieldDatum,
} from './logic.ts';

function serializeLead(ctx: RequestContext, lead: GraphObject, fieldsParam: string | null): Record<string, unknown> {
  const selections = parseFields(fieldsParam ?? undefined);
  if (selections.length === 0) {
    return {
      created_time: toIsoTimestamp(lead.created),
      id: lead.id,
      field_data: lead.fields.field_data ?? [],
    };
  }
  const out: Record<string, unknown> = { id: lead.id };
  for (const sel of selections) {
    switch (sel.name) {
      case 'id':
        out.id = lead.id;
        break;
      case 'created_time':
        out.created_time = toIsoTimestamp(lead.created);
        break;
      case 'field_data':
        out.field_data = lead.fields.field_data ?? [];
        break;
      case 'custom_disclaimer_responses':
        out.custom_disclaimer_responses = lead.fields.custom_disclaimer_responses ?? [];
        break;
      default:
        if (Object.hasOwn(lead.fields, sel.name)) {
          out[sel.name] = lead.fields[sel.name];
        } else if (ctx.spec.hasField('Lead', sel.name)) {
          out[sel.name] = undefined;
        } else {
          throw invalidParameter(`Tried accessing nonexisting field (${sel.name}) on node type (Lead)`, 'fields');
        }
        break;
    }
  }
  return out;
}

async function createAndDispatchLead(
  ctx: RequestContext,
  form: GraphObject,
  input: {
    fieldData: LeadFieldDatum[];
    disclaimers: LeadDisclaimerResponse[];
    isTest: boolean;
    isOrganic: boolean;
    adId?: string;
    adsetId?: string;
    campaignId?: string;
  },
): Promise<{ lead: GraphObject; deliveries: unknown[] }> {
  const leadId = ctx.ids.nextId();
  const nowMs = ctx.clock.nowMs();
  const createdSec = Math.floor(nowMs / 1000);
  const pageId = String(form.fields.page_id ?? '');

  const lead: GraphObject = {
    id: leadId,
    type: 'Lead',
    fields: {
      id: leadId,
      form_id: form.id,
      page_id: pageId,
      field_data: input.fieldData,
      custom_disclaimer_responses: input.disclaimers,
      is_organic: input.isOrganic,
      is_test: input.isTest,
      created_time: toIsoTimestamp(nowMs),
      ...(input.adId ? { ad_id: input.adId } : {}),
      ...(input.adsetId ? { adset_id: input.adsetId } : {}),
      ...(input.campaignId ? { campaign_id: input.campaignId } : {}),
    },
    created: nowMs,
    updated: nowMs,
    deleted: false,
  };
  ctx.store.putObject(lead);
  ctx.store.connect(form.id, input.isTest ? 'test_leads' : 'leads', lead.id);
  if (input.adId) {
    const adObj = ctx.store.getObject(input.adId);
    if (adObj) ctx.store.connect(adObj.id, 'leads', lead.id);
  }

  let deliveries: unknown[] = [];
  if (pageId) {
    const payload = buildLeadgenWebhookPayload({
      pageId,
      formId: form.id,
      leadId: lead.id,
      adId: input.adId,
      adsetId: input.adsetId,
      createdTimeSec: createdSec,
    });
    deliveries = await ctx.webhooks.dispatch({
      object: 'page',
      objectId: pageId,
      field: 'leadgen',
      payload,
    });
  }
  ctx.events.emit('leads.submitted', {
    id: lead.id,
    form_id: form.id,
    page_id: pageId,
    is_test: input.isTest,
  });
  return { lead, deliveries };
}

function handleGetLeads(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  assertLeadsRetrieval(ctx);
  const parentId = pathParams.id ?? '';
  const parent = ctx.store.getObject(parentId);
  if (!parent || (parent.type !== 'LeadgenForm' && parent.type !== 'Ad')) {
    throw unknownObject(parentId);
  }
  const filtering = parseLeadFiltering(ctx.req.query.get('filtering') ?? ctx.req.params.filtering);
  const all = ctx.store.listConnected(parent.id, 'leads');
  const filtered = filtering.length > 0 ? all.filter((lead) => matchesLeadFilters(lead, filtering)) : all;
  const fieldsParam = ctx.req.query.get('fields') ?? (typeof ctx.req.params.fields === 'string' ? ctx.req.params.fields : null);
  const items = filtered.map((lead) => serializeLead(ctx, lead, fieldsParam));
  const pagingInput = parsePagingParams(ctx.req.query, ctx.req.params);
  const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
  return { status: 200, body: paginate(items, pagingInput, baseUrl, ctx.req.query) };
}

function handleGetTestLeads(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const formId = pathParams.id ?? '';
  const form = ctx.store.getObject(formId);
  if (!form || form.type !== 'LeadgenForm') throw unknownObject(formId);
  const testLeads = ctx.store.listConnected(form.id, 'test_leads');
  const fieldsParam = ctx.req.query.get('fields') ?? (typeof ctx.req.params.fields === 'string' ? ctx.req.params.fields : null);
  return { status: 200, body: { data: testLeads.map((lead) => serializeLead(ctx, lead, fieldsParam)) } };
}

async function handleCreateTestLead(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const formId = pathParams.id ?? '';
  const form = ctx.store.getObject(formId);
  if (!form || form.type !== 'LeadgenForm') throw unknownObject(formId);
  const existing = ctx.store.listConnected(form.id, 'test_leads');
  if (existing.length > 0) {
    throw invalidParameter(
      'A test lead already exists for this form. Delete the existing test lead before creating a new one.',
      'test_leads',
    );
  }
  const customFields = normalizeFieldData(ctx.req.params.field_data);
  const fieldData: LeadFieldDatum[] =
    customFields.length > 0
      ? customFields
      : [
          { name: 'full_name', values: ['<test lead: dummy data for full_name>'] },
          { name: 'email', values: ['test@example.invalid'] },
        ];
  const disclaimers = normalizeDisclaimerResponses(ctx.req.params.custom_disclaimer_responses);
  const { lead } = await createAndDispatchLead(ctx, form, {
    fieldData,
    disclaimers,
    isTest: true,
    isOrganic: true,
  });
  return { status: 200, body: { id: lead.id } };
}

async function handleControlSubmitLead(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const formId = pathParams.form ?? '';
  const form = ctx.store.getObject(formId);
  if (!form || form.type !== 'LeadgenForm') {
    return { status: 404, body: { error: { code: 'not_found', message: `LeadgenForm ${formId} not found` } } };
  }
  if (String(form.fields.status ?? 'ACTIVE') !== 'ACTIVE') {
    return { status: 409, body: { error: { code: 'form_inactive', message: `Form ${formId} is not ACTIVE` } } };
  }
  const answers = ctx.req.params.answers;
  if (answers === undefined || answers === null) {
    return { status: 400, body: { error: { code: 'invalid_params', message: 'answers is required' } } };
  }
  const fieldData = normalizeFieldData(answers);
  const disclaimers = normalizeDisclaimerResponses(ctx.req.params.custom_disclaimer_responses);
  const adId = typeof ctx.req.params.ad_id === 'string' && ctx.req.params.ad_id ? ctx.req.params.ad_id : undefined;
  const adsetId = typeof ctx.req.params.adset_id === 'string' && ctx.req.params.adset_id ? ctx.req.params.adset_id : undefined;
  const campaignId = typeof ctx.req.params.campaign_id === 'string' && ctx.req.params.campaign_id ? ctx.req.params.campaign_id : undefined;
  const isOrganic = ctx.req.params.is_organic === true || !adId;

  const { lead, deliveries } = await createAndDispatchLead(ctx, form, {
    fieldData,
    disclaimers,
    isTest: false,
    isOrganic,
    adId,
    adsetId,
    campaignId,
  });
  return {
    status: 200,
    body: {
      id: lead.id,
      form_id: form.id,
      page_id: lead.fields.page_id,
      created_time: Math.floor(lead.created / 1000),
      deliveries,
    },
  };
}

function handleControlListSubmissions(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const formId = pathParams.form ?? '';
  const form = ctx.store.getObject(formId);
  if (!form || form.type !== 'LeadgenForm') {
    return { status: 404, body: { error: { code: 'not_found', message: `LeadgenForm ${formId} not found` } } };
  }
  const leads = ctx.store.listConnected(form.id, 'leads').sort((a, b) => b.created - a.created);
  const rawLimit = Number(ctx.req.query.get('limit') ?? 50);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 50;
  return {
    status: 200,
    body: {
      data: leads.slice(0, limit).map((l) => ({
        id: l.id,
        form_id: form.id,
        created_at: l.created,
        field_data: l.fields.field_data ?? [],
        is_organic: l.fields.is_organic === true,
      })),
      next: null,
    },
  };
}

const leadsModule: SimModule = {
  name: 'leads',
  seed(ctx: SimContext): void {
    const existing = ctx.store.listObjects('LeadgenForm', 1);
    if (existing.length > 0) return;
    const page = ctx.store.listObjects('Page', 1)[0];
    if (!page) return;
    const formId = '100000000301';
    const now = ctx.clock.nowMs();
    ctx.store.putObject({
      id: formId,
      type: 'LeadgenForm',
      fields: {
        id: formId,
        name: 'Example Retail Inquiry Form',
        page_id: page.id,
        status: 'ACTIVE',
        locale: 'en_US',
        privacy_policy_url: 'https://example.invalid/privacy',
        questions: [
          { type: 'FULL_NAME', key: 'full_name' },
          { type: 'EMAIL', key: 'email' },
          { type: 'PHONE', key: 'phone_number' },
          { type: 'CUSTOM', key: 'preferred_product', label: 'Which product are you interested in?' },
        ],
        created_time: toIsoTimestamp(now),
      },
      created: now,
      updated: now,
      deleted: false,
    });
    ctx.store.connect(page.id, 'leadgen_forms', formId);
  },
  routes: [
    { method: 'GET', pattern: '/:id/leads', coverage: ['LeadgenForm/leads', 'Ad/leads'], handler: handleGetLeads },
    { method: 'GET', pattern: '/:id/test_leads', coverage: ['LeadgenForm/test_leads'], handler: handleGetTestLeads },
    { method: 'POST', pattern: '/:id/test_leads', coverage: ['LeadgenForm/test_leads'], handler: handleCreateTestLead },
  ],
  hooks: {
    'Page/leadgen_forms': {
      beforeCreate(ctx: RequestContext, params: Params): Params {
        const pageId = ctx.req.segments[0] ?? '';
        const validated = validateLeadFormParams(params);
        return { ...validated, page_id: pageId };
      },
      afterCreate(ctx: RequestContext, obj: GraphObject): void {
        const now = ctx.clock.nowMs();
        ctx.store.putObject({
          ...obj,
          fields: {
            ...obj.fields,
            created_time: toIsoTimestamp(now),
            status: obj.fields.status ?? 'ACTIVE',
          },
        });
      },
    },
    LeadgenForm: {
      beforeUpdate(_ctx: RequestContext, _obj: GraphObject, params: Params): Params {
        if (params.status !== undefined) {
          const st = String(params.status).toUpperCase();
          if (!FORM_STATUSES.has(st)) throw invalidParameter(`Invalid LeadgenForm status: ${st}`, 'status');
          return { ...params, status: st };
        }
        return params;
      },
      read: {
        leads_count: (ctx, obj) => ctx.store.listConnected(obj.id, 'leads').length,
        organic_leads_count: (ctx, obj) =>
          ctx.store.listConnected(obj.id, 'leads').filter((l) => l.fields.is_organic === true).length,
        expired_leads_count: () => 0,
        created_time: (_ctx, obj) => obj.fields.created_time ?? toIsoTimestamp(obj.created),
      },
    },
    Lead: {
      beforeRead(ctx: RequestContext): void {
        assertLeadsRetrieval(ctx);
      },
      read: {
        field_data: (ctx, obj) => {
          assertLeadsRetrieval(ctx);
          return obj.fields.field_data ?? [];
        },
        custom_disclaimer_responses: (ctx, obj) => {
          assertLeadsRetrieval(ctx);
          return obj.fields.custom_disclaimer_responses ?? [];
        },
        ad_id: (ctx, obj) => {
          assertLeadsRetrieval(ctx);
          return obj.fields.ad_id;
        },
        form_id: (ctx, obj) => {
          assertLeadsRetrieval(ctx);
          return obj.fields.form_id;
        },
      },
    },
  },
  control: [
    { method: 'POST', pattern: '/:form/submit', handler: handleControlSubmitLead },
    { method: 'GET', pattern: '/:form/submissions', handler: handleControlListSubmissions },
  ],
};

export default leadsModule;
