// Sign-in screen (logo, one password field, one button, error under field) and server settings dialog.
import { api } from './lib/api.js';
import { clear, el } from './lib/dom.js';
import { getLang } from './i18n/index.js';
import { icon } from './components/icons.js';
import { button, dialog, field, input, keyValue, toast } from './components/kit.js';

const COPY = {
  en: {
    password: 'Password',
    signIn: 'Sign in',
    signingIn: 'Signing in…',
    settingsTitle: 'Server settings',
    appSection: 'App credentials & tokens',
    idsSection: 'Channel & account IDs',
    phoneNumberId: 'Phone Number ID',
    wabaId: 'WABA ID',
    pageId: 'Page ID',
    instagramId: 'Instagram Account ID',
    appId: 'App ID',
    appSecret: 'App Secret',
    userToken: 'User Token',
    pageToken: 'Page Token',
    systemToken: 'System Token',
    renew: 'Renew secrets',
    renewConfirm: 'Confirm renew',
    renewed: 'App secret and seed tokens renewed.',
    backup: 'Create backup',
    backupOk: 'Backup written: ',
    logout: 'Sign out',
  },
  tr: {
    password: 'Parola',
    signIn: 'Giriş yap',
    signingIn: 'Giriş yapılıyor…',
    settingsTitle: 'Server ayarları',
    appSection: 'App bilgileri ve token değerleri',
    idsSection: 'Kanal ve hesap ID değerleri',
    phoneNumberId: 'Phone Number ID',
    wabaId: 'WABA ID',
    pageId: 'Page ID',
    instagramId: 'Instagram Account ID',
    appId: 'App ID',
    appSecret: 'App Secret',
    userToken: 'User Token',
    pageToken: 'Page Token',
    systemToken: 'System Token',
    renew: 'Secret yenile',
    renewConfirm: 'Yenilemeyi onayla',
    renewed: 'App secret ve seed token değerleri yenilendi.',
    backup: 'Backup al',
    backupOk: 'Backup oluşturuldu: ',
    logout: 'Çıkış yap',
  },
};

function label(key) {
  const dict = getLang() === 'tr' ? COPY.tr : COPY.en;
  return dict[key] || COPY.en[key] || key;
}

export function mountLoginScreen(container, { onAuthenticated }) {
  clear(container);
  const pwInput = input({
    type: 'password',
    id: 'sim-login-password',
    autocomplete: 'current-password',
    required: true,
    placeholder: label('password'),
  });
  const errBox = el('div', { class: 'login-error', hidden: true, role: 'alert' });
  const submitBtn = button({ label: label('signIn'), variant: 'main', type: 'submit' });
  submitBtn.style.width = '100%';

  const form = el('form', { class: 'login-form' },
    field({ label: label('password'), htmlFor: 'sim-login-password', control: pwInput }),
    errBox,
    submitBtn,
  );

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    errBox.hidden = true;
    submitBtn.disabled = true;
    submitBtn.textContent = label('signingIn');
    try {
      await api.login(pwInput.value);
      pwInput.value = '';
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
      el('div', { class: 'login-brand', 'aria-label': 'chatstage' }, icon.brand(34)),
      form,
    ),
  );
  container.appendChild(shell);
  pwInput.focus();
}

export function createServerSettingsButton({ mode, onLogout }) {
  return button({
    label: label('settingsTitle'),
    onClick: () => { void openServerSettingsModal({ mode, onLogout }); },
  });
}

function collectAccountEntries(biz) {
  const entries = [];
  const wa = biz.whatsapp?.[0];
  if (wa?.id) {
    entries.push({ key: label('phoneNumberId'), value: wa.id, copy: true });
    if (wa.waba_id) entries.push({ key: label('wabaId'), value: wa.waba_id, copy: true });
  }
  const page = biz.messenger?.[0];
  if (page?.id) entries.push({ key: label('pageId'), value: page.id, copy: true });
  const ig = biz.instagram?.[0];
  if (ig?.id) entries.push({ key: label('instagramId'), value: ig.id, copy: true });
  return entries;
}

export async function openServerSettingsModal({ mode, onLogout }) {
  const body = el('div', { class: 'secret-body' });
  let confirmRenew = false;
  let cachedBiz = { whatsapp: [], messenger: [], instagram: [] };
  let dlg;

  const renewBtn = button({ label: label('renew'), size: 'sm' });
  const backupBtn = button({ label: label('backup'), size: 'sm' });
  const logoutBtn = button({ label: label('logout'), variant: 'danger', size: 'sm' });
  if (mode !== 'server') {
    renewBtn.hidden = true;
    logoutBtn.hidden = true;
  }

  function renderSecrets(data, biz) {
    clear(body);
    body.append(
      el('div', { class: 'secret-section' },
        el('div', { class: 'secret-section-title' }, label('appSection')),
        keyValue([
          { key: label('appId'), value: data.appId, copy: true },
          { key: label('appSecret'), value: data.appSecret, secret: true },
          { key: label('userToken'), value: data.tokens?.user || '', secret: true },
          { key: label('pageToken'), value: data.tokens?.page || '', secret: true },
          { key: label('systemToken'), value: data.tokens?.system || '', secret: true },
        ]),
      ),
    );
    const accounts = collectAccountEntries(biz);
    if (accounts.length > 0) {
      body.append(
        el('div', { class: 'secret-section' },
          el('div', { class: 'secret-section-title' }, label('idsSection')),
          keyValue(accounts),
        ),
      );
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
      toast(label('renewed'), 'ok');
      renderSecrets(next, cachedBiz);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Renew failed', 'error');
    }
  });

  backupBtn.addEventListener('click', async () => {
    try {
      const res = await api.createBackup();
      toast(`${label('backupOk')}${res.filename} (${res.sizeBytes} B)`, 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Backup failed', 'error');
    }
  });

  logoutBtn.addEventListener('click', async () => {
    try { await api.logout(); } catch { /* ignore */ }
    dlg.close();
    onLogout?.();
  });

  dlg = dialog({
    title: label('settingsTitle'),
    body,
    wide: true,
    footer: [
      el('div', { style: { display: 'flex', gap: '8px', marginRight: 'auto' } }, renewBtn, backupBtn),
      logoutBtn,
    ],
  });

  try {
    const [secrets, wa, ms, ig] = await Promise.all([
      api.getSecrets(),
      api.listBusinesses('whatsapp').catch(() => null),
      api.listBusinesses('messenger').catch(() => null),
      api.listBusinesses('instagram').catch(() => null),
    ]);
    cachedBiz = {
      whatsapp: Array.isArray(wa?.data) ? wa.data : [],
      messenger: Array.isArray(ms?.data) ? ms.data : [],
      instagram: Array.isArray(ig?.data) ? ig.data : [],
    };
    renderSecrets(secrets, cachedBiz);
  } catch (err) {
    body.appendChild(el('div', { class: 'login-error', role: 'alert' }, err instanceof Error ? err.message : 'Failed to load secrets'));
  }
}
