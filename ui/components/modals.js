// Dialogs (new customer, location, contact), full-view image lightbox, and toast queue.
import { clear, el, safeUrl } from '../lib/dom.js';
import { t } from '../i18n/index.js';
import { icon } from './icons.js';

const modalRoot = () => document.getElementById('modal-root');
const toastRoot = () => document.getElementById('toast-root');

export function closeModal() {
  const root = modalRoot();
  if (root) clear(root);
}

let toastTimer = null;

export function showToast(message, kind = 'info', durationMs = 2800) {
  const root = toastRoot();
  if (!root) return;
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  clear(root);
  const node = el('div', {
    class: `toast${kind === 'error' ? ' error' : kind === 'ok' ? ' ok' : ''}`,
    role: kind === 'error' ? 'alert' : 'status',
  }, message);
  root.appendChild(node);
  toastTimer = setTimeout(() => {
    node.remove();
    toastTimer = null;
  }, durationMs);
}

function openModal(panel) {
  const root = modalRoot();
  if (!root) return;
  clear(root);
  const backdrop = el('div', {
    class: 'modal-backdrop',
    onClick: (ev) => {
      if (ev.target === backdrop) closeModal();
    },
  }, panel);
  root.appendChild(backdrop);
}

export function openNewCustomerModal(onCreate) {
  const nameInput = el('input', { type: 'text', class: 'input', placeholder: 'Deniz Arslan', autofocus: true });
  const handleInput = el('input', { type: 'text', class: 'input', placeholder: '+1 555 014 2890' });
  const errLine = el('div', { class: 'msg-error-bar', hidden: true });

  const submit = async (ev) => {
    ev.preventDefault();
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
      closeModal();
    } catch (err) {
      errLine.textContent = err instanceof Error ? err.message : String(err);
      errLine.hidden = false;
    }
  };

  const form = el('form', { class: 'modal-panel', onSubmit: submit },
    el('div', { class: 'modal-header' },
      el('h3', { class: 'modal-title' }, t('modal.newCustomer.title')),
      el('button', { type: 'button', class: 'icon-btn', 'aria-label': t('chat.close'), onClick: closeModal }, icon.close(16)),
    ),
    el('div', { class: 'modal-body' },
      el('label', { class: 'field-label' }, t('modal.newCustomer.name'), nameInput),
      el('label', { class: 'field-label' }, t('modal.newCustomer.handle'), handleInput),
      errLine,
    ),
    el('div', { class: 'modal-footer' },
      el('button', { type: 'button', class: 'btn', onClick: closeModal }, t('chat.cancel')),
      el('button', { type: 'submit', class: 'btn btn-primary' }, t('chat.create')),
    ),
  );
  openModal(form);
  nameInput.focus();
}

export function openLocationModal(onSubmit) {
  const nameIn = el('input', { type: 'text', class: 'input', value: 'Harbor Cafe' });
  const addrIn = el('input', { type: 'text', class: 'input', value: '14 Market St' });
  const latIn = el('input', { type: 'number', step: 'any', class: 'input tabular', value: '41.0082' });
  const lngIn = el('input', { type: 'number', step: 'any', class: 'input tabular', value: '28.9784' });

  const form = el('form', {
    class: 'modal-panel',
    onSubmit: async (ev) => {
      ev.preventDefault();
      await onSubmit({
        name: nameIn.value.trim(),
        address: addrIn.value.trim(),
        latitude: Number(latIn.value) || 0,
        longitude: Number(lngIn.value) || 0,
      });
      closeModal();
    },
  },
    el('div', { class: 'modal-header' },
      el('h3', { class: 'modal-title' }, t('modal.location.title')),
      el('button', { type: 'button', class: 'icon-btn', 'aria-label': t('chat.close'), onClick: closeModal }, icon.close(16)),
    ),
    el('div', { class: 'modal-body' },
      el('label', { class: 'field-label' }, t('modal.location.name'), nameIn),
      el('label', { class: 'field-label' }, t('modal.location.address'), addrIn),
      el('div', { class: 'form-grid' },
        el('label', { class: 'field-label' }, t('modal.location.lat'), latIn),
        el('label', { class: 'field-label' }, t('modal.location.lng'), lngIn),
      ),
    ),
    el('div', { class: 'modal-footer' },
      el('button', { type: 'button', class: 'btn', onClick: closeModal }, t('chat.cancel')),
      el('button', { type: 'submit', class: 'btn btn-primary' }, t('chat.send')),
    ),
  );
  openModal(form);
  nameIn.focus();
}

export function openContactModal(onSubmit) {
  const nameIn = el('input', { type: 'text', class: 'input', value: 'Mert Kaya' });
  const phoneIn = el('input', { type: 'text', class: 'input tabular', value: '+1 555 019 4410' });

  const form = el('form', {
    class: 'modal-panel',
    onSubmit: async (ev) => {
      ev.preventDefault();
      if (!nameIn.value.trim()) return;
      await onSubmit({
        name: { formatted_name: nameIn.value.trim(), first_name: nameIn.value.trim().split(' ')[0] },
        phones: [{ phone: phoneIn.value.trim(), type: 'CELL' }],
      });
      closeModal();
    },
  },
    el('div', { class: 'modal-header' },
      el('h3', { class: 'modal-title' }, t('modal.contact.title')),
      el('button', { type: 'button', class: 'icon-btn', 'aria-label': t('chat.close'), onClick: closeModal }, icon.close(16)),
    ),
    el('div', { class: 'modal-body' },
      el('label', { class: 'field-label' }, t('modal.contact.name'), nameIn),
      el('label', { class: 'field-label' }, t('modal.contact.phone'), phoneIn),
    ),
    el('div', { class: 'modal-footer' },
      el('button', { type: 'button', class: 'btn', onClick: closeModal }, t('chat.cancel')),
      el('button', { type: 'submit', class: 'btn btn-primary' }, t('chat.send')),
    ),
  );
  openModal(form);
  nameIn.focus();
}

export function openLightbox(src, caption) {
  const safe = safeUrl(src);
  if (!safe) return;
  openModal(el('div', { class: 'lightbox-content' },
    el('img', { class: 'lightbox-img', src: safe, alt: caption || '' }),
    caption ? el('div', { class: 'lightbox-caption' }, caption) : null,
    el('button', { type: 'button', class: 'btn btn-sm', onClick: closeModal }, t('chat.close')),
  ));
}
