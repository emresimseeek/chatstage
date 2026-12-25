// Phone view orchestrator: unified customers panel, hero phone on the ground, "In your application" panel.
import { api } from '../lib/api.js';
import { clear, el } from '../lib/dom.js';
import { formatTime, windowStatus } from '../lib/format.js';
import { classifyMime, fileToBase64 } from '../lib/media.js';
import { applyStatusEvent, mergeUnifiedChats, sortMessagesAsc, sortUnifiedChats, unifiedChatKey, upsertMessage } from '../lib/store.js';
import { messengerHeaderCallState } from '../lib/messenger-call-helpers.js';
import { getLang, t } from '../i18n/index.js';
import { createActivityPanel, findActivityIdForMessage, findMessageIdFromActivity } from '../components/activity.js';
import { createCallOverlay } from '../components/calloverlay.js';
import { createChatList } from '../components/chatlist.js';
import { createComposer } from '../components/composer.js';
import { icon } from '../components/icons.js';
import { iconButton } from '../components/kit.js';
import { createMessengerCallOverlay } from '../components/messenger-call-overlay.js';
import { openLocationModal, showToast } from '../components/modals.js';
import { buildAddressSheet, buildFlowSheet, buildMoreButtonsSheet } from '../components/nfm-sheets.js';
import { formatWindowOpenLabel, openDeliverySheet, openNewCustomerDialog } from '../components/phone-dialogs.js';
import { bindScrollVisibility, buildListSheet, renderMessageStream, renderPhoneHeaderContent, renderStatusBarContent, snapStreamToBottom, wireDropZone } from '../components/stream.js';

const ACTIVITY_OPEN_KEY = 'chatstage.activityOpen';
const CHANNELS = ['whatsapp', 'messenger', 'instagram'];

function loadActivityOpen() {
  try {
    const raw = localStorage.getItem(ACTIVITY_OPEN_KEY);
    if (raw === '0') return false;
    if (raw === '1') return true;
  } catch { /* ignore */ }
  return true;
}

const READ_DONE = new Set(['read', 'played', 'failed']);
const READ_PAUSE_MS = 400;

export function createPhoneView({ onRouteChange, getSimNowMs }) {
  const root = el('div', { class: 'phone-layout', dataset: { step: 'list' } });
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
    channel: 'whatsapp',
    businessId: '',
    contactId: '',
    channelFilter: '',
    businessFilter: '',
    sortMode: 'last',
    searchQuery: '',
    unifiedRows: [],
    unifiedNext: null,
    loadingChats: false,
    businessesByChannel: { whatsapp: [], messenger: [], instagram: [] },
    windowOpenUntil: null,
    messages: [],
    nextCursor: null,
    loadingOlder: false,
    selectedMsgId: '',
    activityOpen: loadActivityOpen(),
    activityItems: [],
    activityNext: null,
    callbackConnected: false,
    callbackUrl: '',
    lastDeliveryFailed: false,
    lastDeliveryError: '',
    setupMessage: '',
    settings: null,
    callPermission: { state: 'none', until: null },
    messengerCallState: null,
    businessTyping: false,
    unreadCount: 0,
    newestId: '',
  };

  let activeSheet = null;
  let activeReactPop = null;
  let deliverySheet = null;
  let mountedOnce = false;
  const inFlightReads = new Set();
  let readTimer = 0;

  const getBiz = () => {
    const list = state.businessesByChannel[state.channel] || [];
    return list.find((b) => b.id === state.businessId) || null;
  };
  const closeOverlays = () => {
    if (activeSheet) { activeSheet.remove(); activeSheet = null; }
    if (activeReactPop) { activeReactPop.remove(); activeReactPop = null; }
    composer.closePopover();
  };
  const setStep = (step) => { root.dataset.step = step; };

  function syncActivityClass() {
    root.classList.toggle('activity-closed', !state.activityOpen);
    renderStageTools();
  }

  function setActivityOpen(open, { mobileStep = false } = {}) {
    state.activityOpen = Boolean(open);
    try { localStorage.setItem(ACTIVITY_OPEN_KEY, state.activityOpen ? '1' : '0'); } catch { /* ignore */ }
    syncActivityClass();
    if (mobileStep && state.activityOpen) setStep('activity');
    if (state.activityOpen) { renderActivity(); void loadActivity(true); void refreshConnectionStatus(); }
  }

  const openCreateCustomer = () => openNewCustomerDialog({
    defaultChannel: state.channelFilter || state.channel || 'whatsapp',
    onCreate: async (ch, data) => {
      const created = await api.createContact(ch, data);
      await loadBusinesses();
      const bizId = (state.businessesByChannel[ch] || [])[0]?.id || '';
      await loadUnifiedChats(true);
      if (created?.id && bizId) {
        selectConversation(ch, bizId, created.id);
      }
    },
  });

  const chatList = createChatList({
    onChannelFilter: (ch) => { state.channelFilter = ch; void loadUnifiedChats(true); },
    onBusinessFilter: (bizId) => { state.businessFilter = bizId; renderChatList(); },
    onSortChange: (mode) => { state.sortMode = mode; renderChatList(); },
    onSearchChange: (q) => { state.searchQuery = q; void loadUnifiedChats(true); },
    onSelectChat: (row) => selectConversation(row.channel, row.business.id, row.contact.id),
    onNewCustomer: openCreateCustomer,
    onLoadMore: () => { if (state.unifiedNext && !state.loadingChats) void loadUnifiedChats(false); },
  });

  const activityPanel = createActivityPanel({
    onClose: () => { setActivityOpen(false); if (root.dataset.step === 'activity') setStep('chat'); },
    onOpenSettings: () => void openSettingsSheet(),
    onSelectActivity: (item) => {
      const mid = findMessageIdFromActivity(item);
      if (!mid) return;
      state.selectedMsgId = mid;
      renderStream(false);
      const target = stream.querySelector(`[data-msg-id="${CSS.escape(mid)}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('highlight');
        setTimeout(() => target.classList.remove('highlight'), 1100);
      }
    },
    onReplay: async (deliveryId) => {
      await api.replayWebhook(deliveryId);
      await loadActivity(true);
    },
    onLoadMore: () => { if (state.activityNext) void loadActivity(false); },
  });

  const callOverlay = createCallOverlay();
  const messengerCallOverlay = createMessengerCallOverlay({
    onCallEnded: () => { void refreshMessengerCallState(); void loadUnifiedChats(true); },
  });

  const startActiveChannelCall = (video = false) => {
    const biz = getBiz();
    if (!biz || !state.contactId) return;
    if (state.channel === 'messenger') void messengerCallOverlay.startOutgoing(biz, state.contactId, Boolean(video));
    else if (state.channel === 'whatsapp') void callOverlay.startOutgoing(biz, state.contactId);
  };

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

  function getDeliverySheetProps() {
    return {
      channel: state.channel,
      contactId: state.contactId,
      selectedMessage: state.messages.find((m) => m.id === state.selectedMsgId) || null,
      settings: state.settings,
      windowOpenUntil: state.windowOpenUntil,
      callPermission: state.callPermission,
      messengerCallState: state.messengerCallState,
      nowMs: getSimNowMs(),
      onSaveSettings: async (next) => { state.settings = await api.saveSettings(state.channel, next); deliverySheet?.update(getDeliverySheetProps()); },
      onManualStatus: async (msg, status, errCode) => {
        try {
          await api.setMessageStatus(state.channel, msg.id, status, errCode);
          state.messages = applyStatusEvent(state.messages, { channel: state.channel, id: msg.id, status, error: status === 'failed' ? { code: errCode || 131026, title: t('chat.failed') } : undefined });
          renderStream(false);
          deliverySheet?.update(getDeliverySheetProps());
        } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
      },
      onSetCallPerm: async (permState, until) => { state.callPermission = await api.setCallPermission(state.businessId, state.contactId, permState, until); deliverySheet?.update(getDeliverySheetProps()); },
      onSetMessengerCallPerm: async (permState, until) => { await api.setMessengerCallPermission(state.businessId, state.contactId, permState, until); await refreshMessengerCallState(); deliverySheet?.update(getDeliverySheetProps()); },
      onSaveMessengerCallFeature: async (enabled) => { await api.saveMessengerCallSettings(state.businessId, { feature_enabled: Boolean(enabled) }); await refreshMessengerCallState(); deliverySheet?.update(getDeliverySheetProps()); },
    };
  }

  async function openSettingsSheet() {
    await loadSettingsAndPerm();
    deliverySheet = openDeliverySheet(getDeliverySheetProps());
  }

  async function loadSettingsAndPerm() {
    try {
      const jobs = [api.getSettings(state.channel)];
      if (state.channel === 'whatsapp' && state.businessId && state.contactId) jobs.push(api.getCallPermission(state.businessId, state.contactId));
      else if (state.channel === 'messenger' && state.businessId && state.contactId) jobs.push(api.getMessengerCallState(state.businessId, state.contactId));
      const [settings, perm] = await Promise.all(jobs);
      state.settings = settings;
      if (perm) {
        if (state.channel === 'messenger') state.messengerCallState = perm;
        else state.callPermission = perm;
      }
    } catch { /* quiet refresh */ }
  }

  function renderStageTools() {
    clear(stageTools);
    if (!state.activityOpen) {
      stageTools.appendChild(iconButton({ icon: icon.panel(17), label: t('act.open'), onClick: () => setActivityOpen(true) }));
    }
  }

  const renderStatusBar = () => renderStatusBarContent(statusBar, formatTime(getSimNowMs(), getLang()));

  function renderPhoneHeader() {
    const biz = getBiz();
    const winState = windowStatus(state.windowOpenUntil, getSimNowMs());
    const sub = state.businessTyping ? t('chat.typing')
      : winState === 'open' ? formatWindowOpenLabel(formatTime(state.windowOpenUntil, getLang()), getLang())
        : (biz?.handle || t(`ch.${state.channel}`));
    renderPhoneHeaderContent({
      phoneHeader, biz, channel: state.channel, sub,
      canCall: state.channel === 'whatsapp' && Boolean(state.businessId && state.contactId),
      onCall: () => startActiveChannelCall(false),
      messengerCallHeader: state.channel === 'messenger'
        ? messengerHeaderCallState(state.messengerCallState, Boolean(state.businessId && state.contactId))
        : null,
      onMessengerCall: (video) => startActiveChannelCall(video),
      onBack: () => setStep('list'),
      onOpenActivity: () => setActivityOpen(true, { mobileStep: true }),
    });
  }

  async function refreshConnectionStatus() {
    const biz = getBiz();
    try {
      const conn = await api.getConnect();
      const channels = Array.isArray(conn?.channels) ? conn.channels : [];
      const chInfo = channels.find((c) => c?.channel === state.channel) || conn?.channels?.[state.channel] || null;
      const connected = Boolean(chInfo?.connected);
      const ld = chInfo?.last_delivery || null;
      const ldStatus = ld?.http_status;
      const failed = Boolean(connected && ld && (ldStatus === null || ldStatus === undefined || ldStatus >= 400));
      state.callbackConnected = connected;
      state.callbackUrl = chInfo?.callback_url || conn?.callback_url || '';
      state.lastDeliveryFailed = failed;
      state.lastDeliveryError = failed
        ? (ldStatus ? String(ldStatus) : t('chat.failed'))
        : '';
      if (!connected && biz) {
        const objType = state.channel === 'whatsapp' ? 'whatsapp_business_account' : state.channel === 'messenger' ? 'page' : 'instagram';
        const objId = state.channel === 'whatsapp' ? (biz.waba_id || biz.id) : biz.id;
        const diag = await api.diagnoseWebhook(objType, objId, 'messages').catch(() => null);
        state.setupMessage = diag?.issue?.message || t('act.notConnected');
      } else {
        state.setupMessage = '';
      }
    } catch {
      state.callbackConnected = false;
      state.callbackUrl = '';
      state.lastDeliveryFailed = false;
      state.lastDeliveryError = '';
      state.setupMessage = t('act.notConnected');
    }
    renderActivity();
  }

  async function sendCustomerPayload(payload) {
    if (!state.businessId || !state.contactId) return;
    try {
      const created = await api.sendMessage(state.channel, state.businessId, state.contactId, payload);
      if (created?.id) { state.newestId = created.id; state.messages = upsertMessage(state.messages, created); }
      renderStream(true);
      void loadUnifiedChats(true);
      void loadActivity(true);
    } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
  }

  async function refreshMessengerCallState() {
    if (state.channel !== 'messenger' || !state.businessId || !state.contactId) {
      state.messengerCallState = null; renderPhoneHeader(); return;
    }
    try { state.messengerCallState = await api.getMessengerCallState(state.businessId, state.contactId); } catch { state.messengerCallState = null; }
    renderPhoneHeader();
  }

  async function handleUnsend(msg) {
    try {
      const upd = await api.unsendMessage(state.channel, state.businessId, state.contactId, msg.id);
      state.messages = upsertMessage(state.messages, upd || { ...msg, unsent: true, text: '' });
      renderStream(false);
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
      onSelect: (msg) => {
        state.selectedMsgId = msg.id;
        renderStream(false);
        const matchId = findActivityIdForMessage(state.activityItems, msg.id);
        if (!state.activityOpen) setActivityOpen(true);
        if (matchId) activityPanel.expandItem(matchId);
      },
      onReply: (msg) => composer.setReply(msg), onEdit: (msg) => composer.setEdit(msg),
      onUnsend: handleUnsend, onReact: handleReact,
      onTemplateButton: (msg, btn, label) => void sendCustomerPayload({ type: 'button', reply_to: msg.id, button: { payload: btn.payload || btn.id || label, text: label } }),
      onButtonReply: (msg, reply) => void sendCustomerPayload({ type: 'button_reply', reply_to: msg.id, interactive: { type: 'button_reply', button_reply: { id: reply.id, title: reply.title } } }),
      onQuickReply: (msg, qr) => void sendCustomerPayload({ type: 'text', text: qr.title, quick_reply_payload: qr.payload, reply_to: msg.id }),
      onPostback: async (_msg, pb) => {
        if (!state.businessId || !state.contactId) return;
        try { await api.sendPostback(state.channel, state.businessId, state.contactId, pb.title, pb.payload); showToast(pb.title, 'info'); void loadUnifiedChats(true); }
        catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
      },
      onOpenList: (msg, action) => {
        closeOverlays();
        activeSheet = buildListSheet({ msg, action, onClose: closeOverlays, onPick: (m, r) => void sendCustomerPayload({ type: 'list_reply', reply_to: m.id, interactive: { type: 'list_reply', list_reply: { id: r.id, title: r.title, description: r.description } } }) });
        frame.appendChild(activeSheet);
      },
      onUrlClick: (msg, url) => {
        if (state.channel === 'whatsapp' && state.businessId && state.contactId) void api.recordClick(state.businessId, state.contactId, msg.id, url).catch(() => {});
        showToast(url ? `${t('chat.clickCounted')}: ${url}` : t('chat.clickCounted'), 'info');
      },
      onOpenFlow: (msg, params) => {
        closeOverlays();
        activeSheet = buildFlowSheet({
          title: params?.flow_cta || params?.text || t('chat.openFlow'),
          flowRef: params?.flow_id || params?.flow_name || '',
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
        activeSheet = buildAddressSheet({ action, onClose: closeOverlays, onSubmit: (nfmReply) => void sendCustomerPayload({ type: 'interactive', reply_to: msg.id, interactive: { type: 'nfm_reply', nfm_reply: nfmReply } }) });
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
          } else {
            const permState = choice === 'decline' ? 'none' : choice;
            const until = choice === 'temporary' ? Math.floor(getSimNowMs() / 1000) + 7 * 86400 : null;
            state.callPermission = await api.setCallPermission(state.businessId, state.contactId, permState, until, msg.id);
          }
          showToast(t(choice === 'decline' || choice === 'declined' ? 'chat.callPermDeclined' : 'chat.callPermGranted'), choice === 'decline' || choice === 'declined' ? 'info' : 'ok');
        } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
      },
      onCallBusiness: (video = false) => startActiveChannelCall(video),
      onMoreButtons: (msg, buttons) => {
        closeOverlays();
        activeSheet = buildMoreButtonsSheet({
          title: t('chat.seeAllOptions'), buttons, onClose: closeOverlays,
          onPick: (b, label) => {
            const bType = String(b.type || '').toUpperCase();
            if (bType === 'URL' && b.url) { if (state.channel === 'whatsapp') void api.recordClick(state.businessId, state.contactId, msg.id, b.url).catch(() => {}); showToast(`${t('chat.clickCounted')}: ${b.url}`, 'info'); }
            else if (bType === 'PHONE_NUMBER' && b.phone_number) showToast(t('chat.phoneInfo', { phone: b.phone_number }), 'info');
            else if (bType === 'COPY_CODE') { const code = b.coupon_code || b.example || ''; if (code && navigator.clipboard?.writeText) void navigator.clipboard.writeText(String(code)).catch(() => {}); showToast(t('chat.copiedCode', { code: code || label }), 'info'); }
            else if (bType === 'VOICE_CALL') startActiveChannelCall(false);
            else void sendCustomerPayload({ type: 'button', reply_to: msg.id, button: { payload: b.payload || b.id || label, text: label } });
          },
        });
        frame.appendChild(activeSheet);
      },
      onInfo: (msg) => showToast(msg, 'info'),
      onNewCustomer: openCreateCustomer,
      setActiveReactPop: (n) => { activeReactPop = n; }, getActiveReactPop: () => activeReactPop,
    });
    state.newestId = '';
    if (scrollBottom) snapStreamToBottom(stream);
  }

  function renderChatList() {
    let visible = state.unifiedRows;
    if (state.channelFilter && state.businessFilter) {
      visible = visible.filter((r) => r.channel === state.channelFilter && r.business?.id === state.businessFilter);
    }
    chatList.update({
      rows: sortUnifiedChats(visible, state.sortMode),
      hasMore: Boolean(state.unifiedNext),
      loading: state.loadingChats,
      channelFilter: state.channelFilter,
      businessFilter: state.businessFilter,
      sortMode: state.sortMode,
      businessesByChannel: state.businessesByChannel,
      activeChannel: state.channel,
      activeBusinessId: state.businessId,
      activeContactId: state.contactId,
      nowMs: getSimNowMs(),
    });
  }

  function activeContactName() {
    const row = state.unifiedRows.find(
      (r) => r.channel === state.channel && r.business?.id === state.businessId && r.contact?.id === state.contactId,
    );
    return row?.contact?.name || row?.contact?.handle || '';
  }

  function renderActivity() {
    activityPanel.update({
      hasChat: Boolean(state.businessId && state.contactId),
      channel: state.channel,
      contactName: activeContactName(),
      items: state.activityItems,
      hasMore: Boolean(state.activityNext),
      callbackConnected: state.callbackConnected,
      callbackUrl: state.callbackUrl,
      lastDeliveryFailed: state.lastDeliveryFailed,
      lastDeliveryError: state.lastDeliveryError,
      setupMessage: state.setupMessage,
    });
  }

  async function loadBusinesses() {
    const results = await Promise.all(CHANNELS.map((ch) => api.listBusinesses(ch).then((r) => [ch, r?.data || []]).catch(() => [ch, []])));
    for (const [ch, list] of results) state.businessesByChannel[ch] = list;
  }

  async function loadUnifiedChats(reset = true) {
    if (state.loadingChats && !reset) return;
    state.loadingChats = true;
    try {
      const res = await api.listUnifiedChats({
        channel: state.channelFilter || undefined,
        q: state.searchQuery || undefined,
        cursor: reset ? undefined : (state.unifiedNext || undefined),
        limit: 30,
      });
      const incoming = res?.data || [];
      state.unifiedRows = reset ? incoming : mergeUnifiedChats(state.unifiedRows, incoming);
      state.unifiedNext = res?.next || null;
      if (!state.contactId && state.unifiedRows.length > 0 && reset) {
        const first = state.unifiedRows[0];
        state.channel = first.channel;
        state.businessId = first.business.id;
        state.contactId = first.contact.id;
        frame.dataset.channel = state.channel;
        composer.setChannel(state.channel);
        onRouteChange({ view: 'phone', channel: state.channel, business: state.businessId, contact: state.contactId });
        void loadMessages(true);
        void loadActivity(true);
        void refreshConnectionStatus();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      state.loadingChats = false;
      renderChatList();
    }
  }

  function selectConversation(ch, bizId, contactId) {
    const row = state.unifiedRows.find((r) => r.channel === ch && r.business?.id === bizId && r.contact?.id === contactId);
    if (row) row.unread = 0;
    Object.assign(state, { channel: ch, businessId: bizId, contactId, selectedMsgId: '', businessTyping: false, messages: [], activityItems: [], activityNext: null, windowOpenUntil: null });
    frame.dataset.channel = ch;
    composer.setChannel(ch);
    activityPanel.expandItem('');
    onRouteChange({ view: 'phone', channel: ch, business: bizId, contact: contactId });
    setStep('chat');
    renderChatList(); renderPhoneHeader(); renderActivity();
    void loadMessages(true);
    void refreshConnectionStatus();
    if (state.activityOpen) void loadActivity(true);
  }

  async function refreshWindowFromChats() {
    if (!state.businessId || !state.contactId) return;
    try {
      const res = await api.listChats(state.channel, state.businessId, 100);
      const hit = (res?.data || []).find((c) => c.contact === state.contactId);
      state.windowOpenUntil = hit?.window_open_until || null;
      renderPhoneHeader();
    } catch { /* ignore */ }
  }

  /** The customer looks at the open chat, so everything that has arrived in it is read: one call for all of it. */
  function markOpenChatRead() {
    if (document.hidden || !root.isConnected || !state.businessId || !state.contactId) return;
    const lastUnreadOut = state.messages.findLast(
      (m) => m.direction === 'out' && m.type !== 'reaction' && !READ_DONE.has(m.status),
    );
    if (!lastUnreadOut) return;
    const readKey = `${state.channel}:${state.businessId}:${state.contactId}:${lastUnreadOut.id}`;
    if (inFlightReads.has(readKey)) return;
    inFlightReads.add(readKey);
    api.markRead(state.channel, state.businessId, state.contactId, lastUnreadOut.id)
      .catch(() => {})
      .finally(() => { inFlightReads.delete(readKey); });
  }

  /** A short pause: "delivered" goes out first, and several messages in a row are read together. */
  function markReadSoon() {
    clearTimeout(readTimer);
    readTimer = setTimeout(markOpenChatRead, READ_PAUSE_MS);
  }

  async function loadMessages(scrollBottom) {
    if (!state.businessId || !state.contactId) { renderStream(false); return; }
    try {
      const res = await api.listMessages(state.channel, state.businessId, state.contactId, undefined, 30);
      state.messages = sortMessagesAsc(res?.data || []);
      state.nextCursor = res?.next || null;
      renderPhoneHeader();
      renderStream(scrollBottom);
      markOpenChatRead();
      void refreshWindowFromChats();
      if (state.channel === 'messenger') void refreshMessengerCallState();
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

  async function loadActivity(reset = true) {
    if (!state.businessId || !state.contactId) { state.activityItems = []; state.activityNext = null; renderActivity(); return; }
    try {
      const res = await api.listActivity({
        channel: state.channel,
        business: state.businessId,
        contact: state.contactId,
        cursor: reset ? undefined : (state.activityNext || undefined),
        limit: 40,
      });
      const incoming = res?.data || [];
      if (reset) {
        state.activityItems = incoming;
      } else {
        const seen = new Set(state.activityItems.map((x) => x.id));
        state.activityItems = [...state.activityItems, ...incoming.filter((x) => !seen.has(x.id))];
      }
      state.activityNext = res?.next || null;
      if (reset && !activityPanel.getExpandedId() && state.activityItems.length > 0 && state.selectedMsgId) {
        const match = findActivityIdForMessage(state.activityItems, state.selectedMsgId);
        if (match) activityPanel.expandItem(match);
      } else if (reset && !activityPanel.getExpandedId() && state.activityItems.length > 0) {
        activityPanel.expandItem(state.activityItems[0].id);
      }
      renderActivity();
    } catch { /* quiet refresh */ }
  }

  bindScrollVisibility(stream);
  stream.addEventListener('scroll', () => { if (stream.scrollTop < 48 && state.nextCursor && !state.loadingOlder) void loadOlderMessages(); });
  wireDropZone(frame, dropOverlay, (f) => composer.attachFile(f));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !root.isConnected) return;
    void refreshConnectionStatus();
    markOpenChatRead();
  });

  dropOverlay.textContent = t('chat.dropHere');
  frame.append(statusBar, phoneHeader, stream, composer.el, homeBar, callOverlay.el, messengerCallOverlay.el, dropOverlay);
  device.appendChild(frame);
  stage.append(stageTools, device);
  root.append(chatList.el, stage, activityPanel.el);
  syncActivityClass();
  renderStatusBar();

  return {
    el: root,
    mount(route) {
      if (route.channel) state.channel = route.channel;
      if (route.business) state.businessId = route.business;
      if (route.contact) state.contactId = route.contact;
      frame.dataset.channel = state.channel;
      composer.setChannel(state.channel);
      renderStatusBar();
      if (state.contactId) setStep('chat');
      const first = !mountedOnce;
      mountedOnce = true;
      void (async () => {
        if (first || !(state.businessesByChannel[state.channel] || []).length) await loadBusinesses();
        await loadUnifiedChats(true);
        if (state.businessId && state.contactId) {
          await loadMessages(true);
          void refreshConnectionStatus();
          if (state.activityOpen) void loadActivity(true);
        }
      })();
    },
    handleEvent(ev) {
      if (ev.type === '_reconnected') {
        void loadUnifiedChats(true);
        if (state.businessId && state.contactId) { void loadMessages(false); void loadActivity(true); void refreshConnectionStatus(); }
        return;
      }
      const d = ev.data || {};
      if (ev.type === 'chat.message') {
        if (d.channel === state.channel && d.business === state.businessId && d.contact === state.contactId) {
          state.newestId = d.id;
          state.messages = upsertMessage(state.messages, d);
          renderStream(true);
          if (d.direction === 'out' && d.channel === 'instagram') markReadSoon();
        }
        const key = unifiedChatKey({ channel: d.channel, business: { id: d.business }, contact: { id: d.contact } });
        const hit = state.unifiedRows.find((r) => unifiedChatKey(r) === key);
        if (hit) {
          hit.last = { type: d.type || 'text', text: d.text || '', at: d.at || Date.now(), from: d.direction === 'out' ? 'business' : 'customer' };
          if (d.channel !== state.channel || d.business !== state.businessId || d.contact !== state.contactId) hit.unread = (Number(hit.unread) || 0) + 1;
          renderChatList();
        } else {
          void loadUnifiedChats(true);
        }
      } else if (ev.type === 'chat.status' && d.channel === state.channel) {
        state.messages = applyStatusEvent(state.messages, d);
        renderStream(false);
        if (d.status === 'delivered' && state.messages.some((m) => m.id === d.id)) markReadSoon();
        deliverySheet?.update(getDeliverySheetProps());
      } else if (ev.type === 'chat.typing' && d.channel === state.channel && d.business === state.businessId && d.contact === state.contactId && d.by === 'business') {
        state.businessTyping = Boolean(d.on); renderPhoneHeader(); renderStream(false);
      } else if (ev.type === 'call.changed') {
        callOverlay.handleCallEvent(d, getBiz());
      } else if (ev.type === 'messenger_call.changed') {
        void messengerCallOverlay.handleCallEvent(d, getBiz());
      } else if (ev.type === 'activity.changed') {
        if (state.activityOpen && (!d.channel || (d.channel === state.channel && d.business === state.businessId && (!d.contact || d.contact === state.contactId)))) {
          void loadActivity(true);
        }
      } else if (
        ev.type === 'connect.changed'
        || ev.type === 'webhook.delivered'
        || ev.type === 'webhook.failed'
        || ev.type === 'webhook.skipped'
        || ev.type === 'subscribed_apps.updated'
        || ev.type === 'subscribed_apps.deleted'
        || ev.type === 'subscription.updated'
        || ev.type === 'subscription.deleted'
      ) {
        void refreshConnectionStatus();
      }
    },
    refreshClock: renderStatusBar,
    refreshLabels() {
      dropOverlay.textContent = t('chat.dropHere');
      composer.refreshLabels();
      renderStageTools(); renderChatList(); renderPhoneHeader(); renderStream(false); renderActivity();
    },
    closeOverlays,
    focusSearch: () => chatList.focusSearch(),
    openInspector: () => setActivityOpen(true, { mobileStep: true }),
    selectMessage: (id) => {
      state.selectedMsgId = id || state.messages[state.messages.length - 1]?.id || '';
      renderStream(false);
      setActivityOpen(true);
      const match = findActivityIdForMessage(state.activityItems, state.selectedMsgId);
      if (match) activityPanel.expandItem(match);
    },
  };
}
