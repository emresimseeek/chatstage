// Scheduled Product Feed parsing and deterministic next-run calculation using ctx.clock.
// docs: ads-commerce/catalog/guides/scheduled-feeds.md
import { invalidParameter } from '../../core/errors.ts';
import { isPlainObject, parseJsonMaybe } from './validate.ts';

export const FEED_INTERVALS = new Set(['HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY']);
export const DAYS_OF_WEEK = new Set([
  'SUNDAY',
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
]);

export interface ParsedFeedSchedule {
  interval: 'HOURLY' | 'DAILY' | 'WEEKLY' | 'MONTHLY';
  interval_count: number;
  url: string;
  hour: number;
  minute: number;
  day_of_week?: string;
  day_of_month?: number;
  timezone: string;
  status: 'active' | 'suspended';
}

export function validateFeedSchedule(raw: unknown, nowMs: number, fieldName = 'schedule'): ParsedFeedSchedule {
  const parsed = parseJsonMaybe(raw);
  if (!isPlainObject(parsed)) {
    throw invalidParameter(`${fieldName} must be a valid JSON object`, fieldName);
  }
  const interval = typeof parsed.interval === 'string' ? parsed.interval.toUpperCase() : '';
  if (!FEED_INTERVALS.has(interval)) {
    throw invalidParameter(`Param ${fieldName}.interval must be one of {${[...FEED_INTERVALS].join(', ')}} - got "${interval}".`, fieldName);
  }
  const url = typeof parsed.url === 'string' ? parsed.url.trim() : '';
  if (!url) {
    throw invalidParameter(`${fieldName}.url is required`, fieldName);
  }
  const intervalCount = parsed.interval_count !== undefined ? Number(parsed.interval_count) : 1;
  if (!Number.isInteger(intervalCount) || intervalCount < 1 || intervalCount > 255) {
    throw invalidParameter(`${fieldName}.interval_count must be an integer between 1 and 255`, fieldName);
  }
  const nowDate = new Date(nowMs);
  const hour = parsed.hour !== undefined ? Number(parsed.hour) : nowDate.getUTCHours();
  const minute = parsed.minute !== undefined ? Number(parsed.minute) : 0;
  if (interval !== 'HOURLY' && (!Number.isInteger(hour) || hour < 0 || hour > 23)) {
    throw invalidParameter(`${fieldName}.hour must be between 0 and 23`, fieldName);
  }
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw invalidParameter(`${fieldName}.minute must be between 0 and 59`, fieldName);
  }
  let dayOfWeek: string | undefined;
  let dayOfMonth: number | undefined;
  if (interval === 'WEEKLY') {
    const dow = typeof parsed.day_of_week === 'string' ? parsed.day_of_week.toUpperCase() : '';
    if (!DAYS_OF_WEEK.has(dow)) {
      throw invalidParameter(`Param ${fieldName}.day_of_week must be one of {${[...DAYS_OF_WEEK].join(', ')}} - got "${dow}".`, fieldName);
    }
    dayOfWeek = dow;
  }
  if (interval === 'MONTHLY') {
    const dom = Number(parsed.day_of_month);
    if (!Number.isInteger(dom) || dom < 1 || dom > 31) {
      throw invalidParameter(`${fieldName}.day_of_month must be between 1 and 31`, fieldName);
    }
    dayOfMonth = dom;
  }
  const status = parsed.status === 'suspended' ? 'suspended' : 'active';
  const timezone = typeof parsed.timezone === 'string' && parsed.timezone ? parsed.timezone : 'America/Los_Angeles';

  return {
    interval: interval as ParsedFeedSchedule['interval'],
    interval_count: intervalCount,
    url,
    hour: Number.isInteger(hour) ? hour : 0,
    minute,
    ...(dayOfWeek ? { day_of_week: dayOfWeek } : {}),
    ...(dayOfMonth !== undefined ? { day_of_month: dayOfMonth } : {}),
    timezone,
    status,
  };
}

export function computeNextRunMs(schedule: ParsedFeedSchedule, fromMs: number): number {
  const count = schedule.interval_count;
  switch (schedule.interval) {
    case 'HOURLY':
      return fromMs + count * 60 * 60 * 1000;
    case 'DAILY':
      return fromMs + count * 24 * 60 * 60 * 1000;
    case 'WEEKLY':
      return fromMs + count * 7 * 24 * 60 * 60 * 1000;
    case 'MONTHLY':
      return fromMs + count * 30 * 24 * 60 * 60 * 1000;
  }
}
