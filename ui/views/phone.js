// Phone view orchestrator: chat list, hero phone body, stream, call overlay, inspector.
import { api } from '../lib/api.js';
import { clear, el } from '../lib/dom.js';
import { formatTime, windowStatus } from '../lib/format.js';
import { classifyMime, fileToBase64 } from '../lib/media.js';
import { applyStatusEvent, mergeChatsAndContacts, sortMessagesAsc, upsertMessage } from '../lib/store.js';
import { messengerHeaderCallState } from '../lib/messenger-call-helpers.js';
import { getLang, t } from '../i18n/index.js';
import { createCallOverlay } from '../components/calloverlay.js';
import { createMessengerCallOverlay } from '../components/messenger-call-overlay.js';
import { createChatList } from '../components/chatlist.js';
import { createComposer } from '../components/composer.js';
import { icon } from '../components/icons.js';
import { createInspector } from '../components/inspector.js';
import { openLocationModal, openNewCustomerModal, showToast } from '../components/modals.js';
import { buildAddressSheet, buildFlowSheet, buildMoreButtonsSheet } from '../components/nfm-sheets.js';
import { bindScrollVisibility, buildListSheet, renderMessageStream, renderPhoneHeaderContent, renderStatusBarContent, snapStreamToBottom, wireDropZone } from '../components/stream.js';

export function createPhoneView({ onRouteChange, getSimNowMs }) {
  const root = el('div', { class: 'phone-layout inspector-collapsed' });
  const stage = el('section', { class: 'phone-stage' });
  const stageTools = el('div', { class: 'stage-tools' });
  const device = el('div', { class: 'phone-device' });
  const frame = el('div', { class: 'phone-frame', dataset: { channel: 'whatsapp' } });
  const statusBar = el('div', { class: 'phone-statusbar' });
  const phoneHeader = el('div', { class: 'phone-header' });
  const setupBanner = el('div', { class: 'setup-fault-banner', hidden: true, role: 'status' });
  const stream = el('div', { class: 'msg-stream', role: 'log', 'aria-live': 'polite' });
  const dropOverlay = el('div', { class: 'drop-overlay', hidden: true });
  const homeBar = el('div', { class: 'phone-homebar' }, el('div', { class: 'phone-homebar-pill' }));

  const state = {
    channel: 'whatsapp', businesses: [], businessId: '', contacts: [], chats: [], rows: [],
    contactId: '', messages: [], nextCursor: null, loadingOlder: false, selectedMsgId: '',
    inspectorOpen: false, settings: null, webhooks: [], callPermission: { state: 'none', until: null },
    messengerCallState: null, businessTyping: false, unreadCount: 0, newestId: '', setupIssue: null,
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
  const messengerCallOverlay = createMessengerCallOverlay({
    onCallEnded: () => { void refreshMessengerCallState(); void loadChats(); },
  });
  const startActiveChannelCall = (video = false) => {
    const biz = getBiz();
    if (!biz || !state.contactId) return;
    if (state.channel === 'messenger') void messengerCallOverlay.startOutgoing(biz, state.contactId, Boolean(video));
    else if (state.channel === 'whatsapp') void callOverlay.startOutgoing(biz, state.contactId);
  };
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
    onSetMessengerCallPerm: async (permState, until) => {
      await api.setMessengerCallPermission(state.businessId, state.contactId, permState, until);
      await refreshMessengerCallState();
      renderInspector();
    },
    onSaveMessengerCallFeature: async (enabled) => {
      await api.saveMessengerCallSettings(state.businessId, { feature_enabled: Boolean(enabled) });
      await refreshMessengerCallState();
      renderInspector();
    },
  });

  const composer = createComposer({
    channel: state.channel,
    onSendText: (text, replyTo) => sendCustomerPayload({ type: 'text', text, reply_to: replyTo }),
    onSendFile: async (file, caption, voice) => {
      const data_base64 = await fileToBase64(file);
      const type = voice ? 'audio' : classifyMime(file.type);
      await sendCustomerPayload({ type, media: { data_base64, mime_type: file.type || 'application/octet-stream', filename: file.name || 'file', caption: caption || undefined, voice: Boolean(voice) } });
    },
    onSendLocation: (location) => sendCustomerPayload({ type: 'location', location }),
    onSendContact: (contact) => sendCustomerPayload({ type: 'contacts', contacts: [contact] }),
    onSendUnsupported: () => sendCustomerPayload({ type: 'unsupported' }),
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

  function renderSetupBanner() {
    clear(setupBanner);
    const issue = state.setupIssue;
    if (!issue) { setupBanner.hidden = true; return; }
    setupBanner.hidden = false;
    setupBanner.append(
      icon.alert(13),
      el('span', { class: 'setup-fault-text' }, issue.message),
      issue.fixRoute ? el('a', { class: 'setup-fault-link', href: issue.fixRoute }, t('wh.fixLink')) : null,
    );
  }

  async function refreshSetupIssue() {
    const biz = getBiz();
    if (!biz) { state.setupIssue = null; renderSetupBanner(); return; }
    const objType = state.channel === 'whatsapp' ? 'whatsapp_business_account' : state.channel === 'messenger' ? 'page' : 'instagram';
    const objId = state.channel === 'whatsapp' ? (biz.waba_id || biz.id) : biz.id;
    try {
      const res = await api.diagnoseWebhook(objType, objId, 'messages');
      state.setupIssue = res?.issue || null;
    } catch {
      state.setupIssue = null;
    }
    renderSetupBanner();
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

  async function refreshMessengerCallState() {
    if (state.channel !== 'messenger' || !state.businessId || !state.contactId) {
      state.messengerCallState = null; renderPhoneHeader(); return;
    }
    try {
      state.messengerCallState = await api.getMessengerCallState(state.businessId, state.contactId);
    } catch {
      state.messengerCallState = null;
    }
    renderPhoneHeader();
    if (state.inspectorOpen) renderInspector();
  }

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
      onCall: () => startActiveChannelCall(false),
      messengerCallHeader: state.channel === 'messenger'
        ? messengerHeaderCallState(state.messengerCallState, Boolean(state.businessId && state.contactId))
        : null,
      onMessengerCall: (video) => startActiveChannelCall(video),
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
      onTemplateButton: (msg, btn, label) => void sendCustomerPayload({ type: 'button', reply_to: msg.id, button: { payload: btn.payload || btn.id || label, text: label } }),
      onButtonReply: (msg, reply) => void sendCustomerPayload({ type: 'button_reply', reply_to: msg.id, interactive: { type: 'button_reply', button_reply: { id: reply.id, title: reply.title } } }),
      onQuickReply: (msg, qr) => void sendCustomerPayload({ type: 'text', text: qr.title, quick_reply_payload: qr.payload, reply_to: msg.id }),
      onPostback: async (_msg, pb) => {
        if (!state.businessId || !state.contactId) return;
        try {
          await api.sendPostback(state.channel, state.businessId, state.contactId, pb.title, pb.payload);
          showToast(pb.title, 'info');
          void loadChats();
        } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
      },
      onOpenList: (msg, action) => {
        closeOverlays();
        activeSheet = buildListSheet({ msg, action, onClose: closeOverlays, onPick: (m, r) => void sendCustomerPayload({ type: 'list_reply', reply_to: m.id, interactive: { type: 'list_reply', list_reply: { id: r.id, title: r.title, description: r.description } } }) });
        frame.appendChild(activeSheet);
      },
      onUrlClick: (msg, url) => {
        if (state.channel === 'whatsapp' && state.businessId && state.contactId) {
          void api.recordClick(state.businessId, state.contactId, msg.id, url).catch(() => {});
        }
        showToast(url ? `${t('chat.clickCounted')}: ${url}` : t('chat.clickCounted'), 'info');
      },
      onOpenFlow: (msg, params) => {
        closeOverlays();
        const flowRef = params?.flow_id || params?.flow_name || '';
        activeSheet = buildFlowSheet({
          title: params?.flow_cta || params?.text || t('chat.openFlow'),
          flowRef,
          flowToken: params?.flow_token || 'unused',
          initialScreen: params?.flow_action_payload?.screen || params?.navigate_screen || '',
          initialData: params?.flow_action_payload?.data || params?.flow_action_data || {},
          flowAction: params?.flow_action || 'navigate',
          onClose: closeOverlays,
          onComplete: (nfmReply) => void sendCustomerPayload({ type: 'interactive', reply_to: msg.id, interactive: { type: 'nfm_reply', nfm_reply: nfmReply } }),
        });
        frame.appendChild(activeSheet);
      },
      onAddressRequest: (msg, action) => {
        closeOverlays();
        activeSheet = buildAddressSheet({
          action, onClose: closeOverlays,
          onSubmit: (nfmReply) => void sendCustomerPayload({ type: 'interactive', reply_to: msg.id, interactive: { type: 'nfm_reply', nfm_reply: nfmReply } }),
        });
        frame.appendChild(activeSheet);
      },
      onLocationRequest: (msg) => openLocationModal((loc) => void sendCustomerPayload({ type: 'location', location: loc, reply_to: msg.id })),
      onCallPermissionReply: async (msg, choice) => {
        if (!state.businessId || !state.contactId) return;
        try {
          if (state.channel === 'messenger') {
            const until = (choice === 'temporary' || choice === 'permanent') ? getSimNowMs() + 7 * 86_400_000 : null;
            await api.setMessengerCallPermission(state.businessId, state.contactId, choice === 'decline' ? 'declined' : choice, until, msg.id);
            await refreshMessengerCallState();
            showToast(t(choice === 'decline' || choice === 'declined' ? 'chat.callPermDeclined' : 'chat.callPermGranted'), choice === 'decline' || choice === 'declined' ? 'info' : 'ok');
          } else {
            const permState = choice === 'decline' ? 'none' : choice;
            const until = choice === 'temporary' ? Math.floor(getSimNowMs() / 1000) + 7 * 86400 : null;
            state.callPermission = await api.setCallPermission(state.businessId, state.contactId, permState, until, msg.id);
            showToast(t(choice === 'decline' ? 'chat.callPermDeclined' : 'chat.callPermGranted'), choice === 'decline' ? 'info' : 'ok');
          }
          if (state.inspectorOpen) renderInspector();
        } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
      },
      onCallBusiness: (video = false) => startActiveChannelCall(video),
      onMoreButtons: (msg, buttons) => {
        closeOverlays();
        activeSheet = buildMoreButtonsSheet({
          title: t('chat.seeAllOptions'), buttons, onClose: closeOverlays,
          onPick: (b, label) => {
            const bType = String(b.type || '').toUpperCase();
            if (bType === 'URL' && b.url) {
              if (state.channel === 'whatsapp') void api.recordClick(state.businessId, state.contactId, msg.id, b.url).catch(() => {});
              showToast(`${t('chat.clickCounted')}: ${b.url}`, 'info');
            } else if (bType === 'PHONE_NUMBER' && b.phone_number) {
              showToast(t('chat.phoneInfo', { phone: b.phone_number }), 'info');
            } else if (bType === 'COPY_CODE') {
              const code = b.coupon_code || b.example || '';
              if (code && navigator.clipboard?.writeText) void navigator.clipboard.writeText(String(code)).catch(() => {});
              showToast(t('chat.copiedCode', { code: code || label }), 'info');
            } else if (bType === 'VOICE_CALL') {
              const biz = getBiz(); if (biz && state.contactId) void callOverlay.startOutgoing(biz, state.contactId);
            } else {
              void sendCustomerPayload({ type: 'button', reply_to: msg.id, button: { payload: b.payload || b.id || label, text: label } });
            }
          },
        });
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
    windowOpenUntil: getRow()?.windowOpenUntil || null, callPermission: state.callPermission,
    messengerCallState: state.messengerCallState, nowMs: getSimNowMs(),
  });

  const renderChatList = () => chatList.update({
    channel: state.channel, businesses: state.businesses, businessId: state.businessId,
    rows: state.rows, contactId: state.contactId, nowMs: getSimNowMs(),
  });

  async function loadChannel() {
    frame.dataset.channel = state.channel;
    composer.setChannel(state.channel);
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
      const openRow = getRow();
      const hadOpenUnread = Boolean(openRow && openRow.unread > 0);
      if (openRow) openRow.unread = 0;
      renderChatList(); renderPhoneHeader(); void refreshSetupIssue();
      if (state.contactId) await loadMessages(true, hadOpenUnread); else renderStream(false);
    } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
  }

  function markVisibleRead(hadUnread) {
    const lastOut = [...state.messages].reverse().find((m) => m.direction === 'out');
    const hasUnreadOut = state.messages.some((m) => m.direction === 'out' && m.status !== 'read' && m.status !== 'played' && m.status !== 'failed');
    if (hadUnread || hasUnreadOut) {
      api.markRead(state.channel, state.businessId, state.contactId, lastOut?.id || '').catch(() => {});
    }
  }

  async function loadMessages(scrollBottom, forceHadUnread = false) {
    if (!state.businessId || !state.contactId) { renderStream(false); return; }
    try {
      const res = await api.listMessages(state.channel, state.businessId, state.contactId, undefined, 30);
      state.messages = sortMessagesAsc(res?.data || []);
      state.nextCursor = res?.next || null;
      const row = getRow();
      const hadUnread = forceHadUnread || Boolean(row && row.unread > 0);
      if (row) row.unread = 0;
      state.unreadCount = 0;
      renderChatList(); renderPhoneHeader(); renderStream(scrollBottom);
      markVisibleRead(hadUnread);
      if (state.channel === 'messenger') void refreshMessengerCallState();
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
      else if (state.channel === 'messenger' && state.businessId && state.contactId) jobs.push(api.getMessengerCallState(state.businessId, state.contactId));
      const [settings, whRes, perm] = await Promise.all(jobs);
      state.settings = settings; state.webhooks = whRes?.data || [];
      if (perm) {
        if (state.channel === 'messenger') state.messengerCallState = perm;
        else state.callPermission = perm;
      }
      renderInspector();
    } catch { /* quiet refresh */ }
  }

  bindScrollVisibility(stream);
  stream.addEventListener('scroll', () => { if (stream.scrollTop < 48 && state.nextCursor && !state.loadingOlder) void loadOlderMessages(); });
  wireDropZone(frame, dropOverlay, (f) => composer.attachFile(f));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && root.isConnected) void refreshSetupIssue();
  });

  dropOverlay.textContent = t('chat.dropHere');
  frame.append(statusBar, phoneHeader, setupBanner, stream, composer.el, homeBar, callOverlay.el, messengerCallOverlay.el, dropOverlay);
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
      else if (ev.type === 'messenger_call.changed') void messengerCallOverlay.handleCallEvent(d, getBiz());
      else if (ev.type === 'webhook.skipped') {
        const biz = getBiz();
        const objId = state.channel === 'whatsapp' ? (biz?.waba_id || biz?.id) : biz?.id;
        if (!d.objectId || d.objectId === objId) { state.setupIssue = d; renderSetupBanner(); }
      } else if (
        ev.type === 'subscribed_apps.updated'
        || ev.type === 'subscribed_apps.deleted'
        || ev.type === 'subscription.updated'
        || ev.type === 'subscription.deleted'
      ) {
        void refreshSetupIssue();
      } else if (ev.type.startsWith('webhook.')) {
        if (ev.type === 'webhook.delivered') void refreshSetupIssue();
        if (state.inspectorOpen) void loadInspectorData();
      }
    },
    refreshClock: renderStatusBar,
    refreshLabels() { dropOverlay.textContent = t('chat.dropHere'); composer.refreshLabels(); renderStageTools(); renderChatList(); renderPhoneHeader(); renderStream(false); if (state.inspectorOpen) renderInspector(); },
    closeOverlays, focusSearch: () => chatList.focusSearch(),
    openInspector: () => toggleInspector(true),
    selectMessage: (id) => { state.selectedMsgId = id || state.messages[state.messages.length - 1]?.id || ''; renderStream(false); if (!state.inspectorOpen) toggleInspector(true); else renderInspector(); },
  };
}
