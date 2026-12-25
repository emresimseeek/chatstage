// Control API handlers for per-phone, per-account (WABA) health state and template review/quality/category.
import type { GraphObject, OutgoingResponse, RequestContext } from '../../core/types.ts';
import { controlError } from './errors.ts';
import { computeHealthStatus } from './health.ts';
import { getMessagingLimitSnapshot, setPortfolioMessagingTier, tierNumericLimit } from './limits.ts';
import { findWabaForPhone, getTemplate, normalizeDigits, TYPE_PHONE, TYPE_WABA } from './state.ts';
import { reviewTemplate, updateTemplateCategory, updateTemplateQuality } from './templates.ts';
import { dispatchAccountWebhook } from './webhooks.ts';

const ALLOWED_HEALTH_STATES = new Set(['ok', 'unverified', 'locked', 'unregistered', 'payment_missing']);

function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

export async function handleTemplateControl(
  ctx: RequestContext,
  pathParams: Record<string, string>,
  op: 'review' | 'quality' | 'category',
): Promise<OutgoingResponse> {
  const tpl = getTemplate(ctx, pathParams.id ?? '');
  if (!tpl) return controlError(404, 'not_found', 'Template not found');
  if (op === 'review') {
    const status = String(ctx.req.params.status ?? 'APPROVED').toUpperCase();
    const reason = typeof ctx.req.params.reason === 'string' ? ctx.req.params.reason : 'NONE';
    const rejectionInfo = asRecord(ctx.req.params.rejection_info) as { reason: string; recommendation: string } | null;
    return { status: 200, body: await reviewTemplate(ctx, tpl, status, reason, rejectionInfo ?? undefined) };
  }
  if (op === 'quality') {
    const score = String(ctx.req.params.quality_score ?? 'GREEN').toUpperCase();
    return { status: 200, body: await updateTemplateQuality(ctx, tpl, score) };
  }
  const category = String(ctx.req.params.category ?? tpl.category).toUpperCase();
  return { status: 200, body: await updateTemplateCategory(ctx, tpl, category, ctx.req.params.impending === true) };
}

export async function handlePhoneStateControl(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): Promise<OutgoingResponse> {
  const phone = ctx.store.getObject(pathParams.id ?? '');
  if (!phone || phone.type !== TYPE_PHONE) return controlError(404, 'not_found', 'Phone not found');
  if (ctx.req.method === 'GET') {
    return {
      status: 200,
      body: {
        ...phone.fields,
        allowed_recipients_enabled: phone.fields.allowed_recipients_enabled === true,
        allowed_recipients: Array.isArray(phone.fields.allowed_recipients) ? phone.fields.allowed_recipients : [],
        health_state: typeof phone.fields.health_state === 'string' ? phone.fields.health_state : 'ok',
        health_status: computeHealthStatus(ctx, phone, 'PHONE_NUMBER'),
        messaging_limit: getMessagingLimitSnapshot(ctx, phone),
      },
    };
  }
  const patch: Record<string, unknown> = {};
  for (const k of ['status', 'quality_rating', 'code_verification_status', 'name_status', 'messaging_limit_tier']) {
    if (ctx.req.params[k] !== undefined) patch[k] = ctx.req.params[k];
  }
  const requestedTier = typeof ctx.req.params.whatsapp_business_manager_messaging_limit === 'string'
    ? ctx.req.params.whatsapp_business_manager_messaging_limit
    : typeof ctx.req.params.messaging_limit_tier === 'string'
      ? ctx.req.params.messaging_limit_tier
      : undefined;
  if (requestedTier) {
    const normalized = setPortfolioMessagingTier(ctx, phone, requestedTier);
    patch.messaging_limit_tier = normalized;
    patch.whatsapp_business_manager_messaging_limit = normalized;
  }
  if (ctx.req.params.allowed_recipients_enabled !== undefined) {
    if (typeof ctx.req.params.allowed_recipients_enabled !== 'boolean') {
      return controlError(400, 'invalid_params', 'allowed_recipients_enabled must be a boolean');
    }
    patch.allowed_recipients_enabled = ctx.req.params.allowed_recipients_enabled;
  }
  if (ctx.req.params.allowed_recipients !== undefined) {
    if (!Array.isArray(ctx.req.params.allowed_recipients)) {
      return controlError(400, 'invalid_params', 'allowed_recipients must be an array of phone numbers');
    }
    patch.allowed_recipients = ctx.req.params.allowed_recipients
      .map((entry) => normalizeDigits(String(entry)))
      .filter(Boolean);
  }
  if (typeof ctx.req.params.health_state === 'string') {
    const hs = ctx.req.params.health_state.trim().toLowerCase();
    if (!ALLOWED_HEALTH_STATES.has(hs)) {
      return controlError(400, 'invalid_health_state', `health_state must be one of: ${[...ALLOWED_HEALTH_STATES].join(', ')}`);
    }
    patch.health_state = hs;
  }
  const updated: GraphObject = { ...phone, fields: { ...phone.fields, ...patch, id: phone.id }, updated: ctx.clock.nowMs() };
  ctx.store.putObject(updated);
  const waba = findWabaForPhone(ctx, phone.id);
  if (waba && requestedTier) {
    const normTier = String(patch.whatsapp_business_manager_messaging_limit ?? requestedTier);
    await dispatchAccountWebhook(ctx, waba.id, 'business_capability_update', {
      max_daily_conversation_per_phone: tierNumericLimit(normTier),
      max_daily_conversations_per_business: normTier,
      max_phone_numbers_per_waba: 25,
    });
    await dispatchAccountWebhook(ctx, waba.id, 'phone_number_quality_update', {
      display_phone_number: normalizeDigits(String(phone.fields.display_phone_number ?? '')),
      event: 'THROUGHPUT_UPGRADE',
      current_limit: normTier,
      max_daily_conversations_per_business: normTier,
    });
  }
  return {
    status: 200,
    body: {
      ...updated.fields,
      allowed_recipients_enabled: updated.fields.allowed_recipients_enabled === true,
      allowed_recipients: Array.isArray(updated.fields.allowed_recipients) ? updated.fields.allowed_recipients : [],
      health_state: typeof updated.fields.health_state === 'string' ? updated.fields.health_state : 'ok',
      health_status: computeHealthStatus(ctx, updated, 'PHONE_NUMBER'),
      messaging_limit: getMessagingLimitSnapshot(ctx, updated),
    },
  };
}

export function handleAccountStateControl(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const waba = ctx.store.getObject(pathParams.id ?? '');
  if (!waba || waba.type !== TYPE_WABA) return controlError(404, 'not_found', 'WhatsApp Business Account not found');
  if (ctx.req.method === 'GET') {
    return {
      status: 200,
      body: {
        ...waba.fields,
        health_state: typeof waba.fields.health_state === 'string' ? waba.fields.health_state : 'ok',
        health_status: computeHealthStatus(ctx, waba, 'WABA'),
      },
    };
  }
  const patch: Record<string, unknown> = {};
  for (const k of ['business_verification_status', 'account_review_status', 'ownership_type']) {
    if (ctx.req.params[k] !== undefined) patch[k] = ctx.req.params[k];
  }
  if (typeof ctx.req.params.health_state === 'string') {
    const hs = ctx.req.params.health_state.trim().toLowerCase();
    if (!ALLOWED_HEALTH_STATES.has(hs)) {
      return controlError(400, 'invalid_health_state', `health_state must be one of: ${[...ALLOWED_HEALTH_STATES].join(', ')}`);
    }
    patch.health_state = hs;
    if (hs === 'unverified' && patch.business_verification_status === undefined) {
      patch.business_verification_status = 'not_verified';
    } else if (hs === 'ok' && patch.business_verification_status === undefined) {
      patch.business_verification_status = 'verified';
    }
  }
  const updated: GraphObject = { ...waba, fields: { ...waba.fields, ...patch, id: waba.id }, updated: ctx.clock.nowMs() };
  ctx.store.putObject(updated);
  return {
    status: 200,
    body: {
      ...updated.fields,
      health_state: typeof updated.fields.health_state === 'string' ? updated.fields.health_state : 'ok',
      health_status: computeHealthStatus(ctx, updated, 'WABA'),
    },
  };
}
