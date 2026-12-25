// Control handlers and node hooks for the audiences module.
// docs: ads-commerce/marketing-api/reference/custom-audience.md
// docs: ads-commerce/marketing-api/audiences/reference/custom-audience-terms-of-service.md
import { GraphError } from '../../core/errors.ts';
import type { GraphObject, NodeHooks, OutgoingResponse, Params, RequestContext, Route } from '../../core/types.ts';
import {
  assertNotFlaggedForEdit,
  assertTosAccepted,
  computeDeliveryStatus,
  computeOperationStatus,
  computeSizeBounds,
  getAudienceState,
  safeJsonParse,
  saveAudienceState,
  validateLookalikeCreation,
} from './logic.ts';

function handleControlTos(ctx: RequestContext): OutgoingResponse {
  const accountId = typeof ctx.req.params.ad_account_id === 'string' ? ctx.req.params.ad_account_id : '';
  const account = ctx.store.getObject(accountId);
  if (!account || account.type !== 'AdAccount') {
    return { status: 404, body: { error: { code: 'not_found', message: `AdAccount ${accountId} not found` } } };
  }
  const accepted = ctx.req.params.accepted === true || ctx.req.params.accepted === 1 ? 1 : 0;
  ctx.store.putObject({
    ...account,
    fields: {
      ...account.fields,
      tos_accepted: { custom_audience_tos: accepted },
      user_tos_accepted: { custom_audience_tos: accepted },
    },
    updated: ctx.clock.nowMs(),
  });
  return { status: 200, body: { id: accountId, custom_audience_tos: accepted } };
}

function handleControlFlag(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const obj = ctx.store.getObject(pathParams.id ?? '');
  if (!obj || obj.type !== 'CustomAudience') {
    return { status: 404, body: { error: { code: 'not_found', message: 'CustomAudience not found' } } };
  }
  const state = getAudienceState(obj);
  state.flagged = ctx.req.params.flagged === true;
  state.violatingFields = Array.isArray(ctx.req.params.violating_fields)
    ? ctx.req.params.violating_fields.map(String)
    : state.flagged
      ? ['name']
      : [];
  saveAudienceState(ctx, obj, state);
  return { status: 200, body: { id: obj.id, flagged: state.flagged, violating_fields: state.violatingFields } };
}

function handleControlMembers(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const obj = ctx.store.getObject(pathParams.id ?? '');
  if (!obj || obj.type !== 'CustomAudience') {
    return { status: 404, body: { error: { code: 'not_found', message: 'CustomAudience not found' } } };
  }
  const state = getAudienceState(obj);
  const bounds = computeSizeBounds(obj, state);
  return { status: 200, body: { id: obj.id, exact_count: state.members.length, bounds, sessions: state.sessions } };
}

export const audienceControlRoutes: Route[] = [
  { method: 'POST', pattern: '/tos', handler: handleControlTos },
  { method: 'POST', pattern: '/:id/flag', handler: handleControlFlag },
  { method: 'GET', pattern: '/:id/members', handler: handleControlMembers },
];

export const audienceHooks: Record<string, NodeHooks> = {
  'AdAccount/customaudiences': {
    beforeCreate(ctx: RequestContext, params: Params): Params {
      const accountId = ctx.req.segments[0] ?? '';
      const subtype = String(params.subtype ?? 'CUSTOM');
      assertTosAccepted(ctx, accountId, subtype);
      if (subtype === 'LOOKALIKE') {
        validateLookalikeCreation(ctx, params);
      }
      if (subtype === 'WEBSITE' && typeof params.rule === 'string') {
        const parsed = safeJsonParse(params.rule);
        if (!parsed || typeof parsed !== 'object') {
          throw new GraphError({ status: 400, code: 100, subcode: 1713098, type: 'OAuthException', message: 'Invalid rule JSON format' });
        }
      }
      return {
        ...params,
        account_id: accountId.replace(/^act_/, ''),
        subtype,
        retention_days: params.retention_days ?? 0,
      };
    },
    afterCreate(ctx: RequestContext, obj: GraphObject): void {
      const accountId = ctx.req.segments[0] ?? '';
      const nowSec = ctx.clock.nowSeconds();
      const originId = typeof obj.fields.origin_audience_id === 'string' ? obj.fields.origin_audience_id : undefined;
      ctx.store.putObject({
        ...obj,
        fields: {
          ...obj.fields,
          account_id: accountId.replace(/^act_/, ''),
          time_created: nowSec,
          time_updated: nowSec,
          time_content_updated: nowSec,
          _sim_audience: {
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
          },
        },
      });
      if (originId) {
        const origin = ctx.store.getObject(originId);
        if (origin && origin.type === 'CustomAudience') {
          const existing = Array.isArray(origin.fields.lookalike_audience_ids)
            ? origin.fields.lookalike_audience_ids.map(String)
            : [];
          ctx.store.putObject({
            ...origin,
            fields: { ...origin.fields, lookalike_audience_ids: [...existing, obj.id] },
            updated: ctx.clock.nowMs(),
          });
        }
      }
    },
  },
  CustomAudience: {
    beforeUpdate(ctx: RequestContext, obj: GraphObject, params: Params): Params {
      const state = getAudienceState(obj);
      assertNotFlaggedForEdit(obj, state, params);
      const actingAccountId = params.acting_account_id !== undefined ? String(params.acting_account_id) : undefined;
      if (actingAccountId && Array.isArray(params.audience_labels)) {
        state.labelsByAccount[actingAccountId] = params.audience_labels.map(String);
        saveAudienceState(ctx, obj, state);
        const rest = { ...params };
        delete rest.audience_labels;
        delete rest.acting_account_id;
        return { ...rest, time_updated: ctx.clock.nowSeconds() };
      }
      return { ...params, time_updated: ctx.clock.nowSeconds() };
    },
    read: {
      approximate_count_lower_bound: (_ctx, obj) => computeSizeBounds(obj, getAudienceState(obj)).lower,
      approximate_count_upper_bound: (_ctx, obj) => computeSizeBounds(obj, getAudienceState(obj)).upper,
      operation_status: (_ctx, obj) => computeOperationStatus(obj, getAudienceState(obj)),
      delivery_status: (_ctx, obj) => computeDeliveryStatus(obj, getAudienceState(obj)),
      fields_violating_integrity_policy: (_ctx, obj) => getAudienceState(obj).violatingFields,
      audience_labels: (ctx, obj) => {
        const acting = ctx.req.query.get('acting_account_id');
        if (acting) return getAudienceState(obj).labelsByAccount[acting] ?? [];
        return obj.fields.audience_labels ?? [];
      },
      lookalike_audience_ids: (_ctx, obj) => obj.fields.lookalike_audience_ids ?? [],
      time_created: (_ctx, obj) => obj.fields.time_created ?? Math.floor(obj.created / 1000),
      time_updated: (_ctx, obj) => obj.fields.time_updated ?? Math.floor(obj.updated / 1000),
      time_content_updated: (_ctx, obj) => obj.fields.time_content_updated ?? Math.floor(obj.updated / 1000),
    },
  },
};
