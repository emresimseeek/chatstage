// Audiences module: Custom Audiences, lookalikes, user upload/remove/replace sessions, sharing, TOS.
// docs: ads-commerce/marketing-api/reference/custom-audience.md
// docs: ads-commerce/marketing-api/audiences/guides/custom-audiences.md
// docs: ads-commerce/marketing-api/audiences/guides/lookalike-audiences.md
import { invalidParameter, missingParameter, unknownObject } from '../../core/errors.ts';
import { nodeType } from '../../core/route-match.ts';
import type { GraphObject, OutgoingResponse, RequestContext, SimContext, SimModule } from '../../core/types.ts';
import { parseUploadPayload, validateUploadBatch } from './hashing.ts';
import { audienceControlRoutes, audienceHooks } from './hooks.ts';
import {
  assertNotFlaggedForMembers,
  assertTosAccepted,
  computeDeliveryStatus,
  computeOperationStatus,
  getAudienceState,
  MAX_STORED_MEMBERS,
  parseSessionParam,
  REPLACE_SESSION_TIMEOUT_MS,
  replaceError,
  safeJsonParse,
  saveAudienceState,
  type AudienceSessionState,
} from './logic.ts';

function requireAudience(ctx: RequestContext, id: string): GraphObject {
  const obj = ctx.store.getObject(id);
  if (!obj || obj.type !== 'CustomAudience') {
    throw unknownObject(id);
  }
  return obj;
}

function parseAccountIds(raw: unknown): string[] {
  const parsed = typeof raw === 'string' ? safeJsonParse(raw) ?? raw : raw;
  if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean);
  if (typeof parsed === 'string') return parsed.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}

function applyMembershipUpdate(mode: 'add' | 'remove', members: string[], keys: string[]): string[] {
  const set = new Set(members);
  if (mode === 'add') {
    for (const k of keys) {
      if (set.size >= MAX_STORED_MEMBERS) break;
      set.add(k);
    }
  } else {
    for (const k of keys) set.delete(k);
  }
  return [...set];
}

function findOrCreateSession(
  sessions: AudienceSessionState[],
  sessionId: string,
  mode: 'add' | 'remove' | 'replace',
  schema: string[],
  estimatedNumTotal: number,
  nowMs: number,
): AudienceSessionState {
  let existing = sessions.find((s) => s.session_id === sessionId);
  if (!existing) {
    existing = {
      session_id: sessionId,
      mode,
      schema,
      estimated_num_total: estimatedNumTotal,
      num_received: 0,
      num_invalid: 0,
      progress: 0,
      stage: 'uploading',
      started_at: nowMs,
      updated_at: nowMs,
      last_batch_flag: false,
      last_batch_seq: 0,
    };
    sessions.push(existing);
  } else if (JSON.stringify(existing.schema) !== JSON.stringify(schema)) {
    throw invalidParameter('Schema cannot change mid-session', 'payload');
  }
  return existing;
}

function handleUsersMutation(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const audience = requireAudience(ctx, pathParams.id ?? '');
  const accountId = String(audience.fields.account_id ?? '');
  const subtype = String(audience.fields.subtype ?? 'CUSTOM');
  if (accountId) assertTosAccepted(ctx, accountId, subtype);

  const state = getAudienceState(audience);
  assertNotFlaggedForMembers(state);
  if (state.replaceActiveSessionId) {
    throw replaceError(1870145, 'Audience update in progress. Cannot add or remove users during replace session.');
  }

  const parsedResult = parseUploadPayload(ctx.req.params.payload);
  if (!parsedResult.ok) throw invalidParameter(parsedResult.error, 'payload');
  if (parsedResult.payload.schema.includes('PAGEUID') && parsedResult.payload.pageIds.length === 0) {
    throw missingParameter('payload.page_ids');
  }

  const outcome = validateUploadBatch(parsedResult.payload);
  const mode: 'add' | 'remove' = ctx.req.method === 'DELETE' ? 'remove' : 'add';
  state.members = applyMembershipUpdate(mode, state.members, outcome.acceptedKeys);
  state.lastUploadInvalidRatio = outcome.numReceived > 0 ? outcome.numInvalidEntries / outcome.numReceived : 0;

  const sessionInfo = parseSessionParam(ctx.req.params.session);
  const nowMs = ctx.clock.nowMs();
  let sessionIdOut = sessionInfo?.sessionId ?? ctx.ids.nextId();
  let totalReceived = outcome.numReceived;

  if (sessionInfo) {
    const sess = findOrCreateSession(
      state.sessions,
      sessionInfo.sessionId,
      mode,
      parsedResult.payload.schema,
      sessionInfo.estimatedNumTotal,
      nowMs,
    );
    sess.num_received += outcome.numReceived;
    sess.num_invalid += outcome.numInvalidEntries;
    sess.last_batch_seq = sessionInfo.batchSeq;
    sess.last_batch_flag = sessionInfo.lastBatchFlag;
    sess.updated_at = nowMs;
    sess.stage = sessionInfo.lastBatchFlag ? 'finished' : 'uploading';
    sess.progress = sessionInfo.lastBatchFlag
      ? 100
      : sess.estimated_num_total > 0
        ? Math.min(99, Math.round((sess.num_received / sess.estimated_num_total) * 100))
        : 50;
    sessionIdOut = sess.session_id;
    totalReceived = sess.num_received;
  }

  const updated = saveAudienceState(ctx, audience, state);
  ctx.store.putObject({
    ...updated,
    fields: {
      ...updated.fields,
      time_content_updated: ctx.clock.nowSeconds(),
      ...(outcome.hasValueColumn ? { is_value_based: true } : {}),
    },
  });
  ctx.events.emit('audience.updated', { id: audience.id, mode, received: outcome.numReceived });

  return {
    status: 200,
    body: {
      audience_id: audience.id,
      session_id: sessionIdOut,
      num_received: totalReceived,
      num_invalid_entries: outcome.numInvalidEntries,
      invalid_entry_samples: outcome.invalidEntrySamples,
    },
  };
}

function handleUsersReplace(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const audience = requireAudience(ctx, pathParams.id ?? '');
  const subtype = String(audience.fields.subtype ?? 'CUSTOM');
  if (subtype !== 'CUSTOM') {
    throw invalidParameter('usersreplace is only supported for Custom Audiences with subtype CUSTOM', 'subtype');
  }
  const accountId = String(audience.fields.account_id ?? '');
  if (accountId) assertTosAccepted(ctx, accountId, subtype);

  const state = getAudienceState(audience);
  assertNotFlaggedForMembers(state);

  const sessionInfo = parseSessionParam(ctx.req.params.session);
  if (!sessionInfo) throw missingParameter('session');
  const parsedResult = parseUploadPayload(ctx.req.params.payload);
  if (!parsedResult.ok) throw invalidParameter(parsedResult.error, 'payload');

  const nowMs = ctx.clock.nowMs();
  const existingSess = state.sessions.find((s) => s.session_id === sessionInfo.sessionId);

  if (existingSess && existingSess.last_batch_flag) {
    throw replaceError(1870159, 'Replace session is already finished.');
  }
  if (existingSess && nowMs - existingSess.started_at > REPLACE_SESSION_TIMEOUT_MS) {
    existingSess.stage = 'timed_out';
    state.members = [...new Set(state.replaceBuffer)];
    state.replaceBuffer = [];
    state.replaceActiveSessionId = null;
    saveAudienceState(ctx, audience, state);
    throw replaceError(1870158, 'Replace session timed out after 90 minutes.');
  }
  if (!existingSess) {
    if (state.replaceActiveSessionId && state.replaceActiveSessionId !== sessionInfo.sessionId) {
      throw replaceError(1870145, 'Another replace session is already in progress.');
    }
    if (sessionInfo.batchSeq !== 1) {
      throw replaceError(1870147, 'Invalid upload batch for replace: first batch_seq must be 1.');
    }
    state.replaceActiveSessionId = sessionInfo.sessionId;
    state.replaceBuffer = [];
  }

  const outcome = validateUploadBatch(parsedResult.payload);
  const sess = findOrCreateSession(
    state.sessions,
    sessionInfo.sessionId,
    'replace',
    parsedResult.payload.schema,
    sessionInfo.estimatedNumTotal,
    nowMs,
  );
  sess.num_received += outcome.numReceived;
  sess.num_invalid += outcome.numInvalidEntries;
  sess.last_batch_seq = sessionInfo.batchSeq;
  sess.last_batch_flag = sessionInfo.lastBatchFlag;
  sess.updated_at = nowMs;
  state.replaceBuffer = applyMembershipUpdate('add', state.replaceBuffer, outcome.acceptedKeys);
  state.lastUploadInvalidRatio = outcome.numReceived > 0 ? outcome.numInvalidEntries / outcome.numReceived : 0;

  if (sessionInfo.lastBatchFlag) {
    state.members = state.replaceBuffer;
    state.replaceBuffer = [];
    state.replaceActiveSessionId = null;
    sess.stage = 'finished';
    sess.progress = 100;
  } else {
    sess.stage = 'uploading';
    sess.progress = sess.estimated_num_total > 0
      ? Math.min(99, Math.round((sess.num_received / sess.estimated_num_total) * 100))
      : 50;
  }

  const updated = saveAudienceState(ctx, audience, state);
  ctx.store.putObject({
    ...updated,
    fields: { ...updated.fields, time_content_updated: ctx.clock.nowSeconds() },
  });

  return {
    status: 200,
    body: {
      audience_id: audience.id,
      session_id: sess.session_id,
      num_received: sess.num_received,
      num_invalid_entries: outcome.numInvalidEntries,
      invalid_entry_samples: outcome.invalidEntrySamples,
    },
  };
}

function handleGetSessions(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const audience = requireAudience(ctx, pathParams.id ?? '');
  const state = getAudienceState(audience);
  const filterId = ctx.req.query.get('session_id') ?? (typeof ctx.req.params.session_id === 'string' ? ctx.req.params.session_id : undefined);
  const rows = filterId ? state.sessions.filter((s) => s.session_id === filterId) : state.sessions;
  return {
    status: 200,
    body: {
      data: rows.map((s) => ({
        session_id: s.session_id,
        num_received: s.num_received,
        num_invalid_entries: s.num_invalid,
        progress: s.progress,
        stage: s.stage,
      })),
    },
  };
}

function handleShareAdAccounts(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const audience = requireAudience(ctx, pathParams.id ?? '');
  const state = getAudienceState(audience);
  const accountIds = parseAccountIds(ctx.req.params.adaccounts);
  if (accountIds.length === 0) throw missingParameter('adaccounts');

  if (ctx.req.method === 'DELETE') {
    const removeSet = new Set(accountIds);
    state.sharedAccounts = state.sharedAccounts.filter((entry) => !removeSet.has(entry.account_id));
    saveAudienceState(ctx, audience, state);
    return { status: 200, body: { success: true } };
  }

  const permissions = typeof ctx.req.params.permissions === 'string' ? ctx.req.params.permissions : 'targeting_and_insights';
  if (permissions !== 'targeting' && permissions !== 'targeting_and_insights') {
    throw invalidParameter(`Param permissions must be one of {targeting, targeting_and_insights} - got "${permissions}".`, 'permissions');
  }
  if (ctx.req.params.replace === true || ctx.req.params.replace === 'true') {
    state.sharedAccounts = [];
  }
  const sharingData: Array<Record<string, unknown>> = [];
  for (const accId of accountIds) {
    const existing = state.sharedAccounts.find((a) => a.account_id === accId);
    if (existing) existing.permissions = permissions;
    else state.sharedAccounts.push({ account_id: accId, permissions });
    sharingData.push({
      ad_acct_id: accId,
      business_id: String(audience.fields.owner_business ?? ''),
      audience_share_status: 'SHARED',
      errors: [],
    });
  }
  saveAudienceState(ctx, audience, state);
  return { status: 200, body: { success: true, sharing_data: sharingData } };
}

function handleGetSharedAdAccounts(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const audience = requireAudience(ctx, pathParams.id ?? '');
  const state = getAudienceState(audience);
  const permFilter = ctx.req.query.get('permissions');
  const rows = permFilter ? state.sharedAccounts.filter((a) => a.permissions === permFilter) : state.sharedAccounts;
  return {
    status: 200,
    body: { data: rows.map((r) => ({ id: r.account_id, account_id: r.account_id, permissions: r.permissions })) },
  };
}

function handleGetHealth(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const audience = requireAudience(ctx, pathParams.id ?? '');
  const state = getAudienceState(audience);
  return {
    status: 200,
    body: {
      data: [{
        id: audience.id,
        operation_status: computeOperationStatus(audience, state),
        delivery_status: computeDeliveryStatus(audience, state),
      }],
    },
  };
}

function handleUsersOfAnyAudience(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const accountId = pathParams.accountId ?? '';
  const account = ctx.store.getObject(accountId);
  if (!account || account.type !== 'AdAccount') throw unknownObject(accountId);
  const parsedResult = parseUploadPayload(ctx.req.params.payload);
  if (!parsedResult.ok) throw invalidParameter(parsedResult.error, 'payload');
  const outcome = validateUploadBatch(parsedResult.payload);
  for (const aud of ctx.store.listConnected(account.id, 'customaudiences')) {
    const state = getAudienceState(aud);
    const before = state.members.length;
    state.members = applyMembershipUpdate('remove', state.members, outcome.acceptedKeys);
    if (state.members.length !== before) saveAudienceState(ctx, aud, state);
  }
  return {
    status: 200,
    body: {
      audience_id: '0',
      session_id: ctx.ids.nextId(),
      num_received: outcome.numReceived,
      num_invalid_entries: outcome.numInvalidEntries,
      invalid_entry_samples: outcome.invalidEntrySamples,
    },
  };
}

const audiencesModule: SimModule = {
  name: 'audiences',
  seed(ctx: SimContext): void {
    for (const acc of ctx.store.listObjects('AdAccount', 50)) {
      if (acc.fields.tos_accepted === undefined) {
        ctx.store.putObject({
          ...acc,
          fields: {
            ...acc.fields,
            tos_accepted: { custom_audience_tos: 1 },
            user_tos_accepted: { custom_audience_tos: 1 },
          },
        });
      }
    }
  },
  routes: [
    { method: 'POST', pattern: '/:id/users', scopes: ['ads_management'], coverage: ['CustomAudience/users'], handler: handleUsersMutation },
    { method: 'DELETE', pattern: '/:id/users', scopes: ['ads_management'], coverage: ['CustomAudience/users'], handler: handleUsersMutation },
    { method: 'POST', pattern: '/:id/usersreplace', scopes: ['ads_management'], coverage: ['CustomAudience/usersreplace'], handler: handleUsersReplace },
    { method: 'GET', pattern: '/:id/sessions', coverage: ['CustomAudience/sessions'], handler: handleGetSessions },
    { method: 'POST', pattern: '/:id/ad_accounts', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'CustomAudience', scopes: ['ads_management'], coverage: ['CustomAudience/ad_accounts'], handler: handleShareAdAccounts },
    { method: 'DELETE', pattern: '/:id/ad_accounts', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'CustomAudience', scopes: ['ads_management'], coverage: ['CustomAudience/ad_accounts'], handler: handleShareAdAccounts },
    { method: 'GET', pattern: '/:id/adaccounts', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'CustomAudience', coverage: ['CustomAudience/adaccounts'], handler: handleGetSharedAdAccounts },
    { method: 'GET', pattern: '/:id/shared_account_info', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'CustomAudience', coverage: ['CustomAudience/shared_account_info'], handler: handleGetSharedAdAccounts },
    { method: 'GET', pattern: '/:id/health', coverage: ['CustomAudience/health'], handler: handleGetHealth },
    { method: 'DELETE', pattern: '/:accountId/usersofanyaudience', scopes: ['ads_management'], coverage: ['AdAccount/usersofanyaudience'], handler: handleUsersOfAnyAudience },
  ],
  hooks: audienceHooks,
  control: audienceControlRoutes,
};

export default audiencesModule;
