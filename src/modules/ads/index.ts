// Marketing API module registration (routes, lifecycle hooks, control API and seed defaults).
// docs: ads-commerce/marketing-api/overview.md
import { nodeType } from '../../core/route-match.ts';
import type { GraphObject, NodeHooks, Params, RequestContext, SimModule } from '../../core/types.ts';
import { adsError } from './constants.ts';
import { adsControlRoutes } from './control.ts';
import { seedAds, upgradeAdsSeedMedia } from './seed.ts';
import {
  handleAccountAdSets,
  handleAccountAds,
  handleAccountCampaigns,
  handleAccountCreatives,
} from './entities.ts';
import {
  handleAccountActivities,
  handleAccountAdImages,
  handleAccountAdVideos,
  handleAccountUsers,
  handleAdLabels,
  handleCopies,
} from './media.ts';
import {
  asString,
  emitAdAccountWebhook,
  emitAdsChanged,
  getAdAccountById,
  normalizeAccountId,
  stripActPrefix,
} from './helpers.ts';
import { handleInsights } from './insights.ts';
import { ensureUpToCurrentClock, getBudgetRemaining } from './simulation.ts';
import {
  assertAdAccountUnsubscribesIfDisabled,
  assertStatusAllowedForUpdate,
  computeAdEffectiveStatus,
  computeAdSetEffectiveStatus,
  computeCampaignEffectiveStatus,
  syncEffectiveStatusCascade,
} from './status.ts';
import {
  handleAccountTargetingBrowse,
  handleAccountTargetingSearch,
  handleAccountTargetingValidation,
  handleAdRuleAction,
  handleAdRulesLibrary,
  handleAdsArchive,
  handleAsyncAdRequestSets,
  handleAsyncBatchRequests,
  handleAsyncRequestsList,
  handleDeliveryEstimate,
  handleGeneratePreviews,
  handleMinimumBudgets,
  handlePreviews,
  handleReachEstimate,
  handleTargetingSearch,
} from './tools.ts';
import { validateAdSetParams } from './validate-adset.ts';
import {
  validateAdAccountUpdate,
  validateAdParams,
  validateCampaignParams,
} from './validate.ts';

function normalizeStatusParam(params: Params): Params {
  if (params.status === undefined) return params;
  const st = asString(params.status);
  if (!st) return params;
  assertStatusAllowedForUpdate(st);
  return { ...params, status: st, configured_status: st };
}

function accountHooks(): NodeHooks {
  return {
    beforeUpdate(ctx: RequestContext, obj: GraphObject, params: Params): Params {
      if (params.spend_cap !== undefined || params.spend_cap_action !== undefined) {
        const res = ctx.usage.checkNamedLimit('ads_spend_cap', `ads_spend_cap:${obj.id}`);
        if (!res.allowed) throw ctx.usage.limits.toGraphError(res);
      }
      return validateAdAccountUpdate(ctx, obj, params);
    },
    afterUpdate(ctx: RequestContext, obj: GraphObject): void {
      assertAdAccountUnsubscribesIfDisabled(ctx, obj);
      syncEffectiveStatusCascade(ctx, obj, true);
      emitAdsChanged(ctx, 'AdAccount', obj.id);
    },
    read: {
      account_id: (_ctx, obj) => stripActPrefix(obj.id),
      amount_spent: (_ctx, obj) => String(obj.fields.amount_spent ?? '0'),
      balance: (_ctx, obj) => String(obj.fields.balance ?? '0'),
      spend_cap: (_ctx, obj) => String(obj.fields.spend_cap ?? '0'),
    },
  };
}

function campaignHooks(): NodeHooks {
  return {
    beforeUpdate(ctx: RequestContext, obj: GraphObject, params: Params): Params {
      const appId = ctx.app?.id ?? 'default';
      const editRes = ctx.usage.checkNamedLimit('ads_object_edit', `ads_object_edit:${appId}:${obj.id}`);
      if (!editRes.allowed) throw ctx.usage.limits.toGraphError(editRes);
      const account = getAdAccountById(ctx, String(obj.fields.account_id ?? ''));
      if (!account) return normalizeStatusParam(params);
      const checked = validateCampaignParams(ctx, account, params, obj);
      return normalizeStatusParam(checked);
    },
    afterUpdate(ctx: RequestContext, obj: GraphObject): void {
      syncEffectiveStatusCascade(ctx, obj, true);
      emitAdsChanged(ctx, 'Campaign', obj.id);
    },
    read: {
      effective_status: (ctx, obj) => computeCampaignEffectiveStatus(ctx, obj),
      configured_status: (_ctx, obj) => obj.fields.configured_status ?? obj.fields.status ?? 'PAUSED',
      budget_remaining: (ctx, obj) => getBudgetRemaining(ctx, obj),
    },
  };
}

function adSetHooks(): NodeHooks {
  return {
    beforeUpdate(ctx: RequestContext, obj: GraphObject, params: Params): Params {
      const appId = ctx.app?.id ?? 'default';
      const editRes = ctx.usage.checkNamedLimit('ads_object_edit', `ads_object_edit:${appId}:${obj.id}`);
      if (!editRes.allowed) throw ctx.usage.limits.toGraphError(editRes);
      if (params.daily_budget !== undefined || params.lifetime_budget !== undefined) {
        const bRes = ctx.usage.checkNamedLimit('ads_adset_budget', `ads_adset_budget:${obj.id}`);
        if (!bRes.allowed) throw ctx.usage.limits.toGraphError(bRes);
      }
      const account = getAdAccountById(ctx, String(obj.fields.account_id ?? ''));
      const campaignId = asString(obj.fields.campaign_id);
      const campaign = campaignId ? ctx.store.getObject(campaignId) : null;
      if (!account) return normalizeStatusParam(params);
      const checked = validateAdSetParams(ctx, account, campaign, params, obj);
      return normalizeStatusParam(checked);
    },
    afterUpdate(ctx: RequestContext, obj: GraphObject): void {
      syncEffectiveStatusCascade(ctx, obj, true);
      emitAdsChanged(ctx, 'AdSet', obj.id);
    },
    read: {
      effective_status: (ctx, obj) => computeAdSetEffectiveStatus(ctx, obj),
      configured_status: (_ctx, obj) => obj.fields.configured_status ?? obj.fields.status ?? 'PAUSED',
      budget_remaining: (ctx, obj) => getBudgetRemaining(ctx, obj),
    },
  };
}

function adHooks(): NodeHooks {
  return {
    beforeUpdate(ctx: RequestContext, obj: GraphObject, params: Params): Params {
      const appId = ctx.app?.id ?? 'default';
      const editRes = ctx.usage.checkNamedLimit('ads_object_edit', `ads_object_edit:${appId}:${obj.id}`);
      if (!editRes.allowed) throw ctx.usage.limits.toGraphError(editRes);
      const account = getAdAccountById(ctx, String(obj.fields.account_id ?? ''));
      const adsetId = asString(obj.fields.adset_id);
      const adset = adsetId ? ctx.store.getObject(adsetId) : null;
      if (!account) return normalizeStatusParam(params);
      const checked = validateAdParams(ctx, account, adset, params, obj);
      const normalized = normalizeStatusParam(checked);
      if (params.creative) {
        normalized.review_state = 'PENDING_REVIEW';
        delete normalized.ad_review_feedback;
        normalized.issues_info = [];
      }
      return normalized;
    },
    afterUpdate(ctx: RequestContext, obj: GraphObject): void {
      syncEffectiveStatusCascade(ctx, obj, true);
      emitAdsChanged(ctx, 'Ad', obj.id);
    },
    beforeDelete(_ctx: RequestContext, obj: GraphObject): void {
      if (obj.fields.creative_asset_groups_spec !== undefined) {
        throw adsError({
          code: 1340029,
          message: '(#1340029) Currently deletion of Dynamic Creative Ad is not allowed. Please proceed by deleting parent Ad Set.',
          userTitle: 'Cannot delete dynamic creative ad',
          userMessage: 'Delete the parent ad set instead.',
        });
      }
    },
    read: {
      effective_status: (ctx, obj) => computeAdEffectiveStatus(ctx, obj),
      configured_status: (_ctx, obj) => obj.fields.configured_status ?? obj.fields.status ?? 'PAUSED',
      issues_info: (_ctx, obj) => obj.fields.issues_info ?? [],
      ad_review_feedback: (_ctx, obj) => obj.fields.ad_review_feedback,
    },
  };
}

function reportRunHooks(): NodeHooks {
  return {
    read: {
      async_status: (_ctx, obj) => obj.fields.async_status ?? 'Job Completed',
      async_percent_completion: (_ctx, obj) => obj.fields.async_percent_completion ?? 100,
      is_running: (_ctx, obj) => obj.fields.is_running ?? false,
    },
  };
}

const ADS_INSIGHT_TYPES = new Set(['AdAccount', 'Campaign', 'AdSet', 'Ad', 'AdReportRun']);

function isAdsInsightTarget(ctx: RequestContext, id: string): boolean {
  const t = nodeType(ctx, id);
  if (t && ADS_INSIGHT_TYPES.has(t)) return true;
  return nodeType(ctx, normalizeAccountId(id)) === 'AdAccount';
}

const adsModule: SimModule = {
  name: 'ads',
  routes: [
    { method: 'GET', pattern: '/search', handler: handleTargetingSearch },
    { method: 'GET', pattern: '/ads_archive', handler: handleAdsArchive },
    { method: 'GET', pattern: '/generatepreviews', handler: handleGeneratePreviews },

    { method: 'GET', pattern: '/:id/campaigns', coverage: ['AdAccount/campaigns'], handler: handleAccountCampaigns },
    { method: 'POST', pattern: '/:id/campaigns', coverage: ['AdAccount/campaigns'], handler: handleAccountCampaigns },
    { method: 'GET', pattern: '/:id/adsets', coverage: ['AdAccount/adsets', 'Campaign/adsets'], handler: handleAccountAdSets },
    { method: 'POST', pattern: '/:id/adsets', coverage: ['AdAccount/adsets'], handler: handleAccountAdSets },
    { method: 'GET', pattern: '/:id/ads', coverage: ['AdAccount/ads', 'Campaign/ads', 'AdSet/ads'], handler: handleAccountAds },
    { method: 'POST', pattern: '/:id/ads', coverage: ['AdAccount/ads'], handler: handleAccountAds },
    { method: 'GET', pattern: '/:id/adcreatives', coverage: ['AdAccount/adcreatives'], handler: handleAccountCreatives },
    { method: 'POST', pattern: '/:id/adcreatives', coverage: ['AdAccount/adcreatives'], handler: handleAccountCreatives },
    { method: 'GET', pattern: '/:id/adimages', coverage: ['AdAccount/adimages'], handler: handleAccountAdImages },
    { method: 'POST', pattern: '/:id/adimages', coverage: ['AdAccount/adimages'], handler: handleAccountAdImages },
    { method: 'DELETE', pattern: '/:id/adimages', coverage: ['AdAccount/adimages'], handler: handleAccountAdImages },
    { method: 'GET', pattern: '/:id/advideos', coverage: ['AdAccount/advideos'], handler: handleAccountAdVideos },
    { method: 'POST', pattern: '/:id/advideos', coverage: ['AdAccount/advideos'], handler: handleAccountAdVideos },

    { method: 'POST', pattern: '/:id/copies', coverage: ['Campaign/copies', 'AdSet/copies', 'Ad/copies'], handler: handleCopies },
    { method: 'GET', pattern: '/:id/insights', match: (ctx, p) => isAdsInsightTarget(ctx, p.id ?? ''), coverage: ['AdAccount/insights', 'Campaign/insights', 'AdSet/insights', 'Ad/insights', 'AdReportRun/insights'], handler: handleInsights },
    { method: 'POST', pattern: '/:id/insights', match: (ctx, p) => isAdsInsightTarget(ctx, p.id ?? ''), coverage: ['AdAccount/insights', 'Campaign/insights', 'AdSet/insights', 'Ad/insights'], handler: handleInsights },

    { method: 'GET', pattern: '/:id/minimum_budgets', coverage: ['AdAccount/minimum_budgets'], handler: handleMinimumBudgets },
    { method: 'GET', pattern: '/:id/reachestimate', coverage: ['AdAccount/reachestimate'], handler: handleReachEstimate },
    { method: 'GET', pattern: '/:id/delivery_estimate', coverage: ['AdAccount/delivery_estimate', 'AdSet/delivery_estimate'], handler: handleDeliveryEstimate },
    { method: 'GET', pattern: '/:id/previews', coverage: ['Ad/previews', 'AdCreative/previews'], handler: handlePreviews },
    { method: 'GET', pattern: '/:id/generatepreviews', coverage: ['AdAccount/generatepreviews'], handler: handleGeneratePreviews },
    { method: 'GET', pattern: '/:id/targetingsearch', coverage: ['AdAccount/targetingsearch'], handler: handleAccountTargetingSearch },
    { method: 'GET', pattern: '/:id/targetingbrowse', coverage: ['AdAccount/targetingbrowse'], handler: handleAccountTargetingBrowse },
    { method: 'GET', pattern: '/:id/targetingvalidation', coverage: ['AdAccount/targetingvalidation'], handler: handleAccountTargetingValidation },

    { method: 'GET', pattern: '/:id/adrules_library', coverage: ['AdAccount/adrules_library'], handler: handleAdRulesLibrary },
    { method: 'POST', pattern: '/:id/adrules_library', coverage: ['AdAccount/adrules_library'], handler: handleAdRulesLibrary },
    { method: 'POST', pattern: '/:id/execute', coverage: ['AdRule/execute'], handler: (c, p) => handleAdRuleAction(c, p, 'execute') },
    { method: 'POST', pattern: '/:id/preview', coverage: ['AdRule/preview'], handler: (c, p) => handleAdRuleAction(c, p, 'preview') },
    { method: 'GET', pattern: '/:id/history', coverage: ['AdRule/history'], handler: (c, p) => handleAdRuleAction(c, p, 'history') },

    { method: 'GET', pattern: '/:id/adlabels', coverage: ['AdAccount/adlabels', 'Campaign/adlabels', 'AdSet/adlabels', 'Ad/adlabels'], handler: handleAdLabels },
    { method: 'POST', pattern: '/:id/adlabels', coverage: ['AdAccount/adlabels', 'Campaign/adlabels', 'AdSet/adlabels', 'Ad/adlabels'], handler: handleAdLabels },
    { method: 'GET', pattern: '/:id/users', coverage: ['AdAccount/users'], handler: handleAccountUsers },
    { method: 'GET', pattern: '/:id/activities', coverage: ['AdAccount/activities'], handler: handleAccountActivities },

    { method: 'GET', pattern: '/:id/asyncadrequestsets', coverage: ['AdAccount/asyncadrequestsets'], handler: handleAsyncAdRequestSets },
    { method: 'POST', pattern: '/:id/asyncadrequestsets', coverage: ['AdAccount/asyncadrequestsets'], handler: handleAsyncAdRequestSets },
    { method: 'GET', pattern: '/:id/requests', coverage: ['AdAsyncRequestSet/requests'], handler: handleAsyncRequestsList },
    { method: 'POST', pattern: '/:id/async_batch_requests', coverage: ['AdAccount/async_batch_requests'], handler: handleAsyncBatchRequests },
  ],
  hooks: {
    AdAccount: accountHooks(),
    Campaign: campaignHooks(),
    AdSet: adSetHooks(),
    Ad: adHooks(),
    AdReportRun: reportRunHooks(),
  },
  control: adsControlRoutes,
  init(ctx): void {
    upgradeAdsSeedMedia(ctx);
    ctx.clock.onRewind?.((nowMs) => {
      ensureUpToCurrentClock(ctx);
      for (const acc of ctx.store.listObjects('AdAccount', 500)) {
        const raw = Array.isArray(acc.fields._spend_cap_changes) ? acc.fields._spend_cap_changes : null;
        if (!raw) continue;
        const kept = raw.map((v) => Number(v)).filter((ts) => Number.isFinite(ts) && ts <= nowMs);
        if (kept.length !== raw.length) ctx.store.putObject({ ...acc, fields: { ...acc.fields, _spend_cap_changes: kept }, updated: nowMs });
      }
      for (const adset of ctx.store.listObjects('AdSet', 500)) {
        const raw = Array.isArray(adset.fields._budget_changes) ? adset.fields._budget_changes : null;
        if (!raw) continue;
        const kept = raw.map((v) => Number(v)).filter((ts) => Number.isFinite(ts) && ts <= nowMs);
        if (kept.length !== raw.length) ctx.store.putObject({ ...adset, fields: { ...adset.fields, _budget_changes: kept }, updated: nowMs });
      }
    });
  },
  seed: seedAds,
};

export { normalizeAccountId, emitAdAccountWebhook };
export default adsModule;
