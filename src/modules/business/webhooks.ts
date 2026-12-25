// Business Manager & WhatsApp account_update webhook payload builders and dispatchers.
// docs: facebook-login/facebook-login-for-business/integration-webhooks.md
// docs: business-messaging/whatsapp/webhooks/reference/account_update.md
import type { SimContext } from '../../core/types.ts';

export async function dispatchBusinessIntegrationWebhook(
  ctx: SimContext,
  appId: string,
  field: 'business_integration_install' | 'business_integration_uninstall' | 'business_integration_update',
  businessId: string,
  configId?: string,
): Promise<void> {
  const value: Record<string, unknown> = { business_manager_id: businessId };
  if (field === 'business_integration_install' && configId) {
    value.tp_config_id = configId;
  }
  const payload = {
    object: 'application',
    entry: [
      {
        id: appId,
        time: ctx.clock.nowSeconds(),
        changes: [{ field, value }],
      },
    ],
  };
  await ctx.webhooks.dispatch({
    object: 'application',
    objectId: appId,
    field,
    payload,
    appId,
  });
}

export async function dispatchAccountUpdateWebhook(
  ctx: SimContext,
  wabaId: string,
  value: Record<string, unknown>,
): Promise<void> {
  const payload = {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: wabaId,
        time: ctx.clock.nowSeconds(),
        changes: [{ field: 'account_update', value }],
      },
    ],
  };
  await ctx.webhooks.dispatch({
    object: 'whatsapp_business_account',
    objectId: wabaId,
    field: 'account_update',
    payload,
  });
}

export async function dispatchVerificationWebhooks(
  ctx: SimContext,
  businessId: string,
  verificationStatus: string,
  rejectionReasons: string[] = [],
): Promise<void> {
  const mapped =
    verificationStatus === 'verified' ? 'APPROVED'
      : verificationStatus === 'rejected' || verificationStatus === 'failed' ? 'FAILED'
        : verificationStatus === 'revoked' ? 'REVOKED'
          : verificationStatus === 'expired' ? 'DISCARDED'
            : 'PENDING';
  const wabas = [
    ...ctx.store.listConnected(businessId, 'owned_whatsapp_business_accounts'),
    ...ctx.store.listConnected(businessId, 'client_whatsapp_business_accounts'),
  ];
  for (const waba of wabas) {
    await dispatchAccountUpdateWebhook(ctx, waba.id, {
      event: 'PARTNER_CLIENT_CERTIFICATION_STATUS_UPDATE',
      partner_client_certification_info: {
        client_business_id: businessId,
        status: mapped,
        ...(mapped === 'FAILED' ? { rejection_reasons: rejectionReasons.length > 0 ? rejectionReasons : ['LEGAL NAME NOT MATCHING'] } : {}),
      },
    });
  }
}

export async function dispatchRestrictionWebhooks(
  ctx: SimContext,
  objectId: string,
  objectType: string,
  restricted: boolean,
  restrictionTypes: string[],
  remediation?: string,
  expiration?: number | null,
): Promise<void> {
  const targetWabas = objectType === 'WhatsAppBusinessAccount'
    ? [objectId]
    : objectType === 'Business'
      ? [
          ...ctx.store.listConnected(objectId, 'owned_whatsapp_business_accounts'),
          ...ctx.store.listConnected(objectId, 'client_whatsapp_business_accounts'),
        ].map((w) => w.id)
      : [];
  for (const wabaId of targetWabas) {
    if (restricted) {
      const types = restrictionTypes.length > 0 ? restrictionTypes : ['RESTRICTED_BIZ_INITIATED_MESSAGING'];
      await dispatchAccountUpdateWebhook(ctx, wabaId, {
        event: 'ACCOUNT_RESTRICTION',
        restriction_info: types.map((restriction_type) => ({
          restriction_type,
          expiration: expiration ?? ctx.clock.nowSeconds() + 7 * 86400,
          ...(remediation ? { remediation } : {}),
        })),
      });
    } else {
      await dispatchAccountUpdateWebhook(ctx, wabaId, {
        event: 'DISABLED_UPDATE',
        ban_info: {
          waba_ban_state: 'REINSTATE',
          waba_ban_date: new Date(ctx.clock.nowMs()).toISOString().slice(0, 10),
        },
      });
    }
  }
}
