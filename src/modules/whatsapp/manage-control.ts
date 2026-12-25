// Extended control API handlers for WhatsApp Manager UI under /_sim/whatsapp/*.
import type { GraphObject, OutgoingResponse, RequestContext } from '../../core/types.ts';
import { controlError } from './errors.ts';
import { computePhoneWebhookConfig } from './health.ts';
import {
  getSettings,
  getTemplate,
  listTemplates,
  normalizeDigits,
  saveSettings,
  saveTemplate,
  TYPE_MESSAGE,
  TYPE_PHONE,
  TYPE_WABA,
} from './state.ts';
import type { WaMessageRecord, WaTemplateRecord } from './types.ts';
import { dispatchAccountWebhook } from './webhooks.ts';
import { reviewTemplate } from './templates.ts';

function asStr(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function handleCreateAccount(ctx: RequestContext): OutgoingResponse {
  const name = asStr(ctx.req.params.name);
  if (!name) return controlError(400, 'invalid_params', 'Account name is required.');
  const currency = asStr(ctx.req.params.currency).toUpperCase() || 'USD';
  const timezoneId = String(ctx.req.params.timezone_id ?? '0').trim() || '0';
  const businessId = asStr(ctx.req.params.business_id);
  const now = ctx.clock.nowMs();
  const id = ctx.ids.nextId();
  const namespace = asStr(ctx.req.params.message_template_namespace) || `ns_${id.slice(-8)}`;
  const waba: GraphObject = {
    id,
    type: TYPE_WABA,
    fields: {
      id,
      name,
      currency,
      timezone_id: timezoneId,
      message_template_namespace: namespace,
      account_review_status: 'APPROVED',
      business_verification_status: 'verified',
      ownership_type: 'SELF_OWNED',
      health_state: 'ok',
    },
    created: now,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(waba);
  const biz = businessId ? ctx.store.getObject(businessId) : ctx.store.listObjects('Business', 1)[0];
  if (biz && biz.type === 'Business') {
    ctx.store.connect(biz.id, 'owned_whatsapp_business_accounts', id);
  }
  const app = ctx.store.listApps()[0];
  if (app) {
    ctx.store.putSubscribedApp({ objectId: id, appId: app.id, subscribedFields: [], updatedAt: now });
  }
  ctx.events.emit('business.updated', { type: TYPE_WABA, id });
  return { status: 201, body: waba.fields };
}

function handleUpdateAccountMeta(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const waba = ctx.store.getObject(pathParams.id ?? '');
  if (!waba || waba.type !== TYPE_WABA) return controlError(404, 'not_found', 'WhatsApp Business Account not found.');
  const patch: Record<string, unknown> = {};
  if (ctx.req.params.name !== undefined) {
    const name = asStr(ctx.req.params.name);
    if (!name) return controlError(400, 'invalid_params', 'name cannot be empty.');
    patch.name = name;
  }
  if (ctx.req.params.currency !== undefined) {
    const currency = asStr(ctx.req.params.currency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) return controlError(400, 'invalid_params', 'currency must be a 3-letter ISO code.');
    patch.currency = currency;
  }
  if (ctx.req.params.timezone_id !== undefined) {
    patch.timezone_id = String(ctx.req.params.timezone_id).trim();
  }
  const updated: GraphObject = { ...waba, fields: { ...waba.fields, ...patch, id: waba.id }, updated: ctx.clock.nowMs() };
  ctx.store.putObject(updated);
  ctx.events.emit('business.updated', { type: TYPE_WABA, id: updated.id });
  return { status: 200, body: updated.fields };
}

function handleCreatePhoneNumber(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const wabaId = pathParams.id ?? '';
  const waba = ctx.store.getObject(wabaId);
  if (!waba || waba.type !== TYPE_WABA) return controlError(404, 'not_found', 'WhatsApp Business Account not found.');
  const rawPhone = asStr(ctx.req.params.display_phone_number);
  const digits = normalizeDigits(rawPhone);
  if (digits.length < 7) return controlError(400, 'invalid_params', 'Valid display_phone_number is required.');
  const verifiedName = asStr(ctx.req.params.verified_name);
  if (!verifiedName) return controlError(400, 'invalid_params', 'verified_name is required.');
  const countryCode = asStr(ctx.req.params.country_code).toUpperCase() || 'US';
  const formatted = rawPhone.startsWith('+') ? rawPhone : `+${digits}`;
  const now = ctx.clock.nowMs();
  const id = ctx.ids.nextId();
  const phone: GraphObject = {
    id,
    type: TYPE_PHONE,
    fields: {
      id,
      display_phone_number: formatted,
      verified_name: verifiedName,
      country_code: countryCode,
      code_verification_status: 'NOT_VERIFIED',
      status: 'DISCONNECTED',
      quality_rating: 'GREEN',
      name_status: 'PENDING_REVIEW',
      new_name_status: 'NONE',
      search_visibility: 'VISIBLE',
      is_pin_enabled: false,
      messaging_limit_tier: 'TIER_250',
      platform_type: 'CLOUD_API',
      account_mode: 'LIVE',
      health_state: 'ok',
    },
    created: now,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(phone);
  ctx.store.connect(wabaId, 'phone_numbers', id);
  ctx.events.emit('business.updated', { type: TYPE_PHONE, id });
  return { status: 201, body: phone.fields };
}

function handlePhoneWebhook(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const phone = ctx.store.getObject(pathParams.id ?? '');
  if (!phone || phone.type !== TYPE_PHONE) return controlError(404, 'not_found', 'Phone number not found.');
  const uri = asStr(ctx.req.params.override_callback_uri);
  const verifyToken = asStr(ctx.req.params.verify_token);
  const existing = computePhoneWebhookConfig(ctx, phone);
  const nextConfig: Record<string, unknown> = { ...existing };
  if (uri) {
    try {
      const u = new URL(uri);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
    } catch {
      return controlError(400, 'invalid_params', 'override_callback_uri must be a valid http or https URL.');
    }
    nextConfig.phone_number = uri;
  } else {
    delete nextConfig.phone_number;
  }
  const updated: GraphObject = {
    ...phone,
    fields: {
      ...phone.fields,
      webhook_configuration: nextConfig,
      ...(verifyToken ? { webhook_verify_token: verifyToken } : {}),
      id: phone.id,
    },
    updated: ctx.clock.nowMs(),
  };
  ctx.store.putObject(updated);
  ctx.events.emit('business.updated', { type: TYPE_PHONE, id: phone.id });
  return { status: 200, body: { webhook_configuration: nextConfig } };
}

async function handlePhoneDisplayName(ctx: RequestContext, pathParams: Record<string, string>): Promise<OutgoingResponse> {
  const phone = ctx.store.getObject(pathParams.id ?? '');
  if (!phone || phone.type !== TYPE_PHONE) return controlError(404, 'not_found', 'Phone number not found.');
  const action = asStr(ctx.req.params.action).toLowerCase();
  const patch: Record<string, unknown> = {};
  let webhookPayload: Record<string, unknown> | null = null;
  if (action === 'submit') {
    const newName = asStr(ctx.req.params.new_display_name);
    if (!newName) return controlError(400, 'invalid_params', 'new_display_name is required.');
    patch.new_display_name = newName;
    patch.new_name_status = 'PENDING_REVIEW';
    patch.name_status = 'PENDING_REVIEW';
  } else if (action === 'approve') {
    const approved = asStr(phone.fields.new_display_name) || asStr(phone.fields.verified_name);
    patch.verified_name = approved;
    patch.name_status = 'APPROVED';
    patch.new_name_status = 'APPROVED';
    delete patch.new_display_name;
    webhookPayload = {
      display_phone_number: normalizeDigits(String(phone.fields.display_phone_number ?? '')),
      decision: 'APPROVED',
      requested_verified_name: approved,
      rejection_reason: 'NONE',
    };
  } else if (action === 'reject') {
    const reason = asStr(ctx.req.params.reason) || 'INVALID_FORMAT';
    const requested = asStr(phone.fields.new_display_name) || asStr(phone.fields.verified_name);
    patch.name_status = 'DECLINED';
    patch.new_name_status = 'DECLINED';
    webhookPayload = {
      display_phone_number: normalizeDigits(String(phone.fields.display_phone_number ?? '')),
      decision: 'REJECTED',
      requested_verified_name: requested,
      rejection_reason: reason,
    };
  } else {
    return controlError(400, 'invalid_params', 'action must be submit, approve, or reject.');
  }
  const updated: GraphObject = { ...phone, fields: { ...phone.fields, ...patch, id: phone.id }, updated: ctx.clock.nowMs() };
  ctx.store.putObject(updated);
  if (webhookPayload) {
    const wabas = ctx.store.listObjects(TYPE_WABA, 100);
    const owner = wabas.find((w) => ctx.store.listConnected(w.id, 'phone_numbers').some((p) => p.id === phone.id));
    if (owner) await dispatchAccountWebhook(ctx, owner.id, 'phone_number_name_update', webhookPayload);
  }
  ctx.events.emit('business.updated', { type: TYPE_PHONE, id: phone.id });
  return { status: 200, body: updated.fields };
}

function handleTemplateStats(ctx: RequestContext): OutgoingResponse {
  const wabaId = ctx.req.query.get('waba_id') ?? '';
  const templates = wabaId
    ? listTemplates(ctx, wabaId)
    : ctx.store.listObjects('WhatsAppBusinessHSM', 500).map((o) => o.fields as unknown as WaTemplateRecord);
  const byId = new Map<string, { sent: number; delivered: number; read: number; clicked: number }>();
  for (const tpl of templates) {
    byId.set(tpl.id, { sent: 0, delivered: 0, read: 0, clicked: 0 });
  }
  const messages = ctx.store.listObjects(TYPE_MESSAGE, 5000).map((o) => o.fields as unknown as WaMessageRecord);
  const clickedReplyTo = new Set<string>();
  for (const m of messages) {
    if (m.direction === 'in' && (m.type === 'button' || m.type === 'button_reply') && m.reply_to) {
      clickedReplyTo.add(m.reply_to);
    }
  }
  for (const m of messages) {
    if (m.direction !== 'out' || m.type !== 'template' || !m.template_id) continue;
    const entry = byId.get(m.template_id);
    if (!entry) continue;
    if (m.status === 'sent' || m.status === 'delivered' || m.status === 'read' || m.status === 'played') entry.sent += 1;
    if (m.status === 'delivered' || m.status === 'read' || m.status === 'played') entry.delivered += 1;
    if (m.status === 'read') entry.read += 1;
    if (clickedReplyTo.has(m.id)) entry.clicked += 1;
  }
  const data = templates.map((tpl) => ({ id: tpl.id, name: tpl.name, language: tpl.language, ...(byId.get(tpl.id) ?? { sent: 0, delivered: 0, read: 0, clicked: 0 }) }));
  return { status: 200, body: { data, next: null } };
}

function handleDuplicateTemplate(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const src = getTemplate(ctx, pathParams.id ?? '');
  if (!src) return controlError(404, 'not_found', 'Template not found.');
  const name = asStr(ctx.req.params.name) || `${src.name}_copy`;
  const language = asStr(ctx.req.params.language) || src.language;
  if (listTemplates(ctx, src.waba_id).some((t) => t.name === name && t.language === language)) {
    return controlError(409, 'conflict', `Template '${name}' (${language}) already exists.`);
  }
  const now = ctx.clock.nowMs();
  const copy: WaTemplateRecord = {
    ...src,
    id: ctx.ids.nextId(),
    name,
    language,
    status: 'PENDING',
    rejected_reason: 'NONE',
    quality_score: { score: 'UNKNOWN', date: Math.floor(now / 1000) },
    edit_timestamps: [],
    last_updated_time: now,
  };
  saveTemplate(ctx, copy);
  ctx.events.emit('template.created', { id: copy.id, wabaId: copy.waba_id, name: copy.name, language: copy.language, status: copy.status, category: copy.category });
  return { status: 201, body: copy };
}

function handleScheduleReview(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const tpl = getTemplate(ctx, pathParams.id ?? '');
  if (!tpl) return controlError(404, 'not_found', 'Template not found.');
  const rawDelay = Number(ctx.req.params.delay_ms ?? 3000);
  const delayMs = Math.max(200, Math.min(Number.isFinite(rawDelay) ? rawDelay : 3000, 60_000));
  const timer = setTimeout(() => {
    const latest = getTemplate(ctx, tpl.id);
    if (latest && latest.status === 'PENDING') {
      void reviewTemplate(ctx, latest, 'APPROVED', 'NONE').catch(() => {});
    }
  }, delayMs);
  timer.unref?.();
  return { status: 200, body: { ok: true, id: tpl.id, scheduled_in_ms: delayMs } };
}

function handleReviewSettings(ctx: RequestContext): OutgoingResponse {
  const cur = getSettings(ctx);
  if (ctx.req.method === 'GET') {
    return { status: 200, body: { auto_approve_templates: cur.auto_approve_templates } };
  }
  const patch: Partial<typeof cur> = {};
  if (typeof ctx.req.params.auto_approve_templates === 'boolean') {
    patch.auto_approve_templates = ctx.req.params.auto_approve_templates;
  }
  const saved = saveSettings(ctx, patch);
  return { status: 200, body: { auto_approve_templates: saved.auto_approve_templates } };
}

export function buildWhatsappManageControlRoutes(): Array<{
  method: 'GET' | 'POST';
  pattern: string;
  handler: (ctx: RequestContext, pathParams: Record<string, string>) => Promise<OutgoingResponse> | OutgoingResponse;
}> {
  return [
    { method: 'POST', pattern: '/accounts', handler: handleCreateAccount },
    { method: 'POST', pattern: '/accounts/:id/meta', handler: handleUpdateAccountMeta },
    { method: 'POST', pattern: '/accounts/:id/phone_numbers', handler: handleCreatePhoneNumber },
    { method: 'POST', pattern: '/phones/:id/webhook', handler: handlePhoneWebhook },
    { method: 'POST', pattern: '/phones/:id/display_name', handler: handlePhoneDisplayName },
    { method: 'GET', pattern: '/templates/stats', handler: handleTemplateStats },
    { method: 'POST', pattern: '/templates/:id/duplicate', handler: handleDuplicateTemplate },
    { method: 'POST', pattern: '/templates/:id/schedule_review', handler: handleScheduleReview },
    { method: 'GET', pattern: '/settings/review', handler: handleReviewSettings },
    { method: 'POST', pattern: '/settings/review', handler: handleReviewSettings },
  ];
}
