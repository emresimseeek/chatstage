// Application sub-tabs: Permissions (engine catalog, grouped & searchable), Webhooks (engine catalog, sample Test), and Roles.
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { graph } from '../../lib/graph.js';
import { getLang } from '../../i18n/index.js';
import { copyableId, statusPill, toggleSwitch } from '../../components/controls.js';
import { bt, enumLabel } from './text.js';
import { ctrlReq, errorSlot, fieldRow, findAppToken, makeDataTable, section, toastErr, toastOk } from './ui.js';

export function renderAppPermissions(ctx, app) {
  const err = errorSlot();
  const perms = Array.isArray(app.permissions) ? app.permissions : [];
  const permMap = new Map(perms.map((p) => [p.permission, p]));
  const groups = ctx.permissionsCatalog?.groups || [];
  const searchIn = el('input', { type: 'search', class: 'input', placeholder: bt('common.search') });
  const listHost = el('div', { class: 'bm-stack' });

  const upsert = async (permission, access_level, status) => {
    err.clear();
    try {
      await ctrlReq('POST', `/_sim/business/apps/${encodeURIComponent(app.id)}/access-level`, { permission, access_level, status });
      toastOk(`${permission} updated`);
      await ctx.reload();
    } catch (e) { err.show(e); }
  };

  function renderGroups() {
    clear(listHost);
    const q = searchIn.value.trim().toLowerCase();
    for (const grp of groups) {
      const names = grp.permissions.filter((n) => !q || n.toLowerCase().includes(q));
      if (names.length === 0) continue;
      const rows = names.map((name) => permMap.get(name) || { permission: name, access_level: 'standard', status: 'not_submitted' });
      const cols = [
        { label: 'Permission', render: (p) => el('span', { class: 'mono bm-xs' }, p.permission) },
        { label: bt('apps.perms.level'), render: (p) => el('select', {
          class: 'select bm-compact-select',
          onChange: (ev) => void upsert(p.permission, ev.target.value, p.status === 'not_submitted' ? 'live' : p.status),
        }, ['standard', 'advanced'].map((l) => el('option', { value: l, selected: p.access_level === l }, enumLabel('accessLevel', l)))) },
        { label: bt('apps.perms.state'), render: (p) => el('select', {
          class: 'select bm-compact-select',
          onChange: (ev) => void upsert(p.permission, p.access_level, ev.target.value),
        }, ['live', 'in_review', 'rejected', 'not_submitted'].map((s) => el('option', { value: s, selected: p.status === s }, enumLabel('permState', s)))) },
      ];
      listHost.appendChild(section(`${enumLabel('permGroup', grp.group)} (${rows.length})`, makeDataTable(cols, rows)));
    }
    if (!listHost.firstChild) listHost.appendChild(el('div', { class: 'empty-state' }, bt('common.empty')));
  }

  searchIn.addEventListener('input', renderGroups);
  renderGroups();
  return el('div', { class: 'bm-stack' },
    err.el,
    el('div', { class: 'bm-toolbar-line' },
      searchIn,
      el('span', { class: 'muted bm-xs tabular' }, `${perms.length} configured · ${ctx.permissionsCatalog?.total || 0} total`),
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

  const objSel = el('select', { class: 'select' },
    catalog.map((o) => el('option', { value: o.object, selected: o.object === defaultObj }, `${o.object} (${o.fields.length})`)),
  );
  const urlIn = el('input', { type: 'url', class: 'input mono', placeholder: 'http://127.0.0.1:9999/webhook' });
  const verifyIn = el('input', { type: 'text', class: 'input mono', value: 'sim-verify-token' });
  const searchIn = el('input', { type: 'search', class: 'input', placeholder: 'Filter fields…' });
  const onlySubChk = el('input', { type: 'checkbox' });
  const countEl = el('span', { class: 'muted bm-xs tabular' });
  const fieldsHost = el('div', { class: 'bm-wh-fields' });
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
    const q = searchIn.value.trim().toLowerCase();
    const onlySub = onlySubChk.checked;
    const allFields = meta?.fields || [];
    const shown = allFields.filter((f) => (!q || f.name.toLowerCase().includes(q)) && (!onlySub || selectedFields.has(f.name) || savedFields.has(f.name)));
    let added = 0;
    let removed = 0;
    for (const name of selectedFields) {
      if (!savedFields.has(name)) added += 1;
    }
    for (const name of savedFields) {
      if (!selectedFields.has(name)) removed += 1;
    }
    clear(countEl);
    countEl.append(`${savedFields.size} saved`);
    if (added > 0 || removed > 0) {
      const delta = [added > 0 ? `+${added}` : '', removed > 0 ? `-${removed}` : ''].filter(Boolean).join(', ');
      countEl.append(' · ', el('span', { class: 'bm-wh-unsaved' }, `${delta} unsaved`));
    }
    countEl.append(` · ${meta?.with_sample ?? 0} testable / ${allFields.length} fields`);

    if (shown.length === 0) {
      fieldsHost.appendChild(el('div', { class: 'empty-state' }, allFields.length === 0 ? 'No documented field list for this object.' : bt('common.empty')));
      return;
    }
    for (const f of shown) {
      const testBtn = el('button', {
        type: 'button',
        class: 'btn btn-sm',
        disabled: !f.has_sample,
        title: f.has_sample ? `Send documented ${f.name} sample` : 'No documented sample payload for this field',
        onClick: async () => {
          err.clear();
          try {
            lastWebhookObjectByApp.set(app.id, obj);
            await ctrlReq('POST', '/_sim/login/webhooks/test', { app_id: app.id, object: obj, field: f.name });
            toastOk(`Sample "${f.name}" sent`);
            await ctx.reload();
          } catch (e) { err.show(e); }
        },
      }, bt('apps.wh.test'));
      fieldsHost.appendChild(el('div', { class: 'bm-wh-field-row' },
        el('div', { class: 'bm-wh-field-info' },
          el('span', { class: 'mono bm-xs' }, f.name),
          el('span', { class: 'muted bm-xs' }, f.version || ctx.webhookCatalog?.version || 'v27.0'),
          !f.has_sample ? el('span', { class: 'muted bm-xs' }, '— no sample') : null,
        ),
        el('div', { class: 'bm-wh-field-actions' },
          testBtn,
          toggleSwitch(selectedFields.has(f.name), (on) => {
            if (on) selectedFields.add(f.name);
            else selectedFields.delete(f.name);
            renderFields();
          }, f.name),
        ),
      ));
    }
  }

  objSel.addEventListener('change', loadObjectDefaults);
  searchIn.addEventListener('input', renderFields);
  onlySubChk.addEventListener('change', renderFields);
  loadObjectDefaults();

  const subBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary btn-sm',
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
        toastOk(`${objSel.value} subscription saved`);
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
        lastWebhookObjectByApp.set(app.id, objSel.value);
        await graph.del(`/${app.id}/subscriptions`, { object: objSel.value }, appTok);
        toastOk(`${objSel.value} unsubscribed`);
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
    el('div', { class: 'inline-hint' }, bt('apps.wh.note')),
    el('div', { class: 'bm-grid-2' }, fieldRow(bt('apps.wh.object'), objSel), fieldRow(bt('apps.wh.verify'), verifyIn)),
    fieldRow(bt('apps.wh.callback'), urlIn),
    el('div', { class: 'bm-toolbar-line' },
      searchIn,
      el('label', { class: 'check-row bm-xs' }, onlySubChk, el('span', {}, 'Only subscribed')),
      countEl,
    ),
    fieldsHost,
    el('div', { class: 'bm-btn-row' }, subBtn, unsubBtn),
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
    ['administrators', 'developers', 'testers', 'analytics_users'].map((r) => el('option', { value: r }, enumLabel('role', r))),
  );

  const mutate = async (user_id, role, action) => {
    err.clear();
    try {
      await ctrlReq('POST', `/_sim/business/apps/${encodeURIComponent(app.id)}/roles`, { user_id, role, action });
      toastOk(`${enumLabel('role', role)} ${action === 'remove' ? 'removed' : 'added'}`);
      await ctx.reload();
    } catch (e) { toastErr(e); err.show(e); }
  };

  const cols = [
    { label: bt('apps.roles.user'), render: (r) => copyableId(r.user) },
    { label: bt('apps.roles.role'), render: (r) => el('span', {}, enumLabel('role', r.role)) },
    { label: bt('common.actions'), num: true, render: (r) => el('button', {
      type: 'button', class: 'btn btn-danger btn-sm', onClick: () => void mutate(r.user, r.role, 'remove'),
    }, bt('common.remove')) },
  ];

  return el('div', { class: 'bm-stack' },
    err.el,
    roles.length ? makeDataTable(cols, roles) : el('div', { class: 'inline-hint' }, bt('common.empty')),
    el('div', { class: 'bm-inline-row' },
      userSel, roleSel,
      el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void mutate(userSel.value, roleSel.value, 'add') }, bt('apps.roles.add')),
    ),
  );
}
