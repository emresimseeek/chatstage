import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { en } from '../../ui/i18n/en.js';
import { tr } from '../../ui/i18n/tr.js';
import { formatBytes, formatDuration, prettyJson, windowStatus } from '../../ui/lib/format.js';
import { buildRouteHash, parseRoute } from '../../ui/lib/router.js';
import { annotateMessageGroups, applyStatusEvent, mergeChatsAndContacts, upsertMessage } from '../../ui/lib/store.js';

describe('ui router', () => {
  it('parses phone route with channel, business and contact', () => {
    const r = parseRoute('#/phone?channel=instagram&business=ig_1&contact=u_2');
    assert.deepEqual(r, { view: 'phone', channel: 'instagram', business: 'ig_1', contact: 'u_2' });
  });

  it('falls back safely on unknown view or channel', () => {
    const r = parseRoute('#/nope?channel=sms');
    assert.deepEqual(r, { view: 'phone', channel: 'whatsapp', business: '', contact: '' });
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
