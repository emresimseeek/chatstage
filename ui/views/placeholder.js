// Honest "not ready" placeholder views for Business and Ads.
import { clear, el } from '../lib/dom.js';
import { t } from '../i18n/index.js';

export function createPlaceholderView(kind) {
  const root = el('div', { class: 'full-view' });
  const header = el('div', { class: 'pane-header' });
  const wrap = el('div', { class: 'placeholder-wrap' });
  root.append(header, wrap);

  function render() {
    clear(header);
    header.appendChild(el('h2', { class: 'pane-title' }, t(`nav.${kind}`)));
    clear(wrap);
    wrap.appendChild(el('div', { class: 'placeholder-box' },
      el('h2', {}, t(`placeholder.${kind}.title`)),
      el('p', {}, t(`placeholder.${kind}.body`)),
      el('div', { class: 'placeholder-actions' },
        el('a', { class: 'btn btn-primary btn-sm', href: '#/phone' }, t('placeholder.openPhone')),
        el('a', { class: 'btn btn-sm', href: '#/webhooks' }, t('placeholder.openWebhooks')),
      ),
    ));
  }

  render();

  return {
    el: root,
    mount() { render(); },
    handleEvent() {},
    refreshLabels: render,
  };
}
