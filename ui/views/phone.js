// Phone view orchestrator: chat list, hero phone body, stream, call overlay, inspector.
import { api } from '../lib/api.js';
import { clear, el } from '../lib/dom.js';
import { formatTime, windowStatus } from '../lib/format.js';
import { classifyMime, fileToBase64 } from '../lib/media.js';
import { applyStatusEvent, mergeChatsAndContacts, sortMessagesAsc, upsertMessage } from '../lib/store.js';
import { getLang, t } from '../i18n/index.js';
import { createCallOverlay } from '../components/calloverlay.js';
import { createChatList } from '../components/chatlist.js';
import { createComposer } from '../components/composer.js';
import { icon } from '../components/icons.js';
import { createInspector } from '../components/inspector.js';
import { openNewCustomerModal, showToast } from '../components/modals.js';
import { bindScrollVisibility, buildListSheet, renderMessageStream, renderPhoneHeaderContent, renderStatusBarContent, snapStreamToBottom, wireDropZone } from '../components/stream.js';

export function createPhoneView({ onRouteChange, getSimNowMs }) {
  const root = el('div', { class: 'phone-layout inspector-collapsed' });
  const stage = el('section', { class: 'phone-stage' });
  const stageTools = el('div', { class: 'stage-tools' });
  const device = el('div', { class: 'phone-device' });
  const frame = el('div', { class: 'phone-frame', dataset: { channel: 'whatsapp' } });
  const statusBar = el('div', { class: 'phone-statusbar' });
  const phoneHeader = el('div', { class: 'phone-header' });
  const stream = el('div', { class: 'msg-stream', role: 'log', 'aria-live': 'polite' });
  const dropOverlay = el('div', { class: 'drop-overlay', hidden: true });
  const homeBar = el('div', { class: 'phone-homebar' }, el('div', { class: 'phone-homebar-pill' }));

  const state = {
    channel: 'whatsapp', businesses: [], businessId: '', contacts: [], chats: [], rows: [],
    contactId: '', messages: [], nextCursor: null, loadingOlder: false, selectedMsgId: '',
    inspectorOpen: false, settings: null, webhooks: [], callPermission: { state: 'none', until: null },
    businessTyping: false, unreadCount: 0, newestId: '',
  };

  let activeSheet = null;
  let activeReactPop = null;

  const getBiz = () => state.businesses.find((b) => b.id === state.businessId) || null;
  const getRow = () => state.rows.find((r) => r.contact.id === state.contactId) || null;
  const closeOverlays = () => {
    if (activeSheet) { activeSheet.remove(); activeSheet = null; }
    if (activeReactPop) { activeReactPop.remove(); activeReactPop = null; }
    composer.closePopover();
  };

  const openCreateCustomer = () => openNewCustomerModal(async (data) => {
    const created = await api.createContact(state.channel, data);
    await loadChats();
    if (created?.id) {
      state.contactId = created.id;
      onRouteChange({ view: 'phone', channel: state.channel, business: state.businessId, contact: created.id });
      await loadMessages(true);
    }
  });

  const chatList = createChatList({
    onChannelChange: (ch) => {
      if (ch === state.channel) return;
      Object.assign(state, { channel: ch, businessId: '', contactId: '', messages: [], selectedMsgId: '', businessTyping: false });
      onRouteChange({ view: 'phone', channel: ch, business: '', contact: '' });
      void loadChannel();
    },
    onBusinessChange: (id) => {
      Object.assign(state, { businessId: id, contactId: '', messages: [] });
      onRouteChange({ view: 'phone', channel: state.channel, business: id, contact: '' });
      void loadChats();
    },
    onSelectContact: (cid) => {
      Object.assign(state, { contactId: cid, selectedMsgId: '', businessTyping: false });
      onRouteChange({ view: 'phone', channel: state.channel, business: state.businessId, contact: cid });
      void loadMessages(true);
    },
    onNewCustomer: openCreateCustomer,
  });

  const callOverlay = createCallOverlay();
  const inspector = createInspector({
    onClose: () => toggleInspector(false),
    onSaveSettings: async (next) => { state.settings = await api.saveSettings(state.channel, next); renderInspector(); },
    onManualStatus: async (msg, status, errCode) => {
      try {
        await api.setMessageStatus(state.channel, msg.id, status, errCode);
        state.messages = applyStatusEvent(state.messages, { channel: state.channel, id: msg.id, status, error: status === 'failed' ? { code: errCode || 131026, title: t('chat.failed') } : undefined });
        renderStream(false); renderInspector();
      } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
    },
    onSetCallPerm: async (permState, until) => { state.callPermission = await api.setCallPermission(state.businessId, state.contactId, permState, until); renderInspector(); },
  });

  const composer = createComposer({
    onSendText: (text, replyTo) => sendCustomerPayload({ type: 'text', text, reply_to: replyTo }),
    onSendFile: async (file, caption, voice) => {
      const data_base64 = await fileToBase64(file);
      const type = voice ? 'audio' : classifyMime(file.type);
      await sendCustomerPayload({ type, media: { data_base64, mime_type: file.type || 'application/octet-stream', filename: file.name || 'file', caption: caption || undefined, voice: Boolean(voice) } });
    },
    onSendLocation: (location) => sendCustomerPayload({ type: 'location', location }),
    onSendContact: (contact) => sendCustomerPayload({ type: 'contacts', contacts: [contact] }),
    onEditSave: async (msg, text) => {
      try {
        const updated = await api.editMessage(state.channel, state.businessId, state.contactId, msg.id, text);
        state.messages = upsertMessage(state.messages, updated || { ...msg, text, edited: true });
        renderStream(false);
      } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
    },
    onTyping: (on) => { if (state.businessId && state.contactId) api.sendTyping(state.channel, state.businessId, state.contactId, on).catch(() => {}); },
  });

  function toggleInspector(open) {
    state.inspectorOpen = open !== undefined ? open : !state.inspectorOpen;
    root.classList.toggle('inspector-collapsed', !state.inspectorOpen);
    renderStageTools();
    if (state.inspectorOpen) { renderInspector(); void loadInspectorData(); }
  }

  async function sendCustomerPayload(payload) {
    if (!state.businessId || !state.contactId) return;
    try {
      const created = await api.sendMessage(state.channel, state.businessId, state.contactId, payload);
      if (created?.id) { state.newestId = created.id; state.messages = upsertMessage(state.messages, created); }
      renderStream(true); void loadChats();
    } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
  }

  function renderStageTools() {
    clear(stageTools);
    stageTools.appendChild(el('button', {
      type: 'button', class: `icon-btn${state.inspectorOpen ? ' active' : ''}`,
      title: t('insp.toggle'), 'aria-label': t('insp.toggle'), onClick: () => toggleInspector(),
    }, icon.panel(18)));
  }

  const renderStatusBar = () => renderStatusBarContent(statusBar, formatTime(getSimNowMs(), getLang()));

  function renderPhoneHeader() {
    const biz = getBiz();
    const row = getRow();
    const winState = windowStatus(row?.windowOpenUntil, getSimNowMs());
    const sub = state.businessTyping ? t('chat.typing')
      : winState === 'open' ? t('insp.windowOpen', { time: formatTime(row.windowOpenUntil, getLang()) })
        : (biz?.handle || t(`ch.${state.channel}`));
    renderPhoneHeaderContent({
      phoneHeader, biz, channel: state.channel, sub,
      canCall: state.channel === 'whatsapp' && Boolean(state.businessId && state.contactId),
      onCall: () => void callOverlay.startOutgoing(biz, state.contactId),
    });
  }

  async function handleUnsend(msg) {
    try {
      const upd = await api.unsendMessage(state.channel, state.businessId, state.contactId, msg.id);
      state.messages = upsertMessage(state.messages, upd || { ...msg, unsent: true, text: '' }); renderStream(false);
    } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
  }
  async function handleReact(msg, emoji) {
    const nextEmoji = (msg.reactions || []).some((r) => r.by === 'customer' && r.emoji === emoji) ? '' : emoji;
    try {
      await api.react(state.channel, state.businessId, state.contactId, msg.id, nextEmoji);
      const others = (msg.reactions || []).filter((r) => r.by !== 'customer');
      state.messages = upsertMessage(state.messages, { ...msg, reactions: nextEmoji ? [...others, { by: 'customer', emoji: nextEmoji }] : others });
      renderStream(false);
    } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
  }
  function renderStream(scrollBottom) {
    renderMessageStream({
      stream, state, business: getBiz(), nowMs: getSimNowMs(),
      onSelect: (msg) => { state.selectedMsgId = msg.id; renderStream(false); if (!state.inspectorOpen) toggleInspector(true); else renderInspector(); },
      onReply: (msg) => composer.setReply(msg), onEdit: (msg) => composer.setEdit(msg),
      onUnsend: handleUnsend, onReact: handleReact,
      onTemplateButton: (msg, btn, label) => void sendCustomerPayload({ type: 'button_reply', reply_to: msg.id, interactive: { type: 'button_reply', button_reply: { id: btn.payload || btn.id || label, title: label } } }),
      onButtonReply: (msg, reply) => void sendCustomerPayload({ type: 'button_reply', reply_to: msg.id, interactive: { type: 'button_reply', button_reply: { id: reply.id, title: reply.title } } }),
      onOpenList: (msg, action) => {
        closeOverlays();
        activeSheet = buildListSheet({ msg, action, onClose: closeOverlays, onPick: (m, r) => void sendCustomerPayload({ type: 'list_reply', reply_to: m.id, interactive: { type: 'list_reply', list_reply: { id: r.id, title: r.title, description: r.description } } }) });
        frame.appendChild(activeSheet);
      },
      onInfo: (msg) => showToast(msg, 'info'), onNewCustomer: openCreateCustomer,
      setActiveReactPop: (n) => { activeReactPop = n; }, getActiveReactPop: () => activeReactPop,
    });
    state.newestId = '';
    if (scrollBottom) snapStreamToBottom(stream);
  }

  const renderInspector = () => inspector.update({
    channel: state.channel, contactId: state.contactId,
    selectedMessage: state.messages.find((m) => m.id === state.selectedMsgId) || null,
    settings: state.settings, webhooks: state.webhooks,
    windowOpenUntil: getRow()?.windowOpenUntil || null, callPermission: state.callPermission, nowMs: getSimNowMs(),
  });

  const renderChatList = () => chatList.update({
    channel: state.channel, businesses: state.businesses, businessId: state.businessId,
    rows: state.rows, contactId: state.contactId, nowMs: getSimNowMs(),
  });

  async function loadChannel() {
    frame.dataset.channel = state.channel;
    try {
      const [bizRes, contactsRes] = await Promise.all([api.listBusinesses(state.channel), api.listContacts(state.channel)]);
      state.businesses = bizRes?.data || [];
      state.contacts = contactsRes?.data || [];
      if (!state.businessId || !state.businesses.some((b) => b.id === state.businessId)) state.businessId = state.businesses[0]?.id || '';
      await loadChats();
    } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
  }

  async function loadChats() {
    if (!state.businessId) { state.rows = []; renderChatList(); renderPhoneHeader(); renderStream(false); return; }
    try {
      state.chats = (await api.listChats(state.channel, state.businessId))?.data || [];
      state.rows = mergeChatsAndContacts(state.chats, state.contacts);
      if (!state.contactId && state.rows.length > 0) state.contactId = state.rows[0].contact.id;
      renderChatList(); renderPhoneHeader();
      if (state.contactId) await loadMessages(true); else renderStream(false);
    } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
  }

  async function loadMessages(scrollBottom) {
    if (!state.businessId || !state.contactId) { renderStream(false); return; }
    try {
      const res = await api.listMessages(state.channel, state.businessId, state.contactId, undefined, 30);
      state.messages = sortMessagesAsc(res?.data || []);
      state.nextCursor = res?.next || null;
      const row = getRow();
      state.unreadCount = row?.unread || 0;
      renderPhoneHeader(); renderStream(scrollBottom);
      const lastOut = [...state.messages].reverse().find((m) => m.direction === 'out');
      if (row?.unread > 0 && lastOut) api.markRead(state.channel, state.businessId, state.contactId, lastOut.id).catch(() => {});
      if (state.inspectorOpen) await loadInspectorData();
    } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
  }

  async function loadOlderMessages() {
    if (state.loadingOlder || !state.nextCursor || !state.businessId || !state.contactId) return;
    state.loadingOlder = true;
    const prevH = stream.scrollHeight; const prevTop = stream.scrollTop;
    renderStream(false);
    try {
      const res = await api.listMessages(state.channel, state.businessId, state.contactId, state.nextCursor, 30);
      state.messages = sortMessagesAsc([...(res?.data || []), ...state.messages]);
      state.nextCursor = res?.next || null;
    } finally {
      state.loadingOlder = false; renderStream(false);
      stream.scrollTop = stream.scrollHeight - prevH + prevTop;
    }
  }

  async function loadInspectorData() {
    try {
      const jobs = [api.getSettings(state.channel), api.listWebhooks(100)];
      if (state.channel === 'whatsapp' && state.businessId && state.contactId) jobs.push(api.getCallPermission(state.businessId, state.contactId));
      const [settings, whRes, perm] = await Promise.all(jobs);
      state.settings = settings; state.webhooks = whRes?.data || [];
      if (perm) state.callPermission = perm;
      renderInspector();
    } catch { /* quiet refresh */ }
  }

  bindScrollVisibility(stream);
  stream.addEventListener('scroll', () => { if (stream.scrollTop < 48 && state.nextCursor && !state.loadingOlder) void loadOlderMessages(); });
  wireDropZone(frame, dropOverlay, (f) => composer.attachFile(f));

  dropOverlay.textContent = t('chat.dropHere');
  frame.append(statusBar, phoneHeader, stream, composer.el, homeBar, callOverlay.el, dropOverlay);
  device.appendChild(frame);
  stage.append(stageTools, device);
  root.append(chatList.el, stage, inspector.el);
  renderStageTools(); renderStatusBar();

  return {
    el: root,
    mount(route) { Object.assign(state, { channel: route.channel || 'whatsapp', businessId: route.business || '', contactId: route.contact || '' }); frame.dataset.channel = state.channel; renderStatusBar(); void loadChannel(); },
    handleEvent(ev) {
      if (ev.type === '_reconnected') { void loadChannel(); return; }
      const d = ev.data || {};
      if (ev.type === 'chat.message' && d.channel === state.channel && d.business === state.businessId) {
        if (d.contact === state.contactId) { state.newestId = d.id; state.messages = upsertMessage(state.messages, d); renderStream(true); }
        void loadChats();
      } else if (ev.type === 'chat.status' && d.channel === state.channel) { state.messages = applyStatusEvent(state.messages, d); renderStream(false); if (state.inspectorOpen) renderInspector(); }
      else if (ev.type === 'chat.typing' && d.channel === state.channel && d.business === state.businessId && d.contact === state.contactId && d.by === 'business') { state.businessTyping = Boolean(d.on); renderPhoneHeader(); renderStream(false); }
      else if (ev.type === 'call.changed') callOverlay.handleCallEvent(d, getBiz());
      else if (ev.type.startsWith('webhook.') && state.inspectorOpen) void loadInspectorData();
    },
    refreshClock: renderStatusBar,
    refreshLabels() { dropOverlay.textContent = t('chat.dropHere'); composer.refreshLabels(); renderStageTools(); renderChatList(); renderPhoneHeader(); renderStream(false); if (state.inspectorOpen) renderInspector(); },
    closeOverlays, focusSearch: () => chatList.focusSearch(),
    openInspector: () => toggleInspector(true),
    selectMessage: (id) => { state.selectedMsgId = id || state.messages[state.messages.length - 1]?.id || ''; renderStream(false); if (!state.inspectorOpen) toggleInspector(true); else renderInspector(); },
  };
}
