// Server-mode login screen and settings modal (secrets, renew, backup, logout).
import { api } from './lib/api.js';
import { clear, el } from './lib/dom.js';
import { getLang } from './i18n/index.js';
import { icon } from './components/icons.js';

const COPY = {
  en: {
    subtitle: 'Enter administrator password to continue.',
    password: 'Password',
    signIn: 'Sign in',
    signingIn: 'Signing in…',
    settingsBtn: 'Server',
    settingsTitle: 'Server settings & secrets',
    close: 'Close',
    appId: 'App ID',
    appSecret: 'App Secret',
    userToken: 'User Token',
    pageToken: 'Page Token',
    systemToken: 'System Token',
    reveal: 'Show',
    hide: 'Hide',
    copy: 'Copy',
    copied: 'Copied',
    renew: 'Renew secrets',
    renewConfirm: 'Confirm renew',
    renewed: 'App secret and seed tokens renewed.',
    backup: 'Create backup',
    backupOk: 'Backup written: ',
    logout: 'Sign out',
    localHint: 'Local mode uses fixed visible seed secrets.',
    serverHint: 'Server secrets are random, stored in SQLite and kept across reset.',
  },
  tr: {
    subtitle: 'Devam etmek için yönetici parolasını girin.',
    password: 'Password',
    signIn: 'Giriş yap',
    signingIn: 'Giriş yapılıyor…',
    settingsBtn: 'Server',
    settingsTitle: 'Server ayarları ve secret değerleri',
    close: 'Kapat',
    appId: 'App ID',
    appSecret: 'App Secret',
    userToken: 'User Token',
    pageToken: 'Page Token',
    systemToken: 'System Token',
    reveal: 'Göster',
    hide: 'Gizle',
    copy: 'Kopyala',
    copied: 'Kopyalandı',
    renew: 'Secret yenile',
    renewConfirm: 'Yenilemeyi onayla',
    renewed: 'App secret ve seed token değerleri yenilendi.',
    backup: 'Backup al',
    backupOk: 'Backup oluşturuldu: ',
    logout: 'Çıkış yap',
    localHint: 'Local mode sabit seed secret değerlerini kullanır.',
    serverHint: 'Server secret değerleri random üretilir, SQLite içinde tutulur ve reset sonrası korunur.',
  },
};

function label(key) {
  const dict = getLang() === 'tr' ? COPY.tr : COPY.en;
  return dict[key] || COPY.en[key] || key;
}

export function mountLoginScreen(container, { onAuthenticated }) {
  clear(container);
  const input = el('input', {
    type: 'password',
    class: 'input',
    autocomplete: 'current-password',
    required: true,
    id: 'sim-login-password',
  });
  const errBox = el('div', { class: 'login-error', hidden: true, role: 'alert' });
  const submitBtn = el('button', { type: 'submit', class: 'btn btn-primary' }, label('signIn'));

  const form = el('form', { class: 'login-form' },
    el('label', { class: 'login-label', for: 'sim-login-password' }, label('password')),
    input,
    errBox,
    submitBtn,
  );

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    errBox.hidden = true;
    submitBtn.disabled = true;
    submitBtn.textContent = label('signingIn');
    try {
      await api.login(input.value);
      input.value = '';
      onAuthenticated();
    } catch (err) {
      errBox.textContent = err instanceof Error ? err.message : 'Login failed';
      errBox.hidden = false;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = label('signIn');
    }
  });

  const shell = el('div', { class: 'login-shell' },
    el('div', { class: 'login-card' },
      el('div', { class: 'login-head' },
        el('div', { class: 'login-brand', 'aria-hidden': 'true' }, icon.brand(22)),
        el('div', {},
          el('h1', { class: 'login-title' }, 'chatstage'),
          el('p', { class: 'login-sub' }, label('subtitle')),
        ),
      ),
      form,
    ),
  );
  container.appendChild(shell);
  input.focus();
}

export function createServerSettingsButton({ mode, onLogout }) {
  return el('button', {
    type: 'button',
    class: 'server-fab',
    onClick: () => { void openServerSettingsModal({ mode, onLogout }); },
  }, label('settingsBtn'));
}

export async function openServerSettingsModal({ mode, onLogout }) {
  const existing = document.getElementById('sim-secret-modal');
  if (existing) existing.remove();

  const body = el('div', { class: 'secret-body' });
  const statusBox = el('div', { class: 'login-ok', hidden: true });
  const errBox = el('div', { class: 'login-error', hidden: true });
  let confirmRenew = false;

  const backdrop = el('div', { class: 'secret-backdrop', id: 'sim-secret-modal' });
  const close = () => backdrop.remove();
  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop) close();
  });

  const renewBtn = el('button', { type: 'button', class: 'btn btn-sm' }, label('renew'));
  const backupBtn = el('button', { type: 'button', class: 'btn btn-sm' }, label('backup'));
  const logoutBtn = el('button', { type: 'button', class: 'btn btn-sm' }, label('logout'));
  if (mode !== 'server') {
    renewBtn.hidden = true;
    logoutBtn.hidden = true;
  }

  function setStatus(msg, isError = false) {
    statusBox.hidden = isError || !msg;
    errBox.hidden = !isError || !msg;
    if (isError) errBox.textContent = msg;
    else statusBox.textContent = msg;
  }

  function renderSecrets(data) {
    clear(body);
    body.append(
      el('p', { class: 'login-sub' }, data.mode === 'server' ? label('serverHint') : label('localHint')),
      statusBox,
      errBox,
    );
    const rows = [
      [label('appId'), data.appId, false],
      [label('appSecret'), data.appSecret, true],
      [label('userToken'), data.tokens?.user || '', true],
      [label('pageToken'), data.tokens?.page || '', true],
      [label('systemToken'), data.tokens?.system || '', true],
    ];
    for (const [title, val, secret] of rows) {
      let revealed = !secret;
      const valEl = el('div', { class: 'secret-value' }, revealed ? val : '••••••••••••••••••••');
      const copyBtn = el('button', { type: 'button', class: 'btn btn-sm' }, label('copy'));
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(val);
          copyBtn.textContent = label('copied');
          setTimeout(() => { copyBtn.textContent = label('copy'); }, 1200);
        } catch { /* ignore */ }
      });
      const rowActions = el('div', { class: 'secret-value-row' }, valEl);
      if (secret) {
        const toggleBtn = el('button', { type: 'button', class: 'btn btn-sm' }, label('reveal'));
        toggleBtn.addEventListener('click', () => {
          revealed = !revealed;
          valEl.textContent = revealed ? val : '••••••••••••••••••••';
          toggleBtn.textContent = revealed ? label('hide') : label('reveal');
        });
        rowActions.appendChild(toggleBtn);
      }
      rowActions.appendChild(copyBtn);
      body.appendChild(el('div', { class: 'secret-row' }, el('span', { class: 'login-label' }, title), rowActions));
    }
  }

  renewBtn.addEventListener('click', async () => {
    if (!confirmRenew) {
      confirmRenew = true;
      renewBtn.textContent = label('renewConfirm');
      return;
    }
    confirmRenew = false;
    renewBtn.textContent = label('renew');
    try {
      const next = await api.renewSecrets();
      setStatus(label('renewed'));
      renderSecrets(next);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Renew failed', true);
    }
  });

  backupBtn.addEventListener('click', async () => {
    try {
      const res = await api.createBackup();
      setStatus(`${label('backupOk')}${res.filename} (${res.sizeBytes} B)`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Backup failed', true);
    }
  });

  logoutBtn.addEventListener('click', async () => {
    try { await api.logout(); } catch { /* ignore */ }
    close();
    onLogout?.();
  });

  const modal = el('div', { class: 'secret-modal', role: 'dialog', 'aria-modal': 'true' },
    el('div', { class: 'secret-head' },
      el('h2', {}, label('settingsTitle')),
      el('button', { type: 'button', class: 'btn btn-sm', onClick: close }, label('close')),
    ),
    body,
    el('div', { class: 'secret-foot' },
      el('div', { class: 'secret-actions' }, renewBtn, backupBtn),
      logoutBtn,
    ),
  );
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);

  try {
    renderSecrets(await api.getSecrets());
  } catch (err) {
    setStatus(err instanceof Error ? err.message : 'Failed to load secrets', true);
    body.appendChild(errBox);
  }
}
