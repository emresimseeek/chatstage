// Application sub-tabs: Access level (grouped permissions), Webhooks, and Roles.
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { graph } from '../../lib/graph.js';
import { getLang } from '../../i18n/index.js';
import { icon } from '../../components/icons.js';
import { button, dialog, emptyState, searchBox, table, toggle } from '../../components/kit.js';
import { bt, enumLabel } from './text.js';
import {
  confirmDelete,
  ctrlReq,
  errorSlot,
  fieldRow,
  findAppToken,
  rowMoreButton,
  section,
  statusCell,
  toastErr,
  toastOk,
} from './ui.js';

export function renderAppPermissions(ctx, app) {
  const err = errorSlot();
  const perms = Array.isArray(app.permissions) ? app.permissions : [];
  const permMap = new Map(perms.map((p) => [p.permission, p]));
  const groups = ctx.permissionsCatalog?.groups || [];
  const listHost = el('div', { class: 'bm-stack' });
  let query = '';

  const upsert = async (permission, access_level, status) => {
    err.clear();
    try {
      await ctrlReq('POST', `/_sim/business/apps/${encodeURIComponent(app.id)}/access-level`, { permission, access_level, status });
      toastOk(bt('common.updated'));
      await ctx.reload();
    } catch (e) { err.show(e); }
  };

  function renderGroups() {
    clear(listHost);
    const q = query.trim().toLowerCase();
    for (const grp of groups) {
      const names = grp.permissions.filter((n) => !q || n.toLowerCase().includes(q));
      if (names.length === 0) continue;
      const rows = names.map((name) => permMap.get(name) || { permission: name, access_level: 'standard', status: 'not_submitted' });
      const cols = [
        { label: 'Permission', render: (p) => el('span', { class: 'k-mono' }, p.permission) },
        {
          label: bt('apps.perms.level'),
          render: (p) => el('select', {
            class: 'k-select bm-compact-select',
            onChange: (ev) => void upsert(p.permission, ev.target.value, p.status === 'not_submitted' ? 'live' : p.status),
          }, ['standard', 'advanced'].map((l) => el('option', { value: l, selected: p.access_level === l }, enumLabel('accessLevel', l)))),
        },
        {
          label: bt('apps.perms.state'),
          align: 'right',
          render: (p) => el('select', {
            class: 'k-select bm-compact-select',
            onChange: (ev) => void upsert(p.permission, p.access_level, ev.target.value),
          }, ['live', 'in_review', 'rejected', 'not_submitted'].map((s) => el('option', { value: s, selected: p.status === s }, enumLabel('permState', s)))),
        },
      ];
      listHost.appendChild(section(`${enumLabel('permGroup', grp.group)} (${rows.length})`, table({ columns: cols, rows, rowId: (r) => r.permission })));
    }
    if (!listHost.firstChild) listHost.appendChild(emptyState({ message: bt('common.empty') }));
  }

  const search = searchBox({ placeholder: bt('common.search'), onInput: (v) => { query = v; renderGroups(); } });
  renderGroups();
  return el('div', { class: 'bm-stack' },
    err.el,
    el('div', { class: 'bm-toolbar' },
      search.el,
      el('span', { class: 'k-muted k-num' }, `${perms.length} configured · ${ctx.permissionsCatalog?.total || 0} total`),
    ),
    listHost,
  );
}

const lastWebhookObjectByApp = new Map();

export function renderAppWebhooks(ctx, app) {
  const err = errorSlot();
  const appTok = findAppToken(app);
  const subs = Array.isArray(app.subscriptions) ? app.subscriptions : [];
  const catalog = ctx.webhookCatalog?.objects || [];
  const rememberedObj = lastWebhookObjectByApp.get(app.id);
  const defaultObj = rememberedObj && catalog.some((o) => o.object === rememberedObj)
    ? rememberedObj
    : (catalog.find((o) => o.object === 'whatsapp_business_account') ? 'whatsapp_business_account' : (catalog[0]?.object || 'page'));

  const objSel = el('select', { class: 'k-select' },
    catalog.map((o) => el('option', { value: o.object, selected: o.object === defaultObj }, `${o.object} (${o.fields.length})`)),
  );
  const urlIn = el('input', { type: 'url', class: 'k-input k-mono', placeholder: 'http://127.0.0.1:9999/webhook' });
  const verifyIn = el('input', { type: 'text', class: 'k-input k-mono', value: 'sim-verify-token' });
  const onlySubChk = el('input', { type: 'checkbox' });
  const countEl = el('span', { class: 'k-muted k-num' });
  const fieldsHost = el('div', { class: 'bm-wh-fields' });
  let query = '';
  let savedFields = new Set();
  let selectedFields = new Set();

  function loadObjectDefaults() {
    const obj = objSel.value;
    lastWebhookObjectByApp.set(app.id, obj);
    const existing = subs.find((s) => s.object === obj);
    urlIn.value = existing?.callback_url || '';
    verifyIn.value = existing?.verify_token || 'sim-verify-token';
    savedFields = new Set(existing ? (existing.fields || []).map((f) => f.name) : []);
    selectedFields = new Set(savedFields);
    renderFields();
  }

  function renderFields() {
    clear(fieldsHost);
    const obj = objSel.value;
    const meta = catalog.find((o) => o.object === obj);
    const q = query.trim().toLowerCase();
    const onlySub = onlySubChk.checked;
    const allFields = meta?.fields || [];
    const shown = allFields.filter((f) => (!q || f.name.toLowerCase().includes(q)) && (!onlySub || selectedFields.has(f.name) || savedFields.has(f.name)));
    let added = 0;
    let removed = 0;
    for (const name of selectedFields) if (!savedFields.has(name)) added += 1;
    for (const name of savedFields) if (!selectedFields.has(name)) removed += 1;
    clear(countEl);
    countEl.append(`${savedFields.size} saved`);
    if (added > 0 || removed > 0) {
      const delta = [added > 0 ? `+${added}` : '', removed > 0 ? `-${removed}` : ''].filter(Boolean).join(', ');
      countEl.append(' · ', el('span', { class: 'k-bad' }, `${delta} unsaved`));
    }
    countEl.append(` · ${meta?.with_sample ?? 0} / ${allFields.length}`);

    if (shown.length === 0) {
      fieldsHost.appendChild(emptyState({ message: bt('common.empty') }));
      return;
    }
    for (const f of shown) {
      const testBtn = button({
        label: bt('apps.wh.test'),
        size: 'sm',
        disabled: !f.has_sample,
        onClick: async () => {
          err.clear();
          try {
            lastWebhookObjectByApp.set(app.id, obj);
            await ctrlReq('POST', '/_sim/login/webhooks/test', { app_id: app.id, object: obj, field: f.name });
            toastOk(bt('apps.wh.tested', { field: f.name }));
            await ctx.reload();
          } catch (e) { err.show(e); }
        },
      });
      fieldsHost.appendChild(el('div', { class: 'bm-wh-field-row' },
        el('div', { class: 'bm-wh-field-info' },
          el('span', { class: 'k-mono' }, f.name),
          el('span', { class: 'k-muted' }, f.version || ctx.webhookCatalog?.version || 'v27.0'),
        ),
        el('div', { class: 'bm-wh-field-actions' },
          testBtn,
          toggle({
            checked: selectedFields.has(f.name),
            ariaLabel: f.name,
            onChange: (on) => {
              if (on) selectedFields.add(f.name);
              else selectedFields.delete(f.name);
              renderFields();
            },
          }),
        ),
      ));
    }
  }

  const search = searchBox({ placeholder: bt('common.search'), onInput: (v) => { query = v; renderFields(); } });
  objSel.addEventListener('change', loadObjectDefaults);
  onlySubChk.addEventListener('change', renderFields);
  loadObjectDefaults();

  const subBtn = button({
    label: bt('apps.wh.subscribe'),
    variant: 'main',
    onClick: async () => {
      err.clear();
      try {
        lastWebhookObjectByApp.set(app.id, objSel.value);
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
  });
  const unsubBtn = button({
    label: bt('apps.wh.unsubscribe'),
    variant: 'danger',
    onClick: () => confirmDelete(objSel.value, `${bt('apps.wh.unsubscribe')}: ${objSel.value}?`, async () => {
      lastWebhookObjectByApp.set(app.id, objSel.value);
      await graph.del(`/${app.id}/subscriptions`, { object: objSel.value }, appTok);
      toastOk(bt('common.deleted'));
      await ctx.reload();
    }),
  });

  const appDeliveries = (ctx.webhooks || []).filter((w) => !w.appId || w.appId === app.id).slice(0, 12);
  const delivCols = [
    { label: 'Time', render: (w) => el('span', { class: 'k-num k-muted' }, formatDateTime(w.createdAt, getLang())) },
    { label: bt('apps.wh.object'), render: (w) => el('span', { class: 'k-mono' }, `${w.object}/${w.field}`) },
    { label: bt('common.status'), render: (w) => statusCell(w.status === 'delivered' || w.status === 'ok' ? 'ok' : w.status === 'failed' ? 'bad' : 'warn', w.status || 'pending') },
    { label: bt('apps.wh.callback'), align: 'right', render: (w) => el('span', { class: 'k-mono k-muted' }, w.callbackUrl || '—') },
  ];

  return el('div', { class: 'bm-stack' },
    err.el,
    el('div', { class: 'bm-grid-2' }, fieldRow(bt('apps.wh.object'), objSel), fieldRow(bt('apps.wh.verify'), verifyIn)),
    fieldRow(bt('apps.wh.callback'), urlIn),
    el('div', { class: 'bm-toolbar' },
      search.el,
      el('label', { class: 'bm-check-row' }, onlySubChk, el('span', {}, 'Only subscribed')),
      countEl,
    ),
    fieldsHost,
    el('div', { class: 'bm-btn-row' }, subBtn, unsubBtn),
    section(bt('apps.wh.recent'), appDeliveries.length > 0 ? table({ columns: delivCols, rows: appDeliveries }) : el('span', { class: 'k-muted' }, bt('apps.wh.noRecent'))),
  );
}

export function renderAppRoles(ctx, app) {
  const roles = Array.isArray(app.roles) ? app.roles : [];
  const users = (ctx.objects || []).filter((o) => o.type === 'User' || o.type === 'SystemUser');

  const userName = (id) => {
    const u = users.find((x) => x.id === id);
    return u?.fields?.name || id;
  };

  const mutate = async (user_id, role, action) => {
    await ctrlReq('POST', `/_sim/business/apps/${encodeURIComponent(app.id)}/roles`, { user_id, role, action });
    toastOk(bt('common.updated'));
    await ctx.reload();
  };

  const openAddDialog = () => {
    const err = errorSlot();
    const userSel = el('select', { class: 'k-select' }, users.map((u) => el('option', { value: u.id }, u.fields?.name || u.id)));
    const roleSel = el('select', { class: 'k-select' }, ['administrators', 'developers', 'testers', 'analytics_users'].map((r) => el('option', { value: r }, enumLabel('role', r))));
    let dlg;
    const submit = button({
      label: bt('apps.roles.add'),
      variant: 'main',
      onClick: async () => {
        err.clear();
        try {
          await mutate(userSel.value, roleSel.value, 'add');
          dlg.close();
        } catch (e) { err.show(e); }
      },
    });
    dlg = dialog({
      title: bt('apps.roles.add'),
      body: el('div', { class: 'bm-form' }, err.el, fieldRow(bt('apps.roles.user'), userSel), fieldRow(bt('apps.roles.role'), roleSel)),
      footer: [button({ label: bt('common.cancel'), onClick: () => dlg.close() }), submit],
    });
  };

  const addBtn = button({ label: bt('apps.roles.add'), variant: 'main', onClick: openAddDialog });
  const cols = [
    { label: bt('apps.roles.user'), render: (r) => el('span', { class: 'bm-cell-title' }, userName(r.user)) },
    { label: bt('apps.roles.role'), render: (r) => el('span', {}, enumLabel('role', r.role)) },
    {
      label: '',
      align: 'right',
      render: (r) => rowMoreButton([
        {
          icon: icon.trash(15),
          label: bt('common.remove'),
          danger: true,
          onSelect: () => confirmDelete(userName(r.user), bt('apps.roles.removeWarn', { user: userName(r.user), role: enumLabel('role', r.role) }), async () => {
            await mutate(r.user, r.role, 'remove');
          }),
        },
      ]),
    },
  ];

  return el('div', { class: 'bm-stack' },
    section('', roles.length > 0 ? table({ columns: cols, rows: roles, rowId: (r) => `${r.user}-${r.role}` }) : emptyState({ message: bt('common.empty'), action: addBtn }), roles.length > 0 ? addBtn : null),
  );
}
