// Foldable right inspector panel: raw webhook, Graph request, delivery settings,
// manual status controls, 24h window, and WhatsApp call permission.
import { clear, el } from '../lib/dom.js';
import { formatDateTime, prettyJson, windowStatus } from '../lib/format.js';
import { getLang, t } from '../i18n/index.js';
import { icon } from './icons.js';
import { showToast } from './modals.js';

export function createInspector({
  onClose, onSaveSettings, onManualStatus, onSetCallPerm, onSetMessengerCallPerm, onSaveMessengerCallFeature,
}) {
  const root = el('aside', { class: 'inspector-pane' });
  const header = el('div', { class: 'pane-header' });
  const tabs = el('div', { class: 'inspector-tabs', role: 'tablist' });
  const scroll = el('div', { class: 'inspector-scroll' });
  root.append(header, tabs, scroll);

  let activeTab = 'message';
  let errorCodeDraft = '131026';

  function findWebhook(msg, webhooks) {
    if (!msg?.id || !Array.isArray(webhooks)) return null;
    return webhooks.find((w) => typeof w.payload === 'string' && w.payload.includes(msg.id)) || null;
  }

  function renderMessageTab(state) {
    const msg = state.selectedMessage;
    if (!msg) {
      scroll.appendChild(el('div', { class: 'empty-state' }, t('insp.selectMsg')));
      return;
    }
    const meta = el('div', { class: 'insp-section' },
      el('div', { class: 'insp-heading' }, t('insp.meta')),
      el('div', { class: 'kv-row' }, el('span', { class: 'muted' }, t('insp.id')), el('span', { class: 'mono' }, msg.id)),
      el('div', { class: 'kv-row' }, el('span', { class: 'muted' }, t('insp.direction')), el('span', {}, t(msg.direction === 'in' ? 'insp.dir.in' : 'insp.dir.out'))),
      el('div', { class: 'kv-row' }, el('span', { class: 'muted' }, t('insp.type')), el('span', {}, msg.type)),
      el('div', { class: 'kv-row' }, el('span', { class: 'muted' }, t('insp.time')), el('span', { class: 'tabular' }, formatDateTime(msg.at, getLang()))),
      msg.status ? el('div', { class: 'kv-row' }, el('span', { class: 'muted' }, t('insp.status')), el('span', { class: msg.status === 'failed' ? 'pill danger' : 'status-quiet' }, t(`chat.status.${msg.status}`))) : null,
    );

    const matchedWh = findWebhook(msg, state.webhooks);
    const rawWebhook = msg.raw_webhook ?? (matchedWh ? matchedWh.payload : null);
    const whSec = el('div', { class: 'insp-section' },
      el('div', { class: 'insp-heading' }, t('insp.rawWebhook')),
      rawWebhook
        ? el('pre', { class: 'code-block' }, prettyJson(rawWebhook))
        : el('div', { class: 'muted' }, t('insp.noWebhook')),
    );

    const reqSec = el('div', { class: 'insp-section' },
      el('div', { class: 'insp-heading' }, t('insp.graphReq')),
      msg.graph_request
        ? el('pre', { class: 'code-block' }, prettyJson(msg.graph_request))
        : el('div', { class: 'muted' }, t('insp.noGraphReq')),
    );

    const jsonSec = el('div', { class: 'insp-section' },
      el('div', { class: 'insp-heading' }, t('insp.msgJson')),
      el('pre', { class: 'code-block' }, prettyJson(msg)),
    );
    scroll.append(meta, whSec, reqSec, jsonSec);
  }

  function renderDeliveryTab(state) {
    const s = state.settings || { delivery: 'auto', delivered_after_ms: 400, read: 'auto' };
    const delSel = el('select', { class: 'select' },
      el('option', { value: 'auto', selected: s.delivery === 'auto' }, t('insp.mode.auto')),
      el('option', { value: 'manual', selected: s.delivery === 'manual' }, t('insp.mode.manual')),
    );
    const readSel = el('select', { class: 'select' },
      el('option', { value: 'auto', selected: s.read === 'auto' }, t('insp.mode.auto')),
      el('option', { value: 'manual', selected: s.read === 'manual' }, t('insp.mode.manual')),
    );
    const delayIn = el('input', { type: 'number', min: 0, class: 'input tabular', value: String(s.delivered_after_ms ?? 400) });

    const hasDeliveryWebhook = state.channel !== 'instagram';
    const hasFailedWebhook = state.channel === 'whatsapp';
    const settingsFields = [el('div', { class: 'insp-heading' }, t('insp.channelSettings'))];
    if (hasDeliveryWebhook) settingsFields.push(el('label', { class: 'field-label' }, t('insp.deliveryMode'), delSel));
    settingsFields.push(el('label', { class: 'field-label' }, t('insp.readMode'), readSel));
    if (hasDeliveryWebhook) settingsFields.push(el('label', { class: 'field-label' }, t('insp.delayMs'), delayIn));
    settingsFields.push(el('button', {
      type: 'button', class: 'btn btn-primary btn-sm',
      onClick: async () => {
        await onSaveSettings({ delivery: delSel.value, read: readSel.value, delivered_after_ms: Math.max(0, Number(delayIn.value) || 0) });
        showToast(t('insp.settingsSaved'), 'ok');
      },
    }, t('chat.save')));
    scroll.appendChild(el('div', { class: 'insp-section' }, ...settingsFields));

    const msg = state.selectedMessage;
    const manualSec = el('div', { class: 'insp-section' },
      el('div', { class: 'insp-heading' }, t('insp.manualStatus')),
    );
    if (!msg || msg.direction !== 'out') {
      manualSec.appendChild(el('div', { class: 'muted' }, t('insp.manualHint')));
    } else {
      const buttons = [];
      if (state.channel === 'whatsapp') {
        buttons.push(el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void onManualStatus(msg, 'sent') }, t('chat.status.sent')));
      }
      if (hasDeliveryWebhook) {
        buttons.push(el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void onManualStatus(msg, 'delivered') }, t('chat.status.delivered')));
      }
      buttons.push(el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void onManualStatus(msg, 'read') }, t('chat.status.read')));
      if (hasFailedWebhook) {
        buttons.push(el('button', { type: 'button', class: 'btn btn-sm btn-danger', onClick: () => void onManualStatus(msg, 'failed', Number(errorCodeDraft) || 131026) }, t('insp.failBtn')));
      }
      manualSec.appendChild(el('div', { class: 'status-grid' }, ...buttons));
      if (hasFailedWebhook) {
        const codeIn = el('input', {
          type: 'number', class: 'input tabular', value: errorCodeDraft,
          onInput: (ev) => { errorCodeDraft = ev.target.value; },
        });
        manualSec.appendChild(el('label', { class: 'field-label' }, t('insp.errorCode'), codeIn));
      }
    }
    scroll.appendChild(manualSec);
  }

  function renderWindowTab(state) {
    const winState = windowStatus(state.windowOpenUntil, state.nowMs || Date.now());
    const winLabel = winState === 'open'
      ? t('insp.windowOpen', { time: formatDateTime(state.windowOpenUntil, getLang()) })
      : winState === 'closed' ? t('insp.windowClosed') : t('insp.windowNone');
    const winNode = winState === 'closed'
      ? el('span', { class: 'pill danger' }, winLabel)
      : el('span', { class: 'status-quiet' }, winLabel);

    scroll.appendChild(el('div', { class: 'insp-section' },
      el('div', { class: 'insp-heading' }, t('insp.windowTitle')),
      el('div', {}, winNode),
    ));

    if (state.channel === 'whatsapp' && state.contactId) {
      const perm = state.callPermission || { state: 'none' };
      const permSel = el('select', { class: 'select' },
        el('option', { value: 'none', selected: perm.state === 'none' }, t('insp.callPerm.none')),
        el('option', { value: 'temporary', selected: perm.state === 'temporary' }, t('insp.callPerm.temporary')),
        el('option', { value: 'permanent', selected: perm.state === 'permanent' }, t('insp.callPerm.permanent')),
      );
      scroll.appendChild(el('div', { class: 'insp-section' },
        el('div', { class: 'insp-heading' }, t('insp.callPermTitle')),
        permSel,
        el('button', {
          type: 'button', class: 'btn btn-primary btn-sm',
          onClick: async () => {
            const until = permSel.value === 'temporary' ? Date.now() + 86_400_000 : null;
            await onSetCallPerm(permSel.value, until);
            showToast(t('insp.callPermSaved'), 'ok');
          },
        }, t('chat.save')),
      ));
    }

    if (state.channel === 'messenger' && state.contactId) {
      const mc = state.messengerCallState || {
        feature_enabled: false, icon_enabled: true, within_call_hours: true,
        can_call: false, reason: null, permission: { state: 'none', until: null },
      };
      const perm = mc.permission || { state: 'none', until: null };
      const permSel = el('select', { class: 'select' },
        el('option', { value: 'none', selected: perm.state === 'none' }, t('mcall.insp.perm.none')),
        el('option', { value: 'temporary', selected: perm.state === 'temporary' }, t('mcall.insp.perm.temporary')),
        el('option', { value: 'permanent', selected: perm.state === 'permanent' }, t('mcall.insp.perm.permanent')),
        el('option', { value: 'declined', selected: perm.state === 'declined' }, t('mcall.insp.perm.declined')),
      );
      const featSel = el('select', { class: 'select' },
        el('option', { value: 'true', selected: Boolean(mc.feature_enabled) }, t('mcall.insp.enabled')),
        el('option', { value: 'false', selected: !mc.feature_enabled }, t('mcall.insp.disabled')),
      );
      const untilText = perm.until ? formatDateTime(perm.until, getLang()) : '—';
      scroll.appendChild(el('div', { class: 'insp-section' },
        el('div', { class: 'insp-heading' }, t('mcall.insp.title')),
        el('div', { class: 'kv-row' },
          el('span', { class: 'muted' }, t('mcall.insp.icon')),
          el('span', {}, t(mc.icon_enabled === false ? 'mcall.insp.hidden' : 'mcall.insp.visible')),
        ),
        el('div', { class: 'kv-row' },
          el('span', { class: 'muted' }, t('mcall.insp.hours')),
          el('span', { class: mc.within_call_hours === false ? 'pill danger' : 'status-quiet' },
            t(mc.within_call_hours === false ? 'mcall.insp.hoursClosed' : 'mcall.insp.hoursOpen')),
        ),
        el('label', { class: 'field-label' }, t('mcall.insp.feature'), featSel),
        el('button', {
          type: 'button', class: 'btn btn-sm',
          onClick: async () => {
            await onSaveMessengerCallFeature?.(featSel.value === 'true');
            showToast(t('mcall.insp.saved'), 'ok');
          },
        }, t('chat.save')),
        el('label', { class: 'field-label' }, t('mcall.insp.permission'), permSel),
        el('div', { class: 'kv-row' },
          el('span', { class: 'muted' }, t('mcall.insp.until')),
          el('span', { class: 'tabular' }, untilText),
        ),
        el('button', {
          type: 'button', class: 'btn btn-primary btn-sm',
          onClick: async () => {
            const until = (permSel.value === 'temporary' || permSel.value === 'permanent')
              ? (state.nowMs || Date.now()) + 7 * 86_400_000
              : null;
            await onSetMessengerCallPerm?.(permSel.value, until);
            showToast(t('mcall.insp.permSaved'), 'ok');
          },
        }, t('chat.save')),
      ));
    }
  }

  function update(state) {
    clear(header);
    header.append(
      el('h2', { class: 'pane-title' }, t('insp.title')),
      el('button', { type: 'button', class: 'icon-btn', 'aria-label': t('chat.close'), onClick: onClose }, icon.close(16)),
    );
    clear(tabs);
    for (const tab of ['message', 'delivery', 'window']) {
      tabs.appendChild(el('button', {
        type: 'button', role: 'tab',
        class: `channel-tab${activeTab === tab ? ' active' : ''}`,
        onClick: () => { activeTab = tab; update(state); },
      }, t(`insp.tab.${tab}`)));
    }
    clear(scroll);
    if (activeTab === 'message') renderMessageTab(state);
    else if (activeTab === 'delivery') renderDeliveryTab(state);
    else renderWindowTab(state);
  }

  return { el: root, update };
}
