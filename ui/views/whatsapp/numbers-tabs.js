// Numbers sections: Profile form + preview, Calling, Automation & Commerce, QR codes, Blocked users.
import { api } from '../../lib/api.js';
import { clear, el, initials } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { button, toast } from '../../components/kit.js';
import { buildSelect, PROFILE_VERTICALS, statusInline, uploadResumableMedia } from './helpers.js';
import { waLabel } from './labels.js';

export function renderProfileTab({ phone, appId, errHost }) {
  const wrap = el('div', { class: 'wa-profile-split' });
  const left = el('div', { class: 'wa-stack-md' });
  const right = el('div', { class: 'wa-profile-preview-wrap' });
  wrap.append(left, right);

  const cur = { about: '', description: '', address: '', email: '', vertical: 'RETAIL', website1: '', website2: '', profile_picture_handle: '' };
  let previewPic = '';

  const hiddenFileIn = el('input', {
    type: 'file', accept: 'image/png,image/jpeg', hidden: true,
    onChange: async (ev) => {
      const f = ev.target.files?.[0];
      if (!f || !appId) return;
      try {
        cur.profile_picture_handle = await uploadResumableMedia(appId, f);
        previewPic = URL.createObjectURL(f);
        drawPreview(); drawForm();
        toast(t('wa.saved.numPicUploaded'), 'ok', 1500);
      } catch (err) { clear(errHost); errHost.hidden = false; errHost.textContent = err.message; }
    },
  });

  const drawPreview = () => {
    clear(right);
    const websites = [cur.website1, cur.website2].map((s) => s.trim()).filter(Boolean);
    const avatarBtn = el('button', {
      type: 'button', class: 'wa-profile-pic-btn', title: t('wa.num.profilePic'),
      onClick: () => hiddenFileIn.click(),
    },
      previewPic
        ? el('img', { class: 'wa-profile-pic-img', src: previewPic, alt: phone.fields?.verified_name || '' })
        : el('span', { class: 'wa-profile-pic-fallback' }, initials(phone.fields?.verified_name || phone.id)),
      el('span', { class: 'wa-profile-pic-hint' }, t('ads.edit')),
    );
    const rows = [
      cur.about ? el('div', { class: 'wa-pf-row' }, el('span', { class: 'k-muted' }, t('wa.num.profileAbout')), el('span', {}, cur.about)) : null,
      cur.description ? el('div', { class: 'wa-pf-row' }, el('span', { class: 'k-muted' }, t('wa.num.profileDesc')), el('span', {}, cur.description)) : null,
      cur.address ? el('div', { class: 'wa-pf-row' }, el('span', { class: 'k-muted' }, t('wa.num.profileAddr')), el('span', {}, cur.address)) : null,
      cur.email ? el('div', { class: 'wa-pf-row' }, el('span', { class: 'k-muted' }, t('wa.num.profileEmail')), el('span', { class: 'k-mono' }, cur.email)) : null,
      ...websites.map((w) => el('div', { class: 'wa-pf-row' }, el('span', { class: 'k-muted' }, 'Website'), el('span', { class: 'k-mono' }, w))),
    ].filter(Boolean);

    right.appendChild(el('div', { class: 'wa-phone-profile' },
      el('div', { class: 'wa-phone-profile-head' },
        avatarBtn,
        el('strong', { style: { fontSize: '15px' } }, phone.fields?.verified_name || phone.id),
        el('span', { class: 'k-mono k-muted', style: { fontSize: '12px' } }, phone.fields?.display_phone_number || ''),
        el('span', { class: 'wa-hint' }, waLabel(cur.vertical || 'OTHER')),
        previewPic ? el('button', { type: 'button', class: 'wa-link-btn', onClick: () => { previewPic = ''; cur.profile_picture_handle = ''; drawPreview(); drawForm(); } }, t('wa.num.removePic')) : null,
      ),
      rows.length > 0 ? el('div', { class: 'wa-phone-profile-rows' }, rows) : null,
    ));
  };

  const drawForm = () => {
    clear(left);
    const save = async () => {
      const websites = [cur.website1, cur.website2].map((s) => s.trim()).filter(Boolean);
      try {
        await graph.post(`/${phone.id}/whatsapp_business_profile`, {
          messaging_product: 'whatsapp',
          about: cur.about, description: cur.description, address: cur.address,
          email: cur.email, vertical: cur.vertical, websites,
          ...(cur.profile_picture_handle ? { profile_picture_handle: cur.profile_picture_handle } : {}),
        });
        toast(t('wa.saved.numProfile'), 'ok');
      } catch (err) { toast(err.message, 'error'); }
    };
    left.append(
      hiddenFileIn,
      el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.profileAbout')), el('input', { type: 'text', class: 'k-input', value: cur.about, onInput: (ev) => { cur.about = ev.target.value; drawPreview(); } })),
      el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.profileDesc')), el('textarea', { class: 'k-textarea', rows: 2, value: cur.description, onInput: (ev) => { cur.description = ev.target.value; drawPreview(); } })),
      el('div', { class: 'wa-grid-2' },
        el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.profileVertical')), buildSelect(PROFILE_VERTICALS, cur.vertical, (v) => { cur.vertical = v; drawPreview(); }, waLabel)),
        el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.profileEmail')), el('input', { type: 'email', class: 'k-input', value: cur.email, onInput: (ev) => { cur.email = ev.target.value; drawPreview(); } })),
      ),
      el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.profileAddr')), el('input', { type: 'text', class: 'k-input', maxlength: 256, value: cur.address, onInput: (ev) => { cur.address = ev.target.value; drawPreview(); } })),
      el('div', { class: 'wa-grid-2' },
        el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.website1')), el('input', { type: 'url', class: 'k-input', value: cur.website1, placeholder: 'https://example.com', onInput: (ev) => { cur.website1 = ev.target.value; drawPreview(); } })),
        el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.website2')), el('input', { type: 'url', class: 'k-input', value: cur.website2, placeholder: 'https://', onInput: (ev) => { cur.website2 = ev.target.value; drawPreview(); } })),
      ),
      el('div', {}, button({ label: t('chat.save'), variant: 'quiet', size: 'sm', onClick: () => void save() })),
    );
  };

  drawForm(); drawPreview();
  void graph.get(`/${phone.id}/whatsapp_business_profile`, { fields: 'about,address,description,email,profile_picture_url,vertical,websites' }).then((res) => {
    const p = res?.data?.[0];
    if (p) {
      cur.about = p.about || ''; cur.description = p.description || ''; cur.address = p.address || '';
      cur.email = p.email || ''; cur.vertical = p.vertical || 'RETAIL';
      cur.website1 = p.websites?.[0] || ''; cur.website2 = p.websites?.[1] || '';
      drawForm(); drawPreview();
    }
  }).catch(() => {});
  return wrap;
}

export function renderCallingTab({ phone, onReload }) {
  const host = el('div', { class: 'wa-stack-md' });
  const renderBody = (cfg) => {
    clear(host);
    const c = cfg?.calling || {};
    const statusSel = buildSelect(['ENABLED', 'DISABLED'], c.status || 'DISABLED', null, (v) => (v === 'ENABLED' ? waLabel('ENABLED') : waLabel('DISABLED_CALL')));
    const iconSel = buildSelect(['DEFAULT', 'DISABLE_ALL'], c.call_icon_visibility || 'DEFAULT', null, waLabel);
    const permSel = buildSelect(['ALLOW_APPROVED_PERMISSION_ONLY', 'ALLOW_UNLESS_PERMISSION_REVOKED'], c.call_permission_mode || 'ALLOW_APPROVED_PERMISSION_ONLY', null, waLabel);
    const cbSel = buildSelect(['ENABLED', 'DISABLED'], c.callback_permission_status || 'DISABLED', null, (v) => (v === 'ENABLED' ? waLabel('ENABLED') : waLabel('DISABLED_CALL')));
    const hoursChk = el('input', { type: 'checkbox', checked: c.call_hours?.status === 'ENABLED' });
    const tzIn = el('input', { type: 'text', class: 'k-input k-mono', value: c.call_hours?.timezone_id || 'UTC' });
    const sipSel = buildSelect(['ENABLED', 'DISABLED'], c.sip?.status || 'DISABLED', null, (v) => (v === 'ENABLED' ? waLabel('ENABLED') : waLabel('DISABLED_CALL')));
    const sipHostIn = el('input', { type: 'text', class: 'k-input k-mono', value: c.sip?.servers?.[0]?.hostname || '' });
    const sipPortIn = el('input', { type: 'number', class: 'k-input k-num', value: String(c.sip?.servers?.[0]?.port || 5061) });
    const restrictions = Array.isArray(c.restrictions?.restrictions_list) ? c.restrictions.restrictions_list : [];
    const rTypeSel = buildSelect([
      'RESTRICTED_BUSINESS_INITIATED_CALLING',
      'RESTRICTED_USER_INITIATED_CALLING',
      'RESTRICTED_USER_INITIATED_CALLING_CALL_BUTTON_HIDDEN',
    ], 'RESTRICTED_BUSINESS_INITIATED_CALLING', null, waLabel);

    const save = async () => {
      const calling = {
        status: statusSel.value, call_icon_visibility: iconSel.value,
        call_permission_mode: permSel.value, callback_permission_status: cbSel.value,
        call_hours: hoursChk.checked ? { status: 'ENABLED', timezone_id: tzIn.value.trim() || 'UTC', weekly_operating_hours: [{ day_of_week: 'MONDAY', open_time: '0900', close_time: '1800' }] } : { status: 'DISABLED' },
        sip: sipSel.value === 'ENABLED' && sipHostIn.value.trim() ? { status: 'ENABLED', servers: [{ hostname: sipHostIn.value.trim(), port: Number(sipPortIn.value) || 5061 }] } : { status: 'DISABLED' },
      };
      try { await graph.post(`/${phone.id}/settings`, { calling }); toast(t('wa.saved.numCalling'), 'ok'); await load(); }
      catch (err) { toast(err.message, 'error'); }
    };

    host.append(
      el('div', { class: 'wa-stack-md' },
        el('div', { class: 'wa-grid-2' },
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.callStatus')), statusSel),
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.callIcon')), iconSel),
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.callPermMode')), permSel),
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.callCallback')), cbSel),
        ),
        el('div', { class: 'wa-grid-2' },
          el('label', { class: 'wa-check-row', style: { marginTop: '20px' } }, hoursChk, el('span', {}, t('wa.num.callHours'))),
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.callTz')), tzIn),
        ),
        el('div', { class: 'wa-grid-3' },
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.sipStatus')), sipSel),
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.sipHost')), sipHostIn),
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.sipPort')), sipPortIn),
        ),
        el('div', {}, button({ label: t('chat.save'), variant: 'quiet', size: 'sm', onClick: () => void save() })),
      ),
      el('div', { class: 'wa-stack-sm', style: { paddingTop: '8px' } },
        el('span', { class: 'k-label' }, t('wa.num.callRestrict')),
        el('div', { class: 'wa-inline' }, rTypeSel, button({
          label: t('biz.phone.restrictCall'),
          variant: 'danger',
          size: 'sm',
          onClick: async () => {
            try { await api.setCallingRestriction(phone.id, rTypeSel.value); toast(t('wa.saved.numCallRestrict'), 'ok'); await load(); onReload?.(); }
            catch (err) { toast(err.message, 'error'); }
          },
        })),
        restrictions.length > 0 ? el('div', { class: 'wa-row-list' }, restrictions.map((r) => el('div', { class: 'wa-note-item' },
          el('span', { class: 'k-mono' }, r.type),
          button({ label: t('biz.phone.clearRestrict'), variant: 'quiet', size: 'sm', onClick: async () => { await api.clearCallingRestriction(phone.id, r.type); await load(); } }),
        ))) : null,
      ),
    );
  };
  const load = async () => { try { renderBody(await graph.get(`/${phone.id}/settings`)); } catch { renderBody({}); } };
  void load();
  return host;
}

export function renderAutomationTab({ phone }) {
  const host = el('div', { class: 'wa-stack-md' });
  const auto = phone.fields?.conversational_automation || {};
  const welcomeChk = el('input', { type: 'checkbox', checked: Boolean(auto.enable_welcome_message) });
  const promptsIn = el('textarea', { class: 'k-textarea', rows: 3, value: (auto.prompts || []).join('\n') });
  const cmdsIn = el('textarea', { class: 'k-textarea k-mono', rows: 3, value: (auto.commands || []).map((c) => `${c.command_name}:${c.command_description || ''}`).join('\n') });
  const cartChk = el('input', { type: 'checkbox' });
  const catChk = el('input', { type: 'checkbox' });
  const saveCommerce = async (ev) => {
    try { await graph.post(`/${phone.id}/whatsapp_commerce_settings`, { is_cart_enabled: cartChk.checked, is_catalog_visible: catChk.checked }); toast(t('wa.saved.numCommerce'), 'ok', 1400); }
    catch (err) { if (ev?.target) ev.target.checked = !ev.target.checked; toast(err.message, 'error'); }
  };
  cartChk.addEventListener('change', saveCommerce);
  catChk.addEventListener('change', saveCommerce);
  void graph.get(`/${phone.id}/whatsapp_commerce_settings`).then((res) => {
    const cs = res?.data?.[0]; if (cs) { cartChk.checked = Boolean(cs.is_cart_enabled); catChk.checked = Boolean(cs.is_catalog_visible); }
  }).catch(() => {});

  host.append(
    el('label', { class: 'wa-check-row' }, welcomeChk, el('span', {}, t('wa.num.autoWelcome'))),
    el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.autoPrompts')), promptsIn),
    el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.num.autoCmds')), cmdsIn),
    el('div', { class: 'wa-inline' },
      button({
        label: t('chat.save'),
        variant: 'quiet',
        size: 'sm',
        onClick: async () => {
          const prompts = promptsIn.value.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 4);
          const commands = cmdsIn.value.split('\n').map((s) => s.trim()).filter(Boolean).map((line) => {
            const i = line.indexOf(':');
            return i >= 0 ? { command_name: line.slice(0, i).trim(), command_description: line.slice(i + 1).trim() } : { command_name: line, command_description: line };
          });
          try { await graph.post(`/${phone.id}/conversational_automation`, { enable_welcome_message: welcomeChk.checked, prompts, commands }); toast(t('wa.saved.numAutomation'), 'ok'); }
          catch (err) { toast(err.message, 'error'); }
        },
      }),
      el('label', { class: 'wa-check-row', style: { marginLeft: '12px' } }, cartChk, el('span', {}, t('wa.num.cartEnabled'))),
      el('label', { class: 'wa-check-row' }, catChk, el('span', {}, t('wa.num.catalogVisible'))),
    ),
  );
  return host;
}

export function renderQrTab({ phone }) {
  const host = el('div', { class: 'wa-stack-md' });
  const listHost = el('div', { class: 'wa-row-list' });
  const msgIn = el('input', { type: 'text', class: 'k-input wa-grow', maxlength: 140, placeholder: t('wa.num.qrMsg') });
  const fmtSel = buildSelect(['SVG', 'PNG'], 'SVG');
  const load = async () => {
    clear(listHost);
    const res = await graph.get(`/${phone.id}/message_qrdls`).catch(() => ({ data: [] }));
    const rows = Array.isArray(res?.data) ? res.data : [];
    if (rows.length === 0) { listHost.appendChild(el('div', { class: 'wa-hint' }, t('wa.num.qrEmpty'))); return; }
    for (const q of rows) {
      listHost.appendChild(el('div', { class: 'wa-note-item' },
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 } },
          el('div', { class: 'wa-qr-preview' }, q.code.slice(0, 6)),
          el('div', { style: { minWidth: 0 } },
            el('div', { class: 'k-mono', style: { fontWeight: 600 } }, q.code),
            el('div', { class: 'k-ellipsis' }, q.prefilled_message),
            el('div', { class: 'k-muted k-mono k-ellipsis', style: { fontSize: '12px' } }, q.deep_link_url),
          ),
        ),
        button({
          label: t('chat.delete'),
          variant: 'danger',
          size: 'sm',
          onClick: async () => {
            try { await graph.del(`/${phone.id}/message_qrdls/${encodeURIComponent(q.code)}`); toast(t('wa.deleted.numQr'), 'ok'); await load(); }
            catch (err) { toast(err.message, 'error'); }
          },
        }),
      ));
    }
  };
  host.append(el('div', { class: 'wa-inline' }, msgIn, fmtSel, button({
    label: t('wa.num.qrCreate'),
    variant: 'quiet',
    size: 'sm',
    onClick: async () => {
      try { await graph.post(`/${phone.id}/message_qrdls`, { prefilled_message: msgIn.value.trim(), generate_qr_image: fmtSel.value }); msgIn.value = ''; toast(t('wa.saved.numQrCreated'), 'ok'); await load(); }
      catch (err) { toast(err.message, 'error'); }
    },
  })), listHost);
  void load();
  return host;
}

export function renderBlockedTab({ phone }) {
  const host = el('div', { class: 'wa-stack-md' });
  const listHost = el('div', { class: 'wa-row-list' });
  const userIn = el('input', { type: 'text', class: 'k-input k-mono wa-grow', placeholder: t('wa.num.blockInput') });
  const load = async () => {
    clear(listHost);
    const res = await graph.get(`/${phone.id}/block_users`).catch(() => ({ data: [] }));
    const rows = Array.isArray(res?.data) ? res.data : [];
    if (rows.length === 0) { listHost.appendChild(el('div', { class: 'wa-hint' }, t('wa.num.blockEmpty'))); return; }
    for (const u of rows) {
      const id = u.wa_id || u.user_id || '';
      const payload = u.wa_id ? { user: u.wa_id } : { user_id: u.user_id };
      listHost.appendChild(el('div', { class: 'wa-note-item' },
        statusInline('BLOCKED', id),
        button({
          label: t('wa.num.unblockBtn'),
          variant: 'quiet',
          size: 'sm',
          onClick: async () => {
            try { await graph.del(`/${phone.id}/block_users`, { messaging_product: 'whatsapp', block_users: [payload] }); await load(); }
            catch (err) { toast(err.message, 'error'); }
          },
        }),
      ));
    }
  };
  host.append(el('div', { class: 'wa-inline' }, userIn, button({
    label: t('wa.num.blockBtn'),
    variant: 'danger',
    size: 'sm',
    onClick: async () => {
      const v = userIn.value.trim(); if (!v) return;
      const entry = v.includes('.') ? { user_id: v } : { user: v };
      try {
        const res = await graph.post(`/${phone.id}/block_users`, { messaging_product: 'whatsapp', block_users: [entry] });
        if (res?.error?.message) toast(res.error.message, 'error'); else toast(t('wa.saved.numBlocked'), 'ok');
        userIn.value = ''; await load();
      } catch (err) { toast(err.message, 'error'); }
    },
  })), listHost);
  void load();
  return host;
}
