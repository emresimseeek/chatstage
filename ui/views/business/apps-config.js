// Application sub-tabs: Permissions (review state/access level), Webhooks per object, and Roles.
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { graph } from '../../lib/graph.js';
import { getLang } from '../../i18n/index.js';
import { copyableId, statusPill, toggleSwitch } from '../../components/controls.js';
import { bt } from './text.js';
import { ctrlReq, errorSlot, fieldRow, findAppToken, makeDataTable, section, toastErr, toastOk } from './ui.js';

const WEBHOOK_OBJECTS = {
  whatsapp_business_account: ['messages', 'message_template_status_update', 'account_update', 'phone_number_quality_update', 'phone_number_name_update', 'calls'],
  page: ['messages', 'messaging_postbacks', 'messaging_seen', 'feed', 'leadgen', 'message_reactions'],
  instagram: ['messages', 'comments', 'mentions', 'story_insights', 'messaging_postbacks'],
  user: ['email', 'name', 'picture'],
  application: ['business_integration_install', 'business_integration_uninstall', 'business_integration_update'],
  ad_account: ['in_process_ad_objects', 'with_issues_ad_objects'],
};

const KNOWN_PERMS = [
  'public_profile', 'pages_show_list', 'pages_messaging', 'pages_manage_metadata', 'pages_read_engagement',
  'pages_manage_posts', 'pages_manage_engagement', 'pages_manage_ads', 'leads_retrieval',
  'instagram_basic', 'instagram_manage_messages', 'instagram_manage_comments', 'instagram_content_publish',
  'whatsapp_business_management', 'whatsapp_business_messaging', 'business_management',
  'ads_read', 'ads_management', 'catalog_management',
];

export function renderAppPermissions(ctx, app) {
  const err = errorSlot();
  const perms = Array.isArray(app.permissions) ? app.permissions : [];
  const permIn = el('input', { type: 'text', class: 'input', list: `perms-list-${app.id}`, placeholder: 'e.g. pages_messaging' });
  const datalist = el('datalist', { id: `perms-list-${app.id}` }, KNOWN_PERMS.map((p) => el('option', { value: p })));
  const lvlSel = el('select', { class: 'select bm-inline-select' },
    el('option', { value: 'standard' }, 'standard'),
    el('option', { value: 'advanced' }, 'advanced'),
  );
  const stSel = el('select', { class: 'select bm-inline-select' },
    ['live', 'in_review', 'rejected', 'not_submitted'].map((s) => el('option', { value: s }, s)),
  );

  const upsert = async (permission, access_level, status) => {
    err.clear();
    try {
      await ctrlReq('POST', `/_sim/business/apps/${encodeURIComponent(app.id)}/access-level`, { permission, access_level, status });
      toastOk(bt('common.updated'));
      await ctx.reload();
    } catch (e) { err.show(e); }
  };

  const cols = [
    { label: 'Permission', render: (p) => el('span', { class: 'mono' }, p.permission) },
    { label: bt('apps.perms.level'), render: (p) => el('select', {
      class: 'select bm-compact-select',
      onChange: (ev) => void upsert(p.permission, ev.target.value, p.status),
    }, ['standard', 'advanced'].map((l) => el('option', { value: l, selected: p.access_level === l }, l))) },
    { label: bt('apps.perms.state'), render: (p) => el('select', {
      class: 'select bm-compact-select',
      onChange: (ev) => void upsert(p.permission, p.access_level, ev.target.value),
    }, ['live', 'in_review', 'rejected', 'not_submitted'].map((s) => el('option', { value: s, selected: p.status === s }, s))) },
  ];

  return el('div', { class: 'bm-stack' },
    err.el,
    section(bt('apps.tab.permissions'), [
      perms.length ? makeDataTable(cols, perms) : el('div', { class: 'inline-hint' }, bt('apps.perms.empty')),
      el('div', { class: 'bm-inline-row' },
        permIn, datalist, lvlSel, stSel,
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          onClick: () => {
            const name = permIn.value.trim();
            if (name) void upsert(name, lvlSel.value, stSel.value);
          },
        }, bt('apps.perms.add')),
      ),
    ]),
  );
}

export function renderAppWebhooks(ctx, app) {
  const err = errorSlot();
  const appTok = findAppToken(app);
  const subs = Array.isArray(app.subscriptions) ? app.subscriptions : [];
  const objSel = el('select', { class: 'select' }, Object.keys(WEBHOOK_OBJECTS).map((o) => el('option', { value: o }, o)));
  const urlIn = el('input', { type: 'url', class: 'input mono', placeholder: 'http://127.0.0.1:9999/webhook' });
  const verifyIn = el('input', { type: 'text', class: 'input mono', value: 'sim-verify-token' });
  const fieldsHost = el('div', { class: 'bm-wh-fields' });
  let selectedFields = new Set(['messages']);

  function fillFields() {
    clear(fieldsHost);
    const obj = objSel.value;
    const existing = subs.find((s) => s.object === obj);
    if (existing) {
      urlIn.value = existing.callback_url || '';
      verifyIn.value = existing.verify_token || '';
      selectedFields = new Set((existing.fields || []).map((f) => f.name));
    } else {
      selectedFields = new Set((WEBHOOK_OBJECTS[obj] || []).slice(0, 1));
    }
    for (const fname of WEBHOOK_OBJECTS[obj] || []) {
      const row = el('div', { class: 'bm-wh-field-row' },
        el('div', { class: 'bm-wh-field-info' },
          el('span', { class: 'mono' }, fname),
          el('span', { class: 'muted bm-xs' }, 'v27.0'),
        ),
        el('div', { class: 'bm-wh-field-actions' },
          el('button', {
            type: 'button',
            class: 'btn btn-sm',
            onClick: async () => {
              err.clear();
              try {
                await ctrlReq('POST', `/_sim/business/apps/${encodeURIComponent(app.id)}/webhooks/test`, { object: obj, field: fname });
                toastOk(bt('apps.wh.tested', { field: fname }));
                await ctx.reload();
              } catch (e) { err.show(e); }
            },
          }, bt('apps.wh.test')),
          toggleSwitch(selectedFields.has(fname), (on) => {
            if (on) selectedFields.add(fname);
            else selectedFields.delete(fname);
            fillFields();
          }, fname),
        ),
      );
      fieldsHost.appendChild(row);
    }
  }
  objSel.addEventListener('change', fillFields);
  fillFields();

  const subBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary btn-sm',
    onClick: async () => {
      err.clear();
      try {
        await graph.post(`/${app.id}/subscriptions`, {
          object: objSel.value,
          callback_url: urlIn.value.trim(),
          verify_token: verifyIn.value.trim(),
          fields: [...selectedFields].join(','),
        }, appTok);
        toastOk(bt('common.saved'));
        await ctx.reload();
      } catch (e) { err.show(e); }
    },
  }, bt('apps.wh.subscribe'));

  const unsubBtn = el('button', {
    type: 'button',
    class: 'btn btn-danger btn-sm',
    onClick: async () => {
      err.clear();
      try {
        await graph.del(`/${app.id}/subscriptions`, { object: objSel.value }, appTok);
        toastOk(bt('common.deleted'));
        await ctx.reload();
      } catch (e) { err.show(e); }
    },
  }, bt('apps.wh.unsubscribe'));

  const appDeliveries = (ctx.webhooks || []).filter((w) => !w.appId || w.appId === app.id).slice(0, 12);
  const delivCols = [
    { label: 'Time', render: (w) => el('span', { class: 'tabular bm-xs' }, formatDateTime(w.createdAt, getLang())) },
    { label: bt('apps.wh.object'), render: (w) => el('span', { class: 'mono bm-xs' }, `${w.object}/${w.field}`) },
    { label: bt('common.status'), render: (w) => statusPill(w.status || 'pending') },
    { label: bt('apps.wh.callback'), render: (w) => el('span', { class: 'mono bm-xs' }, w.callbackUrl || '—') },
  ];

  return el('div', { class: 'bm-stack' },
    err.el,
    section(bt('apps.tab.webhooks'), [
      el('div', { class: 'inline-hint' }, bt('apps.wh.note')),
      el('div', { class: 'bm-grid-2' }, fieldRow(bt('apps.wh.object'), objSel), fieldRow(bt('apps.wh.verify'), verifyIn)),
      fieldRow(bt('apps.wh.callback'), urlIn),
      fieldsHost,
      el('div', { class: 'bm-btn-row' }, subBtn, unsubBtn),
    ]),
    subs.length > 0 ? section(bt('apps.wh.fields'), makeDataTable([
      { label: bt('apps.wh.object'), render: (s) => el('span', { class: 'mono' }, s.object) },
      { label: bt('apps.wh.callback'), render: (s) => el('span', { class: 'mono bm-xs' }, s.callback_url) },
      { label: bt('apps.wh.fields'), render: (s) => el('div', { class: 'chip-list' }, (s.fields || []).map((f) => el('span', { class: 'chip mono' }, `${f.name} · ${f.version}`))) },
    ], subs)) : null,
    section(bt('apps.wh.recent'), appDeliveries.length ? makeDataTable(delivCols, appDeliveries) : el('div', { class: 'inline-hint' }, bt('apps.wh.noRecent'))),
  );
}

export function renderAppRoles(ctx, app) {
  const err = errorSlot();
  const roles = Array.isArray(app.roles) ? app.roles : [];
  const users = (ctx.objects || []).filter((o) => o.type === 'User' || o.type === 'SystemUser');
  const userSel = el('select', { class: 'select bm-inline-select' },
    users.map((u) => el('option', { value: u.id }, `${u.fields?.name || u.id} (${u.id})`)),
  );
  const roleSel = el('select', { class: 'select bm-inline-select' },
    ['administrators', 'developers', 'testers', 'analytics_users'].map((r) => el('option', { value: r }, r)),
  );

  const mutate = async (user_id, role, action) => {
    err.clear();
    try {
      await ctrlReq('POST', `/_sim/business/apps/${encodeURIComponent(app.id)}/roles`, { user_id, role, action });
      toastOk(bt('common.updated'));
      await ctx.reload();
    } catch (e) { toastErr(e); err.show(e); }
  };

  const cols = [
    { label: bt('apps.roles.user'), render: (r) => copyableId(r.user) },
    { label: bt('apps.roles.role'), render: (r) => el('span', { class: 'mono' }, r.role) },
    { label: bt('common.actions'), num: true, render: (r) => el('button', {
      type: 'button',
      class: 'btn btn-danger btn-sm',
      onClick: () => void mutate(r.user, r.role, 'remove'),
    }, bt('common.remove')) },
  ];

  return el('div', { class: 'bm-stack' },
    err.el,
    section(bt('apps.tab.roles'), [
      roles.length ? makeDataTable(cols, roles) : el('div', { class: 'inline-hint' }, bt('common.empty')),
      el('div', { class: 'bm-inline-row' },
        userSel, roleSel,
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void mutate(userSel.value, roleSel.value, 'add') }, bt('apps.roles.add')),
      ),
    ]),
  );
}
