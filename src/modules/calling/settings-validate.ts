// Validation helpers for calling settings (call_hours, sip, voicemail, audio).
// docs: business-messaging/whatsapp/calling/call-settings.md
import type { SimContext } from '../../core/types.ts';
import { callSchemaEnumError } from './schema.ts';
import {
  ALLOWED_ADDITIONAL_CODECS,
  ALLOWED_DAYS,
  ALLOWED_VOICEMAIL_PRESETS,
  ALLOWED_VOICEMAIL_TRIGGERS,
  MAX_HOLIDAY_OVERRIDES,
  MAX_VOICEMAIL_TIMEOUT_SEC,
  MAX_WEEKLY_ENTRIES_PER_DAY,
  callingError,
  isNonEmptyString,
  type CallHoursSettings,
  type HolidayScheduleEntry,
  type SipServerConfig,
  type SipSettings,
  type VoicemailSettings,
  type WeeklyOperatingHour,
} from './types.ts';

const ENABLED_DISABLED_ENUM: readonly (string | null)[] = ['ENABLED', 'DISABLED', null];
const HHMM_RE = /^(?:[01]\d|2[0-3])[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function parseWeeklyHours(raw: unknown): WeeklyOperatingHour[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw callingError(400, 100, '(#100) weekly_operating_hours in call_hours cannot be empty');
  }
  const byDay = new Map<string, WeeklyOperatingHour[]>();
  const result: WeeklyOperatingHour[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw callingError(400, 100, '(#100) Invalid weekly_operating_hours entry');
    }
    const rec = item as Record<string, unknown>;
    const day = typeof rec.day_of_week === 'string' ? rec.day_of_week.toUpperCase() : '';
    const openTime = typeof rec.open_time === 'string' ? rec.open_time : '';
    const closeTime = typeof rec.close_time === 'string' ? rec.close_time : '';
    if (!ALLOWED_DAYS.has(day)) {
      throw callingError(400, 100, `(#100) Invalid day_of_week '${day}' in call_hours`);
    }
    if (!HHMM_RE.test(openTime) || !HHMM_RE.test(closeTime) || openTime >= closeTime) {
      throw callingError(400, 100, `(#100) Invalid open_time/close_time for ${day} in call_hours`);
    }
    const list = byDay.get(day) ?? [];
    if (list.length >= MAX_WEEKLY_ENTRIES_PER_DAY) {
      throw callingError(400, 100, `(#100) More than ${MAX_WEEKLY_ENTRIES_PER_DAY} entries not allowed for ${day} in weekly_operating_hours`);
    }
    for (const existing of list) {
      if (openTime < existing.close_time && closeTime > existing.open_time) {
        throw callingError(400, 100, `(#100) Overlapping schedule in call_hours is not allowed for ${day}`);
      }
    }
    const entry: WeeklyOperatingHour = { day_of_week: day, open_time: openTime, close_time: closeTime };
    list.push(entry);
    byDay.set(day, list);
    result.push(entry);
  }
  return result;
}

function parseHolidaySchedule(raw: unknown, nowMs: number): HolidayScheduleEntry[] {
  if (!Array.isArray(raw)) {
    throw callingError(400, 100, '(#100) holiday_schedule must be an array');
  }
  if (raw.length > MAX_HOLIDAY_OVERRIDES) {
    throw callingError(400, 100, `(#100) holiday_schedule supports at most ${MAX_HOLIDAY_OVERRIDES} overrides`);
  }
  const todayStr = new Date(nowMs).toISOString().slice(0, 10);
  const byDate = new Map<string, HolidayScheduleEntry[]>();
  const result: HolidayScheduleEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw callingError(400, 100, '(#100) Invalid holiday_schedule entry');
    }
    const rec = item as Record<string, unknown>;
    const date = typeof rec.date === 'string' ? rec.date : '';
    const startTime = typeof rec.start_time === 'string'
      ? rec.start_time
      : (typeof rec.open_time === 'string' ? rec.open_time : '');
    const endTime = typeof rec.end_time === 'string'
      ? rec.end_time
      : (typeof rec.close_time === 'string' ? rec.close_time : '');
    if (!DATE_RE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
      throw callingError(400, 100, `(#100) Invalid date format '${date}' in holiday_schedule`);
    }
    if (date < todayStr) {
      throw callingError(400, 100, `(#100) Holiday '${date}' in call_hours is a past date`);
    }
    if (!HHMM_RE.test(startTime) || !HHMM_RE.test(endTime) || startTime >= endTime) {
      throw callingError(400, 100, `(#100) Invalid start_time/end_time for holiday '${date}'`);
    }
    const list = byDate.get(date) ?? [];
    if (list.length >= MAX_WEEKLY_ENTRIES_PER_DAY) {
      throw callingError(400, 100, `(#100) More than ${MAX_WEEKLY_ENTRIES_PER_DAY} entries not allowed for holiday '${date}'`);
    }
    for (const existing of list) {
      if (startTime < existing.end_time && endTime > existing.start_time) {
        throw callingError(400, 100, `(#100) Overlapping holiday_schedule entry for '${date}'`);
      }
    }
    const entry: HolidayScheduleEntry = { date, start_time: startTime, end_time: endTime };
    list.push(entry);
    byDate.set(date, list);
    result.push(entry);
  }
  return result;
}

export function parseCallHours(raw: unknown, nowMs: number): CallHoursSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw callingError(400, 100, '(#100) call_hours must be an object');
  }
  const rec = raw as Record<string, unknown>;
  const status = typeof rec.status === 'string' ? rec.status.toUpperCase() : '';
  if (status !== 'ENABLED' && status !== 'DISABLED') {
    throw callSchemaEnumError('calling.call_hours.status', ENABLED_DISABLED_ENUM, rec.status);
  }
  if (status === 'DISABLED') return { status: 'DISABLED' };
  const timezoneId = isNonEmptyString(rec.timezone_id) ? rec.timezone_id.trim() : '';
  if (!timezoneId || !isValidTimeZone(timezoneId)) {
    throw callingError(400, 100, `(#100) Timezone '${timezoneId}' is invalid in call_hours`);
  }
  const weekly = parseWeeklyHours(rec.weekly_operating_hours);
  // docs: calling/call-settings.md ("If holiday_schedule is not passed, existing is cleared")
  const holidays = rec.holiday_schedule !== undefined ? parseHolidaySchedule(rec.holiday_schedule, nowMs) : [];
  return { status: 'ENABLED', timezone_id: timezoneId, weekly_operating_hours: weekly, holiday_schedule: holidays };
}

export function parseSipSettings(raw: unknown, existing: SipSettings, ctx: SimContext, appId?: string): SipSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw callingError(400, 100, '(#100) sip must be an object');
  }
  const rec = raw as Record<string, unknown>;
  const status = typeof rec.status === 'string' ? rec.status.toUpperCase() : existing.status;
  if (status !== 'ENABLED' && status !== 'DISABLED') {
    throw callSchemaEnumError('calling.sip.status', ENABLED_DISABLED_ENUM, rec.status);
  }
  let webhookDelivery = existing.webhook_delivery;
  if (rec.webhook_delivery !== undefined) {
    const wd = typeof rec.webhook_delivery === 'string' ? rec.webhook_delivery.toUpperCase() : '';
    if (wd !== 'ENABLED' && wd !== 'DISABLED') {
      throw callSchemaEnumError('calling.sip.webhook_delivery', ENABLED_DISABLED_ENUM, rec.webhook_delivery);
    }
    webhookDelivery = wd;
  }
  let servers: SipServerConfig[] = existing.servers;
  if (rec.servers !== undefined) {
    if (!Array.isArray(rec.servers)) {
      throw callingError(400, 100, '(#100) sip.servers must be an array');
    }
    servers = rec.servers.map((entry, idx) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw callingError(400, 100, '(#100) Invalid sip.servers entry');
      }
      const s = entry as Record<string, unknown>;
      if (!isNonEmptyString(s.hostname)) {
        throw callingError(400, 100, '(#100) sip.servers[].hostname is required');
      }
      const port = s.port !== undefined ? Number(s.port) : undefined;
      if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
        throw callingError(400, 100, '(#100) sip.servers[].port must be an integer between 1 and 65535');
      }
      let reqParams: Record<string, string> | undefined;
      if (s.request_uri_user_params !== undefined) {
        if (!s.request_uri_user_params || typeof s.request_uri_user_params !== 'object' || Array.isArray(s.request_uri_user_params)) {
          throw callingError(400, 100, '(#100) sip.servers[].request_uri_user_params must be an object');
        }
        reqParams = {};
        for (const [k, v] of Object.entries(s.request_uri_user_params as Record<string, unknown>)) {
          const valStr = String(v);
          // docs: calling/sip.md: max key/value size is 128 characters
          if (k.length > 128 || valStr.length > 128) {
            throw callingError(400, 100, '(#100) sip.servers[].request_uri_user_params key and value must be at most 128 characters');
          }
          reqParams[k] = valStr;
        }
      }
      const prev = existing.servers[idx];
      // docs: calling/sip.md: resetting password requires disabling SIP, clearing servers, and adding back
      const existingPwd = prev?.sip_user_password;
      const serverAppId = typeof s.app_id === 'string' && s.app_id.trim()
        ? s.app_id.trim()
        : (prev?.app_id ?? appId);
      return {
        ...(serverAppId ? { app_id: serverAppId } : {}),
        hostname: s.hostname.trim(),
        ...(port !== undefined ? { port } : {}),
        ...(reqParams ? { request_uri_user_params: reqParams } : {}),
        sip_user_password: existingPwd ?? ctx.ids.nextOpaque('sip-pwd'),
      };
    });
  }
  if (status === 'ENABLED' && servers.length === 0) {
    throw callingError(400, 100, '(#100) At least one SIP server must be configured when SIP status is ENABLED');
  }
  return {
    status,
    ...(webhookDelivery !== undefined ? { webhook_delivery: webhookDelivery } : {}),
    servers,
  };
}

export function parseVoicemailSettings(raw: unknown, existing: VoicemailSettings): VoicemailSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw callingError(400, 100, '(#100) voicemail must be an object');
  }
  const rec = raw as Record<string, unknown>;
  const status = typeof rec.status === 'string' ? rec.status.toUpperCase() : existing.status;
  if (status !== 'ENABLED' && status !== 'DISABLED') {
    throw callSchemaEnumError('calling.voicemail.status', ENABLED_DISABLED_ENUM, rec.status);
  }
  const triggersRaw = rec.triggers ?? existing.triggers;
  let triggers: Array<'REJECT' | 'TIMEOUT'> | undefined;
  if (triggersRaw !== undefined) {
    if (!Array.isArray(triggersRaw)) {
      throw callingError(400, 100, '(#100) voicemail.triggers must be an array');
    }
    triggers = triggersRaw.map((t) => {
      const up = String(t).toUpperCase();
      if (!ALLOWED_VOICEMAIL_TRIGGERS.has(up)) {
        throw callingError(400, 100, `(#100) Invalid voicemail trigger '${up}'`);
      }
      return up as 'REJECT' | 'TIMEOUT';
    });
  }
  if (status === 'ENABLED' && (!triggers || triggers.length === 0)) {
    throw callingError(400, 100, '(#100) voicemail.triggers requires at least one trigger when ENABLED');
  }
  const nextDefault = parseVoicemailAudioDefault(rec.audio, existing, status);
  if (status === 'ENABLED' && !nextDefault?.announcement_media_id && !nextDefault?.announcement_preset) {
    throw callingError(400, 100, '(#100) Voicemail cannot be enabled without a configured announcement');
  }
  return {
    status,
    ...(triggers ? { triggers } : {}),
    ...(nextDefault ? { audio: { default: nextDefault } } : {}),
  };
}

function parseVoicemailAudioDefault(
  audioRaw: unknown,
  existing: VoicemailSettings,
  status: 'ENABLED' | 'DISABLED',
) {
  let nextDefault = existing.audio?.default ? { ...existing.audio.default } : undefined;
  if (!audioRaw || typeof audioRaw !== 'object' || Array.isArray(audioRaw)) return nextDefault;
  const defRaw = (audioRaw as Record<string, unknown>).default;
  if (!defRaw || typeof defRaw !== 'object' || Array.isArray(defRaw)) return nextDefault;
  const d = defRaw as Record<string, unknown>;
  const hasMedia = d.announcement_media_id !== undefined && d.announcement_media_id !== null;
  const hasPreset = d.announcement_preset !== undefined && d.announcement_preset !== null;
  const hasLang = d.announcement_language !== undefined && d.announcement_language !== null;
  if (hasMedia && (hasPreset || hasLang)) {
    throw callingError(400, 100, '(#100) Do not mix announcement_media_id with announcement_preset/announcement_language');
  }
  if (d.announcement_media_id === null || d.announcement_preset === null) {
    if (status === 'ENABLED') {
      throw callingError(400, 100, '(#100) Voicemail announcement cannot be cleared while voicemail is ENABLED');
    }
    nextDefault = undefined;
  } else if (hasPreset) {
    const preset = String(d.announcement_preset).toUpperCase();
    if (!ALLOWED_VOICEMAIL_PRESETS.has(preset)) {
      throw callingError(400, 100, `(#100) Invalid announcement_preset '${preset}'`);
    }
    if (!isNonEmptyString(d.announcement_language)) {
      throw callingError(400, 100, '(#100) announcement_language is required with announcement_preset');
    }
    nextDefault = {
      announcement_source: 'preset',
      announcement_preset: preset as 'STANDARD' | 'REGRET' | 'BUSY',
      announcement_language: d.announcement_language.trim(),
    };
  } else if (hasMedia) {
    nextDefault = {
      announcement_source: 'media',
      announcement_media_id: d.announcement_media_id as string | number,
    };
  }
  if (d.timeout_seconds !== undefined) {
    const timeout = Number(d.timeout_seconds);
    if (!Number.isInteger(timeout) || timeout < 0 || timeout > MAX_VOICEMAIL_TIMEOUT_SEC) {
      throw callingError(400, 100, `(#100) voicemail timeout_seconds must be between 0 and ${MAX_VOICEMAIL_TIMEOUT_SEC}`);
    }
    nextDefault = { ...(nextDefault ?? {}), timeout_seconds: timeout };
  }
  return nextDefault;
}

export function parseAdditionalCodecs(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw callingError(400, 100, '(#100) calling.audio must be an object');
  }
  const codecs = (raw as Record<string, unknown>).additional_codecs;
  if (!Array.isArray(codecs)) {
    throw callingError(400, 100, '(#100) calling.audio.additional_codecs must be an array');
  }
  const normalized = codecs.map((c) => {
    const up = String(c).toUpperCase();
    if (!ALLOWED_ADDITIONAL_CODECS.has(up)) {
      throw callingError(400, 100, `(#100) Unsupported additional audio codec '${up}'`);
    }
    return up;
  });
  return [...new Set(normalized)];
}
