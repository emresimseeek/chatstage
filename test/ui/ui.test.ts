import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { en } from '../../ui/i18n/en.js';
import { tr } from '../../ui/i18n/tr.js';
import {
  aggregateInsightRows,
  currencyOffset,
  formatMinorBudget,
  formatMoney,
  indexInsightsBy,
  maskSecret,
  pickPrimaryResult,
  statusTone,
} from '../../ui/lib/ads-math.js';
import { formatBytes, formatDuration, messagePreview, prettyJson, windowStatus } from '../../ui/lib/format.js';
import { buildRouteHash, parseRoute } from '../../ui/lib/router.js';
import { annotateMessageGroups, applyStatusEvent, mergeChatsAndContacts, upsertMessage } from '../../ui/lib/store.js';

describe('ui router', () => {
  it('parses phone route with channel, business and contact', () => {
    const r = parseRoute('#/phone?channel=instagram&business=ig_1&contact=u_2');
    assert.deepEqual(r, { view: 'phone', parts: [], channel: 'instagram', business: 'ig_1', contact: 'u_2', waba: '' });
  });

  it('falls back safely on unknown view or channel', () => {
    const r = parseRoute('#/nope?channel=sms');
    assert.deepEqual(r, { view: 'phone', parts: [], channel: 'whatsapp', business: '', contact: '', waba: '' });
  });

  it('round-trips non-phone routes', () => {
    assert.equal(buildRouteHash({ view: 'webhooks', channel: 'whatsapp' }), '#/webhooks');
    assert.equal(buildRouteHash({ view: 'faults', channel: 'whatsapp' }), '#/faults');
    assert.equal(
      buildRouteHash({ view: 'phone', channel: 'messenger', business: 'p1', contact: 'c1' }),
      '#/phone?channel=messenger&business=p1&contact=c1',
    );
  });
});

describe('ui i18n parity', () => {
  it('has identical keys in English and Turkish dictionaries', () => {
    const enKeys = Object.keys(en).sort();
    const trKeys = Object.keys(tr).sort();
    assert.deepEqual(trKeys, enKeys);
  });
});

describe('ui formatting', () => {
  it('formats durations and byte counts', () => {
    assert.equal(formatDuration(0), '00:00');
    assert.equal(formatDuration(125), '02:05');
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(2048), '2.0 KB');
  });

  it('computes customer service window status', () => {
    const now = 1_700_000_000_000;
    assert.equal(windowStatus(null, now), 'none');
    assert.equal(windowStatus(now + 10_000, now), 'open');
    assert.equal(windowStatus(now - 10_000, now), 'closed');
  });

  it('never returns bracketed [text] or empty previews for textless messages', () => {
    const tEn = (k: string) => en[k] ?? k;
    const tTr = (k: string) => tr[k] ?? k;
    assert.equal(messagePreview({ type: 'text', text: '' }, tEn), 'Message');
    assert.equal(messagePreview({ type: 'text', text: '' }, tTr), 'Mesaj');
    assert.equal(messagePreview({ type: 'unsupported' }, tEn), 'Unsupported message');
    assert.equal(messagePreview({ type: 'unsupported' }, tTr), 'Desteklenmeyen mesaj');
    assert.equal(messagePreview({ type: 'location' }, tEn), 'Location');
    assert.equal(messagePreview({ type: 'location' }, tTr), 'Konum');
    assert.equal(messagePreview({ type: 'contacts' }, tEn), 'Contact card');
    assert.equal(messagePreview({ type: 'contacts' }, tTr), 'Kişi kartı');
    assert.equal(messagePreview({ type: 'reaction' }, tEn), 'Reaction');
    assert.equal(messagePreview({ type: 'reaction' }, tTr), 'Tepki');
    assert.equal(messagePreview({ type: 'order' }, tEn), 'Order');
    assert.equal(messagePreview({ type: 'system' }, tTr), 'Sistem mesajı');
    assert.equal(messagePreview({ type: 'unknown_kind' }, tEn), 'Message');
  });

  it('pretty-prints JSON strings and preserves raw non-JSON text', () => {
    assert.equal(prettyJson('{"a":1}'), '{\n  "a": 1\n}');
    assert.equal(prettyJson('not-json'), 'not-json');
  });
});

describe('ui store helpers', () => {
  it('upserts messages in ascending timestamp order and applies status events', () => {
    let list = upsertMessage([], { id: 'm2', at: 200, direction: 'out', status: 'sent', text: 'two' });
    list = upsertMessage(list, { id: 'm1', at: 100, direction: 'in', text: 'one' });
    assert.deepEqual(list.map((m) => m.id), ['m1', 'm2']);

    list = applyStatusEvent(list, { id: 'm2', status: 'failed', error: { code: 131026, title: 'Undeliverable' } });
    assert.equal(list[1]?.status, 'failed');
    assert.equal(list[1]?.error?.code, 131026);
  });

  it('merges chats with contacts without duplicates', () => {
    const rows = mergeChatsAndContacts(
      [{ contact: 'c1', last_message: { id: 'm1', at: 500 }, unread: 2, window_open_until: 900 }],
      [{ id: 'c1', name: 'Deniz', handle: '+1 555' }, { id: 'c2', name: 'Ece', handle: '+1 666' }],
    );
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.contact.name, 'Deniz');
    assert.equal(rows[0]?.unread, 2);
    assert.equal(rows[1]?.contact.name, 'Ece');
  });

  it('groups consecutive messages from the same sender within 60 seconds', () => {
    const base = Date.UTC(2026, 11, 25, 10, 0, 0);
    const groups = annotateMessageGroups([
      { id: '1', direction: 'in', at: base },
      { id: '2', direction: 'in', at: base + 20_000 },
      { id: '3', direction: 'in', at: base + 45_000 },
      { id: '4', direction: 'in', at: base + 120_000 },
      { id: '5', direction: 'out', at: base + 130_000 },
    ]);
    assert.equal(groups[0]?.isFirst, true);
    assert.equal(groups[0]?.isLast, false);
    assert.equal(groups[1]?.isMid, true);
    assert.equal(groups[2]?.isLast, true);
    assert.equal(groups[3]?.isFirst, true);
    assert.equal(groups[4]?.isFirst, true);
    assert.equal(groups[4]?.isLast, true);
  });
});

describe('ui ads math and business helpers', () => {
  it('formats currency budgets respecting zero-decimal currencies', () => {
    assert.equal(currencyOffset('USD'), 100);
    assert.equal(currencyOffset('JPY'), 1);
    assert.equal(formatMoney(42.5, 'USD'), '42.50 USD');
    assert.equal(formatMinorBudget(5000, 'USD'), '50.00 USD');
    assert.equal(formatMinorBudget(1500, 'JPY'), '1,500 JPY');
    assert.equal(formatMinorBudget(0, 'USD'), '');
  });

  it('picks primary result and aggregates insight rows by entity id', () => {
    assert.deepEqual(
      pickPrimaryResult([{ action_type: 'link_click', value: '12' }, { action_type: 'purchase', value: '3' }]),
      { type: 'purchase', count: 3 },
    );
    const rows = [
      { ad_id: 'a1', spend: '10.50', impressions: '1000', clicks: '25', actions: [{ action_type: 'purchase', value: '2' }] },
      { ad_id: 'a1', spend: '4.50', impressions: '500', clicks: '10', actions: [{ action_type: 'purchase', value: '1' }] },
      { ad_id: 'a2', spend: '5.00', impressions: '400', clicks: '8', actions: [{ action_type: 'lead', value: '4' }] },
    ];
    const tot = aggregateInsightRows(rows);
    assert.equal(tot.spend, 20);
    assert.equal(tot.impressions, 1900);
    assert.equal(tot.clicks, 43);
    assert.equal(tot.resultType, 'purchase');
    assert.equal(tot.results, 3);
    const byAd = indexInsightsBy(rows, 'ad_id');
    assert.equal(byAd.get('a1')?.spend, 15);
    assert.equal(byAd.get('a2')?.resultType, 'lead');
  });

  it('maps status tones and masks secrets safely', () => {
    assert.equal(statusTone('ACTIVE'), '');
    assert.equal(statusTone('APPROVED'), '');
    assert.equal(statusTone('DISAPPROVED'), 'danger');
    assert.equal(statusTone('CAMPAIGN_PAUSED'), 'warn');
    assert.equal(maskSecret('sim-user-token-0001'), 'sim-••••••••0001');
    assert.equal(maskSecret('short'), '••••••••');
    assert.equal(maskSecret(''), '—');
  });
});
