// Lead Ads validation, filtering, webhook payload construction and permission checks.
// docs: ads-commerce/marketing-api/guides/lead-ads/create.md
// docs: ads-commerce/marketing-api/guides/lead-ads/retrieving.md
// docs: ads-commerce/marketing-api/guides/lead-ads/testing-troubleshooting.md
// docs: ads-commerce/marketing-api/guides/lead-ads/quickstart/webhooks-integration.md
import { invalidParameter, missingPermission } from '../../core/errors.ts';
import type { GraphObject, Params, RequestContext } from '../../core/types.ts';

export const FORM_STATUSES = new Set(['ACTIVE', 'ARCHIVED', 'DELETED']);

export const QUESTION_TYPES = new Set([
  'FULL_NAME',
  'FIRST_NAME',
  'LAST_NAME',
  'EMAIL',
  'PHONE',
  'CITY',
  'STATE',
  'ZIP',
  'COUNTRY',
  'STREET_ADDRESS',
  'DATE_OF_BIRTH',
  'GENDER',
  'MARITIME_STATUS',
  'MARITAL_STATUS',
  'MILITARY_STATUS',
  'RELATIONSHIP_STATUS',
  'COMPANY_NAME',
  'JOB_TITLE',
  'WORK_EMAIL',
  'WORK_PHONE_NUMBER',
  'CUSTOM',
  'DATE_TIME',
  'STORE_LOOKUP',
  'ID_AR_DNI',
  'ID_CPF',
  'ID_CL_RUT',
  'ID_CO_CC',
  'ID_EC_CI',
  'ID_PE_DNI',
]);

export interface LeadFieldDatum {
  name: string;
  values: string[];
}

export interface LeadDisclaimerResponse {
  checkbox_key: string;
  is_checked: string;
}

export interface LeadFilterRule {
  field: string;
  operator: string;
  value: number | string;
}

function parseJsonValue(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  const code = trimmed.codePointAt(0);
  if (code === 0x5b || code === 0x7b) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

export function assertLeadsRetrieval(ctx: RequestContext): void {
  if (!ctx.token || !ctx.token.scopes.includes('leads_retrieval')) {
    throw missingPermission('leads_retrieval');
  }
}

export function assertPagesManageAds(ctx: RequestContext): void {
  // Observed on the real API, December 2026: /{page}/leadgen_forms requires pages_manage_ads (403 #200).
  if (!ctx.token || (!ctx.token.scopes.includes('*') && !ctx.token.scopes.includes('pages_manage_ads'))) {
    throw missingPermission('pages_manage_ads');
  }
}

export function validateLeadFormParams(params: Params): Params {
  const name = typeof params.name === 'string' ? params.name.trim() : '';
  if (!name) throw invalidParameter('name is required for LeadgenForm', 'name');
  const rawQuestions = parseJsonValue(params.questions);
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    throw invalidParameter('questions must be a non-empty array', 'questions');
  }
  const normalizedQuestions: Array<Record<string, unknown>> = [];
  for (let i = 0; i < rawQuestions.length; i += 1) {
    const q = rawQuestions[i];
    if (!q || typeof q !== 'object' || Array.isArray(q)) {
      throw invalidParameter(`questions[${i}] must be an object`, 'questions');
    }
    const rec = q as Record<string, unknown>;
    const qType = typeof rec.type === 'string' ? rec.type.trim().toUpperCase() : '';
    if (!qType || !QUESTION_TYPES.has(qType)) {
      throw invalidParameter(`Param questions[${i}].type must be one of {${[...QUESTION_TYPES].join(', ')}} - got "${qType}".`, 'questions');
    }
    if (qType === 'CUSTOM' && typeof rec.label !== 'string') {
      throw invalidParameter(`questions[${i}].label is required for CUSTOM question`, 'questions');
    }
    normalizedQuestions.push({ ...rec, type: qType });
  }
  const status = typeof params.status === 'string' ? params.status.toUpperCase() : 'ACTIVE';
  if (!FORM_STATUSES.has(status)) {
    throw invalidParameter(`Param status must be one of {${[...FORM_STATUSES].join(', ')}} - got "${status}".`, 'status');
  }
  return {
    ...params,
    name,
    questions: normalizedQuestions,
    status,
  };
}

export function normalizeFieldData(raw: unknown): LeadFieldDatum[] {
  const parsed = parseJsonValue(raw);
  if (Array.isArray(parsed)) {
    const out: LeadFieldDatum[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const name = typeof rec.name === 'string' ? rec.name.trim() : '';
      if (!name) continue;
      const vals = Array.isArray(rec.values)
        ? rec.values.map((v) => String(v))
        : rec.value !== undefined
          ? [String(rec.value)]
          : [];
      out.push({ name, values: vals });
    }
    return out;
  }
  if (parsed && typeof parsed === 'object') {
    const out: LeadFieldDatum[] = [];
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const vals = Array.isArray(v) ? v.map(String) : [String(v ?? '')];
      out.push({ name: k, values: vals });
    }
    return out;
  }
  return [];
}

export function normalizeDisclaimerResponses(raw: unknown): LeadDisclaimerResponse[] {
  const parsed = parseJsonValue(raw);
  if (!Array.isArray(parsed)) return [];
  const out: LeadDisclaimerResponse[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const key = typeof rec.checkbox_key === 'string' ? rec.checkbox_key : '';
    if (!key) continue;
    const checked = rec.is_checked === true || rec.is_checked === 'true' || rec.is_checked === '1' || rec.is_checked === 1;
    out.push({ checkbox_key: key, is_checked: checked ? '1' : '' });
  }
  return out;
}

export function parseLeadFiltering(raw: unknown): LeadFilterRule[] {
  const parsed = parseJsonValue(raw);
  if (!Array.isArray(parsed)) return [];
  const rules: LeadFilterRule[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.field !== 'string' || typeof rec.operator !== 'string') continue;
    if (rec.value === undefined || rec.value === null) continue;
    rules.push({
      field: rec.field,
      operator: rec.operator.toUpperCase(),
      value: typeof rec.value === 'number' ? rec.value : String(rec.value),
    });
  }
  return rules;
}

export function matchesLeadFilters(lead: GraphObject, rules: readonly LeadFilterRule[]): boolean {
  const createdSec = Math.floor(lead.created / 1000);
  for (const rule of rules) {
    if (rule.field !== 'time_created') continue;
    const target = Number(rule.value);
    if (!Number.isFinite(target)) continue;
    switch (rule.operator) {
      case 'LESS_THAN':
        if (!(createdSec < target)) return false;
        break;
      case 'LESS_THAN_OR_EQUAL':
        if (!(createdSec <= target)) return false;
        break;
      case 'GREATER_THAN':
        if (!(createdSec > target)) return false;
        break;
      case 'GREATER_THAN_OR_EQUAL':
        if (!(createdSec >= target)) return false;
        break;
      default:
        throw invalidParameter(`Param filtering.operator must be one of {LESS_THAN, LESS_THAN_OR_EQUAL, GREATER_THAN, GREATER_THAN_OR_EQUAL} - got "${rule.operator}".`, 'filtering');
    }
  }
  return true;
}

export function buildLeadgenWebhookPayload(params: {
  pageId: string;
  formId: string;
  leadId: string;
  adId?: string;
  adsetId?: string;
  createdTimeSec: number;
}): Record<string, unknown> {
  return {
    object: 'page',
    entry: [
      {
        id: params.pageId,
        time: params.createdTimeSec,
        changes: [
          {
            field: 'leadgen',
            value: {
              leadgen_id: params.leadId,
              page_id: params.pageId,
              form_id: params.formId,
              adgroup_id: params.adsetId ?? '0',
              ad_id: params.adId ?? '0',
              created_time: params.createdTimeSec,
            },
          },
        ],
      },
    ],
  };
}

export function toIsoTimestamp(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+0000');
}
