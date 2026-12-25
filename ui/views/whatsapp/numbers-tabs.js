// Numbers sub-tabs: Profile (with preview), Calling settings, Automation/Commerce, QR codes, Blocked users.
import { api } from '../../lib/api.js';
import { clear, el, initials } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { statusPill } from '../../components/controls.js';
import { showToast } from '../../components/modals.js';
import { buildSelect, PROFILE_VERTICALS, TIMEZONE_IDS, uploadResumableMedia } from './helpers.js';

export function renderProfileTab({ phone, appId, errHost }) {
  const wrap = el('div', { class: 'wa-editor-split', style: { flex: 'none', overflow: 'visible', border: '1px solid var(--border)', borderRadius: 'var(--r-md)' } });
  const left = el('div', { style: { padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px', borderRight: '1px solid var(--border)' } });
  const right = el('div', { style: { padding: '16px', background: 'var(--bg-subtle)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start' } });
  wrap.append(left, right);

  const cur = {
    about: '', description: '', address: '', email: '', vertical: 'RETAIL', websites: [], profile_picture_handle: '',
  };
  let previewPic = '';

  const drawPreview = () => {
    clear(right);
    const picEl = previewPic
      ? el('img', { class: 'wa-profile-pic', src: previewPic, alt: phone.fields?.verified_name || '' })
      : el('div', { class: 'wa-profile-pic' }, initials(phone.fields?.verified_name || phone.id));
    const details = [
      cur.about ? el('div', {}, cur.about) : null,
      cur.description ? el('div', { class: 'muted' }, cur.description) : null,
      cur.address ? el('div', {}, `Address: ${cur.address}`) : null,
      cur.email ? el('div', { class: 'mono', style: { fontSize: '12px' } }, cur.email) : null,
      cur.websites.length > 0 ? el('div', { class: 'mono', style: { fontSize: '12px' } }, cur.websites.join(', ')) : null,
    ].filter(Boolean);
    right.appendChild(el('div', { class: 'wa-profile-card' },
      el('div', { class: 'wa-profile-banner', style: details.length === 0 ? { borderBottom: '0' } : undefined },
        picEl,
        el('strong', { style: { fontSize: '15px' } }, phone.fields?.verified_name || phone.id),
        el('span', { class: 'mono muted', style: { fontSize: '12px' } }, phone.fields?.display_phone_number || ''),
        el('span', { class: 'chip' }, cur.vertical || 'OTHER'),
      ),
      details.length > 0 ? el('div', { class: 'wa-profile-body' }, details) : null,
    ));
  };

  const fieldsHost = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } });
  const drawForm = () => {
    clear(fieldsHost);
    const picIn = el('input', {
      type: 'file', accept: 'image/png,image/jpeg',
      onChange: async (ev) => {
        const f = ev.target.files?.[0];
        if (!f || !appId) return;
        try {
          cur.profile_picture_handle = await uploadResumableMedia(appId, f);
          previewPic = URL.createObjectURL(f);
          drawPreview();
          showToast(t('wa.saved'), 'ok', 1500);
        } catch (err) { clear(errHost); errHost.textContent = err.message; }
      },
    });
    const save = async () => {
      try {
        await graph.post(`/${phone.id}/whatsapp_business_profile`, {
          messaging_product: 'whatsapp',
          about: cur.about, description: cur.description, address: cur.address,
          email: cur.email, vertical: cur.vertical, websites: cur.websites,
          ...(cur.profile_picture_handle ? { profile_picture_handle: cur.profile_picture_handle } : {}),
        });
        showToast(t('wa.saved'), 'ok');
      } catch (err) { showToast(err.message, 'error'); }
    };
    fieldsHost.append(
      el('label', { class: 'field-label' }, t('wa.num.profilePic'), picIn),
      el('label', { class: 'field-label' }, t('wa.num.profileAbout'), el('input', { type: 'text', class: 'input', value: cur.about, onInput: (ev) => { cur.about = ev.target.value; drawPreview(); } })),
      el('label', { class: 'field-label' }, t('wa.num.profileDesc'), el('textarea', { class: 'textarea', rows: 2, value: cur.description, onInput: (ev) => { cur.description = ev.target.value; drawPreview(); } })),
      el('div', { class: 'wa-grid-2' },
        el('label', { class: 'field-label' }, t('wa.num.profileVertical'), buildSelect(PROFILE_VERTICALS, cur.vertical, (v) => { cur.vertical = v; drawPreview(); })),
        el('label', { class: 'field-label' }, t('wa.num.profileEmail'), el('input', { type: 'email', class: 'input', value: cur.email, onInput: (ev) => { cur.email = ev.target.value; drawPreview(); } })),
      ),
      el('label', { class: 'field-label' }, t('wa.num.profileAddr'), el('input', { type: 'text', class: 'input', maxlength: 256, value: cur.address, onInput: (ev) => { cur.address = ev.target.value; drawPreview(); } })),
      el('label', { class: 'field-label' }, t('wa.num.profileWeb'), el('input', { type: 'text', class: 'input', value: cur.websites.join(', '), onInput: (ev) => { cur.websites = ev.target.value.split(',').map((s) => s.trim()).filter(Boolean); drawPreview(); } })),
      el('div', {}, el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void save() }, t('chat.save'))),
    );
  };

  left.append(el('strong', {}, t('wa.num.profileTitle')), fieldsHost);
  drawForm(); drawPreview();

  void graph.get(`/${phone.id}/whatsapp_business_profile`, { fields: 'about,address,description,email,profile_picture_url,vertical,websites' }).then((res) => {
    const p = res?.data?.[0];
    if (p) {
      cur.about = p.about || ''; cur.description = p.description || ''; cur.address = p.address || '';
      cur.email = p.email || ''; cur.vertical = p.vertical || 'RETAIL';
      cur.websites = Array.isArray(p.websites) ? p.websites : [];
      drawForm(); drawPreview();
    }
  }).catch(() => {});
  return wrap;
}

export function renderCallingTab({ phone, onReload }) {
  const host = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '16px' } });
  const renderBody = (cfg) => {
    clear(host);
    const c = cfg?.calling || {};
    const statusSel = buildSelect(['ENABLED', 'DISABLED'], c.status || 'DISABLED');
    const iconSel = buildSelect(['DEFAULT', 'DISABLE_ALL'], c.call_icon_visibility || 'DEFAULT');
    const permSel = buildSelect(['ALLOW_APPROVED_PERMISSION_ONLY', 'ALLOW_UNLESS_PERMISSION_REVOKED'], c.call_permission_mode || 'ALLOW_APPROVED_PERMISSION_ONLY');
    const cbSel = buildSelect(['ENABLED', 'DISABLED'], c.callback_permission_status || 'DISABLED');
    const hoursChk = el('input', { type: 'checkbox', checked: c.call_hours?.status === 'ENABLED' });
    const tzIn = el('input', { type: 'text', class: 'input mono', value: c.call_hours?.timezone_id || 'UTC' });
    const sipSel = buildSelect(['ENABLED', 'DISABLED'], c.sip?.status || 'DISABLED');
    const sipHostIn = el('input', { type: 'text', class: 'input mono', value: c.sip?.servers?.[0]?.hostname || '' });
    const sipPortIn = el('input', { type: 'number', class: 'input tabular', value: String(c.sip?.servers?.[0]?.port || 5061) });
    const restrictions = Array.isArray(c.restrictions?.restrictions_list) ? c.restrictions.restrictions_list : [];
    const rTypeSel = buildSelect([
      'RESTRICTED_BUSINESS_INITIATED_CALLING',
      'RESTRICTED_USER_INITIATED_CALLING',
      'RESTRICTED_USER_INITIATED_CALLING_CALL_BUTTON_HIDDEN',
    ], 'RESTRICTED_BUSINESS_INITIATED_CALLING');

    const save = async () => {
      const calling = {
        status: statusSel.value,
        call_icon_visibility: iconSel.value,
        call_permission_mode: permSel.value,
        callback_permission_status: cbSel.value,
        ...(hoursChk.checked ? { call_hours: { status: 'ENABLED', timezone_id: tzIn.value.trim() || 'UTC', weekly_operating_hours: [{ day_of_week: 'MONDAY', open_time: '0900', close_time: '1800' }] } } : { call_hours: { status: 'DISABLED' } }),
        sip: sipSel.value === 'ENABLED' && sipHostIn.value.trim()
          ? { status: 'ENABLED', servers: [{ hostname: sipHostIn.value.trim(), port: Number(sipPortIn.value) || 5061 }] }
          : { status: 'DISABLED' },
      };
      try { await graph.post(`/${phone.id}/settings`, { calling }); showToast(t('wa.saved'), 'ok'); await load(); }
      catch (err) { showToast(err.message, 'error'); }
    };

    host.append(
      el('div', { class: 'wa-section' },
        el('div', { class: 'wa-grid-2' },
          el('label', { class: 'field-label' }, t('wa.num.callStatus'), statusSel),
          el('label', { class: 'field-label' }, t('wa.num.callIcon'), iconSel),
          el('label', { class: 'field-label' }, t('wa.num.callPermMode'), permSel),
          el('label', { class: 'field-label' }, t('wa.num.callCallback'), cbSel),
        ),
        el('div', { class: 'wa-grid-2' },
          el('label', { class: 'check-row', style: { marginTop: '18px' } }, hoursChk, el('span', {}, t('wa.num.callHours'))),
          el('label', { class: 'field-label' }, t('wa.num.callTz'), tzIn),
        ),
        el('div', { class: 'wa-grid-3' },
          el('label', { class: 'field-label' }, t('wa.num.sipStatus'), sipSel),
          el('label', { class: 'field-label' }, t('wa.num.sipHost'), sipHostIn),
          el('label', { class: 'field-label' }, t('wa.num.sipPort'), sipPortIn),
        ),
        el('div', {}, el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void save() }, t('chat.save'))),
      ),
      el('div', { class: 'wa-section' },
        el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.num.callRestrict'))),
        el('div', { class: 'wa-inline' }, rTypeSel, el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: async () => {
          try { await api.setCallingRestriction(phone.id, rTypeSel.value); showToast(t('wa.saved'), 'ok'); await load(); onReload?.(); }
          catch (err) { showToast(err.message, 'error'); }
        } }, t('biz.phone.restrictCall'))),
        restrictions.length > 0 ? el('div', { class: 'wa-note-list' }, restrictions.map((r) => el('div', { class: 'wa-note-item' },
          el('span', { class: 'mono' }, r.type),
          el('button', { type: 'button', class: 'btn btn-sm', onClick: async () => { await api.clearCallingRestriction(phone.id, r.type); await load(); } }, t('biz.phone.clearRestrict')),
        ))) : el('div', { class: 'inline-hint' }, '—'),
      ),
    );
  };
  const load = async () => {
    try { renderBody(await graph.get(`/${phone.id}/settings`)); }
    catch { renderBody({}); }
  };
  void load();
  return host;
}

export function renderAutomationTab({ phone }) {
  const host = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '16px' } });
  const auto = phone.fields?.conversational_automation || {};
  const welcomeChk = el('input', { type: 'checkbox', checked: Boolean(auto.enable_welcome_message) });
  const promptsIn = el('textarea', { class: 'textarea', rows: 3, value: (auto.prompts || []).join('\n') });
  const cmdsIn = el('textarea', { class: 'textarea mono', rows: 3, value: (auto.commands || []).map((c) => `${c.command_name}:${c.command_description || ''}`).join('\n') });
  const cartChk = el('input', { type: 'checkbox' });
  const catChk = el('input', { type: 'checkbox' });

  void graph.get(`/${phone.id}/whatsapp_commerce_settings`).then((res) => {
    const cs = res?.data?.[0];
    if (cs) { cartChk.checked = Boolean(cs.is_cart_enabled); catChk.checked = Boolean(cs.is_catalog_visible); }
  }).catch(() => {});

  host.append(
    el('div', { class: 'wa-section' },
      el('label', { class: 'check-row' }, welcomeChk, el('span', {}, t('wa.num.autoWelcome'))),
      el('label', { class: 'field-label' }, t('wa.num.autoPrompts'), promptsIn),
      el('label', { class: 'field-label' }, t('wa.num.autoCmds'), cmdsIn),
      el('div', {}, el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: async () => {
        const prompts = promptsIn.value.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 4);
        const commands = cmdsIn.value.split('\n').map((s) => s.trim()).filter(Boolean).map((line) => {
          const i = line.indexOf(':');
          return i >= 0 ? { command_name: line.slice(0, i).trim(), command_description: line.slice(i + 1).trim() } : { command_name: line, command_description: line };
        });
        try { await graph.post(`/${phone.id}/conversational_automation`, { enable_welcome_message: welcomeChk.checked, prompts, commands }); showToast(t('wa.saved'), 'ok'); }
        catch (err) { showToast(err.message, 'error'); }
      } }, t('chat.save'))),
    ),
    el('div', { class: 'wa-section' },
      el('label', { class: 'check-row' }, cartChk, el('span', {}, t('wa.num.cartEnabled'))),
      el('label', { class: 'check-row' }, catChk, el('span', {}, t('wa.num.catalogVisible'))),
      el('div', {}, el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: async () => {
        try { await graph.post(`/${phone.id}/whatsapp_commerce_settings`, { is_cart_enabled: cartChk.checked, is_catalog_visible: catChk.checked }); showToast(t('wa.saved'), 'ok'); }
        catch (err) { showToast(err.message, 'error'); }
      } }, t('chat.save'))),
    ),
  );
  return host;
}

export function renderQrTab({ phone }) {
  const host = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } });
  const listHost = el('div', { class: 'wa-note-list' });
  const msgIn = el('input', { type: 'text', class: 'input', maxlength: 140, placeholder: t('wa.num.qrMsg') });
  const fmtSel = buildSelect(['SVG', 'PNG'], 'SVG');
  const load = async () => {
    clear(listHost);
    const res = await graph.get(`/${phone.id}/message_qrdls`).catch(() => ({ data: [] }));
    const rows = Array.isArray(res?.data) ? res.data : [];
    if (rows.length === 0) { listHost.appendChild(el('div', { class: 'empty-state' }, t('wa.num.qrEmpty'))); return; }
    for (const q of rows) {
      listHost.appendChild(el('div', { class: 'wa-note-item' },
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '12px' } },
          el('div', { class: 'wa-qr-preview' }, q.code.slice(0, 6)),
          el('div', {}, el('div', { class: 'mono', style: { fontWeight: 600 } }, q.code), el('div', {}, q.prefilled_message), el('div', { class: 'muted mono', style: { fontSize: '11px' } }, q.deep_link_url)),
        ),
        el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: async () => {
          try { await graph.del(`/${phone.id}/message_qrdls/${encodeURIComponent(q.code)}`); showToast(t('wa.deleted'), 'ok'); await load(); }
          catch (err) { showToast(err.message, 'error'); }
        } }, t('chat.delete')),
      ));
    }
  };
  host.append(
    el('div', { class: 'wa-inline' }, msgIn, fmtSel, el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: async () => {
      try { await graph.post(`/${phone.id}/message_qrdls`, { prefilled_message: msgIn.value.trim(), generate_qr_image: fmtSel.value }); msgIn.value = ''; showToast(t('wa.saved'), 'ok'); await load(); }
      catch (err) { showToast(err.message, 'error'); }
    } }, t('wa.num.qrCreate'))),
    listHost,
  );
  void load();
  return host;
}

export function renderBlockedTab({ phone }) {
  const host = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } });
  const listHost = el('div', { class: 'wa-note-list' });
  const userIn = el('input', { type: 'text', class: 'input mono', placeholder: t('wa.num.blockInput') });
  const load = async () => {
    clear(listHost);
    const res = await graph.get(`/${phone.id}/block_users`).catch(() => ({ data: [] }));
    const rows = Array.isArray(res?.data) ? res.data : [];
    if (rows.length === 0) { listHost.appendChild(el('div', { class: 'empty-state' }, t('wa.num.blockEmpty'))); return; }
    for (const u of rows) {
      const id = u.wa_id || u.user_id || '';
      const payload = u.wa_id ? { user: u.wa_id } : { user_id: u.user_id };
      listHost.appendChild(el('div', { class: 'wa-note-item' },
        el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, el('span', { class: 'mono' }, id), statusPill('BLOCKED')),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: async () => {
          try { await graph.del(`/${phone.id}/block_users`, { messaging_product: 'whatsapp', block_users: [payload] }); await load(); }
          catch (err) { showToast(err.message, 'error'); }
        } }, t('wa.num.unblockBtn')),
      ));
    }
  };
  host.append(
    el('div', { class: 'wa-inline' }, userIn, el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: async () => {
      const v = userIn.value.trim();
      if (!v) return;
      const entry = v.includes('.') ? { user_id: v } : { user: v };
      try {
        const res = await graph.post(`/${phone.id}/block_users`, { messaging_product: 'whatsapp', block_users: [entry] });
        if (res?.error?.message) showToast(res.error.message, 'error');
        else showToast(t('wa.saved'), 'ok');
        userIn.value = ''; await load();
      } catch (err) { showToast(err.message, 'error'); }
    } }, t('wa.num.blockBtn'))),
    listHost,
  );
  void load();
  return host;
}
void TIMEZONE_IDS;
