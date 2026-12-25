// Unified asset manager: Pages, Instagram, WABAs, Ad accounts, Pixels, Catalogs.
// Add/Edit and Assigned Users open in dialogs/sheets; rows have no ID col or inline buttons.
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { icon } from '../../components/icons.js';
import { button, dialog, emptyState, head, keyValue, sheet, table, tabs } from '../../components/kit.js';
import { bt } from './text.js';
import { confirmDelete, ctrlReq, errorSlot, fieldRow, rowMoreButton, section, statusCell, toastOk } from './ui.js';

const KINDS = [
  { key: 'pages', type: 'Page', labelKey: 'ast.pages', tasks: ['MANAGE', 'CREATE_CONTENT', 'MODERATE', 'MESSAGING', 'ADVERTISE', 'ANALYZE'] },
  { key: 'instagram', type: 'IGUser', labelKey: 'ast.instagram', tasks: ['MANAGE', 'CREATE_CONTENT', 'MODERATE', 'MESSAGING', 'ANALYZE'] },
  { key: 'wabas', type: 'WhatsAppBusinessAccount', labelKey: 'ast.wabas', tasks: ['MANAGE', 'DEVELOP'] },
  { key: 'ad_accounts', type: 'AdAccount', labelKey: 'ast.ad_accounts', tasks: ['MANAGE', 'ADVERTISE', 'ANALYZE'] },
  { key: 'pixels', type: 'AdsPixel', labelKey: 'ast.pixels', tasks: ['EDIT', 'ANALYZE'] },
  { key: 'catalogs', type: 'ProductCatalog', labelKey: 'ast.catalogs', tasks: ['MANAGE', 'ADVERTISE'] },
];

function openAssetDialog(ctx, meta, existing) {
  const isNew = !existing;
  const f = existing?.fields || {};
  const err = errorSlot();
  const nameIn = el('input', { type: 'text', class: 'k-input', value: String(f.name || '') });
  const bizSel = el('select', { class: 'k-select' }, (ctx.portfolios || []).map((b) => el('option', { value: b.id }, b.name)));
  const catIn = el('input', { type: 'text', class: 'k-input', value: String(f.category || 'Business') });
  const userIn = el('input', { type: 'text', class: 'k-input k-mono', value: String(f.username || '') });
  const curIn = el('input', { type: 'text', class: 'k-input k-mono', value: String(f.currency || 'USD') });
  const tzIn = el('input', { type: 'text', class: 'k-input k-mono', value: String(f.timezone_name || 'UTC') });
  const vertIn = el('input', { type: 'text', class: 'k-input', value: String(f.vertical || 'commerce') });

  const fields = [err.el, fieldRow(bt('common.name'), nameIn)];
  if (isNew && (ctx.portfolios || []).length > 0) fields.push(fieldRow(bt('ast.portfolio'), bizSel));
  if (meta.key === 'pages') fields.push(fieldRow(bt('ast.category'), catIn));
  if (meta.key === 'instagram') fields.push(fieldRow(bt('ast.username'), userIn));
  if (meta.key === 'ad_accounts' || meta.key === 'wabas') fields.push(fieldRow(bt('ast.currency'), curIn));
  if (meta.key === 'ad_accounts') fields.push(fieldRow(bt('ast.timezone'), tzIn));
  if (meta.key === 'catalogs') fields.push(fieldRow(bt('ast.vertical'), vertIn));

  let dlg;
  const saveBtn = button({
    label: isNew ? bt('common.create') : bt('common.save'),
    variant: 'main',
    onClick: async () => {
      err.clear();
      const payload = {
        name: nameIn.value.trim(),
        business_id: bizSel.value || undefined,
        category: catIn.value.trim(),
        username: userIn.value.trim(),
        currency: curIn.value.trim().toUpperCase(),
        timezone_name: tzIn.value.trim(),
        vertical: vertIn.value.trim(),
      };
      try {
        if (isNew) {
          await ctrlReq('POST', `/_sim/business/assets/${encodeURIComponent(meta.key)}`, payload);
          toastOk(bt('common.created'));
        } else {
          await ctrlReq('POST', `/_sim/business/assets/${encodeURIComponent(meta.key)}/${encodeURIComponent(existing.id)}`, payload);
          toastOk(bt('common.saved'));
        }
        dlg.close();
        await ctx.reload();
      } catch (e) { err.show(e); }
    },
  });
  dlg = dialog({
    title: isNew ? `${bt('ast.new')} · ${bt(meta.labelKey)}` : (f.name || existing.id),
    body: el('div', { class: 'bm-form' }, ...fields),
    footer: [button({ label: bt('common.cancel'), onClick: () => dlg.close() }), saveBtn],
  });
}

function openAssignSheet(ctx, meta, asset) {
  const err = errorSlot();
  const biz = (ctx.portfolios || []).find((b) => b.id === ctx.activeBizId) || ctx.portfolios?.[0];
  const users = (ctx.objects || []).filter((o) => o.type === 'BusinessUser' || o.type === 'SystemUser' || o.type === 'User');
  const userSel = el('select', { class: 'k-select' }, users.map((u) => el('option', { value: u.id }, u.fields?.name || u.id)));
  const taskChks = new Map();
  const taskGrid = el('div', { class: 'bm-scope-grid' }, ...meta.tasks.map((tk) => {
    const chk = el('input', { type: 'checkbox', checked: tk === 'MANAGE' || tk === 'ANALYZE' });
    taskChks.set(tk, chk);
    return el('label', { class: 'bm-check-row' }, chk, el('span', { class: 'k-mono' }, tk));
  }));

  const listHost = el('div', {});
  const load = async () => {
    if (!biz) return;
    err.clear();
    try {
      const res = await graph.get(`/${asset.id}/assigned_users`, { business: biz.id });
      const rows = res?.data || [];
      clear(listHost);
      listHost.appendChild(rows.length > 0 ? table({
        columns: [
          { label: bt('common.name'), render: (r) => el('span', { class: 'bm-cell-title' }, r.name || r.id) },
          { label: bt('ast.tasks'), render: (r) => el('div', { class: 'bm-chips' }, ...(r.tasks || []).map((tk) => el('span', { class: 'bm-chip k-mono' }, tk))) },
          {
            label: '',
            align: 'right',
            render: (r) => rowMoreButton([{
              icon: icon.trash(15),
              label: bt('common.remove'),
              danger: true,
              onSelect: async () => {
                try {
                  await graph.del(`/${asset.id}/assigned_users`, { user: r.id });
                  toastOk(bt('common.deleted'));
                  void load();
                } catch (e) { err.show(e); }
              },
            }]),
          },
        ],
        rows,
      }) : el('span', { class: 'k-muted' }, bt('common.empty')));
    } catch (e) { err.show(e); }
  };
  void load();

  const assignBtn = button({
    label: bt('ast.assignBtn'),
    variant: 'main',
    onClick: async () => {
      err.clear();
      const tasks = [...taskChks.entries()].filter(([, c]) => c.checked).map(([tk]) => tk);
      try {
        await graph.post(`/${asset.id}/assigned_users`, { user: userSel.value, business: biz?.id, tasks });
        toastOk(bt('common.saved'));
        void load();
      } catch (e) { err.show(e); }
    },
  });

  sheet({
    title: asset.fields?.name || asset.fields?.username || asset.id,
    body: el('div', { class: 'bm-stack' },
      err.el,
      keyValue([{ key: bt('common.id'), value: asset.id, copy: true }]),
      section(bt('ast.assignBtn'), [fieldRow(bt('apps.roles.user'), userSel), taskGrid, el('div', { class: 'bm-btn-row' }, assignBtn)]),
      section(bt('ast.assigned'), listHost),
    ),
  });
}

export function renderAssetsPage(ctx, kind = 'pages') {
  const meta = KINDS.find((k) => k.key === kind) || KINDS[0];
  const items = (ctx.objects || []).filter((o) => o.type === meta.type);
  const addBtn = button({ label: bt('ast.new'), variant: 'main', onClick: () => openAssetDialog(ctx, meta, null) });
  const tabBar = tabs({
    items: KINDS.map((k) => ({ id: k.key, label: bt(k.labelKey) })),
    active: meta.key,
    onChange: (k) => ctx.go(`assets/${k}`),
  });

  const onRow = (o) => {
    if (meta.key === 'pages') ctx.go(`pages/${o.id}`);
    else if (meta.key === 'instagram') ctx.go(`instagram/${o.id}`);
    else if (meta.key === 'catalogs') ctx.go(`catalogs/${o.id}`);
    else if (meta.key === 'pixels') ctx.go(`pixels/${o.id}`);
    else openAssignSheet(ctx, meta, o);
  };

  const cols = [
    { label: bt('common.name'), render: (o) => el('span', { class: 'bm-cell-title' }, o.fields?.name || o.fields?.username || o.id) },
    { label: bt('common.status'), render: (o) => statusCell(o.fields?.account_status === 2 ? 'bad' : 'ok', o.fields?.account_status === 2 ? 'Restricted' : bt('pf.active')) },
    {
      label: '',
      align: 'right',
      render: (o) => {
        const nm = o.fields?.name || o.fields?.username || o.id;
        return rowMoreButton([
          { icon: icon.user(15), label: bt('ast.assigned'), onSelect: () => openAssignSheet(ctx, meta, o) },
          { icon: icon.edit(15), label: bt('common.edit'), onSelect: () => openAssetDialog(ctx, meta, o) },
          { type: 'sep' },
          {
            icon: icon.trash(15),
            label: bt('common.delete'),
            danger: true,
            onSelect: () => confirmDelete(nm, bt('ast.deleteWarn', { name: nm }), async () => {
              await ctrlReq('DELETE', `/_sim/business/assets/${encodeURIComponent(meta.key)}/${encodeURIComponent(o.id)}`);
              toastOk(bt('common.deleted'));
              await ctx.reload();
            }),
          },
        ]);
      },
    },
  ];

  return [
    head({ title: bt('ast.title'), ruled: true, actions: items.length > 0 ? [addBtn] : [] }),
    tabBar.el,
    items.length > 0
      ? table({ columns: cols, rows: items, onRowClick: onRow })
      : emptyState({ message: bt('ast.empty'), action: addBtn }),
  ];
}
