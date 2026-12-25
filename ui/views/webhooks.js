// Webhooks delivery log view: calm split panel with plain-word rows, filters, and live updates.
import { api } from '../lib/api.js';
import { clear, el } from '../lib/dom.js';
import { formatDateTime, formatListTime, prettyJson } from '../lib/format.js';
import { getLang, t } from '../i18n/index.js';
import { icon } from '../components/icons.js';
import {
  button, codeBlock, copyValue, emptyState, head, iconButton, infiniteList,
  keyValue, listRow, openMenu, panel, searchBox, select, split, statusDot, toast,
} from '../components/kit.js';

const PAGE_STEP = 40;
const MAX_FETCH = 200;

function objectToChannel(object) {
  if (object === 'whatsapp_business_account') return 'whatsapp';
  if (object === 'page') return 'messenger';
  if (object === 'instagram') return 'instagram';
  return 'other';
}

function channelLabel(ch) {
  if (ch === 'whatsapp') return 'WhatsApp';
  if (ch === 'messenger') return 'Messenger';
  if (ch === 'instagram') return 'Instagram';
  return t('wh.ch.other');
}

function channelMark(ch, small = false) {
  const cls = `tl-ch-mark${small ? ' tl-sm' : ''} ${
    ch === 'whatsapp' ? 'tl-wa' : ch === 'messenger' ? 'tl-ms' : ch === 'instagram' ? 'tl-ig' : 'tl-other'
  }`;
  const size = small ? 11 : 13;
  const ic = ch === 'whatsapp' ? icon.chWhatsapp(size)
    : ch === 'messenger' ? icon.chMessenger(size)
      : ch === 'instagram' ? icon.chInstagram(size)
        : icon.webhooks(size);
  return el('span', { class: cls, 'aria-hidden': 'true' }, ic);
}

function parsePayload(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch { return null; }
}

function personNameFromPayload(ch, value, messaging, contactNames) {
  if (ch === 'whatsapp' && value) {
    const profileName = value.contacts?.[0]?.profile?.name;
    if (typeof profileName === 'string' && profileName.trim()) return profileName.trim();
    const waId = value.statuses?.[0]?.recipient_id || value.messages?.[0]?.from || value.contacts?.[0]?.wa_id;
    if (waId && contactNames?.get(String(waId))) return contactNames.get(String(waId));
  }
  if ((ch === 'messenger' || ch === 'instagram') && messaging) {
    const senderId = messaging.sender?.id;
    if (senderId && contactNames?.get(String(senderId))) return contactNames.get(String(senderId));
  }
  return '';
}

function summarizeEvent(item, contactNames) {
  const ch = objectToChannel(item.object);
  const field = item.field || '';
  if (item.kind === 'skipped') {
    if (field === 'messages') return t('wh.sum.skippedMessages', { channel: channelLabel(ch) });
    return t('wh.sum.skippedField', { channel: channelLabel(ch), field: field || 'event' });
  }
  const payload = parsePayload(item.payload);
  const entry = Array.isArray(payload?.entry) ? payload.entry[0] : null;
  const change = Array.isArray(entry?.changes) ? entry.changes[0] : null;
  const value = change?.value || null;
  const messaging = Array.isArray(entry?.messaging) ? entry.messaging[0] : null;
  const person = personNameFromPayload(ch, value, messaging, contactNames);
  if (ch === 'whatsapp' && value) {
    if (Array.isArray(value.messages) && value.messages.length > 0) {
      const mType = value.messages[0]?.type;
      if (mType === 'reaction') {
        return person ? t('wh.sum.personReacted', { name: person }) : t('act.in.reaction');
      }
      return person ? t('wh.sum.personSent', { name: person }) : t('wh.sum.msgReceived');
    }
    if (Array.isArray(value.statuses) && value.statuses.length > 0) {
      const st = value.statuses[0]?.status || '';
      if (st === 'read') return person ? t('wh.sum.personRead', { name: person }) : t('wh.sum.statusRead');
      if (st === 'delivered') return person ? t('wh.sum.personDelivered', { name: person }) : t('wh.sum.statusDelivered');
      if (st === 'failed') return t('wh.sum.statusFailed');
      return t('wh.sum.statusSent');
    }
    if (field === 'message_template_status_update') return t('wh.sum.templateUpdate');
    if (field === 'calls') return t('wh.sum.callEvent');
  }
  if ((ch === 'messenger' || ch === 'instagram') && messaging) {
    if (messaging.reaction) return person ? t('wh.sum.personReacted', { name: person }) : t('act.in.reaction');
    if (messaging.message) return person ? t('wh.sum.personSent', { name: person }) : t('wh.sum.msgReceived');
    if (messaging.read) return person ? t('wh.sum.personRead', { name: person }) : t('wh.sum.statusRead');
    if (messaging.delivery) return person ? t('wh.sum.personDelivered', { name: person }) : t('wh.sum.statusDelivered');
    if (messaging.postback) return t('wh.sum.postback');
  }
  if (field === 'leadgen') return t('wh.sum.lead');
  if (field === 'feed' || field === 'comments') return t('wh.sum.comment');
  if (field === 'messages') return t('wh.sum.msgReceived');
  return t('wh.sum.generic', { field: field || item.object || 'webhook' });
}

function statusMeta(item) {
  if (item.kind === 'skipped') return { dot: 'off', label: t('wh.status.not_connected'), bad: false };
  if (item.status === 'delivered') return { dot: 'ok', label: t('wh.status.delivered'), bad: false };
  if (item.status === 'pending') return { dot: 'warn', label: t('wh.status.pending'), bad: false };
  if (item.status === 'dropped') return { dot: 'bad', label: t('wh.status.dropped'), bad: true };
  return { dot: 'bad', label: t('wh.status.failed'), bad: true };
}

function answerText(item) {
  if (item.kind === 'skipped') return t('wh.status.not_connected');
  if (item.httpStatus !== null && item.httpStatus !== undefined) {
    const attempts = item.attempt || 1;
    return attempts > 1 ? `${item.httpStatus} · ×${attempts}` : String(item.httpStatus);
  }
  if (item.status === 'dropped') return t('wh.status.dropped');
  if (item.status === 'pending') return t('wh.status.pending');
  return t('wh.status.failed');
}

export function createWebhooksView() {
  const root = el('div', { class: 'tl-page' });
  const listPanel = panel({ surface: 'list', className: 'tl-list-panel' });
  const detailPanel = panel({ className: 'tl-detail-panel' });
  const splitEl = split(listPanel, detailPanel, { className: 'tl-split' });
  root.appendChild(splitEl);

  const headMount = el('div');
  const toolsMount = el('div', { class: 'tl-list-head-tools' });
  const unconnMount = el('div', { class: 'tl-unconn-list', hidden: true });
  const listApi = infiniteList({
    onLoadMore: async () => {
      visibleLimit += PAGE_STEP;
      if (visibleLimit > fetchLimit && fetchLimit < MAX_FETCH) {
        fetchLimit = Math.min(MAX_FETCH, fetchLimit + PAGE_STEP);
        await load();
        return;
      }
      renderList();
    },
    loadingLabel: t('wh.loading'),
  });
  listPanel.append(headMount, toolsMount, unconnMount, listApi.el);

  const detailHeadMount = el('div');
  const detailBody = el('div', { class: 'tl-detail-body' });
  detailPanel.append(detailHeadMount, detailBody);

  let deliveries = [];
  let skipped = [];
  let channels = [];
  const contactNames = new Map();
  let selectedId = '';
  let filterChannel = 'all';
  let filterStatus = 'all';
  let search = '';
  let fetchLimit = 80;
  let visibleLimit = PAGE_STEP;
  let replayingAll = false;

  const searchWidget = searchBox({
    placeholder: t('wh.search'),
    onInput: (val) => { search = val.trim().toLowerCase(); renderList(); },
  });
  const chSel = select({
    ariaLabel: t('wh.filterChannel'),
    options: [],
    value: filterChannel,
    onChange: () => { filterChannel = chSel.value; renderList(); },
  });
  const stSel = select({
    ariaLabel: t('wh.filterState'),
    options: [],
    value: filterStatus,
    onChange: () => { filterStatus = stSel.value; renderList(); },
  });

  function combinedItems() {
    const wrapped = deliveries.map((d) => ({ ...d, kind: 'delivery', at: d.createdAt || d.updatedAt || 0 }));
    const skipWrapped = skipped.map((s) => ({ ...s, kind: 'skipped', status: 'not_connected', at: s.at || 0 }));
    return [...wrapped, ...skipWrapped].sort((a, b) => (b.at || 0) - (a.at || 0));
  }

  function filteredItems() {
    return combinedItems().filter((item) => {
      const ch = objectToChannel(item.object);
      if (filterChannel !== 'all' && ch !== filterChannel) return false;
      if (filterStatus !== 'all' && item.status !== filterStatus) return false;
      if (!search) return true;
      const summary = summarizeEvent(item, contactNames);
      const hay = `${summary} ${channelLabel(ch)} ${item.object || ''} ${item.field || ''} ${item.callbackUrl || ''} ${item.message || ''}`.toLowerCase();
      return hay.includes(search);
    });
  }

  async function replayOne(id) {
    try {
      await api.replayWebhook(id);
      toast(t('wh.replayed'), 'ok');
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function replayAllFailed() {
    const targets = deliveries.filter((d) => d.status === 'failed' || d.status === 'dropped');
    if (targets.length === 0 || replayingAll) return;
    replayingAll = true;
    let ok = 0;
    let fail = 0;
    for (const d of targets) {
      try { await api.replayWebhook(d.id); ok += 1; } catch { fail += 1; }
    }
    replayingAll = false;
    toast(t('wh.replayedAll', { ok, fail }), fail > 0 ? 'error' : 'ok');
    await load();
  }

  function renderHeaderAndTools() {
    clear(headMount);
    const failedCount = deliveries.filter((d) => d.status === 'failed' || d.status === 'dropped').length;
    const moreBtn = iconButton({
      icon: icon.dots(18),
      label: t('wh.moreActions'),
      onClick: () => openMenu(moreBtn, [
        {
          label: failedCount > 0 ? `${t('wh.replayAllFailed')} (${failedCount})` : t('wh.replayAllFailed'),
          icon: icon.arrowRight(14),
          disabled: failedCount === 0 || replayingAll,
          onSelect: () => void replayAllFailed(),
        },
      ]),
    });
    headMount.appendChild(head({ title: t('wh.title'), actions: [moreBtn] }));

    searchWidget.input.placeholder = t('wh.search');
    clear(chSel);
    for (const c of ['all', 'whatsapp', 'messenger', 'instagram', 'other']) {
      chSel.appendChild(el('option', { value: c, selected: filterChannel === c }, t(`wh.ch.${c}`)));
    }
    clear(stSel);
    for (const s of ['all', 'delivered', 'failed', 'pending', 'not_connected']) {
      stSel.appendChild(el('option', { value: s, selected: filterStatus === s }, t(`wh.status.${s}`)));
    }
    clear(toolsMount);
    toolsMount.append(searchWidget.el, el('div', { class: 'tl-filter-row' }, chSel, stSel));
  }

  function renderUnconnected() {
    clear(unconnMount);
    const disconnected = channels.filter((c) => c && !c.connected);
    if (disconnected.length === 0) {
      unconnMount.hidden = true;
      return;
    }
    unconnMount.hidden = false;
    for (const c of disconnected) {
      const ch = c.channel;
      unconnMount.appendChild(el('div', { class: 'tl-unconn-row' },
        channelMark(ch, true),
        el('span', { class: 'tl-unconn-text' }, t('wh.notConnectedLine', { channel: channelLabel(ch) })),
        el('a', { class: 'k-btn k-sm', href: '#/connect' }, t('wh.connect')),
      ));
    }
  }

  function renderList() {
    clear(listApi.content);
    const all = filteredItems();
    if (all.length === 0) {
      listApi.setHasMore(false);
      listApi.content.appendChild(emptyState({
        message: t('wh.empty'),
        action: channels.some((c) => !c.connected)
          ? el('a', { class: 'k-btn k-main', href: '#/connect' }, t('wh.connect'))
          : null,
      }));
      return;
    }
    const slice = all.slice(0, visibleLimit);
    listApi.setHasMore(all.length > slice.length || (deliveries.length >= fetchLimit && fetchLimit < MAX_FETCH));
    const lang = getLang();
    const nowMs = Date.now();
    for (const item of slice) {
      const ch = objectToChannel(item.object);
      const sm = statusMeta(item);
      const sub = `${channelLabel(ch)} · ${item.field || item.object || ''}`;
      const meta = el('div', { class: 'tl-wh-meta' },
        el('span', { class: 'tl-wh-time' }, formatListTime(item.at, nowMs, lang)),
        el('span', { class: `tl-wh-ans${sm.bad ? ' k-bad' : ''}` }, statusDot(sm.dot), el('span', {}, answerText(item))),
      );
      listApi.content.appendChild(listRow({
        lead: channelMark(ch),
        title: summarizeEvent(item, contactNames),
        subtitle: sub,
        meta,
        active: item.id === selectedId,
        onClick: () => {
          selectedId = item.id;
          splitEl.classList.add('tl-show-detail');
          renderList();
          renderDetail();
        },
      }));
    }
  }

  function renderDetail() {
    clear(detailHeadMount);
    clear(detailBody);
    const item = combinedItems().find((x) => x.id === selectedId);
    if (!item) {
      detailHeadMount.appendChild(head({ title: t('wh.detailTitle') }));
      detailBody.appendChild(emptyState({ message: t('wh.select') }));
      return;
    }
    const ch = objectToChannel(item.object);
    const sm = statusMeta(item);
    const backBtn = iconButton({
      icon: icon.arrowLeft(16),
      label: t('wh.back'),
      ghost: true,
      onClick: () => splitEl.classList.remove('tl-show-detail'),
    });
    backBtn.classList.add('tl-detail-back');

    const mainAction = item.kind === 'skipped'
      ? el('a', { class: 'k-btn k-main', href: '#/connect' }, t('wh.connect'))
      : button({ label: t('wh.replay'), variant: 'main', onClick: () => void replayOne(item.id) });

    detailHeadMount.appendChild(head({
      title: summarizeEvent(item, contactNames),
      ruled: true,
      actions: [backBtn, mainAction],
    }));

    const lang = getLang();
    if (item.kind === 'skipped') {
      detailBody.append(
        el('div', { class: 'tl-state-inline' }, statusDot('off'), el('span', {}, sm.label)),
        el('div', { class: 'tl-addr-line' }, el('span', {}, t('wh.notConnectedLine', { channel: channelLabel(ch) }))),
        keyValue([
          { key: t('wh.col.time'), value: formatDateTime(item.at, lang), mono: true },
          { key: t('wh.channelLabel'), value: channelLabel(ch) },
          { key: t('wh.fieldLabel'), value: item.field || '—', mono: true },
        ]),
      );
      return;
    }

    const attempts = Math.max(1, Number(item.attempt) || 1);
    const triesList = el('div', { class: 'tl-tries' });
    triesList.appendChild(el('div', { class: 'tl-try' },
      statusDot(sm.dot),
      el('span', { class: 'k-num' }, `${t('wh.tryNum', { n: attempts })} · ${formatDateTime(item.updatedAt || item.createdAt, lang)}`),
      el('span', { class: `k-num${sm.bad ? ' k-bad' : ''}` }, item.httpStatus ?? '—'),
      el('span', { class: 'k-muted k-num' }, item.responseTimeMs !== null && item.responseTimeMs !== undefined ? `${item.responseTimeMs} ms` : '—'),
      item.error ? el('div', { class: 'tl-try-err' }, item.error) : null,
    ));

    detailBody.append(
      el('div', { class: `tl-state-inline${sm.bad ? ' k-bad' : ''}` },
        statusDot(sm.dot),
        el('span', {}, `${sm.label} · ${channelLabel(ch)} · ${item.field || ''}`),
      ),
      item.callbackUrl
        ? el('div', { class: 'tl-addr-line' }, copyValue(item.callbackUrl))
        : null,
      el('div', { class: 'tl-section' },
        el('div', { class: 'tl-section-title' }, t('wh.tries')),
        triesList,
      ),
      el('div', { class: 'tl-section' },
        el('div', { class: 'tl-section-title' }, t('wh.body')),
        codeBlock(prettyJson(item.payload)),
      ),
      item.responseBody
        ? el('div', { class: 'tl-section' },
            el('div', { class: 'tl-section-title' }, t('wh.answerBody')),
            codeBlock(item.responseBody),
          )
        : null,
      item.signature
        ? keyValue([{ key: t('wh.signature'), value: item.signature, copy: true }])
        : null,
    );
  }

  async function loadConnect() {
    try {
      const res = await fetch('/_sim/connect', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (!res.ok) return;
      const json = await res.json();
      if (Array.isArray(json?.channels)) channels = json.channels;
    } catch {
      // Keep prior channel state if connect probe fails.
    }
  }

  async function loadContacts() {
    const chs = ['whatsapp', 'messenger', 'instagram'];
    const results = await Promise.all(chs.map((ch) => api.listContacts(ch, undefined, 200).catch(() => null)));
    for (const res of results) {
      for (const c of Array.isArray(res?.data) ? res.data : []) {
        const name = typeof c?.name === 'string' && c.name.trim() ? c.name.trim() : '';
        if (!name) continue;
        if (c.id) contactNames.set(String(c.id), name);
        if (c.wa_id) contactNames.set(String(c.wa_id), name);
        if (c.phone) contactNames.set(String(c.phone).replace(/\D/g, ''), name);
      }
    }
  }

  async function load() {
    try {
      const [res, skipRes] = await Promise.all([
        api.listWebhooks(fetchLimit),
        api.listSkippedWebhooks(50),
        loadConnect(),
        contactNames.size === 0 ? loadContacts() : Promise.resolve(),
      ]);
      deliveries = Array.isArray(res?.data) ? res.data : [];
      skipped = Array.isArray(skipRes?.data) ? skipRes.data : [];
      const all = combinedItems();
      if (!selectedId && all.length > 0) selectedId = all[0].id;
      else if (selectedId && !all.some((x) => x.id === selectedId)) selectedId = all[0]?.id || '';
      renderHeaderAndTools();
      renderUnconnected();
      renderList();
      renderDetail();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  renderHeaderAndTools();
  renderDetail();

  return {
    el: root,
    mount() { renderHeaderAndTools(); void load(); },
    handleEvent(ev) {
      if (ev.type.startsWith('webhook.') || ev.type === '_reconnected') void load();
    },
    refreshLabels() {
      renderHeaderAndTools();
      renderUnconnected();
      renderList();
      renderDetail();
    },
  };
}
