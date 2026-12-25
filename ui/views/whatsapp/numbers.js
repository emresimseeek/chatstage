// WhatsApp Manager Numbers: list left, detail right with clear sections.
import { api } from '../../lib/api.js';
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { graphErrorBox } from '../../components/controls.js';
import { icon } from '../../components/icons.js';
import {
  button, copyValue, emptyState, head, iconButton, listRow,
  panel, split, statusDot, toast, toggle,
} from '../../components/kit.js';
import {
  buildSelect, HEALTH_STATES, healthLabel, LIMIT_TIERS,
  PHONE_STATUSES, QUALITY_LEVELS, rawJsonFold, statusInline, waCtrl,
} from './helpers.js';
import { waLabel, waQualityLabel } from './labels.js';
import { renderAutomationTab, renderBlockedTab, renderCallingTab, renderProfileTab, renderQrTab } from './numbers-tabs.js';

function numStatusDot(status) {
  const s = String(status || 'CONNECTED').toUpperCase();
  if (s === 'DISCONNECTED' || s === 'BANNED' || s === 'RESTRICTED') return statusDot('bad');
  if (s === 'FLAGGED' || s === 'PENDING') return statusDot('warn');
  return statusDot('ok');
}

export function renderNumbersView({ wabaId, appId, phones, selectedId, onSelect, onReload }) {
  const listPanel = panel({ surface: 'list', className: 'wa-fill' });
  const listScroll = el('div', { class: 'k-list' });
  const detailPanel = panel({ className: 'wa-fill' });
  const root = split(listPanel, detailPanel);

  let adding = false;
  let curId = selectedId || phones[0]?.id || '';
  let liveState = null;
  let editingStep = '';

  listPanel.append(
    head({
      title: t('wa.tab.numbers'),
      actions: [iconButton({ icon: icon.plus(16), label: t('wa.num.add'), onClick: () => { adding = true; drawDetail(); } })],
    }),
    listScroll,
  );

  const drawList = () => {
    clear(listScroll);
    if (phones.length === 0) {
      listScroll.appendChild(emptyState({
        message: t('wa.num.empty'),
        action: button({ label: t('wa.num.add'), variant: 'main', onClick: () => { adding = true; drawDetail(); } }),
      }));
      return;
    }
    for (const p of phones) {
      const f = p.fields || {};
      listScroll.appendChild(listRow({
        lead: numStatusDot(f.status),
        title: f.display_phone_number || p.id,
        subtitle: f.verified_name || p.id,
        active: !adding && p.id === curId,
        onClick: () => { adding = false; editingStep = ''; curId = p.id; onSelect(p.id); drawList(); void loadAndDraw(); },
      }));
    }
  };

  const drawAddForm = () => {
    const numIn = el('input', { type: 'text', class: 'k-input k-mono', placeholder: '+1 555 019 9988' });
    const nameIn = el('input', { type: 'text', class: 'k-input', placeholder: 'Example Support' });
    const ccIn = el('input', { type: 'text', class: 'k-input k-mono', value: 'US', maxlength: 2 });
    const errHost = el('div', { class: 'wa-err-slot', hidden: true });
    const scroll = el('div', { class: 'wa-detail-scroll' },
      el('div', { class: 'wa-detail-inner', style: { paddingTop: '16px' } },
        errHost,
        el('div', { class: 'wa-grid-3' },
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.phone')), numIn),
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.verifiedName')), nameIn),
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.country')), ccIn),
        ),
      ),
    );
    detailPanel.append(
      head({ title: t('wa.num.newTitle'), ruled: true }),
      scroll,
      el('div', { class: 'wa-form-foot' },
        button({ label: t('chat.cancel'), variant: 'quiet', onClick: () => { adding = false; drawDetail(); } }),
        button({
          label: t('chat.create'),
          variant: 'main',
          onClick: async () => {
            clear(errHost); errHost.hidden = true;
            try {
              const created = await waCtrl.createPhone(wabaId, { display_phone_number: numIn.value.trim(), verified_name: nameIn.value.trim(), country_code: ccIn.value.trim() || 'US' });
              adding = false; curId = created.id; toast(t('wa.saved.numCreated'), 'ok'); await onReload(created.id);
            } catch (err) { errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
          },
        }),
      ),
    );
  };

  const buildVerificationSection = (f, phone, run) => {
    const verified = f.code_verification_status === 'VERIFIED';
    const hasCode = Boolean(f.verification_code);
    const registered = f.status === 'CONNECTED';
    const sec = el('div', { class: 'wa-section', id: 'num-sec-registration' },
      el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.num.sections.registration'))),
    );
    const doneRow = (text, changeKey) => el('div', { class: 'wa-step-done' },
      statusDot('ok'),
      el('span', {}, text),
      changeKey ? el('button', { type: 'button', class: 'wa-link-btn', onClick: () => { editingStep = changeKey; drawDetail(); } }, t('wa.num.change')) : null,
    );

    if (!verified || editingStep === 'verify') {
      if (!hasCode && editingStep !== 'verify') {
        sec.appendChild(el('div', { class: 'wa-inline' },
          button({ label: t('wa.num.reqSms'), variant: 'quiet', size: 'sm', onClick: () => void run(() => graph.post(`/${phone.id}/request_code`, { code_method: 'SMS', language: 'en_US' }), 'wa.saved.numCodeRequested') }),
          button({ label: t('wa.num.reqVoice'), variant: 'quiet', size: 'sm', onClick: () => void run(() => graph.post(`/${phone.id}/request_code`, { code_method: 'VOICE', language: 'en_US' }), 'wa.saved.numCodeRequested') }),
        ));
      } else {
        const codeIn = el('input', { type: 'text', class: 'k-input k-mono wa-code-input', placeholder: '123456', value: f.verification_code || '' });
        sec.append(
          doneRow(`${t('wa.num.stepRequested')}${f.verification_code ? ` (${f.verification_code})` : ''}`),
          el('div', { class: 'wa-inline' },
            codeIn,
            button({ label: t('wa.num.verifyCode'), variant: 'quiet', size: 'sm', onClick: () => void run(async () => { await graph.post(`/${phone.id}/verify_code`, { code: codeIn.value.trim() }); editingStep = ''; }, 'wa.saved.numVerified') }),
            button({ label: t('wa.num.reqSms'), variant: 'quiet', size: 'sm', onClick: () => void run(() => graph.post(`/${phone.id}/request_code`, { code_method: 'SMS', language: 'en_US' }), 'wa.saved.numCodeRequested') }),
          ),
        );
      }
      return sec;
    }

    sec.appendChild(doneRow(t('wa.num.stepVerified'), 'verify'));
    if (!registered || editingStep === 'pin') {
      const pinIn = el('input', { type: 'text', class: 'k-input k-mono wa-code-input', placeholder: '000000', maxlength: 6 });
      sec.appendChild(el('div', { class: 'wa-inline' },
        pinIn,
        button({
          label: registered ? t('wa.num.setPin') : t('wa.num.register'),
          variant: 'quiet',
          size: 'sm',
          onClick: () => void run(async () => {
            const endpoint = registered ? `/${phone.id}` : `/${phone.id}/register`;
            const body = registered ? { pin: pinIn.value.trim() } : { messaging_product: 'whatsapp', pin: pinIn.value.trim() };
            await graph.post(endpoint, body);
            editingStep = '';
          }, registered ? 'wa.saved.numPin' : 'wa.saved.numRegistered'),
        }),
        editingStep === 'pin' ? button({ label: t('chat.cancel'), variant: 'quiet', size: 'sm', onClick: () => { editingStep = ''; drawDetail(); } }) : null,
      ));
    } else {
      sec.append(
        doneRow(t('wa.num.stepRegistered'), 'pin'),
        el('div', { class: 'wa-inline' },
          button({ label: t('wa.num.changePin'), variant: 'quiet', size: 'sm', onClick: () => { editingStep = 'pin'; drawDetail(); } }),
          button({ label: t('wa.num.deregister'), variant: 'danger', size: 'sm', onClick: () => void run(() => graph.post(`/${phone.id}/deregister`, {}), 'wa.saved.numDeregistered') }),
        ),
      );
    }
    return sec;
  };

  const drawDetail = () => {
    clear(detailPanel);
    if (adding) { drawAddForm(); return; }
    const phone = phones.find((p) => p.id === curId) || phones[0];
    if (!phone) {
      detailPanel.appendChild(emptyState({
        message: t('wa.num.empty'),
        action: button({ label: t('wa.num.add'), variant: 'main', onClick: () => { adding = true; drawDetail(); } }),
      }));
      return;
    }

    const f = { ...(phone.fields || {}), ...(liveState || {}) };
    const errHost = el('div', { class: 'wa-err-slot', hidden: true });
    const run = async (fn, toastKey = 'wa.saved.numState') => {
      clear(errHost); errHost.hidden = true;
      try { await fn(); toast(t(toastKey), 'ok', 1600); await loadAndDraw(); await onReload(phone.id); }
      catch (err) { errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
    };
    const instantSelect = (key, opts, cur, labelFn) => {
      const sel = buildSelect(opts, cur, async (next) => {
        const prev = cur;
        sel.disabled = true;
        try { await api.setPhoneState(phone.id, { [key]: next }); toast(t('wa.saved.numState'), 'ok', 1400); await onReload(phone.id); }
        catch (err) { sel.value = prev; clear(errHost); errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
        finally { sel.disabled = false; }
      }, labelFn);
      return sel;
    };

    const ml = liveState?.messaging_limit || null;
    const mlText = ml
      ? (ml.unlimited ? `${ml.used} / ∞` : `${ml.used} / ${ml.limit}`)
      : waLabel(f.whatsapp_business_manager_messaging_limit || f.messaging_limit_tier || 'TIER_250');
    const recipients = Array.isArray(f.allowed_recipients) ? [...f.allowed_recipients] : [];
    const newRecIn = el('input', { type: 'text', class: 'k-input k-mono', placeholder: '+1 555 010 0101' });
    const dispIn = el('input', { type: 'text', class: 'k-input', value: f.new_display_name || f.verified_name || '' });

    const whCur = liveState?.webhook_configuration || phone.fields?.webhook_configuration || {};
    const uriIn = el('input', { type: 'url', class: 'k-input k-mono', value: whCur.phone_number || '', placeholder: 'https://your-app.example/webhook' });
    const tokIn = el('input', { type: 'text', class: 'k-input k-mono', value: phone.fields?.webhook_verify_token || '', placeholder: 'verify-token' });
    const saveWh = async (override) => {
      clear(errHost); errHost.hidden = true;
      try { await waCtrl.setPhoneWebhook(phone.id, { override_callback_uri: override, verify_token: tokIn.value.trim() }); toast(t(override ? 'wa.saved.numWebhook' : 'wa.saved.numWebhookCleared'), 'ok'); await onReload(phone.id); }
      catch (err) { errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
    };

    const scroll = el('div', { class: 'wa-detail-scroll' });
    const jumpTo = (id) => {
      const target = scroll.querySelector(`#${id}`);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    const secNav = el('nav', { class: 'wa-section-nav', 'aria-label': t('wa.tab.numbers') },
      ...[
        ['num-sec-limits', 'wa.num.sections.limits'],
        ['num-sec-profile', 'wa.num.sections.profile'],
        ['num-sec-calling', 'wa.num.sections.calling'],
        ['num-sec-registration', 'wa.num.sections.registration'],
        ['num-sec-webhook', 'wa.num.sections.webhooks'],
        ['num-sec-automation', 'wa.num.sections.automation'],
        ['num-sec-qr', 'wa.num.sections.qr'],
        ['num-sec-blocked', 'wa.num.sections.blocked'],
      ].map(([id, key]) => el('button', { type: 'button', class: 'wa-sec-link', onClick: () => jumpTo(id) }, t(key))),
    );

    scroll.append(el('div', { class: 'wa-detail-inner', style: { paddingTop: '16px' } },
      errHost,
      el('div', { class: 'wa-inline', style: { justifyContent: 'space-between' } },
        copyValue(phone.id),
        el('span', { class: 'k-muted k-mono', style: { fontSize: '13px' } }, f.display_phone_number || ''),
      ),
      el('div', { class: 'wa-section', id: 'num-sec-limits' },
        el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.num.sections.limits'))),
        el('div', { class: 'wa-figures-line' },
          el('span', { class: 'wa-figure-item' }, el('span', { class: 'wa-figure-val' }, mlText), t('biz.phone.limit').toLowerCase()),
          el('span', { class: 'wa-figure-item' }, el('span', { class: 'wa-figure-val' }, waQualityLabel(f.quality_rating || 'GREEN'))),
          el('span', { class: 'wa-figure-item' }, el('span', { class: 'k-muted' }, t('biz.phone.verify')), el('span', { class: 'wa-figure-val' }, waLabel(f.code_verification_status || 'VERIFIED'))),
          el('span', { class: 'wa-figure-item' }, el('span', { class: 'k-muted' }, t('biz.phone.nameStatus')), el('span', { class: 'wa-figure-val' }, waLabel(f.name_status || 'APPROVED'))),
        ),
        el('div', { class: 'wa-grid-2' },
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('biz.phone.status')), instantSelect('status', PHONE_STATUSES, f.status || 'CONNECTED', waLabel)),
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('biz.phone.quality')), instantSelect('quality_rating', QUALITY_LEVELS, f.quality_rating || 'GREEN', waQualityLabel)),
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('biz.phone.limit')), instantSelect('whatsapp_business_manager_messaging_limit', LIMIT_TIERS, f.whatsapp_business_manager_messaging_limit || f.messaging_limit_tier || 'TIER_250', waLabel)),
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('biz.phone.health')), instantSelect('health_state', HEALTH_STATES, f.health_state || 'ok', healthLabel)),
        ),
        el('label', { class: 'wa-check-row' },
          toggle({
            checked: Boolean(f.allowed_recipients_enabled),
            ariaLabel: t('wa.num.allowedEnabled'),
            onChange: (next) => void run(() => api.setPhoneState(phone.id, { allowed_recipients_enabled: next }), 'wa.saved.numRecipients'),
          }),
          el('span', {}, t('wa.num.allowedEnabled')),
        ),
        recipients.length > 0 ? el('div', { class: 'wa-row-list' }, recipients.map((num, idx) =>
          el('div', { class: 'wa-note-item' },
            el('span', { class: 'k-mono' }, num),
            button({ label: t('wa.num.remove'), variant: 'quiet', size: 'sm', onClick: () => {
              recipients.splice(idx, 1);
              void run(() => api.setPhoneState(phone.id, { allowed_recipients: recipients }), 'wa.saved.numRecipients');
            } }),
          ),
        )) : null,
        el('div', { class: 'wa-inline' }, newRecIn, button({ label: t('wa.num.addRecipient'), variant: 'quiet', size: 'sm', onClick: () => {
          const val = newRecIn.value.trim(); if (!val) return;
          recipients.push(val);
          void run(() => api.setPhoneState(phone.id, { allowed_recipients: recipients }), 'wa.saved.numRecipients');
        } })),
      ),
      el('div', { class: 'wa-section', id: 'num-sec-profile' },
        el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.num.sections.profile'))),
        renderProfileTab({ phone, appId, errHost }),
      ),
      el('div', { class: 'wa-section', id: 'num-sec-calling' },
        el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.num.sections.calling'))),
        renderCallingTab({ phone, onReload: () => onReload(phone.id) }),
      ),
      buildVerificationSection(f, phone, run),
      el('div', { class: 'wa-section' },
        el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.num.displayName'))),
        el('div', { class: 'wa-inline' },
          dispIn,
          button({ label: t('wa.num.submitName'), variant: 'quiet', size: 'sm', onClick: () => void run(() => waCtrl.phoneDisplayName(phone.id, { action: 'submit', new_display_name: dispIn.value.trim() }), 'wa.saved.numDisplayName') }),
          button({ label: t('wa.tpl.approve'), variant: 'quiet', size: 'sm', onClick: () => void run(() => waCtrl.phoneDisplayName(phone.id, { action: 'approve' }), 'wa.saved.numDisplayName') }),
          button({ label: t('wa.tpl.reject'), variant: 'danger', size: 'sm', onClick: () => void run(() => waCtrl.phoneDisplayName(phone.id, { action: 'reject' }), 'wa.saved.numDisplayName') }),
        ),
      ),
      el('div', { class: 'wa-section', id: 'num-sec-webhook' },
        el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.num.sections.webhooks'))),
        el('div', { class: 'wa-hint' }, `App callback: ${whCur.application || '—'}`),
        el('div', { class: 'wa-grid-2' },
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.whOverride')), uriIn),
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.whToken')), tokIn),
        ),
        el('div', { class: 'wa-inline' },
          button({ label: t('chat.save'), variant: 'quiet', size: 'sm', onClick: () => void saveWh(uriIn.value.trim()) }),
          button({ label: t('wa.num.whClear'), variant: 'quiet', size: 'sm', onClick: () => { uriIn.value = ''; void saveWh(''); } }),
        ),
      ),
      el('div', { class: 'wa-section', id: 'num-sec-automation' },
        el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.num.sections.automation'))),
        renderAutomationTab({ phone }),
      ),
      el('div', { class: 'wa-section', id: 'num-sec-qr' },
        el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.num.sections.qr'))),
        renderQrTab({ phone }),
      ),
      el('div', { class: 'wa-section', id: 'num-sec-blocked' },
        el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.num.sections.blocked'))),
        renderBlockedTab({ phone }),
      ),
      rawJsonFold(t('wa.rawJson'), f, false),
    ));

    detailPanel.append(
      head({
        title: f.verified_name || f.display_phone_number || phone.id,
        ruled: false,
        actions: [statusInline(f.status || 'CONNECTED', waLabel(f.status || 'CONNECTED'))],
      }),
      secNav,
      scroll,
    );

    const reqTab = new URLSearchParams((String(location.hash || '').split('?')[1] || '')).get('tab');
    const tabMap = {
      profile: 'num-sec-profile', calling: 'num-sec-calling', automation: 'num-sec-automation',
      qr: 'num-sec-qr', blocked: 'num-sec-blocked', webhook: 'num-sec-webhook',
    };
    if (reqTab && tabMap[reqTab]) setTimeout(() => jumpTo(tabMap[reqTab]), 0);
  };

  const loadAndDraw = async () => {
    if (curId) liveState = await waCtrl.getPhoneState(curId).catch(() => null);
    drawDetail();
  };
  drawList();
  void loadAndDraw();
  return root;
}
