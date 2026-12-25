// Unified asset manager: Pages, Instagram, WABAs, Ad accounts, Pixels, Catalogs
// with add, edit, remove, and assigning users with tasks via Graph /{asset}/assigned_users.
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { copyableId, statusPill } from '../../components/controls.js';
import { bt } from './text.js';
import {
  confirmDelete,
  ctrlReq,
  editorSplit,
  errorSlot,
  fieldRow,
  makeDataTable,
  pageHead,
  section,
  subTabs,
  toastOk,
} from './ui.js';

const KINDS = [
  { key: 'pages', type: 'Page', labelKey: 'ast.pages', tasks: ['MANAGE', 'CREATE_CONTENT', 'MODERATE', 'MESSAGING', 'ADVERTISE', 'ANALYZE'] },
  { key: 'instagram', type: 'IGUser', labelKey: 'ast.instagram', tasks: ['MANAGE', 'CREATE_CONTENT', 'MODERATE', 'MESSAGING', 'ANALYZE'] },
  { key: 'wabas', type: 'WhatsAppBusinessAccount', labelKey: 'ast.wabas', tasks: ['MANAGE', 'DEVELOP'] },
  { key: 'ad_accounts', type: 'AdAccount', labelKey: 'ast.ad_accounts', tasks: ['MANAGE', 'ADVERTISE', 'ANALYZE'] },
  { key: 'pixels', type: 'AdsPixel', labelKey: 'ast.pixels', tasks: ['EDIT', 'ANALYZE'] },
  { key: 'catalogs', type: 'ProductCatalog', labelKey: 'ast.catalogs', tasks: ['MANAGE', 'ADVERTISE'] },
];

export function renderAssetsPage(ctx, kind = 'pages', mode = 'list', assetId = '') {
  const meta = KINDS.find((k) => k.key === kind) || KINDS[0];
  const items = (ctx.objects || []).filter((o) => o.type === meta.type);
  if (mode === 'new') return renderAssetEditor(ctx, meta, null);
  if (mode === 'edit') {
    const target = items.find((o) => o.id === assetId);
    if (target) return renderAssetEditor(ctx, meta, target);
  }
  if (mode === 'assign') {
    const target = items.find((o) => o.id === assetId);
    if (target) return renderAssetAssign(ctx, meta, target);
  }

  const head = pageHead(bt('ast.title'), null, [
    el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => ctx.go(`assets/${meta.key}/new`) }, bt('ast.new')),
  ]);
  const tabs = subTabs(KINDS.map((k) => ({ key: k.key, label: bt(k.labelKey) })), meta.key, (k) => ctx.go(`assets/${k}`));

  const cols = [
    { label: bt('common.name'), render: (o) => el('span', { class: 'bm-cell-title' }, o.fields?.name || o.fields?.username || o.id) },
    { label: bt('common.id'), render: (o) => copyableId(o.id) },
    { label: bt('common.status'), render: (o) => statusPill(o.fields?.account_status === 2 ? 'RESTRICTED' : o.fields?.status || 'ACTIVE', undefined, { hideWhenOk: true }) || el('span', { class: 'status-quiet' }, 'Active') },
    { label: bt('common.actions'), num: true, render: (o) => el('div', { class: 'biz-row-actions' },
      el('button', { type: 'button', class: 'btn btn-sm', onClick: (ev) => { ev.stopPropagation(); ctx.go(`assets/${meta.key}/${o.id}/assign`); } }, bt('ast.assigned')),
      el('button', { type: 'button', class: 'btn btn-sm', onClick: (ev) => { ev.stopPropagation(); ctx.go(`assets/${meta.key}/${o.id}/edit`); } }, bt('common.edit')),
      el('button', {
        type: 'button',
        class: 'btn btn-danger btn-sm',
        onClick: (ev) => {
          ev.stopPropagation();
          const nm = o.fields?.name || o.fields?.username || o.id;
          confirmDelete(nm, bt('ast.deleteWarn', { name: nm }), async () => {
            await ctrlReq('DELETE', `/_sim/business/assets/${encodeURIComponent(meta.key)}/${encodeURIComponent(o.id)}`);
            toastOk(bt('common.deleted'));
            await ctx.reload();
          });
        },
      }, bt('common.delete')),
    ) },
  ];

  const onRow = (o) => {
    if (meta.key === 'pages') ctx.go(`pages/${o.id}`);
    else if (meta.key === 'instagram') ctx.go(`instagram/${o.id}`);
    else if (meta.key === 'catalogs') ctx.go(`catalogs/${o.id}`);
    else if (meta.key === 'pixels') ctx.go(`pixels/${o.id}`);
    else ctx.go(`assets/${meta.key}/${o.id}/edit`);
  };

  return el('div', { class: 'bm-page' },
    head,
    tabs,
    items.length ? makeDataTable(cols, items, onRow) : el('div', { class: 'empty-state' }, bt('ast.empty')),
  );
}

function renderAssetEditor(ctx, meta, existing) {
  const isNew = !existing;
  const f = existing?.fields || {};
  const draft = {
    name: String(f.name || ''),
    business_id: ctx.portfolios?.[0]?.id || '',
    category: String(f.category || 'Business'),
    username: String(f.username || ''),
    currency: String(f.currency || 'USD'),
    timezone_name: String(f.timezone_name || 'UTC'),
    vertical: String(f.vertical || 'commerce'),
  };
  const err = errorSlot();
  const previewHost = el('div', {});
  const sync = () => {
    clear(previewHost);
    previewHost.appendChild(el('div', { class: 'bm-preview-card' },
      el('div', { class: 'bm-app-preview-name' }, draft.name || bt(meta.labelKey)),
      el('div', { class: 'bm-app-preview-sub' }, `${meta.type}${draft.username ? ` · @${draft.username}` : ''}`),
      meta.key === 'ad_accounts' || meta.key === 'wabas'
        ? el('div', { class: 'bm-preview-row' }, el('span', {}, bt('ast.currency')), el('span', { class: 'mono' }, draft.currency))
        : null,
    ));
  };
  const touch = (k, v) => { draft[k] = v; ctx.setDirty(true); sync(); };

  const nameIn = el('input', { type: 'text', class: 'input', value: draft.name, onInput: () => touch('name', nameIn.value) });
  const bizSel = el('select', { class: 'select', onChange: () => touch('business_id', bizSel.value) },
    (ctx.portfolios || []).map((b) => el('option', { value: b.id, selected: draft.business_id === b.id }, b.name)),
  );
  const extra = [];
  if (meta.key === 'pages') extra.push(fieldRow(bt('ast.category'), el('input', { type: 'text', class: 'input', value: draft.category, onInput: (ev) => touch('category', ev.target.value) })));
  if (meta.key === 'instagram') extra.push(fieldRow(bt('ast.username'), el('input', { type: 'text', class: 'input mono', value: draft.username, onInput: (ev) => touch('username', ev.target.value) })));
  if (meta.key === 'ad_accounts' || meta.key === 'wabas') {
    extra.push(fieldRow(bt('ast.currency'), el('input', { type: 'text', class: 'input mono', value: draft.currency, onInput: (ev) => touch('currency', ev.target.value.toUpperCase()) })));
  }
  if (meta.key === 'ad_accounts') {
    extra.push(fieldRow(bt('ast.timezone'), el('input', { type: 'text', class: 'input mono', value: draft.timezone_name, onInput: (ev) => touch('timezone_name', ev.target.value) })));
  }
  if (meta.key === 'catalogs') {
    extra.push(fieldRow(bt('ast.vertical'), el('input', { type: 'text', class: 'input', value: draft.vertical, onInput: (ev) => touch('vertical', ev.target.value) })));
  }

  const saveBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary',
    onClick: async () => {
      err.clear();
      saveBtn.disabled = true;
      try {
        if (isNew) {
          await ctrlReq('POST', `/_sim/business/assets/${encodeURIComponent(meta.key)}`, draft);
          toastOk(bt('common.created'));
        } else {
          await ctrlReq('POST', `/_sim/business/assets/${encodeURIComponent(meta.key)}/${encodeURIComponent(existing.id)}`, draft);
          toastOk(bt('common.saved'));
        }
        ctx.setDirty(false);
        await ctx.reload();
        ctx.go(`assets/${meta.key}`);
      } catch (e) {
        saveBtn.disabled = false;
        err.show(e);
      }
    },
  }, isNew ? bt('common.create') : bt('common.save'));

  sync();
  return el('div', { class: 'bm-page' },
    pageHead(isNew ? `${bt('ast.new')} · ${bt(meta.labelKey)}` : (f.name || existing.id), isNew ? null : copyableId(existing.id), [
      el('button', { type: 'button', class: 'btn btn-sm', onClick: () => ctx.go(`assets/${meta.key}`) }, bt('common.cancel')),
      saveBtn,
    ]),
    editorSplit([
      err.el,
      section(bt(meta.labelKey), [fieldRow(bt('common.name'), nameIn), isNew ? fieldRow(bt('ast.portfolio'), bizSel) : null, ...extra]),
    ], bt('common.preview'), previewHost),
  );
}

function renderAssetAssign(ctx, meta, asset) {
  const err = errorSlot();
  const biz = (ctx.portfolios || []).find((b) => b.id === ctx.activeBizId) || ctx.portfolios?.[0];
  const users = (ctx.objects || []).filter((o) => o.type === 'BusinessUser' || o.type === 'SystemUser' || o.type === 'User');
  const userSel = el('select', { class: 'select bm-inline-select' },
    users.map((u) => el('option', { value: u.id }, `${u.fields?.name || u.id} (${u.type})`)),
  );
  const taskChks = new Map();
  const taskGrid = el('div', { class: 'bm-scope-grid' }, meta.tasks.map((tk) => {
    const chk = el('input', { type: 'checkbox', checked: tk === 'MANAGE' || tk === 'ANALYZE' });
    taskChks.set(tk, chk);
    return el('label', { class: 'check-row bm-xs' }, chk, el('span', { class: 'mono' }, tk));
  }));

  const listHost = el('div', {});
  const load = async () => {
    if (!biz) return;
    err.clear();
    try {
      const res = await graph.get(`/${asset.id}/assigned_users`, { business: biz.id });
      const rows = res?.data || [];
      clear(listHost);
      listHost.appendChild(rows.length ? makeDataTable([
        { label: bt('common.name'), render: (r) => el('span', {}, r.name || r.id) },
        { label: bt('common.id'), render: (r) => copyableId(r.id) },
        { label: bt('ast.tasks'), render: (r) => el('div', { class: 'chip-list' }, (r.tasks || []).map((tk) => el('span', { class: 'chip mono' }, tk))) },
        { label: bt('common.actions'), num: true, render: (r) => el('button', {
          type: 'button',
          class: 'btn btn-danger btn-sm',
          onClick: async () => {
            try {
              await graph.del(`/${asset.id}/assigned_users`, { user: r.id });
              toastOk(bt('common.deleted'));
              void load();
            } catch (e) { err.show(e); }
          },
        }, bt('common.remove')) },
      ], rows) : el('div', { class: 'inline-hint' }, bt('common.empty')));
    } catch (e) { err.show(e); }
  };
  void load();

  return el('div', { class: 'bm-page' },
    pageHead(`${bt('ast.assigned')} · ${asset.fields?.name || asset.id}`, copyableId(asset.id), [
      el('button', { type: 'button', class: 'btn btn-sm', onClick: () => ctx.go(`assets/${meta.key}`) }, bt('common.back')),
    ]),
    err.el,
    el('div', { class: 'bm-stack' },
      section(bt('ast.assignBtn'), [
        fieldRow(bt('apps.roles.user'), userSel),
        el('div', {}, el('div', { class: 'bm-field-label', style: { marginBottom: '6px' } }, bt('ast.tasks')), taskGrid),
        el('div', { class: 'bm-btn-row' }, el('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          onClick: async () => {
            err.clear();
            const tasks = [...taskChks.entries()].filter(([, c]) => c.checked).map(([tk]) => tk);
            try {
              await graph.post(`/${asset.id}/assigned_users`, { user: userSel.value, business: biz?.id, tasks });
              toastOk(bt('common.saved'));
              void load();
            } catch (e) { err.show(e); }
          },
        }, bt('ast.assignBtn'))),
      ]),
      section(bt('ast.assigned'), listHost),
    ),
  );
}
