// WhatsApp Manager Numbers page: single ID, sequential verification stepper,
// instant-apply state selects, row-based allowed recipients, and flat sub-tabs.
import { api } from '../../lib/api.js';
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { copyableId, foldableJson, graphErrorBox, toggleSwitch } from '../../components/controls.js';
import { showToast } from '../../components/modals.js';
import { buildSelect, HEALTH_STATES, healthLabel, kvRow, LIMIT_TIERS, PHONE_STATUSES, QUALITY_LEVELS, waCtrl } from './helpers.js';
import { waLabel, waQualityLabel, waStatusTone } from './labels.js';
import { renderAutomationTab, renderBlockedTab, renderCallingTab, renderProfileTab, renderQrTab } from './numbers-tabs.js';

const NUM_TABS = ['overview', 'profile', 'calling', 'automation', 'qr', 'blocked', 'webhook'];

function statusTag(value) {
  const tone = waStatusTone(value);
  return el('span', { class: tone ? `pill ${tone}` : 'status-quiet' }, waLabel(value));
}

export function renderNumbersView({ wabaId, appId, phones, selectedId, onSelect, onReload }) {
  const root = el('div', { class: 'wa-split' });
  const listPane = el('div', { class: 'wa-list-pane' });
  const listScroll = el('div', { class: 'wa-list-scroll' });
  const detailPane = el('div', { class: 'wa-detail-pane' });
  listPane.append(
    el('div', { class: 'wa-list-head' },
      el('strong', { style: { flex: 1 } }, t('wa.tab.numbers')),
      el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => { adding = true; drawDetail(); } }, t('wa.num.add')),
    ),
    listScroll,
  );
  root.append(listPane, detailPane);

  let adding = false;
  const initialTab = new URLSearchParams((String(location.hash || '').split('?')[1] || '')).get('tab');
  let activeTab = NUM_TABS.includes(initialTab) ? initialTab : 'overview';
  let curId = selectedId || phones[0]?.id || '';
  let liveState = null;
  let editingStep = ''; // '' | 'verify' | 'pin'

  const drawList = () => {
    clear(listScroll);
    if (phones.length === 0) { listScroll.appendChild(el('div', { class: 'empty-state' }, t('wa.num.empty'))); return; }
    for (const p of phones) {
      const f = p.fields || {};
      const tone = waStatusTone(f.status || 'CONNECTED');
      listScroll.appendChild(el('button', {
        type: 'button', class: `wa-list-item${!adding && p.id === curId ? ' active' : ''}`,
        onClick: () => { adding = false; editingStep = ''; curId = p.id; onSelect(p.id); drawList(); void loadAndDraw(); },
      },
        el('div', { class: 'wa-list-text' },
          el('span', { class: 'wa-list-name' }, f.display_phone_number || p.id),
          el('span', { class: 'wa-list-sub' }, f.verified_name || p.id),
        ),
        tone ? el('span', { class: `pill ${tone}` }, waLabel(f.status)) : null,
      ));
    }
  };

  const drawAddForm = () => {
    const numIn = el('input', { type: 'text', class: 'input mono', placeholder: '+1 555 019 9988' });
    const nameIn = el('input', { type: 'text', class: 'input', placeholder: 'Example Support' });
    const ccIn = el('input', { type: 'text', class: 'input mono', value: 'US', maxlength: 2 });
    const errHost = el('div', { class: 'wa-err-slot', hidden: true });
    detailPane.appendChild(el('div', { class: 'wa-detail-inner' },
      el('div', { class: 'wa-page-head' }, el('h3', { class: 'wa-page-title' }, t('wa.num.newTitle'))),
      errHost,
      el('div', { class: 'wa-grid-3' },
        el('label', { class: 'field-label' }, t('wa.num.phone'), numIn),
        el('label', { class: 'field-label' }, t('wa.num.verifiedName'), nameIn),
        el('label', { class: 'field-label' }, t('wa.num.country'), ccIn),
      ),
      el('div', { class: 'wa-inline' },
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: async () => {
          clear(errHost); errHost.hidden = true;
          try {
            const created = await waCtrl.createPhone(wabaId, { display_phone_number: numIn.value.trim(), verified_name: nameIn.value.trim(), country_code: ccIn.value.trim() || 'US' });
            adding = false; curId = created.id; showToast(t('wa.saved.numCreated'), 'ok'); await onReload(created.id);
          } catch (err) { errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
        } }, t('chat.create')),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => { adding = false; drawDetail(); } }, t('chat.cancel')),
      ),
    ));
  };

  const buildVerificationSection = (f, phone, run) => {
    const verified = f.code_verification_status === 'VERIFIED';
    const hasCode = Boolean(f.verification_code);
    const registered = f.status === 'CONNECTED';
    const sec = el('div', { class: 'wa-section' },
      el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.num.verify'))),
    );
    const doneRow = (text, changeKey) => el('div', { class: 'wa-step-done' },
      el('span', {}, `✓ ${text}`),
      changeKey ? el('button', { type: 'button', class: 'wa-link-btn', onClick: () => { editingStep = changeKey; drawDetail(); } }, t('wa.num.change')) : null,
    );

    if (!verified || editingStep === 'verify') {
      if (!hasCode && editingStep !== 'verify') {
        sec.appendChild(el('div', { class: 'wa-inline' },
          el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void run(() => graph.post(`/${phone.id}/request_code`, { code_method: 'SMS', language: 'en_US' }), 'wa.saved.numCodeRequested') }, t('wa.num.reqSms')),
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void run(() => graph.post(`/${phone.id}/request_code`, { code_method: 'VOICE', language: 'en_US' }), 'wa.saved.numCodeRequested') }, t('wa.num.reqVoice')),
        ));
      } else {
        const codeIn = el('input', { type: 'text', class: 'input mono wa-code-input', placeholder: '123456', value: f.verification_code || '' });
        sec.append(
          doneRow(`${t('wa.num.stepRequested')}${f.verification_code ? ` (${f.verification_code})` : ''}`),
          el('div', { class: 'wa-inline' },
            el('label', { class: 'field-label', style: { flexDirection: 'row', alignItems: 'center', gap: '8px' } },
              el('span', {}, t('wa.num.verifyCode')), codeIn,
            ),
            el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void run(async () => { await graph.post(`/${phone.id}/verify_code`, { code: codeIn.value.trim() }); editingStep = ''; }, 'wa.saved.numVerified') }, t('wa.num.verifyCode')),
            el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void run(() => graph.post(`/${phone.id}/request_code`, { code_method: 'SMS', language: 'en_US' }), 'wa.saved.numCodeRequested') }, t('wa.num.reqSms')),
          ),
        );
      }
      return sec;
    }

    sec.appendChild(doneRow(t('wa.num.stepVerified'), 'verify'));
    if (!registered || editingStep === 'pin') {
      const pinIn = el('input', { type: 'text', class: 'input mono wa-code-input', placeholder: '000000', maxlength: 6 });
      sec.appendChild(el('div', { class: 'wa-inline' },
        el('label', { class: 'field-label', style: { flexDirection: 'row', alignItems: 'center', gap: '8px' } },
          el('span', {}, t('wa.num.pin')), pinIn,
        ),
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void run(async () => {
          const endpoint = registered ? `/${phone.id}` : `/${phone.id}/register`;
          const body = registered ? { pin: pinIn.value.trim() } : { messaging_product: 'whatsapp', pin: pinIn.value.trim() };
          await graph.post(endpoint, body);
          editingStep = '';
        }, registered ? 'wa.saved.numPin' : 'wa.saved.numRegistered') }, registered ? t('wa.num.setPin') : t('wa.num.register')),
        editingStep === 'pin' ? el('button', { type: 'button', class: 'btn btn-sm', onClick: () => { editingStep = ''; drawDetail(); } }, t('chat.cancel')) : null,
      ));
    } else {
      sec.append(
        doneRow(t('wa.num.stepRegistered'), 'pin'),
        el('div', { class: 'wa-inline' },
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => { editingStep = 'pin'; drawDetail(); } }, t('wa.num.changePin')),
          el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: () => void run(() => graph.post(`/${phone.id}/deregister`, {}), 'wa.saved.numDeregistered') }, t('wa.num.deregister')),
        ),
      );
    }
    return sec;
  };

  const drawOverview = (phone, errHost) => {
    const f = { ...(phone.fields || {}), ...(liveState || {}) };
    const dispIn = el('input', { type: 'text', class: 'input', value: f.new_display_name || f.verified_name || '' });
    const recipients = Array.isArray(f.allowed_recipients) ? [...f.allowed_recipients] : [];
    const newRecIn = el('input', { type: 'text', class: 'input mono', placeholder: '+1 555 010 0101' });

    const run = async (fn, toastKey = 'wa.saved.numState') => {
      clear(errHost); errHost.hidden = true;
      try { await fn(); showToast(t(toastKey), 'ok', 1600); await loadAndDraw(); await onReload(phone.id); }
      catch (err) { errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
    };
    const instantSelect = (key, opts, cur, labelFn) => {
      const sel = buildSelect(opts, cur, async (next) => {
        const prev = cur;
        sel.disabled = true;
        try { await api.setPhoneState(phone.id, { [key]: next }); showToast(t('wa.saved.numState'), 'ok', 1400); await onReload(phone.id); }
        catch (err) { sel.value = prev; clear(errHost); errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
        finally { sel.disabled = false; }
      }, labelFn);
      return sel;
    };

    const recList = el('div', { class: 'wa-note-list' }, recipients.map((num, idx) =>
      el('div', { class: 'wa-note-item' },
        el('span', { class: 'mono' }, num),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => {
          recipients.splice(idx, 1);
          void run(() => api.setPhoneState(phone.id, { allowed_recipients: recipients }), 'wa.saved.numRecipients');
        } }, t('wa.num.remove')),
      ),
    ));

    const ml = liveState?.messaging_limit || null;
    const mlText = ml
      ? (ml.unlimited ? `${ml.used} / ∞ (${waLabel(ml.tier)})` : `${ml.used} / ${ml.limit}`)
      : waLabel(f.whatsapp_business_manager_messaging_limit || f.messaging_limit_tier || 'TIER_250');
    const mlTone = ml && !ml.unlimited && ml.pct >= 100 ? 'danger' : ml && !ml.unlimited && ml.pct >= 80 ? 'warn' : '';
    return el('div', { class: 'wa-stack-lg' },
      el('div', { class: 'wa-kv-grid' },
        kvRow(t('biz.phone.verify'), statusTag(f.code_verification_status || 'VERIFIED')),
        kvRow(t('biz.phone.nameStatus'), statusTag(f.name_status || 'APPROVED')),
        kvRow(t('biz.phone.limit'), el('span', { class: mlTone ? `pill ${mlTone} mono tabular` : 'mono tabular' }, mlText)),
        kvRow(t('biz.phone.quality'), statusTag(f.quality_rating || 'GREEN')),
      ),
      buildVerificationSection(f, phone, run),
      el('div', { class: 'wa-section' },
        el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.num.displayName'))),
        el('div', { class: 'wa-inline' },
          dispIn,
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void run(() => waCtrl.phoneDisplayName(phone.id, { action: 'submit', new_display_name: dispIn.value.trim() }), 'wa.saved.numDisplayName') }, t('wa.num.submitName')),
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void run(() => waCtrl.phoneDisplayName(phone.id, { action: 'approve' }), 'wa.saved.numDisplayName') }, t('wa.tpl.approve')),
          el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: () => void run(() => waCtrl.phoneDisplayName(phone.id, { action: 'reject' }), 'wa.saved.numDisplayName') }, t('wa.tpl.reject')),
        ),
      ),
      el('div', { class: 'wa-section' },
        el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.num.stateTitle'))),
        el('div', { class: 'wa-grid-2' },
          el('label', { class: 'field-label' }, t('biz.phone.status'), instantSelect('status', PHONE_STATUSES, f.status || 'CONNECTED', waLabel)),
          el('label', { class: 'field-label' }, t('biz.phone.quality'), instantSelect('quality_rating', QUALITY_LEVELS, f.quality_rating || 'GREEN', waQualityLabel)),
          el('label', { class: 'field-label' }, t('biz.phone.limit'), instantSelect('whatsapp_business_manager_messaging_limit', LIMIT_TIERS, f.whatsapp_business_manager_messaging_limit || f.messaging_limit_tier || 'TIER_250', waLabel)),
          el('label', { class: 'field-label' }, t('biz.phone.health'), instantSelect('health_state', HEALTH_STATES, f.health_state || 'ok', healthLabel)),
        ),
        el('label', { class: 'check-row' },
          toggleSwitch(Boolean(f.allowed_recipients_enabled), (next) => void run(() => api.setPhoneState(phone.id, { allowed_recipients_enabled: next }), 'wa.saved.numRecipients'), t('wa.num.allowedEnabled')),
          el('span', {}, t('wa.num.allowedEnabled')),
        ),
        recList,
        el('div', { class: 'wa-inline' }, newRecIn, el('button', { type: 'button', class: 'btn btn-sm', onClick: () => {
          const val = newRecIn.value.trim(); if (!val) return;
          recipients.push(val);
          void run(() => api.setPhoneState(phone.id, { allowed_recipients: recipients }), 'wa.saved.numRecipients');
        } }, t('wa.num.addRecipient'))),
      ),
      foldableJson(t('wa.rawJson'), f, false),
    );
  };

  const drawWebhookTab = (phone, errHost) => {
    const cur = liveState?.webhook_configuration || phone.fields?.webhook_configuration || {};
    const uriIn = el('input', { type: 'url', class: 'input mono', value: cur.phone_number || '', placeholder: 'https://your-app.example/webhook' });
    const tokIn = el('input', { type: 'text', class: 'input mono', value: phone.fields?.webhook_verify_token || '', placeholder: 'verify-token' });
    const run = async (override) => {
      clear(errHost); errHost.hidden = true;
      try { await waCtrl.setPhoneWebhook(phone.id, { override_callback_uri: override, verify_token: tokIn.value.trim() }); showToast(t(override ? 'wa.saved.numWebhook' : 'wa.saved.numWebhookCleared'), 'ok'); await onReload(phone.id); }
      catch (err) { errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
    };
    return el('div', { class: 'wa-section' },
      kvRow('App callback', el('span', { class: 'mono', style: { fontSize: '12px' } }, cur.application || '—')),
      el('label', { class: 'field-label' }, t('wa.num.whOverride'), uriIn),
      el('label', { class: 'field-label' }, t('wa.num.whToken'), tokIn),
      el('div', { class: 'wa-inline' },
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void run(uriIn.value.trim()) }, t('chat.save')),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => { uriIn.value = ''; void run(''); } }, t('wa.num.whClear')),
      ),
    );
  };

  const drawDetail = () => {
    clear(detailPane);
    if (adding) { drawAddForm(); return; }
    const phone = phones.find((p) => p.id === curId) || phones[0];
    if (!phone) { detailPane.appendChild(el('div', { class: 'empty-state' }, t('wa.num.empty'))); return; }
    const errHost = el('div', { class: 'wa-err-slot', hidden: true });
    const tabs = el('div', { class: 'wa-subtabs' }, NUM_TABS.map((k) => el('button', {
      type: 'button', class: `wa-subtab${activeTab === k ? ' active' : ''}`,
      onClick: () => { activeTab = k; drawDetail(); },
    }, t(`wa.num.tab.${k}`))));

    let body = null;
    if (activeTab === 'overview') body = drawOverview(phone, errHost);
    else if (activeTab === 'profile') body = renderProfileTab({ phone, appId, errHost });
    else if (activeTab === 'calling') body = renderCallingTab({ phone, onReload: () => onReload(phone.id) });
    else if (activeTab === 'automation') body = renderAutomationTab({ phone });
    else if (activeTab === 'qr') body = renderQrTab({ phone });
    else if (activeTab === 'blocked') body = renderBlockedTab({ phone });
    else if (activeTab === 'webhook') body = drawWebhookTab(phone, errHost);

    detailPane.appendChild(el('div', { class: 'wa-detail-inner' },
      el('div', { class: 'wa-page-head' },
        el('div', { class: 'wa-page-title-wrap' },
          el('h3', { class: 'wa-page-title' }, phone.fields?.verified_name || phone.fields?.display_phone_number || phone.id),
          copyableId(phone.id),
        ),
        statusTag(phone.fields?.status || 'CONNECTED'),
      ),
      tabs, errHost, body,
    ));
  };

  const loadAndDraw = async () => {
    if (curId) liveState = await waCtrl.getPhoneState(curId).catch(() => null);
    drawDetail();
  };
  drawList();
  void loadAndDraw();
  return root;
}
