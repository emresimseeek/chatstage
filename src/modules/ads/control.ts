// Control API handlers for /_sim/ads/* and seed defaults for the ad account.
// Contract: docs/control-api.md#ads-leads-conversions-business-and-oauth
import type { OutgoingResponse, RequestContext, Route, SimContext } from '../../core/types.ts';
import { ACCOUNT_STATUS } from './constants.ts';
import {
  asNumber,
  asString,
  computeMinDailyBudget,
  getAdsSettings,
  saveAdsSettings,
} from './helpers.ts';
import { advanceSimulation } from './simulation.ts';
import { applyReviewDecision } from './status.ts';

function controlError(status: number, code: string, message: string): OutgoingResponse {
  return { status, body: { error: { code, message } } };
}

function handleReview(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const adId = pathParams.ad ?? '';
  const result = asString(ctx.req.params.result);
  if (result !== 'approved' && result !== 'rejected') {
    return controlError(400, 'invalid_result', 'result must be "approved" or "rejected"');
  }
  const reason = asString(ctx.req.params.reason);
  const updated = applyReviewDecision(ctx, adId, result, reason);
  return {
    status: 200,
    body: {
      id: updated.id,
      review_state: updated.fields.review_state,
      effective_status: updated.fields.effective_status,
      ...(updated.fields.ad_review_feedback ? { ad_review_feedback: updated.fields.ad_review_feedback } : {}),
      issues_info: updated.fields.issues_info ?? [],
    },
  };
}

function handleAdvance(ctx: RequestContext): OutgoingResponse {
  const hours = asNumber(ctx.req.params.hours);
  if (hours === undefined || hours <= 0) {
    return controlError(400, 'invalid_hours', 'hours must be a positive number');
  }
  const summary = advanceSimulation(ctx, hours);
  return {
    status: 200,
    body: {
      ...summary,
      metrics_notice: getAdsSettings(ctx).metricsNotice,
    },
  };
}

function handleGetSettings(ctx: RequestContext): OutgoingResponse {
  return { status: 200, body: getAdsSettings(ctx) };
}

function handlePostSettings(ctx: RequestContext): OutgoingResponse {
  return { status: 200, body: saveAdsSettings(ctx, ctx.req.params) };
}

function handlePreviewPage(ctx: RequestContext): OutgoingResponse {
  const format = (ctx.req.query.get('format') ?? 'DESKTOP_FEED_STANDARD').replace(/[<>&"]/g, '');
  const label = (ctx.req.query.get('label') ?? 'Ad Preview').replace(/[<>&"]/g, '');
  const html = [
    '<!doctype html><html><head><meta charset="utf-8"><title>Ad Preview</title></head>',
    '<body style="font-family:system-ui,sans-serif;margin:12px;background:#f7f5f0;color:#222">',
    `<div style="border:1px solid #d4cfc4;border-radius:8px;padding:12px;background:#fff">`,
    `<div style="font-size:11px;color:#666;margin-bottom:6px">Simulated preview &middot; ${format}</div>`,
    `<div style="font-size:15px;font-weight:600;margin-bottom:8px">${label}</div>`,
    '<div style="height:120px;border-radius:6px;background:#eae6dc;display:flex;align-items:center;justify-content:center;color:#666;font-size:12px">Media placeholder</div>',
    '</div></body></html>',
  ].join('');
  return { status: 200, body: null, raw: Buffer.from(html, 'utf8'), contentType: 'text/html; charset=utf-8' };
}

export const adsControlRoutes: Route[] = [
  { method: 'POST', pattern: '/review/:ad', handler: handleReview },
  { method: 'POST', pattern: '/advance', handler: handleAdvance },
  { method: 'GET', pattern: '/settings', handler: handleGetSettings },
  { method: 'POST', pattern: '/settings', handler: handlePostSettings },
  { method: 'GET', pattern: '/preview', public: true, handler: handlePreviewPage },
];

export function seedAdsDefaults(ctx: SimContext): void {
  saveAdsSettings(ctx, {});
  const accounts = ctx.store.listObjects('AdAccount', 50);
  for (const acct of accounts) {
    const currency = typeof acct.fields.currency === 'string' ? acct.fields.currency : 'USD';
    const nextFields: Record<string, unknown> = {
      account_status: acct.fields.account_status ?? ACCOUNT_STATUS.ACTIVE,
      disable_reason: acct.fields.disable_reason ?? 0,
      currency,
      timezone_name: acct.fields.timezone_name ?? 'UTC',
      timezone_id: acct.fields.timezone_id ?? 1,
      timezone_offset_hours_utc: acct.fields.timezone_offset_hours_utc ?? 0,
      spend_cap: acct.fields.spend_cap ?? '0',
      amount_spent: acct.fields.amount_spent ?? '0',
      balance: acct.fields.balance ?? '0',
      min_daily_budget: acct.fields.min_daily_budget ?? computeMinDailyBudget(currency),
      min_campaign_group_spend_cap: acct.fields.min_campaign_group_spend_cap ?? computeMinDailyBudget(currency) * 100,
      funding_source_details: acct.fields.funding_source_details ?? {
        id: '100000000081',
        display_string: 'VISA *0000 (Simulated)',
        type: 1,
      },
      is_personal: 0,
      capabilities: ['CAN_CREATE_LOOKALIKES_WITH_CUSTOM_RATIO', 'CAN_USE_CONVERSION_LOOKALIKES'],
      ...acct.fields,
    };
    ctx.store.putObject({ ...acct, fields: nextFields, updated: ctx.clock.nowMs() });
  }
}
