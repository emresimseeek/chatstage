import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildStep1Rows,
  connectErrorText,
  describeChannelState,
  formatCopyAllText,
  maskSecretValue,
} from '../../ui/views/connect-helpers.js';

describe('connect view helpers', () => {
  it('builds step 1 rows in order and appends graph_url and graph_http_url when distinct', () => {
    const data = {
      graph_url: 'https://127.0.0.1:4743',
      graph_http_url: 'http://127.0.0.1:4700',
    };
    const channelView = {
      channel: 'messenger',
      values: [
        { key: 'page_id', value: '100', secret: false },
        { key: 'page_access_token', value: 'EAAG1234567890T7fQ', secret: true },
        { key: 'app_secret', value: '00112233445591c0', secret: true },
      ],
    };
    const rows = buildStep1Rows(data, channelView);
    assert.deepEqual(rows.map((r) => r.key), [
      'page_id',
      'page_access_token',
      'app_secret',
      'graph_url',
      'graph_http_url',
    ]);
    assert.equal(rows[0]?.label, 'Page ID');
    assert.equal(rows[1]?.secret, true);
    const copied = formatCopyAllText(rows);
    assert.ok(copied.includes('Page ID: 100'));
    assert.ok(copied.includes('Graph API (HTTP): http://127.0.0.1:4700'));
  });

  it('omits graph_http_url when identical to graph_url', () => {
    const rows = buildStep1Rows(
      { graph_url: 'http://127.0.0.1:4700', graph_http_url: 'http://127.0.0.1:4700' },
      { channel: 'whatsapp', values: [] },
    );
    assert.deepEqual(rows.map((r) => r.key), ['graph_url']);
  });

  it('formats channel states for disconnected, connected, and failing deliveries', () => {
    assert.equal(describeChannelState({ connected: false, last_delivery: null }).failing, false);
    assert.equal(describeChannelState({ connected: true, last_delivery: null }).text, 'Connected');
    const fail500 = describeChannelState({ connected: true, last_delivery: { at: 1700000000000, http_status: 500 } });
    assert.equal(fail500.failing, true);
    assert.ok(fail500.text.includes('500'));
    const failNull = describeChannelState({ connected: true, last_delivery: { at: 1700000000000, http_status: null } });
    assert.equal(failNull.failing, true);
  });

  it('maps connect error codes to actionable sentences', () => {
    assert.ok(connectErrorText({ code: 'wrong_verify_token' }).includes('verify token'));
    assert.ok(connectErrorText({ code: 'host_not_allowed' }).includes('CHATSTAGE_OUTBOUND_HOSTS'));
    assert.ok(connectErrorText({ code: 'http_error', http_status: 502 }).includes('502'));
    assert.ok(connectErrorText({ code: 'tls' }).includes('CHATSTAGE_TRUST'));
    assert.ok(connectErrorText({ code: 'invalid_url' }).length > 10);
  });

  it('masks secrets while keeping short tails visible', () => {
    const eaa = maskSecretValue('EAAGabcdefghijklmnoT7fQ');
    assert.ok(eaa.startsWith('EAAG'));
    assert.ok(eaa.endsWith('T7fQ'));
    const sec = maskSecretValue('0123456789abcdef91c0');
    assert.ok(sec.endsWith('91c0'));
    assert.ok(!sec.includes('0123456'));
  });
});
