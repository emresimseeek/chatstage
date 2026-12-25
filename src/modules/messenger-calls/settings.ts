// Messenger Call Settings & feature status endpoints.
// docs: business-messaging/messenger-platform/calling.md#check-page-eligibility
// docs: business-messaging/messenger-platform/calling/callsettings.md
// docs: business-messaging/messenger-platform/reference/page-messenger-call-settings.md
import { parseFields } from '../../core/fields.ts';
import type { OutgoingResponse, RequestContext, SimContext } from '../../core/types.ts';
import {
  assertPageMessagingAccess,
  getCallSettings,
  getSimSettings,
  resolvePage,
  saveCallSettings,
} from './store.ts';
import {
  AVAILABLE_COUNTRIES,
  VALID_RING_TARGETS,
  WEEK_DAYS,
  isNonEmptyString,
  isRecord,
  msgrCallError,
  parseJsonParam,
  type MessengerCallHours,
  type MessengerCallSettings,
  type WeeklyOperatingHour,
} from './types.ts';
import { emitCallSettingsUpdateWebhook } from './webhooks.ts';

const SETTINGS_FIELDS = ['audio_enabled', 'icon_enabled', 'video_enabled', 'call_routing', 'call_hours'] as const;
const HHMM_RE = /^([01]\d|2[0-3])[0-5]\d$/;
const WEEK_DAY_SET = new Set<string>(WEEK_DAYS);
const JS_DAY_TO_NAME = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'] as const;

export function isPageCallingEligible(ctx: SimContext, pageId: string): {
  eligible: boolean;
  reason: string | null;
} {
  const sim = getSimSettings(ctx, pageId);
  if (!sim.feature_enabled) {
    return { eligible: false, reason: 'feature_disabled' };
  }
  if (!AVAILABLE_COUNTRIES.has(sim.country)) {
    return { eligible: false, reason: 'country_unsupported' };
  }
  return { eligible: true, reason: null };
}

export function isWithinCallHours(ctx: SimContext, settings: MessengerCallSettings): boolean {
  if (!settings.call_hours) return true;
  const { timezone_id, weekly_operating_hours } = settings.call_hours;
  if (weekly_operating_hours.length === 0) return false;
  let dayName = 'MONDAY';
  let hhmm = '0000';
  try {
    const dt = new Date(ctx.clock.nowMs());
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone_id,
      weekday: 'long',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(dt);
    const wd = parts.find((p) => p.type === 'weekday')?.value.toUpperCase();
    const hh = parts.find((p) => p.type === 'hour')?.value ?? '00';
    const mm = parts.find((p) => p.type === 'minute')?.value ?? '00';
    if (wd && WEEK_DAY_SET.has(wd)) dayName = wd;
    hhmm = `${hh === '24' ? '00' : hh}${mm}`;
  } catch {
    const dt = new Date(ctx.clock.nowMs());
    dayName = JS_DAY_TO_NAME[dt.getUTCDay()] ?? 'MONDAY';
    hhmm = `${String(dt.getUTCHours()).padStart(2, '0')}${String(dt.getUTCMinutes()).padStart(2, '0')}`;
  }
  return weekly_operating_hours.some(
    (entry) => entry.day_of_week === dayName && hhmm >= entry.open_time && hhmm <= entry.close_time,
  );
}

function validateTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function parseCallHours(raw: unknown): MessengerCallHours {
  const parsed = parseJsonParam(raw, 'call_hours');
  if (!isRecord(parsed)) {
    throw msgrCallError(400, 100, '(#100) call_hours must be an object.');
  }
  const timezoneId = isNonEmptyString(parsed.timezone_id) ? parsed.timezone_id.trim() : '';
  if (!timezoneId || !validateTimezone(timezoneId)) {
    throw msgrCallError(400, 100, '(#100) call_hours.timezone_id must be a valid IANA timezone.');
  }
  if (!Array.isArray(parsed.weekly_operating_hours)) {
    throw msgrCallError(400, 100, '(#100) call_hours.weekly_operating_hours must be an array.');
  }
  const seenDays = new Set<string>();
  const weekly: WeeklyOperatingHour[] = [];
  for (const item of parsed.weekly_operating_hours) {
    if (!isRecord(item)) {
      throw msgrCallError(400, 100, '(#100) Each weekly_operating_hours entry must be an object.');
    }
    const day = isNonEmptyString(item.day_of_week) ? item.day_of_week.trim().toUpperCase() : '';
    if (!WEEK_DAY_SET.has(day)) {
      throw msgrCallError(400, 100, `(#100) Invalid day_of_week '${day}'.`);
    }
    if (seenDays.has(day)) {
      throw msgrCallError(400, 100, `(#100) Duplicate day_of_week '${day}' in call_hours.`);
    }
    seenDays.add(day);
    const openTime = isNonEmptyString(item.open_time) ? item.open_time.trim() : '';
    const closeTime = isNonEmptyString(item.close_time) ? item.close_time.trim() : '';
    if (!HHMM_RE.test(openTime) || !HHMM_RE.test(closeTime)) {
      throw msgrCallError(400, 100, '(#100) open_time and close_time must be in HHMM format (0000-2359).');
    }
    if (closeTime < openTime) {
      throw msgrCallError(400, 100, `(#100) close_time (${closeTime}) cannot be before open_time (${openTime}).`);
    }
    weekly.push({ day_of_week: day, open_time: openTime, close_time: closeTime });
  }
  return { timezone_id: timezoneId, weekly_operating_hours: weekly };
}

function parseBoolParam(raw: unknown, name: string): boolean {
  if (typeof raw === 'boolean') return raw;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  throw msgrCallError(400, 100, `(#100) Param ${name} must be a boolean.`);
}

function hasCallsWebhookSubscription(ctx: SimContext, pageId: string): boolean {
  const subs = ctx.store.listObjects('ApplicationSubscription', 200);
  if (subs.length === 0) return true;
  for (const s of subs) {
    const f = s.fields;
    if (f.object !== 'page') continue;
    const fields = Array.isArray(f.fields) ? f.fields : [];
    const targetId = typeof f.object_id === 'string' ? f.object_id : undefined;
    if (targetId && targetId !== pageId) continue;
    if (fields.includes('calls')) return true;
  }
  return false;
}

function projectSettings(settings: MessengerCallSettings, requested: readonly string[] | null): Record<string, unknown> {
  const all: Record<string, unknown> = {
    audio_enabled: settings.audio_enabled,
    icon_enabled: settings.icon_enabled,
    video_enabled: settings.video_enabled,
    call_routing: settings.call_routing,
    ...(settings.call_hours ? { call_hours: settings.call_hours } : {}),
  };
  if (!requested || requested.length === 0) return all;
  const out: Record<string, unknown> = {};
  for (const f of requested) {
    if (f in all) out[f] = all[f];
  }
  return out;
}

export function handleGetCallSettings(
  ctx: RequestContext,
  params: Record<string, string>,
): OutgoingResponse {
  const page = resolvePage(ctx, params.pageId ?? 'me');
  assertPageMessagingAccess(ctx, page);
  const rawFields = ctx.req.query.get('fields');
  let requested: string[] | null = null;
  if (rawFields) {
    const parsed = parseFields(rawFields);
    requested = parsed.map((n) => n.name);
    for (const f of requested) {
      if (!(SETTINGS_FIELDS as readonly string[]).includes(f)) {
        throw msgrCallError(400, 100, `(#100) Tried accessing nonexisting field (${f})`);
      }
    }
  }
  const settings = getCallSettings(ctx, page.id);
  return { status: 200, body: { data: [projectSettings(settings, requested)] } };
}

export async function handlePostCallSettings(
  ctx: RequestContext,
  params: Record<string, string>,
): Promise<OutgoingResponse> {
  const page = resolvePage(ctx, params.pageId ?? 'me');
  assertPageMessagingAccess(ctx, page);
  const elig = isPageCallingEligible(ctx, page.id);
  if (!elig.eligible) {
    throw msgrCallError(400, 100, `(#100) Page is not eligible for Messenger Calling (${elig.reason}).`);
  }
  const current = getCallSettings(ctx, page.id);
  const next: MessengerCallSettings = {
    ...current,
    call_routing: { ...current.call_routing },
    call_hours: current.call_hours ? { ...current.call_hours, weekly_operating_hours: [...current.call_hours.weekly_operating_hours] } : null,
  };
  let mutated = false;
  const body = ctx.req.params;

  if (body.audio_enabled !== undefined) {
    next.audio_enabled = parseBoolParam(body.audio_enabled, 'audio_enabled');
    mutated = true;
  }
  if (body.icon_enabled !== undefined) {
    next.icon_enabled = parseBoolParam(body.icon_enabled, 'icon_enabled');
    mutated = true;
  }
  if (body.video_enabled !== undefined) {
    next.video_enabled = parseBoolParam(body.video_enabled, 'video_enabled');
    mutated = true;
  }
  if (body.call_routing !== undefined) {
    const parsed = parseJsonParam(body.call_routing, 'call_routing');
    if (!isRecord(parsed)) {
      throw msgrCallError(400, 100, '(#100) call_routing must be an object.');
    }
    const target = isNonEmptyString(parsed.ring_target) ? parsed.ring_target.trim().toUpperCase() : '';
    if (!VALID_RING_TARGETS.has(target)) {
      throw msgrCallError(400, 100, `(#100) Param call_routing.ring_target must be one of {META, PARTNERS} - got "${target}".`);
    }
    if (target === 'PARTNERS' && !hasCallsWebhookSubscription(ctx, page.id)) {
      throw msgrCallError(400, 100, '(#100) App must be subscribed to the calls webhook before setting ring_target to PARTNERS.');
    }
    next.call_routing = { ring_target: target as 'META' | 'PARTNERS' };
    mutated = true;
  }
  if (body.call_hours !== undefined) {
    next.call_hours = parseCallHours(body.call_hours);
    mutated = true;
  }
  if (!mutated) {
    throw msgrCallError(400, 100, '(#100) At least one call setting field must be specified.');
  }

  saveCallSettings(ctx, page.id, next);
  await emitCallSettingsUpdateWebhook(ctx, page.id, next);
  return { status: 200, body: { result: 'success' } };
}

export function handleFeatureStatusPost(
  ctx: RequestContext,
  params: Record<string, string>,
): OutgoingResponse {
  const page = resolvePage(ctx, params.pageId ?? 'me');
  assertPageMessagingAccess(ctx, page);
  const rawFeatures = parseJsonParam(ctx.req.params.features, 'features');
  if (!Array.isArray(rawFeatures) || rawFeatures.length === 0) {
    throw msgrCallError(400, 100, '(#100) The parameter features must be a non-empty array.');
  }
  const elig = isPageCallingEligible(ctx, page.id);
  const data = rawFeatures.map((entry) => {
    if (!isRecord(entry) || !isNonEmptyString(entry.feature)) {
      throw msgrCallError(400, 100, '(#100) Each features entry must include a feature string.');
    }
    const feature = entry.feature.trim();
    const status = feature === 'messenger_api_calling'
      ? (elig.eligible ? 'enabled' : 'disabled')
      : 'disabled';
    return { feature, status };
  });
  return { status: 200, body: { data } };
}
