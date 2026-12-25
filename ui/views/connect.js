// "Connect your application" modal dialog (over the active page or main screen).
import { api } from '../lib/api.js';
import { clear, el, safeUrl } from '../lib/dom.js';
import { copyToClipboard } from '../lib/graph.js';
import { t } from '../i18n/index.js';
import { icon } from '../components/icons.js';
import { button, confirm, iconButton, statusDot, toast, withTooltip } from '../components/kit.js';
import {
  CHANNELS,
  CHANNEL_META,
  buildStep1Rows,
  connectErrorText,
  describeChannelState,
  fieldLabel,
  formatCopyAllText,
  maskSecretValue,
  splitStep1Rows,
} from './connect-helpers.js';

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
const CHECK_DEBOUNCE_MS = 450;

function channelIcon(ch) {
  if (ch === 'messenger') return icon.chMessenger(15);
  if (ch === 'instagram') return icon.chInstagram(15);
  return icon.chWhatsapp(15);
}

function makeFieldRow(row) {
  let shown = !row.secret;
  const valEl = el('span', { class: 'cn-field-val' }, shown ? row.value : maskSecretValue(row.value));
  const rowEl = el('div', { class: 'cn-field-row' },
    el('span', { class: 'cn-field-label' }, row.label),
    valEl,
  );
  if (row.secret) {
    const eyeBtn = el('button', {
      type: 'button',
      class: 'k-copy-btn',
      'aria-label': t('biz.reveal'),
      onClick: () => {
        shown = !shown;
        valEl.textContent = shown ? row.value : maskSecretValue(row.value);
        clear(eyeBtn);
        eyeBtn.appendChild(shown ? icon.eyeOff(16) : icon.eye(16));
        eyeBtn.setAttribute('aria-label', shown ? t('biz.hide') : t('biz.reveal'));
      },
    }, icon.eye(16));
    rowEl.appendChild(withTooltip(eyeBtn, t('biz.reveal')));
  }
  const copyBtn = el('button', {
    type: 'button',
    class: 'k-copy-btn',
    'aria-label': t('chat.copy'),
    onClick: async () => {
      if (await copyToClipboard(row.value)) toast(t('chat.copied'), 'ok', 1600);
    },
  }, icon.copy(16));
  rowEl.appendChild(withTooltip(copyBtn, t('chat.copy')));
  return rowEl;
}

function makeCaRow(caUrl) {
  const safe = safeUrl(caUrl);
  if (!safe) return null;
  return el('div', { class: 'cn-field-row' },
    el('span', { class: 'cn-field-label' }, fieldLabel('ca_url')),
    el('span', { class: 'cn-field-val' }, caUrl),
    el('a', {
      class: 'cn-ca-link',
      href: safe,
      download: 'ca.pem',
      rel: 'noopener',
    }, t('connect.downloadCa')),
  );
}

/**
 * Opens the Connect your application dialog above the current screen.
 * Returns `{ close, handleEvent, refreshLabels, setChannel }`.
 */
export function openConnectDialog({ initialChannel = 'whatsapp', onClose, onChannelChange } = {}) {
  const root = document.getElementById('modal-root') || document.body;
  const prevFocus = document.activeElement;

  let activeChannel = CHANNELS.includes(initialChannel) ? initialChannel : 'whatsapp';
  let data = null;
  let accountsByChannel = { whatsapp: [], messenger: [], instagram: [] };
  let selectedAccount = { whatsapp: '', messenger: '', instagram: '' };
  let drafts = { whatsapp: null, messenger: null, instagram: null };
  let statusByChannel = { whatsapp: null, messenger: null, instagram: null };
  let checkTimer = null;
  let checkSeq = 0;
  let busy = false;
  let closed = false;
  let lastTestResult = { whatsapp: null, messenger: null, instagram: null };
  let advancedOpen = false;

  const scrim = el('div', {
    class: 'cn-scrim',
    onClick: (ev) => { if (ev.target === scrim) close(); },
  });
  const aside = el('aside', { class: 'cn-aside' });
  const main = el('div', { class: 'cn-main' });
  const dlg = el('section', {
    class: 'cn-dlg',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': t('connect.title'),
  }, aside, main);
  scrim.appendChild(dlg);

  const onKey = (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      close();
      return;
    }
    if (ev.key !== 'Tab') return;
    const nodes = [...dlg.querySelectorAll(FOCUSABLE)].filter((n) => n.offsetParent !== null);
    if (!nodes.length) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
    else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
  };

  function close() {
    if (closed) return;
    closed = true;
    if (checkTimer) { clearTimeout(checkTimer); checkTimer = null; }
    document.removeEventListener('keydown', onKey, true);
    scrim.remove();
    if (prevFocus instanceof HTMLElement && prevFocus.isConnected) prevFocus.focus();
    onClose?.();
  }

  function channelViewFor(ch) {
    return data?.channels?.find((c) => c.channel === ch) || null;
  }

  function ensureDraft(ch) {
    const view = channelViewFor(ch);
    if (!drafts[ch]) {
      drafts[ch] = {
        callbackUrl: view?.callback_url || '',
        verifyToken: view?.verify_token || '',
      };
    }
    return drafts[ch];
  }

  function renderAside() {
    clear(aside);
    aside.appendChild(el('h2', {}, t('connect.title')));
    const list = el('div', { class: 'cn-ch-list' });
    for (const ch of CHANNELS) {
      const meta = CHANNEL_META[ch];
      const st = describeChannelState(channelViewFor(ch));
      const btn = el('button', {
        type: 'button',
        class: `cn-ch${ch === activeChannel ? ' k-on' : ''}`,
        'aria-current': ch === activeChannel ? 'true' : undefined,
        onClick: () => selectChannel(ch),
      },
      el('i', { class: `cn-ch-badge ${meta.badge}`, 'aria-hidden': 'true' }, channelIcon(ch)),
      el('span', { class: 'cn-ch-meta' },
        el('b', {}, t(meta.labelKey)),
        el('small', { class: st.failing ? 'cn-fail' : '' }, st.text),
      ));
      list.appendChild(btn);
    }
    aside.appendChild(list);
  }

  function renderStatusNode(ch) {
    const st = statusByChannel[ch];
    if (!st) return el('p', { class: 'cn-status cn-muted' });
    const cls = st.kind === 'error' ? 'cn-status cn-bad' : st.kind === 'muted' ? 'cn-status cn-muted' : 'cn-status';
    const dot = st.dot ? statusDot(st.dot) : null;
    return el('p', { class: cls, role: st.kind === 'error' ? 'alert' : 'status' }, dot, el('span', {}, st.text));
  }

  function renderCloseBtn() {
    dlg.querySelector('.cn-close')?.remove();
    const closeBtn = iconButton({
      icon: icon.close(16),
      label: t('chat.close'),
      ghost: true,
      onClick: close,
    });
    closeBtn.classList.add('cn-close');
    dlg.appendChild(closeBtn);
  }

  function renderMain() {
    clear(main);
    renderCloseBtn();

    if (!data) {
      main.appendChild(el('div', { class: 'cn-empty' }, t('connect.loading')));
      return;
    }

    const ch = activeChannel;
    const view = channelViewFor(ch);
    const accounts = accountsByChannel[ch] || [];

    if (accounts.length > 1) {
      const sel = el('select', {
        class: 'k-select',
        id: 'cn-account-select',
        'aria-label': t('connect.accountLabel'),
        onChange: (ev) => {
          selectedAccount[ch] = ev.target.value;
          drafts[ch] = null;
          statusByChannel[ch] = null;
          void loadConnect(ev.target.value);
        },
      }, ...accounts.map((a) => el('option', {
        value: a.id,
        selected: (selectedAccount[ch] || view?.account?.id) === a.id,
      }, a.name || a.handle || a.id)));
      main.appendChild(el('div', { class: 'cn-account' },
        el('label', { for: 'cn-account-select' }, t('connect.accountLabel')),
        sel,
      ));
    }

    if (!view || !view.account) {
      main.appendChild(el('div', { class: 'cn-empty' },
        t('connect.noAccount', { channel: t(CHANNEL_META[ch].labelKey) }),
      ));
      return;
    }

    const { primary, advanced, all } = splitStep1Rows(data, view);
    const fieldsBox = el('div', { class: 'cn-fields' }, ...primary.map(makeFieldRow));
    const hasAdvanced = advanced.length > 0 || Boolean(data.ca_url && safeUrl(data.ca_url));
    if (hasAdvanced) {
      const moreBody = el('div', { class: 'cn-more-body', hidden: !advancedOpen },
        ...advanced.map(makeFieldRow),
        data.ca_url ? makeCaRow(data.ca_url) : null,
      );
      const moreToggle = el('button', {
        type: 'button',
        class: `cn-more-toggle${advancedOpen ? ' k-open' : ''}`,
        'aria-expanded': advancedOpen ? 'true' : 'false',
        onClick: () => {
          advancedOpen = !advancedOpen;
          moreBody.hidden = !advancedOpen;
          moreToggle.classList.toggle('k-open', advancedOpen);
          moreToggle.setAttribute('aria-expanded', advancedOpen ? 'true' : 'false');
        },
      },
      el('span', { class: 'cn-more-caret', 'aria-hidden': 'true' }, icon.caretRight(12)),
      el('span', {}, t('connect.moreRow')),
      );
      fieldsBox.append(moreToggle, moreBody);
    }

    const copyAllBtn = el('button', {
      type: 'button',
      class: 'cn-copy-all',
      onClick: async () => {
        const text = formatCopyAllText(all);
        if (await copyToClipboard(text)) toast(t('connect.copiedAll'), 'ok', 1600);
      },
    }, t('connect.copyAll'));

    const step1 = el('div', { class: 'cn-step' },
      el('div', { class: 'cn-step-head' },
        el('span', { class: 'cn-step-num' }, '1'),
        el('h3', {}, t('connect.step1')),
        copyAllBtn,
      ),
      fieldsBox,
    );

    const draft = ensureDraft(ch);
    const cbInput = el('input', {
      id: 'cn-callback-url',
      type: 'url',
      class: 'k-input k-mono',
      placeholder: t('connect.callbackPlaceholder', { channel: ch }),
      value: draft.callbackUrl,
      autocomplete: 'off',
      onInput: (ev) => {
        draft.callbackUrl = ev.target.value;
        scheduleCheck(ch, draft.callbackUrl);
      },
    });
    const vtInput = el('input', {
      id: 'cn-verify-token',
      type: 'text',
      class: 'k-input k-mono',
      placeholder: t('connect.verifyPlaceholder'),
      value: draft.verifyToken,
      autocomplete: 'off',
      onInput: (ev) => {
        draft.verifyToken = ev.target.value;
      },
    });

    const onFormSubmit = (ev) => {
      ev.preventDefault();
      void submitConnect(ch);
    };

    const step2 = el('form', { class: 'cn-step', onSubmit: onFormSubmit },
      el('div', { class: 'cn-step-head cn-no-close' },
        el('span', { class: 'cn-step-num' }, '2'),
        el('h3', {}, t('connect.step2')),
      ),
      el('div', { class: 'cn-inputs' },
        el('div', { class: 'k-field' },
          el('label', { class: 'k-label', for: 'cn-callback-url' }, t('connect.callbackUrl')),
          cbInput,
        ),
        el('div', { class: 'k-field' },
          el('label', { class: 'k-label', for: 'cn-verify-token' }, t('connect.verifyToken')),
          vtInput,
        ),
      ),
    );

    const footLeft = el('div', { class: 'cn-foot-left' });
    if (view.connected) {
      footLeft.appendChild(button({
        label: t('connect.btnDisconnect'),
        variant: 'quiet',
        disabled: busy,
        onClick: () => { void handleDisconnect(ch); },
      }));
    }
    const footActions = el('div', { class: 'cn-actions' });
    if (view.connected || lastTestResult[ch]) {
      footActions.appendChild(button({
        label: t('connect.btnTest'),
        variant: 'quiet',
        disabled: busy,
        onClick: () => { void sendTestMessage(ch); },
      }));
    }
    const primaryLabel = busy
      ? (view.connected ? t('connect.btnSaving') : t('connect.btnConnecting'))
      : (view.connected ? t('connect.btnSave') : t('connect.btnConnect'));
    footActions.appendChild(button({
      label: primaryLabel,
      variant: 'main',
      disabled: busy,
      onClick: () => { void submitConnect(ch); },
    }));

    const foot = el('footer', { class: 'cn-foot' },
      renderStatusNode(ch),
      el('div', { class: 'cn-foot-bar' }, footLeft, footActions),
    );

    main.append(step1, step2, foot);
  }

  function render() {
    if (closed) return;
    renderAside();
    renderMain();
  }

  function selectChannel(ch) {
    if (!CHANNELS.includes(ch) || ch === activeChannel) return;
    activeChannel = ch;
    if (checkTimer) { clearTimeout(checkTimer); checkTimer = null; }
    render();
    onChannelChange?.(ch);
  }

  function scheduleCheck(ch, rawUrl) {
    if (checkTimer) { clearTimeout(checkTimer); checkTimer = null; }
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      statusByChannel[ch] = null;
      if (activeChannel === ch) renderMain();
      return;
    }
    const seq = ++checkSeq;
    statusByChannel[ch] = { kind: 'muted', dot: 'warn', text: t('connect.statusChecking') };
    if (activeChannel === ch) renderFootStatusOnly(ch);
    checkTimer = setTimeout(async () => {
      try {
        const res = await api.checkConnect(ch, trimmed);
        if (closed || seq !== checkSeq) return;
        if (res.reachable) {
          const text = res.http_status && res.http_status !== 200
            ? t('connect.statusReachableCode', { status: res.http_status, ms: res.duration_ms })
            : t('connect.statusReachable', { ms: res.duration_ms });
          statusByChannel[ch] = { kind: 'ok', dot: 'ok', text };
        } else {
          statusByChannel[ch] = { kind: 'error', dot: 'bad', text: t('connect.statusUnreachable') };
        }
      } catch (err) {
        if (closed || seq !== checkSeq) return;
        statusByChannel[ch] = { kind: 'error', dot: 'bad', text: connectErrorText(err) };
      }
      if (activeChannel === ch) renderFootStatusOnly(ch);
    }, CHECK_DEBOUNCE_MS);
  }

  function renderFootStatusOnly(ch) {
    const oldStatus = main.querySelector('.cn-status');
    if (oldStatus) oldStatus.replaceWith(renderStatusNode(ch));
  }

  async function submitConnect(ch) {
    const draft = ensureDraft(ch);
    const view = channelViewFor(ch);
    const wasConnected = Boolean(view?.connected);
    if (!draft.callbackUrl.trim()) {
      statusByChannel[ch] = { kind: 'error', dot: 'bad', text: t('connect.err.invalid_url') };
      renderFootStatusOnly(ch);
      return;
    }
    if (checkTimer) { clearTimeout(checkTimer); checkTimer = null; }
    checkSeq += 1;
    busy = true;
    render();
    try {
      const payload = {
        callback_url: draft.callbackUrl.trim(),
        verify_token: draft.verifyToken,
      };
      const acct = selectedAccount[ch] || view?.account?.id;
      if (acct) payload.account = acct;
      const res = await api.connectChannel(ch, payload);
      lastTestResult[ch] = 'ready';
      statusByChannel[ch] = {
        kind: 'ok',
        dot: 'ok',
        text: t(wasConnected ? 'connect.statusSavedMs' : 'connect.statusConnectedMs', { ms: res.duration_ms }),
      };
      await loadConnect(acct, true);
    } catch (err) {
      statusByChannel[ch] = { kind: 'error', dot: 'bad', text: connectErrorText(err) };
    } finally {
      busy = false;
      render();
    }
  }

  async function handleDisconnect(ch) {
    const ok = await confirm({
      title: t('connect.disconnectTitle', { channel: t(CHANNEL_META[ch].labelKey) }),
      message: t('connect.disconnectMessage'),
      confirmLabel: t('connect.btnDisconnect'),
      cancelLabel: t('chat.cancel'),
      danger: true,
    });
    // confirm() replaced modal-root, so re-mount our dialog before continuing
    mountScrim();
    if (!ok) return;
    busy = true;
    render();
    try {
      const view = channelViewFor(ch);
      const acct = selectedAccount[ch] || view?.account?.id;
      await api.disconnectChannel(ch, acct);
      lastTestResult[ch] = null;
      statusByChannel[ch] = { kind: 'muted', dot: 'no', text: t('connect.statusDisconnected') };
      await loadConnect(acct, true);
    } catch (err) {
      statusByChannel[ch] = { kind: 'error', dot: 'bad', text: connectErrorText(err) };
    } finally {
      busy = false;
      render();
    }
  }

  async function sendTestMessage(ch) {
    const view = channelViewFor(ch);
    const business = view?.account?.id;
    if (!business) return;
    busy = true;
    render();
    try {
      const contactsRes = await api.listContacts(ch, undefined, 1);
      const first = contactsRes?.data?.[0];
      if (!first) {
        statusByChannel[ch] = { kind: 'error', dot: 'bad', text: t('connect.testNoContact') };
        return;
      }
      const before = Date.now();
      await api.sendMessage(ch, business, first.id, { type: 'text', text: t('connect.testText') });
      const whRes = await api.listWebhooks(20).catch(() => null);
      const delivered = Array.isArray(whRes?.data)
        ? whRes.data.find((d) =>
          d.object === CHANNEL_META[ch].object
          && (d.createdAt >= before - 500 || d.updatedAt >= before - 500))
        : null;
      const name = first.name || first.handle || first.id;
      if (delivered && typeof delivered.httpStatus === 'number' && delivered.httpStatus >= 200 && delivered.httpStatus < 300) {
        statusByChannel[ch] = { kind: 'ok', dot: 'ok', text: t('connect.testSent', { name, status: delivered.httpStatus }) };
      } else if (delivered && delivered.httpStatus) {
        statusByChannel[ch] = { kind: 'error', dot: 'bad', text: t('connect.stateFailing', { status: delivered.httpStatus }) };
      } else {
        statusByChannel[ch] = { kind: 'muted', dot: 'warn', text: t('connect.testNotArrived', { name }) };
      }
      await loadConnect(selectedAccount[ch] || business, true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      statusByChannel[ch] = { kind: 'error', dot: 'bad', text: t('connect.testFailed', { msg }) };
    } finally {
      busy = false;
      render();
    }
  }

  async function loadAccounts() {
    const results = await Promise.all(CHANNELS.map((ch) => api.listBusinesses(ch).catch(() => null)));
    CHANNELS.forEach((ch, idx) => {
      const list = Array.isArray(results[idx]?.data) ? results[idx].data : [];
      accountsByChannel[ch] = list;
    });
  }

  async function loadConnect(account, preserveStatus = false) {
    try {
      const next = await api.getConnect(account || undefined);
      data = next;
      if (!preserveStatus) {
        for (const chView of next.channels || []) {
          if (!drafts[chView.channel]) {
            drafts[chView.channel] = {
              callbackUrl: chView.callback_url || '',
              verifyToken: chView.verify_token || '',
            };
          }
        }
      }
      render();
    } catch (err) {
      clear(main);
      main.appendChild(el('div', { class: 'cn-empty', role: 'alert' },
        err instanceof Error ? err.message : t('connect.loadFailed'),
      ));
    }
  }

  function mountScrim() {
    clear(root);
    root.appendChild(scrim);
    document.addEventListener('keydown', onKey, true);
  }

  mountScrim();
  render();
  const focusTarget = dlg.querySelector(FOCUSABLE);
  if (focusTarget instanceof HTMLElement) focusTarget.focus();

  void Promise.all([loadAccounts(), loadConnect()]).then(() => render());

  return {
    close,
    setChannel(ch) {
      if (CHANNELS.includes(ch) && ch !== activeChannel) {
        activeChannel = ch;
        render();
      }
    },
    handleEvent(ev) {
      if (ev?.type === 'connect.changed' || ev?.type === 'webhook.delivered') {
        void loadConnect(selectedAccount[activeChannel] || undefined, true);
      }
    },
    refreshLabels: render,
  };
}
