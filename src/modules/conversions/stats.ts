// Aggregation statistics for GET /{pixel_or_dataset_id}/stats.
// docs: ads-commerce/marketing-api/reference/ads-pixel/stats.md
import type { StoredConversionEvent } from './validate.ts';

const VALID_AGGREGATIONS = new Set([
  'browser_type',
  'custom_data_field',
  'device_os',
  'device_type',
  'event',
  'host',
  'match_keys',
  'had_pii',
  'pixel_fire',
  'event_detection_method',
  'url',
  'event_value_count',
  'url_by_rule',
  'event_total_counts',
  'event_source',
  'event_processing_results',
]);

export function isValidAggregation(value: string): boolean {
  return VALID_AGGREGATIONS.has(value);
}

function toIsoHour(unixSec: number): string {
  const d = new Date(Math.floor(unixSec / 3600) * 3600 * 1000);
  return d.toISOString().replace(/\.\d{3}Z$/, '+0000');
}

function incrementMap(map: Map<string, number>, key: string, delta = 1): void {
  map.set(key, (map.get(key) ?? 0) + delta);
}

export function buildPixelStats(
  events: readonly StoredConversionEvent[],
  options: {
    aggregation: string;
    startTime: number;
    endTime: number;
    eventSource?: string;
  },
): Array<Record<string, unknown>> {
  const filtered = events.filter((ev) => {
    if (ev.event_time < options.startTime || ev.event_time > options.endTime) return false;
    if (options.eventSource === 'WEB_ONLY' && ev.action_source !== 'website') return false;
    if (options.eventSource === 'SERVER_ONLY' && ev.action_source === 'website') return false;
    return true;
  });

  if (options.aggregation === 'event_processing_results') {
    const counts = new Map<string, number>();
    for (const ev of filtered) incrementMap(counts, ev.verdict);
    return [
      {
        start_time: new Date(options.startTime * 1000).toISOString().replace(/\.\d{3}Z$/, '+0000'),
        aggregation: options.aggregation,
        data: [...counts.entries()].map(([value, count]) => ({ value, count })),
      },
    ];
  }

  const accepted = filtered.filter((ev) => ev.verdict === 'accepted');

  if (options.aggregation === 'event_total_counts') {
    const counts = new Map<string, number>();
    for (const ev of accepted) incrementMap(counts, ev.event_name);
    return [
      {
        start_time: new Date(options.startTime * 1000).toISOString().replace(/\.\d{3}Z$/, '+0000'),
        aggregation: options.aggregation,
        data: [...counts.entries()].map(([value, count]) => ({ value, count })),
      },
    ];
  }

  const buckets = new Map<string, Map<string, number>>();
  for (const ev of accepted) {
    const hour = toIsoHour(ev.event_time);
    let bucket = buckets.get(hour);
    if (!bucket) {
      bucket = new Map<string, number>();
      buckets.set(hour, bucket);
    }
    switch (options.aggregation) {
      case 'pixel_fire':
        incrementMap(bucket, 'all');
        break;
      case 'event_source':
        incrementMap(bucket, ev.action_source);
        break;
      case 'had_pii':
        incrementMap(bucket, ev.had_pii ? 'true' : 'false');
        break;
      case 'match_keys':
        for (const k of ev.match_keys) incrementMap(bucket, k);
        break;
      case 'event_value_count':
        incrementMap(bucket, ev.event_name, ev.value ?? 0);
        break;
      case 'url':
        if (ev.event_source_url) incrementMap(bucket, ev.event_source_url.split('?')[0] ?? ev.event_source_url);
        break;
      case 'host':
        if (ev.event_source_url) {
          try {
            incrementMap(bucket, new URL(ev.event_source_url).host);
          } catch {
            // Skip malformed URL.
          }
        }
        break;
      default:
        incrementMap(bucket, ev.event_name);
        break;
    }
  }

  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([start_time, counts]) => ({
      start_time,
      aggregation: options.aggregation,
      data: [...counts.entries()].map(([value, count]) => ({ value, count })),
    }));
}
