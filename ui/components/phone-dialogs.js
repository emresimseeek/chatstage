// Phone dialogs and Turkish time suffix helper (split from phone.js).
import { clear, el } from '../lib/dom.js';
import { formatDateTime, windowStatus } from '../lib/format.js';
import { getLang, t } from '../i18n/index.js';
import { button, dialog, field, input, select, sheet, statusDot, toast } from './kit.js';

const DIGIT_SUFFIX_TR = {
  0: 'a',
  1: 'e',
  2: 'ye',
  3: 'e',
  4: 'e',
  5: 'e',
  6: 'ya',
  7: 'ye',
  8: 'e',
  9: 'a',
};

const TENS_SUFFIX_TR = {
  10: 'a',
  20: 'ye',
  30: 'a',
  40: 'a',
  50: 'ye',
};

/** Returns Turkish dative suffix for a clock time string such as "16:38" -> "16:38’e". */
export function formatTimeWithTrSuffix(timeText) {
  const s = String(timeText || '').trim();
  const match = s.match(/(\d{1,2}):(\d{2})$/);
  if (!match) return s;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  let suffix = 'e';
  if (minute === 0) {
    if (hour === 0) suffix = 'a';
    else if (hour === 10 || hour === 20) suffix = TENS_SUFFIX_TR[hour];
    else suffix = DIGIT_SUFFIX_TR[hour % 10] || 'e';
  } else if (minute in TENS_SUFFIX_TR) {
    suffix = TENS_SUFFIX_TR[minute];
  } else {
    suffix = DIGIT_SUFFIX_TR[minute % 10] || 'e';
  }
  return `${s}’${suffix}`;
}

/** Formats "Open until {time}" using natural Turkish dative suffix when lang is tr. */
export function formatWindowOpenLabel(timeText, lang = getLang()) {
  if (lang === 'tr') return t('insp.windowOpen', { time: formatTimeWithTrSuffix(timeText) });
  return t('insp.windowOpen', { time: timeText });
}

/** Opens the New Customer modal with channel selection, name, and phone/handle. */
export function openNewCustomerDialog({ defaultChannel = 'whatsapp', onCreate }) {
  const chSel = select({
    id: 'new-cust-channel',
    value: defaultChannel,
    options: [
      { value: 'whatsapp', label: t('ch.whatsapp') },
      { value: 'messenger', label: t('ch.messenger') },
      { value: 'instagram', label: t('ch.instagram') },
    ],
  });
  const nameInput = input({ placeholder: 'Deniz Arslan', id: 'new-cust-name', required: true });
  const handleInput = input({ placeholder: '+1 555 014 2890', id: 'new-cust-handle' });
  const errLine = el('div', { class: 'k-field-err', hidden: true, role: 'alert' });
  let dlg;

  const submit = async (ev) => {
    ev?.preventDefault();
    const name = nameInput.value.trim();
    if (!name) {
      errLine.textContent = t('modal.newCustomer.nameReq');
      errLine.hidden = false;
      nameInput.focus();
      return;
    }
    errLine.hidden = true;
    try {
      await onCreate(chSel.value, { name, handle: handleInput.value.trim() || undefined });
      dlg.close();
    } catch (err) {
      errLine.textContent = err instanceof Error ? err.message : String(err);
      errLine.hidden = false;
    }
  };

  const form = el('form', { class: 'k-field', style: { gap: '14px' }, onSubmit: submit },
    field({ label: t('act.channel'), htmlFor: 'new-cust-channel', control: chSel }),
    field({ label: t('modal.newCustomer.name'), htmlFor: 'new-cust-name', control: nameInput }),
    field({ label: t('modal.newCustomer.handle'), htmlFor: 'new-cust-handle', control: handleInput }),
    errLine,
  );

  dlg = dialog({
    title: t('modal.newCustomer.title'),
    body: form,
    footer: [
      button({ label: t('chat.cancel'), onClick: () => dlg.close() }),
      button({ label: t('chat.create'), variant: 'main', onClick: submit }),
    ],
  });
}

function buildDeliverySection({ channel, settings, onSaveSettings }) {
  const s = settings || { delivery: 'auto', delivered_after_ms: 400, read: 'auto' };
  const hasDelivery = channel !== 'instagram';
  const delSel = select({
    id: 'ds-delivery',
    value: s.delivery || 'auto',
    options: [
      { value: 'auto', label: t('insp.mode.auto') },
      { value: 'manual', label: t('insp.mode.manual') },
    ],
  });
  const readSel = select({
    id: 'ds-read',
    value: s.read || 'auto',
    options: [
      { value: 'auto', label: t('insp.mode.auto') },
      { value: 'manual', label: t('insp.mode.manual') },
    ],
  });
  const delayIn = input({
    id: 'ds-delay',
    type: 'number',
    value: String(s.delivered_after_ms ?? 400),
  });
  delayIn.min = '0';

  const sec = el('section', { class: 'ds-section' },
    el('h3', { class: 'ds-heading' }, t('insp.channelSettings')),
    hasDelivery ? field({ label: t('insp.deliveryMode'), htmlFor: 'ds-delivery', control: delSel }) : null,
    field({ label: t('insp.readMode'), htmlFor: 'ds-read', control: readSel }),
    hasDelivery ? field({ label: t('insp.delayMs'), htmlFor: 'ds-delay', control: delayIn }) : null,
    el('div', { class: 'ds-actions' }, button({
      label: t('chat.save'),
      variant: 'main',
      size: 'sm',
      onClick: async () => {
        try {
          await onSaveSettings({
            delivery: delSel.value,
            read: readSel.value,
            delivered_after_ms: Math.max(0, Number(delayIn.value) || 0),
          });
          toast(t('insp.settingsSaved'), 'ok');
        } catch (err) {
          toast(err instanceof Error ? err.message : String(err), 'error');
        }
      },
    })),
  );
  return sec;
}

function buildManualStatusSection({ channel, selectedMessage, onManualStatus }) {
  const hasDelivery = channel !== 'instagram';
  const hasFailed = channel === 'whatsapp';
  const sec = el('section', { class: 'ds-section' },
    el('h3', { class: 'ds-heading' }, t('insp.manualStatus')),
  );
  if (!selectedMessage || selectedMessage.direction !== 'out') {
    sec.appendChild(el('p', { class: 'k-muted', style: { margin: '0', fontSize: '13px' } }, t('insp.manualHint')));
    return sec;
  }
  const codeIn = input({ id: 'ds-err-code', type: 'number', value: '131026' });
  const btns = [];
  if (channel === 'whatsapp') btns.push(button({ label: t('chat.status.sent'), size: 'sm', onClick: () => void onManualStatus(selectedMessage, 'sent') }));
  if (hasDelivery) btns.push(button({ label: t('chat.status.delivered'), size: 'sm', onClick: () => void onManualStatus(selectedMessage, 'delivered') }));
  btns.push(button({ label: t('chat.status.read'), size: 'sm', onClick: () => void onManualStatus(selectedMessage, 'read') }));
  if (hasFailed) btns.push(button({ label: t('insp.failBtn'), size: 'sm', variant: 'danger', onClick: () => void onManualStatus(selectedMessage, 'failed', Number(codeIn.value) || 131026) }));
  sec.appendChild(el('div', { class: 'ds-status-grid' }, ...btns));
  if (hasFailed) sec.appendChild(field({ label: t('insp.errorCode'), htmlFor: 'ds-err-code', control: codeIn }));
  return sec;
}

function buildWindowSection({ channel, contactId, windowOpenUntil, callPermission, messengerCallState, nowMs, onSetCallPerm, onSetMessengerCallPerm, onSaveMessengerCallFeature }) {
  const winState = windowStatus(windowOpenUntil, nowMs || Date.now());
  const winLabel = winState === 'open'
    ? formatWindowOpenLabel(formatDateTime(windowOpenUntil, getLang()), getLang())
    : winState === 'closed' ? t('insp.windowClosed') : t('insp.windowNone');
  const sec = el('section', { class: 'ds-section' },
    el('h3', { class: 'ds-heading' }, t('insp.windowTitle')),
    el('div', { class: `ds-status-line${winState === 'closed' ? ' k-bad' : ''}` },
      statusDot(winState === 'open' ? 'ok' : winState === 'closed' ? 'bad' : 'off'),
      el('span', {}, winLabel),
    ),
  );

  if (channel === 'whatsapp' && contactId) {
    const perm = callPermission || { state: 'none' };
    const permSel = select({
      id: 'ds-wa-perm',
      value: perm.state || 'none',
      options: [
        { value: 'none', label: t('insp.callPerm.none') },
        { value: 'temporary', label: t('insp.callPerm.temporary') },
        { value: 'permanent', label: t('insp.callPerm.permanent') },
      ],
    });
    sec.append(
      el('h3', { class: 'ds-heading', style: { marginTop: '8px' } }, t('insp.callPermTitle')),
      permSel,
      el('div', { class: 'ds-actions' }, button({
        label: t('chat.save'),
        variant: 'main',
        size: 'sm',
        onClick: async () => {
          const until = permSel.value === 'temporary' ? Date.now() + 86_400_000 : null;
          await onSetCallPerm(permSel.value, until);
          toast(t('insp.callPermSaved'), 'ok');
        },
      })),
    );
  }

  if (channel === 'messenger' && contactId) {
    const mc = messengerCallState || {
      feature_enabled: false, icon_enabled: true, within_call_hours: true, permission: { state: 'none', until: null },
    };
    const perm = mc.permission || { state: 'none', until: null };
    const featSel = select({
      id: 'ds-ms-feat',
      value: mc.feature_enabled ? 'true' : 'false',
      options: [
        { value: 'true', label: t('mcall.insp.enabled') },
        { value: 'false', label: t('mcall.insp.disabled') },
      ],
    });
    const permSel = select({
      id: 'ds-ms-perm',
      value: perm.state || 'none',
      options: [
        { value: 'none', label: t('mcall.insp.perm.none') },
        { value: 'temporary', label: t('mcall.insp.perm.temporary') },
        { value: 'permanent', label: t('mcall.insp.perm.permanent') },
        { value: 'declined', label: t('mcall.insp.perm.declined') },
      ],
    });
    sec.append(
      el('h3', { class: 'ds-heading', style: { marginTop: '8px' } }, t('mcall.insp.title')),
      el('div', { class: 'ds-kv' }, el('span', { class: 'k-muted' }, t('mcall.insp.icon')), el('span', {}, t(mc.icon_enabled === false ? 'mcall.insp.hidden' : 'mcall.insp.visible'))),
      el('div', { class: 'ds-kv' }, el('span', { class: 'k-muted' }, t('mcall.insp.hours')), el('span', { class: mc.within_call_hours === false ? 'k-bad' : '' }, t(mc.within_call_hours === false ? 'mcall.insp.hoursClosed' : 'mcall.insp.hoursOpen'))),
      field({ label: t('mcall.insp.feature'), htmlFor: 'ds-ms-feat', control: featSel }),
      el('div', { class: 'ds-actions' }, button({
        label: t('chat.save'),
        size: 'sm',
        onClick: async () => {
          await onSaveMessengerCallFeature?.(featSel.value === 'true');
          toast(t('mcall.insp.saved'), 'ok');
        },
      })),
      field({ label: t('mcall.insp.permission'), htmlFor: 'ds-ms-perm', control: permSel }),
      el('div', { class: 'ds-kv' }, el('span', { class: 'k-muted' }, t('mcall.insp.until')), el('span', { class: 'k-num' }, perm.until ? formatDateTime(perm.until, getLang()) : '—')),
      el('div', { class: 'ds-actions' }, button({
        label: t('chat.save'),
        variant: 'main',
        size: 'sm',
        onClick: async () => {
          const until = (permSel.value === 'temporary' || permSel.value === 'permanent')
            ? (nowMs || Date.now()) + 7 * 86_400_000
            : null;
          await onSetMessengerCallPerm?.(permSel.value, until);
          toast(t('mcall.insp.permSaved'), 'ok');
        },
      })),
    );
  }
  return sec;
}

/** Opens the slide-over sheet for delivery settings, manual status, window, and call permissions. */
export function openDeliverySheet(opts) {
  const body = el('div', { class: 'ds-body' });
  const render = (next = opts) => {
    clear(body);
    body.append(
      buildDeliverySection(next),
      buildManualStatusSection(next),
      buildWindowSection(next),
    );
  };
  render(opts);
  const api = sheet({ title: t('act.settings'), body });
  return { close: api.close, update: render };
}
