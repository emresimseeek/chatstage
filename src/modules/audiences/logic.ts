// Custom Audience domain rules: privacy-safe sizing, TOS, status flags, lookalikes, sessions.
// docs: ads-commerce/marketing-api/reference/custom-audience.md
// docs: ads-commerce/marketing-api/audiences/guides/custom-audiences.md
// docs: ads-commerce/marketing-api/audiences/guides/lookalike-audiences.md
// docs: ads-commerce/marketing-api/audiences/reference/custom-audience-terms-of-service.md
import { GraphError, invalidParameter } from '../../core/errors.ts';
import type { GraphObject, Params, RequestContext } from '../../core/types.ts';

export const REPLACE_SESSION_TIMEOUT_MS = 90 * 60 * 1000;
export const MIN_LOOKALIKE_SEED_SIZE = 100;
export const MAX_STORED_MEMBERS = 50_000;
export const MAX_SESSIONS_PER_AUDIENCE = 100;

export interface AudienceSessionState {
  session_id: string;
  mode: 'add' | 'remove' | 'replace';
  schema: string[];
  estimated_num_total: number;
  num_received: number;
  num_invalid: number;
  progress: number;
  stage: 'uploading' | 'processing' | 'finished' | 'timed_out';
  started_at: number;
  updated_at: number;
  last_batch_flag: boolean;
  last_batch_seq: number;
}

export interface AudienceInternalState {
  members: string[];
  sessions: AudienceSessionState[];
  replaceActiveSessionId: string | null;
  replaceBuffer: string[];
  sharedAccounts: Array<{ account_id: string; permissions: string }>;
  labelsByAccount: Record<string, string[]>;
  flagged: boolean;
  violatingFields: string[];
  inactiveLookalike: boolean;
  lastUploadInvalidRatio: number;
}

export function getAudienceState(obj: GraphObject): AudienceInternalState {
  const raw = obj.fields._sim_audience;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    return {
      members: Array.isArray(rec.members) ? rec.members.map(String) : [],
      sessions: Array.isArray(rec.sessions) ? (rec.sessions as AudienceSessionState[]) : [],
      replaceActiveSessionId: typeof rec.replaceActiveSessionId === 'string' ? rec.replaceActiveSessionId : null,
      replaceBuffer: Array.isArray(rec.replaceBuffer) ? rec.replaceBuffer.map(String) : [],
      sharedAccounts: Array.isArray(rec.sharedAccounts)
        ? (rec.sharedAccounts as Array<{ account_id: string; permissions: string }>)
        : [],
      labelsByAccount:
        rec.labelsByAccount && typeof rec.labelsByAccount === 'object' && !Array.isArray(rec.labelsByAccount)
          ? (rec.labelsByAccount as Record<string, string[]>)
          : {},
      flagged: rec.flagged === true,
      violatingFields: Array.isArray(rec.violatingFields) ? rec.violatingFields.map(String) : [],
      inactiveLookalike: rec.inactiveLookalike === true,
      lastUploadInvalidRatio: typeof rec.lastUploadInvalidRatio === 'number' ? rec.lastUploadInvalidRatio : 0,
    };
  }
  return {
    members: [],
    sessions: [],
    replaceActiveSessionId: null,
    replaceBuffer: [],
    sharedAccounts: [],
    labelsByAccount: {},
    flagged: false,
    violatingFields: [],
    inactiveLookalike: false,
    lastUploadInvalidRatio: 0,
  };
}

export function saveAudienceState(ctx: RequestContext, obj: GraphObject, state: AudienceInternalState): GraphObject {
  const cappedSessions = state.sessions.slice(-MAX_SESSIONS_PER_AUDIENCE);
  const updated: GraphObject = {
    ...obj,
    fields: {
      ...obj.fields,
      _sim_audience: { ...state, sessions: cappedSessions },
    },
    updated: ctx.clock.nowMs(),
  };
  ctx.store.putObject(updated);
  return updated;
}

/**
 * Privacy-preserving size bounds that never reveal exact small counts.
 * docs: ads-commerce/marketing-api/reference/custom-audience.md
 * docs: ads-commerce/marketing-api/audiences/guides/lookalike-audiences.md#inactive
 */
export function computeSizeBounds(obj: GraphObject, state: AudienceInternalState): { lower: number; upper: number } {
  const subtype = String(obj.fields.subtype ?? 'CUSTOM');
  if (subtype === 'LOOKALIKE') {
    if (state.inactiveLookalike) {
      return { lower: -1, upper: -1 };
    }
    const ratio = extractLookalikeRatio(obj.fields.lookalike_spec);
    const estimate = Math.max(10_000, Math.round(ratio * 100_000_000));
    const low = Math.floor(estimate * 0.9 / 1000) * 1000;
    const high = Math.ceil(estimate * 1.1 / 1000) * 1000;
    return { lower: low, upper: high };
  }
  const exact = state.members.length;
  if (exact === 0) return { lower: 0, upper: 0 };
  if (exact < 100) return { lower: 20, upper: 100 };
  if (exact < 1000) {
    const low = Math.floor(exact / 100) * 100;
    const high = Math.ceil((exact + 1) / 100) * 100;
    return { lower: Math.max(100, low), upper: Math.min(1000, Math.max(low + 100, high)) };
  }
  const low = Math.floor((exact * 0.9) / 100) * 100;
  const high = Math.ceil((exact * 1.1) / 100) * 100;
  return { lower: low, upper: high };
}

export function extractLookalikeRatio(rawSpec: unknown): number {
  const parsed = typeof rawSpec === 'string' ? safeJsonParse(rawSpec) : rawSpec;
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const ratio = (parsed as Record<string, unknown>).ratio;
    if (typeof ratio === 'number' && Number.isFinite(ratio)) return ratio;
    const type = (parsed as Record<string, unknown>).type;
    if (type === 'reach') return 0.05;
    if (type === 'similarity') return 0.01;
  }
  return 0.01;
}

export function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

export function computeOperationStatus(obj: GraphObject, state: AudienceInternalState): { code: number; description: string } {
  if (state.flagged) {
    return {
      code: 471,
      description: 'The custom audience or lookalike is blocked because it suggests the use of information not allowed under Meta terms.',
    };
  }
  if (state.replaceActiveSessionId) {
    return { code: 414, description: 'Replace in progress' };
  }
  const subtype = String(obj.fields.subtype ?? 'CUSTOM');
  if (subtype === 'LOOKALIKE' && state.inactiveLookalike) {
    return { code: 450, description: 'This lookalike audience is inactive.' };
  }
  if (subtype === 'CUSTOM') {
    if (state.members.length === 0 && state.sessions.length === 0) {
      return { code: 410, description: 'No upload. No file has been uploaded' };
    }
    if (state.lastUploadInvalidRatio > 0.5) {
      return { code: 412, description: 'High rate of invalid entries in the last upload session.' };
    }
  }
  return { code: 200, description: 'Normal' };
}

export function computeDeliveryStatus(obj: GraphObject, state: AudienceInternalState): { code: number; description: string } {
  if (state.flagged) {
    return { code: 400, description: 'This audience cannot be used because of integrity restrictions.' };
  }
  const subtype = String(obj.fields.subtype ?? 'CUSTOM');
  if (subtype === 'LOOKALIKE') {
    return { code: 200, description: 'This audience is ready for use.' };
  }
  if (subtype === 'CUSTOM' && state.members.length < 20) {
    return { code: 300, description: 'This audience is too small to use.' };
  }
  return { code: 200, description: 'This audience is ready for use.' };
}

export function assertTosAccepted(ctx: RequestContext, adAccountId: string, subtype: string): void {
  if (subtype !== 'CUSTOM' && subtype !== 'MEASUREMENT') return;
  const account = ctx.store.getObject(adAccountId);
  if (!account) return;
  const tos = account.fields.tos_accepted;
  const accepted =
    tos !== null &&
    typeof tos === 'object' &&
    !Array.isArray(tos) &&
    Number((tos as Record<string, unknown>).custom_audience_tos) === 1;
  if (!accepted) {
    throw new GraphError({
      status: 403,
      code: 200,
      subcode: 1870090,
      type: 'OAuthException',
      message: '(#200) Custom Audience Terms Not Accepted',
      userTitle: 'Custom Audience Terms Not Accepted',
      userMessage: 'You must accept the Custom Audience Terms of Service before creating or updating this audience.',
    });
  }
}

export function assertNotFlaggedForMembers(state: AudienceInternalState): void {
  if (!state.flagged) return;
  throw new GraphError({
    status: 400,
    code: 100,
    subcode: 1713230,
    type: 'OAuthException',
    message: 'Invalid parameter',
    userTitle: 'Audience Upload Blocked',
    userMessage: 'Before updating user memberships, you must resolve integrity restrictions on this Data File Custom Audience.',
  });
}

export function assertNotFlaggedForEdit(obj: GraphObject, state: AudienceInternalState, params: Params): void {
  if (!state.flagged) return;
  const subtype = String(obj.fields.subtype ?? 'CUSTOM');
  if (subtype === 'CUSTOM' || subtype === 'LOOKALIKE') {
    throw new GraphError({
      status: 400,
      code: 100,
      subcode: 1713228,
      type: 'OAuthException',
      message: 'Invalid parameter',
      userTitle: 'Custom Audience Cannot Be Edited',
      userMessage: 'This audience cannot be edited due to integrity restrictions. Please appeal the restrictions or create a new audience.',
    });
  }
  const missing = state.violatingFields.some((f) => !(f in params));
  if (missing || !('rule' in params)) {
    throw new GraphError({
      status: 400,
      code: 100,
      subcode: 1713231,
      type: 'OAuthException',
      message: 'Invalid parameter',
      userTitle: 'Update Restricted Fields and Rule',
      userMessage: 'This custom audience has integrity restrictions. To continue, you must update the restricted fields and the rule in your current edit.',
    });
  }
}

export function replaceError(subcode: number, message: string): GraphError {
  return new GraphError({
    status: 400,
    code: 2650,
    subcode,
    type: 'OAuthException',
    message,
  });
}

export function validateLookalikeCreation(ctx: RequestContext, params: Params): void {
  const rawSpec = typeof params.lookalike_spec === 'string' ? safeJsonParse(params.lookalike_spec) : params.lookalike_spec;
  if (!rawSpec || typeof rawSpec !== 'object' || Array.isArray(rawSpec)) {
    throw invalidParameter('lookalike_spec is required and must be valid JSON', 'lookalike_spec');
  }
  const spec = rawSpec as Record<string, unknown>;
  // v27.0 removes country and location_spec from lookalike_spec creation.
  // docs: ads-commerce/marketing-api/audiences/guides/lookalike-audiences.md#create
  if (ctx.req.version === 'v27.0' && ('country' in spec || 'location_spec' in spec)) {
    throw invalidParameter(
      'country and location_spec in lookalike_spec are no longer accepted in v27.0',
      'lookalike_spec',
    );
  }
  const ratio = spec.ratio;
  const type = spec.type;
  if (ratio === undefined && type === undefined) {
    throw invalidParameter('lookalike_spec must specify either ratio or type', 'lookalike_spec');
  }
  if (ratio !== undefined) {
    const r = Number(ratio);
    if (!Number.isFinite(r) || r < 0.01 || r > 0.2) {
      throw invalidParameter('lookalike_spec.ratio must be between 0.01 and 0.20', 'lookalike_spec');
    }
    if (spec.starting_ratio !== undefined) {
      const sr = Number(spec.starting_ratio);
      if (!Number.isFinite(sr) || sr < 0 || sr >= r) {
        throw invalidParameter('lookalike_spec.starting_ratio must be less than ratio', 'lookalike_spec');
      }
    }
  }
  if (spec.conversion_type === 'campaign_conversions' || spec.conversion_type === 'page_like') {
    return;
  }
  const originId = typeof params.origin_audience_id === 'string' ? params.origin_audience_id : '';
  if (!originId) {
    throw invalidParameter('origin_audience_id is required for custom audience lookalikes', 'origin_audience_id');
  }
  const seed = ctx.store.getObject(originId);
  if (!seed || seed.type !== 'CustomAudience') {
    throw invalidParameter(`Origin audience ${originId} not found`, 'origin_audience_id');
  }
  const seedState = getAudienceState(seed);
  if (seedState.flagged) {
    throw new GraphError({
      status: 400,
      code: 100,
      subcode: 1713232,
      type: 'OAuthException',
      message: 'Invalid parameter',
      userTitle: 'Seed audience restricted',
      userMessage: 'The seed audience you selected cannot be used to create a lookalike audience because it has integrity restrictions.',
    });
  }
  if (seedState.members.length < MIN_LOOKALIKE_SEED_SIZE && String(seed.fields.subtype ?? 'CUSTOM') === 'CUSTOM') {
    throw invalidParameter(
      `Origin audience must have at least ${MIN_LOOKALIKE_SEED_SIZE} members to create a lookalike audience`,
      'origin_audience_id',
    );
  }
}

export function parseSessionParam(rawSession: unknown): {
  sessionId: string;
  batchSeq: number;
  lastBatchFlag: boolean;
  estimatedNumTotal: number;
} | null {
  const parsed = typeof rawSession === 'string' ? safeJsonParse(rawSession) : rawSession;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const rec = parsed as Record<string, unknown>;
  const sessionId = rec.session_id !== undefined ? String(rec.session_id).trim() : '';
  if (!sessionId) return null;
  const batchSeq = rec.batch_seq !== undefined ? Number(rec.batch_seq) : 1;
  const lastBatchFlag = rec.last_batch_flag === true || rec.last_batch_flag === 'true';
  const estimatedNumTotal = rec.estimated_num_total !== undefined ? Number(rec.estimated_num_total) : 0;
  return {
    sessionId,
    batchSeq: Number.isInteger(batchSeq) && batchSeq >= 1 ? batchSeq : 1,
    lastBatchFlag,
    estimatedNumTotal: Number.isFinite(estimatedNumTotal) && estimatedNumTotal >= 0 ? estimatedNumTotal : 0,
  };
}
