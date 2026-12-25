// Clock-driven, memory-bounded rate limit engine backing usage headers and enforcement.
// docs: ads-commerce/marketing-api/overview/rate-limiting.md
// docs: business-messaging/whatsapp/throughput.md
// docs: business-messaging/whatsapp/about-the-platform.md
// docs: business-messaging/messenger-platform/overview/rate-limiting.md
import { GraphError } from './errors.ts';
import { DEFAULT_LIMIT_RULES, type LimitRuleConfig } from './limit-rules.ts';

const MAX_BUCKETS = 500;
const MAX_EVENTS_PER_BUCKET = 2000;

interface RollingBucket {
  kind: 'rolling';
  ruleKey: string;
  key: string;
  events: Array<{ at: number; weight: number }>;
  totalWeight: number;
  limitOverride?: number;
  windowMsOverride?: number;
  exhaustedUntil?: number;
}

interface TokenBucket {
  kind: 'token_bucket';
  ruleKey: string;
  key: string;
  tokens: number;
  lastRefillAt: number;
  capacityOverride?: number;
  refillMsOverride?: number;
}

interface ScoreBucket {
  kind: 'score';
  ruleKey: string;
  key: string;
  events: Array<{ at: number; weight: number }>;
  totalWeight: number;
  blockedUntil: number;
  limitOverride?: number;
  windowMsOverride?: number;
  blockMsOverride?: number;
}

type AnyBucket = RollingBucket | TokenBucket | ScoreBucket;

export interface LimitCheckResult {
  allowed: boolean;
  rule: LimitRuleConfig;
  bucketKey: string;
  used: number;
  limit: number;
  windowMs: number;
  pct: number;
  retryAfterMs: number;
  estimatedMinutes: number;
}

export interface LimitCounterSnapshot {
  key: string;
  ruleKey: string;
  group: LimitRuleConfig['group'];
  label: string;
  labelTr: string;
  kind: LimitRuleConfig['kind'];
  used: number;
  limit: number;
  windowMs: number;
  pct: number;
  retryAfterMs: number;
  blocked: boolean;
  published: boolean;
  docRef: string;
}

export interface LimitsSnapshot {
  enabled: boolean;
  nowMs: number;
  rules: LimitRuleConfig[];
  counters: LimitCounterSnapshot[];
}

export interface LimitUpdatePatch {
  enabled?: boolean;
  rules?: Record<string, Partial<Pick<LimitRuleConfig, 'enabled' | 'limit' | 'windowMs'>>>;
}

export class RateLimitManager {
  #now: () => number;
  #enabled = true;
  readonly #rules = new Map<string, LimitRuleConfig>();
  readonly #buckets = new Map<string, AnyBucket>();

  constructor(now: () => number = () => Date.now()) {
    this.#now = now;
    this.#initRules();
  }

  #initRules(): void {
    this.#rules.clear();
    for (const r of DEFAULT_LIMIT_RULES) {
      this.#rules.set(r.key, { ...r });
    }
  }

  setNow(now: () => number): void {
    this.#now = now;
  }

  isEnabled(): boolean {
    return this.#enabled;
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = enabled;
  }

  getRule(key: string): LimitRuleConfig | undefined {
    return this.#rules.get(key);
  }

  isRuleEnabled(key: string): boolean {
    if (!this.#enabled) return false;
    return this.#rules.get(key)?.enabled === true;
  }

  update(patch: LimitUpdatePatch): LimitsSnapshot {
    if (typeof patch.enabled === 'boolean') {
      this.#enabled = patch.enabled;
    }
    if (patch.rules && typeof patch.rules === 'object') {
      for (const [key, rPatch] of Object.entries(patch.rules)) {
        const rule = this.#rules.get(key);
        if (!rule || !rPatch) continue;
        if (typeof rPatch.enabled === 'boolean') rule.enabled = rPatch.enabled;
        if (typeof rPatch.limit === 'number' && Number.isFinite(rPatch.limit) && rPatch.limit >= 1) {
          rule.limit = Math.floor(rPatch.limit);
        }
        if (typeof rPatch.windowMs === 'number' && Number.isFinite(rPatch.windowMs) && rPatch.windowMs >= 100) {
          rule.windowMs = Math.floor(rPatch.windowMs);
        }
      }
    }
    return this.snapshot();
  }

  #evictIfFull(): void {
    if (this.#buckets.size < MAX_BUCKETS) return;
    const oldestKey = this.#buckets.keys().next().value;
    if (oldestKey !== undefined) this.#buckets.delete(oldestKey);
  }

  #touchBucket(key: string, bucket: AnyBucket): void {
    this.#buckets.delete(key);
    this.#buckets.set(key, bucket);
  }

  #pruneEvents(events: Array<{ at: number; weight: number }>, cutoff: number, now: number): number {
    let write = 0;
    let total = 0;
    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i]!;
      if (ev.at > cutoff && ev.at <= now) { events[write] = ev; write += 1; total += ev.weight; }
    }
    if (write < events.length) events.length = write;
    return total;
  }

  #pushEvent(bucket: RollingBucket | ScoreBucket, at: number, weight: number, limit: number): void {
    if (bucket.events.length >= MAX_EVENTS_PER_BUCKET) {
      const dropped = bucket.events.shift();
      if (dropped) bucket.totalWeight = Math.max(0, bucket.totalWeight - dropped.weight);
    }
    bucket.events.push({ at, weight });
    bucket.totalWeight += weight;
    if (bucket.events.length > Math.max(MAX_EVENTS_PER_BUCKET, Math.min(limit + 10, MAX_EVENTS_PER_BUCKET))) {
      const overflow = bucket.events.length - MAX_EVENTS_PER_BUCKET;
      for (let i = 0; i < overflow; i += 1) {
        const d = bucket.events.shift();
        if (d) bucket.totalWeight = Math.max(0, bucket.totalWeight - d.weight);
      }
    }
  }

  #getOrCreateRolling(ruleKey: string, bucketKey: string): RollingBucket {
    const existing = this.#buckets.get(bucketKey);
    if (existing && existing.kind === 'rolling') {
      this.#touchBucket(bucketKey, existing);
      return existing;
    }
    this.#evictIfFull();
    const created: RollingBucket = { kind: 'rolling', ruleKey, key: bucketKey, events: [], totalWeight: 0 };
    this.#buckets.set(bucketKey, created);
    return created;
  }

  #getOrCreateScore(ruleKey: string, bucketKey: string): ScoreBucket {
    const existing = this.#buckets.get(bucketKey);
    if (existing && existing.kind === 'score') {
      this.#touchBucket(bucketKey, existing);
      return existing;
    }
    this.#evictIfFull();
    const created: ScoreBucket = { kind: 'score', ruleKey, key: bucketKey, events: [], totalWeight: 0, blockedUntil: 0 };
    this.#buckets.set(bucketKey, created);
    return created;
  }

  #getOrCreateToken(ruleKey: string, bucketKey: string, capacity: number, now: number): TokenBucket {
    const existing = this.#buckets.get(bucketKey);
    if (existing && existing.kind === 'token_bucket') {
      this.#touchBucket(bucketKey, existing);
      return existing;
    }
    this.#evictIfFull();
    const created: TokenBucket = { kind: 'token_bucket', ruleKey, key: bucketKey, tokens: capacity, lastRefillAt: now };
    this.#buckets.set(bucketKey, created);
    return created;
  }

  #refillToken(bucket: TokenBucket, capacity: number, refillMs: number, now: number): void {
    if (now < bucket.lastRefillAt) { bucket.tokens = capacity; bucket.lastRefillAt = now; return; }
    const elapsed = now - bucket.lastRefillAt;
    if (elapsed >= refillMs) {
      const gained = Math.floor(elapsed / refillMs);
      bucket.tokens = Math.min(capacity, bucket.tokens + gained);
      bucket.lastRefillAt = bucket.tokens >= capacity ? now : bucket.lastRefillAt + gained * refillMs;
    }
  }

  #rollingStatus(bucket: RollingBucket, rule: LimitRuleConfig, now: number, limit: number, windowMs: number): LimitCheckResult {
    bucket.totalWeight = this.#pruneEvents(bucket.events, now - windowMs, now);
    if (bucket.exhaustedUntil !== undefined && (bucket.exhaustedUntil <= now || bucket.exhaustedUntil > now + windowMs)) bucket.exhaustedUntil = undefined;
    if (bucket.exhaustedUntil !== undefined) {
      const retryAfterMs = Math.min(windowMs, Math.max(0, bucket.exhaustedUntil - now));
      return { allowed: false, rule, bucketKey: bucket.key, used: limit, limit, windowMs, pct: 100, retryAfterMs, estimatedMinutes: Math.max(1, Math.ceil(retryAfterMs / 60_000)) };
    }
    const used = bucket.totalWeight;
    const pct = limit > 0 ? Math.min(100, Math.floor((used / limit) * 100)) : 0;
    const blocked = used >= limit;
    const retryAfterMs = blocked && bucket.events[0] ? Math.min(windowMs, Math.max(0, bucket.events[0].at + windowMs - now)) : 0;
    return { allowed: !blocked, rule, bucketKey: bucket.key, used, limit, windowMs, pct, retryAfterMs, estimatedMinutes: retryAfterMs > 0 ? Math.max(1, Math.ceil(retryAfterMs / 60_000)) : 0 };
  }

  consumeRolling(
    ruleKey: string,
    bucketKey: string,
    opts?: { weight?: number; limit?: number; windowMs?: number; dryRun?: boolean },
  ): LimitCheckResult {
    const rule = this.#rules.get(ruleKey) ?? DEFAULT_LIMIT_RULES[0]!;
    const now = this.#now();
    const limit = opts?.limit ?? rule.limit;
    const windowMs = opts?.windowMs ?? rule.windowMs;
    const weight = Math.max(1, opts?.weight ?? 1);
    const bucket = this.#getOrCreateRolling(ruleKey, bucketKey);
    bucket.limitOverride = opts?.limit;
    bucket.windowMsOverride = opts?.windowMs;

    const status = this.#rollingStatus(bucket, rule, now, limit, windowMs);
    const active = this.#enabled && rule.enabled;
    if (active && !status.allowed) {
      return status;
    }
    if (!opts?.dryRun) {
      this.#pushEvent(bucket, now, weight, limit);
    }
    const used = bucket.totalWeight;
    const pct = limit > 0 ? Math.min(100, Math.floor((used / limit) * 100)) : 0;
    return { allowed: true, rule, bucketKey, used, limit, windowMs, pct, retryAfterMs: 0, estimatedMinutes: 0 };
  }

  consumeTokenBucket(
    ruleKey: string,
    bucketKey: string,
    opts?: { capacity?: number; refillMs?: number; dryRun?: boolean },
  ): LimitCheckResult {
    const rule = this.#rules.get(ruleKey) ?? DEFAULT_LIMIT_RULES[0]!;
    const now = this.#now();
    const capacity = opts?.capacity ?? rule.burst ?? rule.limit;
    const refillMs = opts?.refillMs ?? rule.refillMs ?? rule.windowMs;
    const bucket = this.#getOrCreateToken(ruleKey, bucketKey, capacity, now);
    bucket.capacityOverride = opts?.capacity;
    bucket.refillMsOverride = opts?.refillMs;
    this.#refillToken(bucket, capacity, refillMs, now);

    const active = this.#enabled && rule.enabled;
    if (active && bucket.tokens < 1) {
      const retryAfterMs = Math.max(0, refillMs - (now - bucket.lastRefillAt));
      return {
        allowed: false, rule, bucketKey, used: capacity, limit: capacity, windowMs: refillMs,
        pct: 100, retryAfterMs, estimatedMinutes: Math.max(1, Math.ceil(retryAfterMs / 60_000)),
      };
    }
    if (!opts?.dryRun && bucket.tokens > 0) {
      bucket.tokens -= 1;
    }
    const used = Math.max(0, capacity - bucket.tokens);
    const pct = capacity > 0 ? Math.min(100, Math.floor((used / capacity) * 100)) : 0;
    return { allowed: true, rule, bucketKey, used, limit: capacity, windowMs: refillMs, pct, retryAfterMs: 0, estimatedMinutes: 0 };
  }

  consumeScore(
    ruleKey: string,
    bucketKey: string,
    weight: number,
    opts?: { limit?: number; windowMs?: number; blockMs?: number; dryRun?: boolean },
  ): LimitCheckResult {
    const rule = this.#rules.get(ruleKey) ?? DEFAULT_LIMIT_RULES[0]!;
    const now = this.#now();
    const limit = opts?.limit ?? rule.limit;
    const windowMs = opts?.windowMs ?? rule.windowMs;
    const blockMs = opts?.blockMs ?? rule.blockMs ?? windowMs;
    const bucket = this.#getOrCreateScore(ruleKey, bucketKey);
    bucket.limitOverride = opts?.limit;
    bucket.windowMsOverride = opts?.windowMs;
    bucket.blockMsOverride = opts?.blockMs;
    bucket.totalWeight = this.#pruneEvents(bucket.events, now - windowMs, now);
    if (bucket.blockedUntil > now + blockMs || bucket.blockedUntil <= now) bucket.blockedUntil = 0;

    const active = this.#enabled && rule.enabled;
    if (active && bucket.blockedUntil > now) {
      const retryAfterMs = bucket.blockedUntil - now;
      return {
        allowed: false, rule, bucketKey, used: Math.max(limit, bucket.totalWeight), limit, windowMs,
        pct: 100, retryAfterMs, estimatedMinutes: Math.max(1, Math.ceil(retryAfterMs / 60_000)),
      };
    }
    if (active && bucket.totalWeight >= limit) {
      bucket.blockedUntil = now + blockMs;
      return {
        allowed: false, rule, bucketKey, used: bucket.totalWeight, limit, windowMs,
        pct: 100, retryAfterMs: blockMs, estimatedMinutes: Math.max(1, Math.ceil(blockMs / 60_000)),
      };
    }
    if (!opts?.dryRun) {
      this.#pushEvent(bucket, now, Math.max(1, weight), limit);
      if (active && bucket.totalWeight > limit) {
        bucket.blockedUntil = now + blockMs;
      }
    }
    const used = bucket.totalWeight;
    const pct = limit > 0 ? Math.min(100, Math.floor((used / limit) * 100)) : 0;
    const retryAfterMs = bucket.blockedUntil > now ? bucket.blockedUntil - now : 0;
    return {
      allowed: true, rule, bucketKey, used, limit, windowMs, pct, retryAfterMs,
      estimatedMinutes: retryAfterMs > 0 ? Math.max(1, Math.ceil(retryAfterMs / 60_000)) : 0,
    };
  }

  peek(bucketKey: string): LimitCheckResult | null {
    const bucket = this.#buckets.get(bucketKey);
    if (!bucket) return null;
    const rule = this.#rules.get(bucket.ruleKey);
    if (!rule) return null;
    const now = this.#now();
    if (bucket.kind === 'rolling') {
      return this.#rollingStatus(bucket, rule, now, bucket.limitOverride ?? rule.limit, bucket.windowMsOverride ?? rule.windowMs);
    }
    if (bucket.kind === 'token_bucket') {
      const cap = bucket.capacityOverride ?? rule.burst ?? rule.limit;
      const refillMs = bucket.refillMsOverride ?? rule.refillMs ?? rule.windowMs;
      this.#refillToken(bucket, cap, refillMs, now);
      const used = Math.max(0, cap - bucket.tokens);
      const blocked = bucket.tokens < 1;
      const retryAfterMs = blocked ? Math.max(0, refillMs - (now - bucket.lastRefillAt)) : 0;
      return {
        allowed: !blocked, rule, bucketKey, used, limit: cap, windowMs: refillMs,
        pct: cap > 0 ? Math.min(100, Math.floor((used / cap) * 100)) : 0,
        retryAfterMs, estimatedMinutes: retryAfterMs > 0 ? Math.max(1, Math.ceil(retryAfterMs / 60_000)) : 0,
      };
    }
    const limit = bucket.limitOverride ?? rule.limit;
    const windowMs = bucket.windowMsOverride ?? rule.windowMs;
    const blockMs = bucket.blockMsOverride ?? rule.blockMs ?? windowMs;
    bucket.totalWeight = this.#pruneEvents(bucket.events, now - windowMs, now);
    if (bucket.blockedUntil > now + blockMs || bucket.blockedUntil <= now) bucket.blockedUntil = 0;
    const blocked = bucket.blockedUntil > now;
    const retryAfterMs = blocked ? Math.min(blockMs, bucket.blockedUntil - now) : 0;
    return {
      allowed: !blocked && bucket.totalWeight < limit, rule, bucketKey, used: bucket.totalWeight, limit, windowMs,
      pct: limit > 0 ? Math.min(100, Math.floor((bucket.totalWeight / limit) * 100)) : 0,
      retryAfterMs, estimatedMinutes: retryAfterMs > 0 ? Math.max(1, Math.ceil(retryAfterMs / 60_000)) : 0,
    };
  }

  /** Forces a counter to its limit immediately so the next request sees the documented refusal. */
  exhaust(ruleKey: string, bucketKey?: string): LimitCounterSnapshot | null {
    const rule = this.#rules.get(ruleKey);
    if (!rule) return null;
    const now = this.#now();
    const key = bucketKey ?? `${ruleKey}:default`;
    if (rule.kind === 'switch') {
      rule.enabled = true;
      return this.#ruleToEmptyCounter(rule, key, true);
    }
    if (rule.kind === 'token_bucket') {
      const cap = rule.burst ?? rule.limit;
      const bucket = this.#getOrCreateToken(ruleKey, key, cap, now);
      bucket.tokens = 0;
      bucket.lastRefillAt = now;
    } else if (rule.kind === 'score') {
      const bucket = this.#getOrCreateScore(ruleKey, key);
      bucket.events = [{ at: now, weight: rule.limit }];
      bucket.totalWeight = rule.limit;
      bucket.blockedUntil = now + (rule.blockMs ?? rule.windowMs);
    } else {
      const bucket = this.#getOrCreateRolling(ruleKey, key);
      bucket.events = [{ at: now, weight: rule.limit }];
      bucket.totalWeight = rule.limit;
      bucket.exhaustedUntil = now + rule.windowMs;
    }
    const peeked = this.peek(key);
    if (!peeked) return null;
    return {
      key, ruleKey, group: rule.group, label: rule.label, labelTr: rule.labelTr, kind: rule.kind,
      used: peeked.used, limit: peeked.limit, windowMs: peeked.windowMs, pct: peeked.pct,
      retryAfterMs: peeked.retryAfterMs, blocked: !peeked.allowed, published: rule.published, docRef: rule.docRef,
    };
  }

  pruneFuture(): void {
    const now = this.#now();
    for (const bucket of this.#buckets.values()) {
      const rule = this.#rules.get(bucket.ruleKey);
      if (!rule) continue;
      if (bucket.kind === 'rolling') {
        const w = bucket.windowMsOverride ?? rule.windowMs;
        bucket.totalWeight = this.#pruneEvents(bucket.events, now - w, now);
        if (bucket.exhaustedUntil !== undefined && bucket.exhaustedUntil > now + w) bucket.exhaustedUntil = undefined;
      } else if (bucket.kind === 'score') {
        const w = bucket.windowMsOverride ?? rule.windowMs;
        const b = bucket.blockMsOverride ?? rule.blockMs ?? w;
        bucket.totalWeight = this.#pruneEvents(bucket.events, now - w, now);
        if (bucket.blockedUntil > now + b) bucket.blockedUntil = 0;
      } else if (now < bucket.lastRefillAt) {
        bucket.tokens = bucket.capacityOverride ?? rule.burst ?? rule.limit;
        bucket.lastRefillAt = now;
      }
    }
  }
  reset(bucketKey?: string, ruleKey?: string): void {
    if (bucketKey) { this.#buckets.delete(bucketKey); return; }
    if (ruleKey) {
      for (const [k, b] of this.#buckets) { if (b.ruleKey === ruleKey) this.#buckets.delete(k); }
      const rule = this.#rules.get(ruleKey);
      if (rule?.kind === 'switch') rule.enabled = false;
      return;
    }
    this.#buckets.clear();
  }

  resetAll(): void {
    this.#buckets.clear();
    this.#enabled = true;
    this.#initRules();
  }

  #ruleToEmptyCounter(rule: LimitRuleConfig, key: string, blocked = false): LimitCounterSnapshot {
    return {
      key, ruleKey: rule.key, group: rule.group, label: rule.label, labelTr: rule.labelTr, kind: rule.kind,
      used: blocked ? rule.limit : 0, limit: rule.limit, windowMs: rule.windowMs, pct: blocked ? 100 : 0,
      retryAfterMs: blocked ? rule.windowMs : 0, blocked, published: rule.published, docRef: rule.docRef,
    };
  }

  snapshot(): LimitsSnapshot {
    const now = this.#now();
    const counters: LimitCounterSnapshot[] = [];
    for (const [key, bucket] of this.#buckets) {
      const p = this.peek(key);
      if (!p) continue;
      if (p.used === 0 && p.allowed) continue;
      counters.push({
        key: bucket.key, ruleKey: bucket.ruleKey, group: p.rule.group, label: p.rule.label, labelTr: p.rule.labelTr,
        kind: p.rule.kind, used: p.used, limit: p.limit, windowMs: p.windowMs, pct: p.pct,
        retryAfterMs: p.retryAfterMs, blocked: !p.allowed, published: p.rule.published, docRef: p.rule.docRef,
      });
    }
    counters.sort((a, b) => Number(b.blocked) - Number(a.blocked) || b.pct - a.pct || a.key.localeCompare(b.key));
    return {
      enabled: this.#enabled,
      nowMs: now,
      rules: [...this.#rules.values()].map((r) => ({ ...r })),
      counters,
    };
  }

  toGraphError(result: LimitCheckResult, customMessage?: string, errorData?: Record<string, unknown>): GraphError {
    return new GraphError({
      status: result.rule.httpStatus,
      code: result.rule.code,
      subcode: result.rule.subcode,
      type: 'OAuthException',
      message: customMessage ?? `(#${result.rule.code}) ${result.rule.message}`,
      errorData,
      isTransient: true,
    });
  }
}
