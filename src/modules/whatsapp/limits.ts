// WhatsApp throughput, pair, portfolio messaging limit, automatic scaling, 131049 and 131048 helpers.
// docs: business-messaging/whatsapp/throughput.md:5-27
// docs: business-messaging/whatsapp/about-the-platform.md:291-295
// docs: business-messaging/whatsapp/messaging-limits.md:9-50
// docs: business-messaging/whatsapp/upcoming-messaging-limits-changes.md:20-29
// docs: business-messaging/whatsapp/templates/marketing-templates/per-user-limits.md:7-28
import type { GraphObject, SimContext } from '../../core/types.ts';
import { waGraphError } from './errors.ts';
import { CUSTOMER_SERVICE_WINDOW_MS, findBusinessForWaba, findWabaForPhone, SEVEN_DAYS_MS, THIRTY_DAYS_MS } from './state.ts';
import { dispatchAccountWebhook } from './webhooks.ts';

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const MAX_TRACKED_ENTRIES = 10000;

export const MESSAGING_LIMIT_TIERS: Record<string, number> = {
  TIER_50: 50,
  TIER_250: 250,
  TIER_1K: 1000,
  TIER_2K: 2000,
  TIER_10K: 10000,
  TIER_100K: 100000,
  TIER_UNLIMITED: -1,
};

const TIER_ORDER = ['TIER_250', 'TIER_2K', 'TIER_10K', 'TIER_100K', 'TIER_UNLIMITED'] as const;

export interface PortfolioUsageRecord {
  id: string;
  business_id: string;
  tier: string;
  entries: Array<{ contactId: string; phoneId: string; at: number }>;
  eligible_since_ms: number | null;
}

export interface MessagingLimitSnapshot {
  business_id: string;
  tier: string;
  used: number;
  used_7d: number;
  limit: number;
  unlimited: boolean;
  pct: number;
  window_ms: number;
  eligible_since_ms: number | null;
  upgrade_at_ms: number | null;
}

function usageObjId(businessId: string): string {
  return `wa_portfolio_usage:${businessId}`;
}

export function normalizeTier(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return Object.hasOwn(MESSAGING_LIMIT_TIERS, s) ? s : 'TIER_250';
}

export function tierNumericLimit(tier: string): number {
  return MESSAGING_LIMIT_TIERS[tier] ?? 250;
}

export function nextTier(tier: string): string | null {
  if (tier === 'TIER_50') return 'TIER_250';
  if (tier === 'TIER_1K') return 'TIER_2K';
  const idx = (TIER_ORDER as readonly string[]).indexOf(tier);
  if (idx < 0 || idx >= TIER_ORDER.length - 1) return null;
  return TIER_ORDER[idx + 1] ?? null;
}

function resolvePortfolioId(ctx: SimContext, phone: GraphObject): string {
  const waba = findWabaForPhone(ctx, phone.id);
  const biz = waba ? findBusinessForWaba(ctx, waba.id) : null;
  return biz?.id ?? waba?.id ?? phone.id;
}

function loadUsage(ctx: SimContext, businessId: string, fallbackTier: string): PortfolioUsageRecord {
  const existing = ctx.store.getObject(usageObjId(businessId));
  if (existing) {
    const f = existing.fields as Partial<PortfolioUsageRecord>;
    const tier = f.tier ? normalizeTier(f.tier) : fallbackTier;
    const entries = Array.isArray(f.entries) ? f.entries : [];
    return {
      id: usageObjId(businessId),
      business_id: businessId,
      tier,
      entries,
      eligible_since_ms: typeof f.eligible_since_ms === 'number' ? f.eligible_since_ms : null,
    };
  }
  return { id: usageObjId(businessId), business_id: businessId, tier: fallbackTier, entries: [], eligible_since_ms: null };
}

function saveUsage(ctx: SimContext, rec: PortfolioUsageRecord): void {
  const now = ctx.clock.nowMs();
  const cutoff = now - THIRTY_DAYS_MS;
  const pruned = rec.entries.filter((e) => e.at > cutoff && e.at <= now);
  const bounded = pruned.length > MAX_TRACKED_ENTRIES ? pruned.slice(pruned.length - MAX_TRACKED_ENTRIES) : pruned;
  ctx.store.putObject({
    id: rec.id,
    type: 'WhatsAppPortfolioUsage',
    fields: { ...rec, entries: bounded },
    created: ctx.store.getObject(rec.id, true)?.created ?? now,
    updated: now,
    deleted: false,
  });
}

export function getPortfolioMessagingTier(ctx: SimContext, phoneOrWaba: GraphObject): string {
  const biz = phoneOrWaba.type === 'Business'
    ? phoneOrWaba
    : phoneOrWaba.type === 'WhatsAppBusinessAccount'
      ? findBusinessForWaba(ctx, phoneOrWaba.id)
      : (() => {
          const w = findWabaForPhone(ctx, phoneOrWaba.id);
          return w ? findBusinessForWaba(ctx, w.id) : null;
        })();
  const bizId = biz?.id ?? phoneOrWaba.id;
  const bizTier = typeof biz?.fields.whatsapp_business_manager_messaging_limit === 'string'
    ? normalizeTier(biz.fields.whatsapp_business_manager_messaging_limit)
    : undefined;
  const phoneTier = typeof phoneOrWaba.fields.whatsapp_business_manager_messaging_limit === 'string'
    ? normalizeTier(phoneOrWaba.fields.whatsapp_business_manager_messaging_limit)
    : typeof phoneOrWaba.fields.messaging_limit_tier === 'string'
      ? normalizeTier(phoneOrWaba.fields.messaging_limit_tier)
      : undefined;
  const stored = ctx.store.getObject(usageObjId(bizId));
  if (stored && typeof stored.fields.tier === 'string') return normalizeTier(stored.fields.tier);
  return bizTier ?? phoneTier ?? 'TIER_250';
}

export function setPortfolioMessagingTier(ctx: SimContext, phoneOrWaba: GraphObject, rawTier: string): string {
  const tier = normalizeTier(rawTier);
  const waba = phoneOrWaba.type === 'WhatsAppBusinessAccount'
    ? phoneOrWaba
    : findWabaForPhone(ctx, phoneOrWaba.id);
  const biz = waba ? findBusinessForWaba(ctx, waba.id) : null;
  const bizId = biz?.id ?? waba?.id ?? phoneOrWaba.id;
  const rec = loadUsage(ctx, bizId, tier);
  rec.tier = tier;
  rec.eligible_since_ms = null;
  saveUsage(ctx, rec);
  const now = ctx.clock.nowMs();
  if (biz) {
    ctx.store.putObject({
      ...biz,
      fields: { ...biz.fields, whatsapp_business_manager_messaging_limit: tier },
      updated: now,
    });
  }
  if (phoneOrWaba.type === 'WhatsAppBusinessPhoneNumber') {
    ctx.store.putObject({
      ...phoneOrWaba,
      fields: { ...phoneOrWaba.fields, messaging_limit_tier: tier, whatsapp_business_manager_messaging_limit: tier },
      updated: now,
    });
  }
  return tier;
}

export function getMessagingLimitSnapshot(ctx: SimContext, phone: GraphObject): MessagingLimitSnapshot {
  const now = ctx.clock.nowMs();
  const businessId = resolvePortfolioId(ctx, phone);
  const tier = getPortfolioMessagingTier(ctx, phone);
  const rec = loadUsage(ctx, businessId, tier);
  const uniq24 = new Set(rec.entries.filter((e) => e.at > now - CUSTOMER_SERVICE_WINDOW_MS && e.at <= now).map((e) => e.contactId));
  const uniq7d = new Set(rec.entries.filter((e) => e.at > now - SEVEN_DAYS_MS && e.at <= now).map((e) => e.contactId));
  const limit = tierNumericLimit(tier);
  const unlimited = limit < 0;
  const pct = unlimited ? 0 : limit > 0 ? Math.min(100, Math.floor((uniq24.size / limit) * 100)) : 100;
  const eligibleSince = rec.eligible_since_ms !== null ? Math.min(rec.eligible_since_ms, now) : null;
  return {
    business_id: businessId,
    tier,
    used: uniq24.size,
    used_7d: uniq7d.size,
    limit,
    unlimited,
    pct,
    window_ms: CUSTOMER_SERVICE_WINDOW_MS,
    eligible_since_ms: eligibleSince,
    upgrade_at_ms: eligibleSince !== null ? eligibleSince + SIX_HOURS_MS : null,
  };
}

export function resolveThroughputRuleKey(phone: GraphObject): 'wa_throughput' | 'wa_throughput_high' | 'wa_throughput_coex' {
  if (phone.fields.platform_type === 'WHATSAPP_BUSINESS_APP' || phone.fields.coexistence === true) {
    return 'wa_throughput_coex';
  }
  const tp = phone.fields.throughput as { level?: unknown } | undefined;
  if (tp?.level === 'HIGH' || tp?.level === 'HIGHER' || tp?.level === 'TIER_UNLIMITED') {
    return 'wa_throughput_high';
  }
  return 'wa_throughput';
}

export function enforceWhatsappSendRateLimits(ctx: SimContext, phone: GraphObject, contactId: string): void {
  const tpRule = resolveThroughputRuleKey(phone);
  const tpRes = ctx.usage.checkNamedLimit(tpRule, `wa_throughput:${phone.id}`);
  if (!tpRes.allowed) {
    throw waGraphError(130429);
  }
  const pairDefault = ctx.usage.limits.peek('wa_pair:default');
  if (pairDefault && !pairDefault.allowed && ctx.usage.limits.isRuleEnabled('wa_pair')) {
    throw waGraphError(131056);
  }
  const pairRes = ctx.usage.limits.consumeTokenBucket('wa_pair', `wa_pair:${phone.id}:${contactId}`, {
    capacity: 45,
    refillMs: 6000,
  });
  if (!pairRes.allowed) {
    throw waGraphError(131056);
  }
}

export function checkAndRecordPortfolioLimit(
  ctx: SimContext,
  phone: GraphObject,
  contactId: string,
  windowOpen: boolean,
): { allowed: boolean; snapshot: MessagingLimitSnapshot } {
  const now = ctx.clock.nowMs();
  const businessId = resolvePortfolioId(ctx, phone);
  const tier = getPortfolioMessagingTier(ctx, phone);
  const rec = loadUsage(ctx, businessId, tier);
  const uniq24 = new Set(rec.entries.filter((e) => e.at > now - CUSTOMER_SERVICE_WINDOW_MS && e.at <= now).map((e) => e.contactId));
  const limit = tierNumericLimit(tier);
  if (windowOpen || !ctx.usage.limits.isEnabled()) {
    return { allowed: true, snapshot: getMessagingLimitSnapshot(ctx, phone) };
  }
  if (limit >= 0 && !uniq24.has(contactId) && uniq24.size >= limit) {
    return { allowed: false, snapshot: getMessagingLimitSnapshot(ctx, phone) };
  }
  rec.entries.push({ contactId, phoneId: phone.id, at: now });
  saveUsage(ctx, rec);
  return { allowed: true, snapshot: getMessagingLimitSnapshot(ctx, phone) };
}

function portfolioHasGoodQuality(ctx: SimContext, wabaId: string): boolean {
  const phones = ctx.store.listConnected(wabaId, 'phone_numbers');
  if (phones.length === 0) return true;
  return phones.every((p) => {
    const q = String(p.fields.quality_rating ?? 'GREEN').toUpperCase();
    return q === 'GREEN' || q === 'YELLOW';
  });
}

export async function maybeAutoScalePortfolio(ctx: SimContext, phone: GraphObject): Promise<string | null> {
  const waba = findWabaForPhone(ctx, phone.id);
  if (!waba) return null;
  const biz = findBusinessForWaba(ctx, waba.id);
  const bizId = biz?.id ?? waba.id;
  const curTier = getPortfolioMessagingTier(ctx, phone);
  const target = nextTier(curTier);
  if (!target) return null;

  const now = ctx.clock.nowMs();
  const rec = loadUsage(ctx, bizId, curTier);
  const uniq24 = new Set(rec.entries.filter((e) => e.at > now - CUSTOMER_SERVICE_WINDOW_MS && e.at <= now).map((e) => e.contactId));
  const uniq7d = new Set(rec.entries.filter((e) => e.at > now - SEVEN_DAYS_MS && e.at <= now).map((e) => e.contactId));
  const uniq30d = new Set(rec.entries.filter((e) => e.at > now - THIRTY_DAYS_MS && e.at <= now).map((e) => e.contactId));
  const curLimit = tierNumericLimit(curTier);
  const goodQuality = portfolioHasGoodQuality(ctx, waba.id);

  // TIER_250 -> TIER_2K: verified business OR 2,000 unique users in 30d + good quality.
  const isInitialPath = curTier === 'TIER_250' || curTier === 'TIER_50';
  const meetsCriteria = goodQuality && (isInitialPath
    ? (biz?.fields.verification_status === 'verified' || uniq30d.size >= 2000)
    : (curLimit > 0 && uniq7d.size >= Math.ceil(curLimit * 0.5)));

  if (!meetsCriteria) {
    if (rec.eligible_since_ms !== null) {
      rec.eligible_since_ms = null;
      saveUsage(ctx, rec);
    }
    return null;
  }
  if (rec.eligible_since_ms === null || rec.eligible_since_ms > now) {
    rec.eligible_since_ms = now;
    saveUsage(ctx, rec);
    return null;
  }
  if (now - rec.eligible_since_ms < SIX_HOURS_MS) {
    return null;
  }

  setPortfolioMessagingTier(ctx, phone, target);
  const targetNum = tierNumericLimit(target);
  await dispatchAccountWebhook(ctx, waba.id, 'business_capability_update', {
    max_daily_conversation_per_phone: targetNum,
    max_daily_conversations_per_business: target,
    max_phone_numbers_per_waba: 25,
  });

  // Check higher throughput upgrade (1000 mps) when unlimited + >=100K unique in 24h + good quality.
  if (target === 'TIER_UNLIMITED' && uniq24.size >= 100_000 && goodQuality) {
    await dispatchAccountWebhook(ctx, waba.id, 'phone_number_quality_update', {
      display_phone_number: String(phone.fields.display_phone_number ?? '').replace(/[^\d]/g, ''),
      event: 'THROUGHPUT_UPGRADE',
      current_limit: 'TIER_UNLIMITED',
      max_daily_conversations_per_business: 'TIER_UNLIMITED',
    });
  }
  return target;
}

export function shouldFailMarketingPerUser(ctx: SimContext, category: string, windowOpen: boolean): boolean {
  return !windowOpen && category === 'marketing' && ctx.usage.limits.isRuleEnabled('wa_marketing_per_user');
}

export function shouldFailSpamLimit(ctx: SimContext): boolean {
  return ctx.usage.limits.isRuleEnabled('wa_spam');
}
