// Status, configured_status, effective_status propagation and ad review transitions.
// docs: ads-commerce/marketing-api/ads-webhooks/effective-status.md
// docs: ads-commerce/marketing-api/ads-webhooks/with-issues-ad-objects.md
// docs: ads-commerce/marketing-api/ads-webhooks/in-process-ad-objects.md
import { unknownObject } from '../../core/errors.ts';
import type { GraphObject, SimContext } from '../../core/types.ts';
import { ACCOUNT_STATUS, adsError } from './constants.ts';
import {
  asString,
  emitAdAccountWebhook,
  emitAdsChanged,
  getAdAccountById,
  normalizeAccountId,
  parseTimeMs,
} from './helpers.ts';

export function computeCampaignEffectiveStatus(ctx: SimContext, campaign: GraphObject): string {
  const configured = asString(campaign.fields.configured_status) ?? asString(campaign.fields.status) ?? 'PAUSED';
  if (configured === 'DELETED' || configured === 'ARCHIVED') return configured;
  if (configured === 'PAUSED') return 'PAUSED';
  const account = getAdAccountById(ctx, String(campaign.fields.account_id ?? ''));
  if (account) {
    const acctStatus = Number(account.fields.account_status ?? ACCOUNT_STATUS.ACTIVE);
    if (acctStatus === ACCOUNT_STATUS.DISABLED || acctStatus === ACCOUNT_STATUS.CLOSED || acctStatus === ACCOUNT_STATUS.UNSETTLED) {
      return 'WITH_ISSUES';
    }
    const spendCap = Number(account.fields.spend_cap ?? 0);
    const amountSpent = Number(account.fields.amount_spent ?? 0);
    if (spendCap > 0 && amountSpent >= spendCap) {
      return 'PAUSED';
    }
  }
  const campCap = Number(campaign.fields.spend_cap ?? 0);
  const campSpent = Number(campaign.fields.amount_spent ?? 0);
  if (campCap > 0 && campSpent >= campCap) {
    return 'PAUSED';
  }
  return 'ACTIVE';
}

export function computeAdSetEffectiveStatus(ctx: SimContext, adset: GraphObject): string {
  const configured = asString(adset.fields.configured_status) ?? asString(adset.fields.status) ?? 'PAUSED';
  if (configured === 'DELETED' || configured === 'ARCHIVED') return configured;
  if (configured === 'PAUSED') return 'PAUSED';
  const campaignId = asString(adset.fields.campaign_id);
  const campaign = campaignId ? ctx.store.getObject(campaignId) : null;
  if (campaign) {
    const campEff = computeCampaignEffectiveStatus(ctx, campaign);
    if (campEff === 'PAUSED' || campEff === 'ARCHIVED' || campEff === 'DELETED') {
      return 'CAMPAIGN_PAUSED';
    }
    if (campEff === 'WITH_ISSUES') {
      return 'WITH_ISSUES';
    }
  }
  const endMs = parseTimeMs(adset.fields.end_time);
  if (endMs !== undefined && endMs <= ctx.clock.nowMs()) {
    return 'PAUSED';
  }
  return 'ACTIVE';
}

export function computeAdEffectiveStatus(ctx: SimContext, ad: GraphObject): string {
  const configured = asString(ad.fields.configured_status) ?? asString(ad.fields.status) ?? 'PAUSED';
  if (configured === 'DELETED' || configured === 'ARCHIVED') return configured;
  const reviewState = asString(ad.fields.review_state);
  if (reviewState === 'DISAPPROVED') return 'DISAPPROVED';
  if (configured === 'PAUSED') return 'PAUSED';
  if (reviewState === 'PENDING_REVIEW') return 'PENDING_REVIEW';
  if (reviewState === 'IN_PROCESS') return 'IN_PROCESS';

  const account = getAdAccountById(ctx, String(ad.fields.account_id ?? ''));
  if (account) {
    const acctStatus = Number(account.fields.account_status ?? ACCOUNT_STATUS.ACTIVE);
    if (acctStatus === ACCOUNT_STATUS.UNSETTLED || acctStatus === ACCOUNT_STATUS.PENDING_SETTLEMENT) {
      return 'PENDING_BILLING_INFO';
    }
    if (acctStatus === ACCOUNT_STATUS.DISABLED || acctStatus === ACCOUNT_STATUS.CLOSED) {
      return 'WITH_ISSUES';
    }
  }

  const adsetId = asString(ad.fields.adset_id);
  const adset = adsetId ? ctx.store.getObject(adsetId) : null;
  if (adset) {
    const adsetEff = computeAdSetEffectiveStatus(ctx, adset);
    if (adsetEff === 'CAMPAIGN_PAUSED') return 'CAMPAIGN_PAUSED';
    if (adsetEff === 'PAUSED' || adsetEff === 'ARCHIVED' || adsetEff === 'DELETED') {
      return 'ADSET_PAUSED';
    }
    if (adsetEff === 'WITH_ISSUES') return 'WITH_ISSUES';
  }
  return 'ACTIVE';
}

export function computeEffectiveStatus(ctx: SimContext, obj: GraphObject): string {
  if (obj.type === 'Campaign') return computeCampaignEffectiveStatus(ctx, obj);
  if (obj.type === 'AdSet') return computeAdSetEffectiveStatus(ctx, obj);
  if (obj.type === 'Ad') return computeAdEffectiveStatus(ctx, obj);
  return asString(obj.fields.effective_status) ?? 'ACTIVE';
}

function webhookTypeName(type: string): 'campaign' | 'adset' | 'ad' {
  if (type === 'Campaign') return 'campaign';
  if (type === 'AdSet') return 'adset';
  return 'ad';
}

function updateAndNotifyStatus(ctx: SimContext, obj: GraphObject, emitWebhook: boolean): GraphObject {
  const prev = asString(obj.fields.effective_status);
  const next = computeEffectiveStatus(ctx, obj);
  if (prev === next) return obj;
  const updated: GraphObject = {
    ...obj,
    fields: { ...obj.fields, effective_status: next },
    updated: ctx.clock.nowMs(),
  };
  ctx.store.putObject(updated);
  if (emitWebhook && obj.fields.account_id) {
    emitAdAccountWebhook(ctx, String(obj.fields.account_id), 'field_changed', {
      object_id: obj.id,
      object_type: webhookTypeName(obj.type),
      changed_fields: ['effective_status'],
    });
    emitAdsChanged(ctx, obj.type, obj.id);
  }
  return updated;
}

export function syncEffectiveStatusCascade(ctx: SimContext, obj: GraphObject, emitWebhook = true): void {
  updateAndNotifyStatus(ctx, obj, emitWebhook);
  if (obj.type === 'AdAccount') {
    for (const camp of ctx.store.listConnected(obj.id, 'campaigns')) {
      syncEffectiveStatusCascade(ctx, camp, emitWebhook);
    }
    return;
  }
  if (obj.type === 'Campaign') {
    for (const adset of ctx.store.listConnected(obj.id, 'adsets')) {
      syncEffectiveStatusCascade(ctx, adset, emitWebhook);
    }
    return;
  }
  if (obj.type === 'AdSet') {
    for (const ad of ctx.store.listConnected(obj.id, 'ads')) {
      updateAndNotifyStatus(ctx, ad, emitWebhook);
    }
  }
}

export function applyReviewDecision(
  ctx: SimContext,
  adId: string,
  result: 'approved' | 'rejected',
  reason?: string,
): GraphObject {
  const ad = ctx.store.getObject(adId);
  if (!ad || ad.type !== 'Ad') {
    throw unknownObject(adId);
  }
  const accountId = asString(ad.fields.account_id);
  const now = ctx.clock.nowMs();
  const nextFields: Record<string, unknown> = { ...ad.fields };

  if (result === 'approved') {
    nextFields.review_state = 'APPROVED';
    delete nextFields.ad_review_feedback;
    nextFields.issues_info = [];
  } else {
    const feedback = reason?.trim() || 'Ad creative does not comply with simulated advertising policies.';
    nextFields.review_state = 'DISAPPROVED';
    nextFields.ad_review_feedback = { global: { 'Advertising Policies': feedback } };
    nextFields.issues_info = [{
      level: 'AD',
      error_code: 2490427,
      error_summary: 'Ad rejected in review',
      error_message: feedback,
      error_type: 'HARD_ERROR',
    }];
  }

  const updated: GraphObject = { ...ad, fields: nextFields, updated: now };
  updated.fields.effective_status = computeAdEffectiveStatus(ctx, updated);
  ctx.store.putObject(updated);

  if (accountId) {
    const actId = normalizeAccountId(accountId);
    emitAdAccountWebhook(ctx, actId, 'in_process_ad_objects', {
      id: updated.id,
      level: 'AD',
      status_name: result === 'approved' ? 'Active' : 'Disapproved',
    });
    emitAdAccountWebhook(ctx, actId, 'field_changed', {
      object_id: updated.id,
      object_type: 'ad',
      changed_fields: ['effective_status'],
    });
    if (result === 'rejected') {
      emitAdAccountWebhook(ctx, actId, 'with_issues_ad_objects', {
        id: updated.id,
        level: 'AD',
        error_code: '2490427',
        error_summary: 'Ad rejected in review',
        error_message: reason?.trim() || 'Ad creative does not comply with simulated advertising policies.',
      });
    }
  }
  emitAdsChanged(ctx, 'Ad', updated.id);
  return updated;
}

export function assertAdAccountUnsubscribesIfDisabled(ctx: SimContext, account: GraphObject): void {
  // docs: ads-commerce/marketing-api/ads-webhooks/ads-webhooks-overview.md
  // When an ad account transitions to closed or disabled, subscribed apps are removed.
  const status = Number(account.fields.account_status ?? ACCOUNT_STATUS.ACTIVE);
  if (status === ACCOUNT_STATUS.DISABLED || status === ACCOUNT_STATUS.CLOSED) {
    ctx.store.deleteSubscribedApp(account.id);
  }
}

export function assertStatusAllowedForUpdate(status: string): void {
  if (status !== 'ACTIVE' && status !== 'PAUSED' && status !== 'ARCHIVED' && status !== 'DELETED') {
    throw adsError({
      code: 100,
      message: `(#100) Param status must be one of {ACTIVE, PAUSED, ARCHIVED, DELETED} - got "${status}".`,
      userTitle: 'Invalid status',
      userMessage: 'Specify ACTIVE, PAUSED, ARCHIVED, or DELETED.',
      blame: [['status']],
    });
  }
}
