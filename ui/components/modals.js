// Thin wrappers over kit.js dialogs/toasts for existing phone & view modals.
import { el, safeUrl } from '../lib/dom.js';
import { t } from '../i18n/index.js';
import { api } from '../lib/api.js';
import { button, closeKitModal, dialog, field, input, keyValue, toast } from './kit.js';

export const closeModal = closeKitModal;
export const showToast = toast;

export function openNewCustomerModal(onCreate) {
  const nameInput = input({ placeholder: 'Deniz Arslan', id: 'new-cust-name' });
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
      await onCreate({ name, handle: handleInput.value.trim() || undefined });
      dlg.close();
    } catch (err) {
      errLine.textContent = err instanceof Error ? err.message : String(err);
      errLine.hidden = false;
    }
  };

  const form = el('form', { class: 'k-field', style: { gap: '12px' }, onSubmit: submit },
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

export function openLocationModal(onSubmit) {
  const nameIn = input({ value: 'Harbor Cafe', id: 'loc-name' });
  const addrIn = input({ value: '14 Market St', id: 'loc-addr' });
  const latIn = input({ type: 'number', value: '41.0082', id: 'loc-lat' });
  latIn.step = 'any';
  const lngIn = input({ type: 'number', value: '28.9784', id: 'loc-lng' });
  lngIn.step = 'any';
  let dlg;

  const submit = async (ev) => {
    ev?.preventDefault();
    await onSubmit({
      name: nameIn.value.trim(),
      address: addrIn.value.trim(),
      latitude: Number(latIn.value) || 0,
      longitude: Number(lngIn.value) || 0,
    });
    dlg.close();
  };

  const form = el('form', { class: 'k-field', style: { gap: '12px' }, onSubmit: submit },
    field({ label: t('modal.location.name'), htmlFor: 'loc-name', control: nameIn }),
    field({ label: t('modal.location.address'), htmlFor: 'loc-addr', control: addrIn }),
    el('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' } },
      field({ label: t('modal.location.lat'), htmlFor: 'loc-lat', control: latIn }),
      field({ label: t('modal.location.lng'), htmlFor: 'loc-lng', control: lngIn }),
    ),
  );
  dlg = dialog({
    title: t('modal.location.title'),
    body: form,
    footer: [
      button({ label: t('chat.cancel'), onClick: () => dlg.close() }),
      button({ label: t('chat.send'), variant: 'main', onClick: submit }),
    ],
  });
}

export function openContactModal(onSubmit) {
  const nameIn = input({ value: 'Mert Kaya', id: 'cnt-name' });
  const phoneIn = input({ value: '+1 555 019 4410', id: 'cnt-phone' });
  let dlg;

  const submit = async (ev) => {
    ev?.preventDefault();
    if (!nameIn.value.trim()) return;
    await onSubmit({
      name: { formatted_name: nameIn.value.trim(), first_name: nameIn.value.trim().split(' ')[0] },
      phones: [{ phone: phoneIn.value.trim(), type: 'CELL' }],
    });
    dlg.close();
  };

  const form = el('form', { class: 'k-field', style: { gap: '12px' }, onSubmit: submit },
    field({ label: t('modal.contact.name'), htmlFor: 'cnt-name', control: nameIn }),
    field({ label: t('modal.contact.phone'), htmlFor: 'cnt-phone', control: phoneIn }),
  );
  dlg = dialog({
    title: t('modal.contact.title'),
    body: form,
    footer: [
      button({ label: t('chat.cancel'), onClick: () => dlg.close() }),
      button({ label: t('chat.send'), variant: 'main', onClick: submit }),
    ],
  });
}

export async function openServerAddressesModal() {
  const origin = typeof location !== 'undefined' ? location.origin : '';
  const body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } });
  const dlg = dialog({
    title: t('server.addressesTitle'),
    body,
    footer: [button({ label: t('chat.close'), onClick: () => dlg.close() })],
  });
  const renderRows = (info) => {
    const entries = [{ key: t('server.addr.screen'), value: origin, copy: true }];
    if (info?.graph_url) {
      const isHttps = String(info.graph_url).startsWith('https://');
      entries.push({
        key: t(isHttps ? 'server.addr.graphHttps' : 'server.addr.graphHttp'),
        value: info.graph_url,
        copy: true,
      });
    }
    if (info?.graph_http_url && info.graph_http_url !== info.graph_url) {
      entries.push({ key: t('server.addr.graphHttp'), value: info.graph_http_url, copy: true });
    }
    entries.push({ key: t('server.addr.control'), value: `${origin}/_sim`, copy: true });
    if (info?.ca_url) {
      entries.push({ key: t('server.addr.ca'), value: info.ca_url, copy: true });
    }
    body.replaceChildren(keyValue(entries));
  };
  renderRows(null);
  try {
    const info = await api.getConnect();
    renderRows(info);
  } catch {
    renderRows(null);
  }
}

export function openLightbox(src, caption) {
  const safe = safeUrl(src);
  if (!safe) return;
  const node = el('div', { class: 'lightbox-content' },
    el('img', { class: 'lightbox-img', src: safe, alt: caption || '' }),
    caption ? el('div', { class: 'lightbox-caption' }, caption) : null,
    button({ label: t('chat.close'), size: 'sm', onClick: closeModal }),
  );
  const root = document.getElementById('modal-root');
  if (!root) return;
  root.replaceChildren(el('div', { class: 'k-scrim', onClick: (ev) => { if (ev.target === ev.currentTarget) closeModal(); } }, node));
}
