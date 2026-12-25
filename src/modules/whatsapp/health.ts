// Health status and computed Graph field helpers for WhatsApp phone numbers and accounts.
// docs: business-messaging/whatsapp/support/health-status.md
// docs: business-messaging/whatsapp/business-phone-numbers/phone-numbers.md
import type { GraphObject, SimContext } from '../../core/types.ts';
import { resolvePublicBaseUrl } from '../../core/url.ts';
import { findBusinessForWaba, findWabaForPhone, getSettings } from './state.ts';

export const PHONE_DEFAULT_FIELDS: readonly string[] = [
  'verified_name',
  'code_verification_status',
  'display_phone_number',
  'quality_rating',
  'platform_type',
  'throughput',
  'webhook_configuration',
  'id',
];

export const WABA_DEFAULT_FIELDS: readonly string[] = [
  'id',
  'name',
  'timezone_id',
  'message_template_namespace',
];

export function computePhoneThroughput(phone: GraphObject): Record<string, unknown> {
  if (phone.fields.throughput && typeof phone.fields.throughput === 'object' && !Array.isArray(phone.fields.throughput)) {
    return phone.fields.throughput as Record<string, unknown>;
  }
  return { level: 'STANDARD' };
}

export function computePhoneWebhookConfig(ctx: SimContext, phone: GraphObject): Record<string, unknown> {
  if (
    phone.fields.webhook_configuration
    && typeof phone.fields.webhook_configuration === 'object'
    && !Array.isArray(phone.fields.webhook_configuration)
  ) {
    return phone.fields.webhook_configuration as Record<string, unknown>;
  }
  const waba = findWabaForPhone(ctx, phone.id);
  const sub = waba ? ctx.store.getSubscribedApps(waba.id)[0] : undefined;
  if (sub?.overrideCallbackUri) {
    return { application: sub.overrideCallbackUri };
  }
  const app = ctx.store.listApps()[0];
  const appSub = app ? ctx.store.getSubscriptions(app.id, 'whatsapp_business_account')[0] : undefined;
  return { application: appSub?.callbackUrl ?? `${resolvePublicBaseUrl(ctx)}/webhooks` };
}

export function computeWabaReviewStatus(waba: GraphObject): string {
  return typeof waba.fields.account_review_status === 'string' ? waba.fields.account_review_status : 'APPROVED';
}

export function computeWabaVerificationStatus(ctx: SimContext, waba: GraphObject): string {
  if (typeof waba.fields.business_verification_status === 'string') return waba.fields.business_verification_status;
  if (waba.fields.health_state === 'unverified') return 'not_verified';
  const biz = findBusinessForWaba(ctx, waba.id);
  return typeof biz?.fields.verification_status === 'string' ? biz.fields.verification_status : 'verified';
}

export function computeWabaOwnershipType(waba: GraphObject): string {
  return typeof waba.fields.ownership_type === 'string' ? waba.fields.ownership_type : 'SELF_OWNED';
}

function resolveEntityHealth(
  state: string,
  node: GraphObject,
  kind: 'PHONE_NUMBER' | 'WABA',
): { status: 'AVAILABLE' | 'LIMITED' | 'BLOCKED'; errors: Array<Record<string, unknown>>; additionalInfo: string[] } {
  const errors: Array<Record<string, unknown>> = [];
  const additionalInfo: string[] = [];
  let status: 'AVAILABLE' | 'LIMITED' | 'BLOCKED' = 'AVAILABLE';
  if (state === 'locked' || (kind === 'PHONE_NUMBER' && (node.fields.status === 'BANNED' || node.fields.status === 'RESTRICTED'))) {
    status = 'BLOCKED';
    errors.push({ error_code: 131031, error_description: 'Business Account locked', possible_solution: 'Resolve the policy violation.' });
  } else if (kind === 'PHONE_NUMBER' && (state === 'unregistered' || node.fields.status === 'DISCONNECTED')) {
    status = 'BLOCKED';
    errors.push({ error_code: 133010, error_description: 'Account not registered', possible_solution: 'Call POST /{phone_id}/register.' });
  } else if (kind === 'WABA' && state === 'payment_missing') {
    status = 'BLOCKED';
    errors.push({ error_code: 141006, error_description: 'There is an error with the payment method.', possible_solution: 'Add a valid payment method.' });
  } else if (state === 'unverified') {
    status = 'LIMITED';
    errors.push({
      error_code: 131031,
      error_description: 'Business Account is not verified.',
      possible_solution: 'Complete Business Verification in Business Manager.',
    });
  } else if (kind === 'PHONE_NUMBER' && node.fields.name_status && node.fields.name_status !== 'APPROVED') {
    status = 'LIMITED';
    additionalInfo.push('Your display name has not been approved yet. Your message limit will increase after approval.');
  }
  return { status, errors, additionalInfo };
}

export function computeHealthStatus(
  ctx: SimContext,
  node: GraphObject,
  kind: 'PHONE_NUMBER' | 'WABA' | 'MESSAGE_TEMPLATE',
): Record<string, unknown> {
  const settings = getSettings(ctx);
  const waba = kind === 'WABA'
    ? node
    : (kind === 'PHONE_NUMBER' ? findWabaForPhone(ctx, node.id) : ctx.store.getObject(String(node.fields.waba_id ?? '')));
  const biz = waba ? findBusinessForWaba(ctx, waba.id) : null;
  const app = ctx.store.listApps()[0];
  const entities: Array<Record<string, unknown>> = [];
  let overall: 'AVAILABLE' | 'LIMITED' | 'BLOCKED' = 'AVAILABLE';
  const bump = (s: 'AVAILABLE' | 'LIMITED' | 'BLOCKED') => {
    if (s === 'BLOCKED') overall = 'BLOCKED';
    else if (s === 'LIMITED' && overall === 'AVAILABLE') overall = 'LIMITED';
  };

  if (kind === 'PHONE_NUMBER') {
    const rawState = typeof node.fields.health_state === 'string' && node.fields.health_state !== 'ok'
      ? node.fields.health_state
      : settings.business_health_state;
    const h = resolveEntityHealth(rawState, node, 'PHONE_NUMBER');
    bump(h.status);
    entities.push({
      entity_type: 'PHONE_NUMBER',
      id: node.id,
      can_send_message: h.status,
      can_receive_call_sip: 'AVAILABLE',
      ...(h.errors.length > 0 ? { errors: h.errors } : {}),
      ...(h.additionalInfo.length > 0 ? { additional_info: h.additionalInfo } : {}),
    });
  } else if (kind === 'MESSAGE_TEMPLATE') {
    const blocked = node.fields.status !== 'APPROVED';
    const status = blocked ? 'BLOCKED' : 'AVAILABLE';
    bump(status);
    entities.push({
      entity_type: 'MESSAGE_TEMPLATE',
      id: node.id,
      can_send_message: status,
      ...(blocked ? { errors: [{ error_code: 141002, error_description: 'Message templates can only be sent out if they are approved.', possible_solution: 'Edit or appeal the message template review decision.' }] } : {}),
    });
  }

  const wabaRawState = typeof waba?.fields.health_state === 'string' && waba.fields.health_state !== 'ok'
    ? waba.fields.health_state
    : settings.business_health_state;
  const wh = waba
    ? resolveEntityHealth(wabaRawState, waba, 'WABA')
    : { status: 'AVAILABLE' as const, errors: [], additionalInfo: [] };
  bump(wh.status);
  entities.push({
    entity_type: 'WABA',
    id: waba?.id ?? '',
    can_send_message: wh.status,
    ...(wh.errors.length > 0 ? { errors: wh.errors } : {}),
  });
  const bizUnverified = biz?.fields.verification_status === 'not_verified' || wabaRawState === 'unverified';
  const bizStatus = bizUnverified ? 'LIMITED' : 'AVAILABLE';
  bump(bizStatus);
  entities.push({
    entity_type: 'BUSINESS',
    id: biz?.id ?? '',
    can_send_message: bizStatus,
    ...(bizUnverified ? { errors: [{ error_code: 131031, error_description: 'Business is not verified.', possible_solution: 'Complete Business Verification.' }] } : {}),
  });
  entities.push({ entity_type: 'APP', id: app?.id ?? '', can_send_message: 'AVAILABLE', can_receive_call_sip: 'AVAILABLE' });
  return { can_send_message: overall, entities };
}
