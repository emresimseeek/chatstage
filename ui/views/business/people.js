// People (BusinessUser), System Users (SystemUser), and Partners (Agencies / Clients).
import { el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { copyableId, statusPill } from '../../components/controls.js';
import { bt, enumLabel } from './text.js';
import {
  confirmDelete,
  ctrlReq,
  errorSlot,
  fieldRow,
  makeDataTable,
  pageHead,
  section,
  toastOk,
} from './ui.js';

export function renderPeoplePage(ctx) {
  const biz = (ctx.portfolios || []).find((b) => b.id === ctx.activeBizId) || ctx.portfolios?.[0];
  const err = errorSlot();
  const bizSel = el('select', { class: 'select bm-inline-select', onChange: () => { ctx.activeBizId = bizSel.value; ctx.rerender(); } },
    (ctx.portfolios || []).map((b) => el('option', { value: b.id, selected: biz?.id === b.id }, b.name)),
  );
  const people = biz ? (ctx.objects || []).filter((o) => o.type === 'BusinessUser' && (!o.fields?.business || o.fields.business === biz.id)) : [];
  const emailIn = el('input', { type: 'email', class: 'input', placeholder: 'alex@example.invalid' });
  const roleSel = el('select', { class: 'select bm-inline-select' },
    el('option', { value: 'EMPLOYEE' }, 'EMPLOYEE'),
    el('option', { value: 'ADMIN' }, 'ADMIN'),
  );

  const invite = async () => {
    if (!biz) return;
    err.clear();
    try {
      await graph.post(`/${biz.id}/business_users`, { email: emailIn.value.trim(), role: roleSel.value });
      emailIn.value = '';
      toastOk(bt('common.created'));
      await ctx.reload();
    } catch (e) { err.show(e); }
  };

  const cols = [
    { label: bt('common.name'), render: (u) => el('span', { class: 'bm-cell-title' }, u.fields?.name || u.fields?.email || u.id) },
    { label: bt('common.id'), render: (u) => copyableId(u.id) },
    { label: bt('ppl.email'), render: (u) => el('span', { class: 'muted' }, u.fields?.email || '—') },
    { label: bt('ppl.role'), render: (u) => el('select', {
      class: 'select bm-compact-select',
      onChange: async (ev) => {
        err.clear();
        try {
          await graph.post(`/${u.id}`, { role: ev.target.value });
          toastOk(bt('common.updated'));
          await ctx.reload();
        } catch (e) { err.show(e); ctx.rerender(); }
      },
    }, ['ADMIN', 'EMPLOYEE'].map((r) => el('option', { value: r, selected: String(u.fields?.role || 'ADMIN').toUpperCase() === r }, enumLabel('role', r)))) },
    { label: bt('common.actions'), num: true, render: (u) => el('button', {
      type: 'button',
      class: 'btn btn-danger btn-sm',
      onClick: () => confirmDelete(u.fields?.name || u.id, bt('ppl.deleteWarn', { name: u.fields?.name || u.id }), async () => {
        await graph.del(`/${u.id}`);
        toastOk(bt('common.deleted'));
        await ctx.reload();
      }),
    }, bt('common.remove')) },
  ];

  return el('div', { class: 'bm-page' },
    pageHead(bt('ppl.title'), biz ? copyableId(biz.id) : null, [bizSel]),
    err.el,
    section(bt('ppl.invite'), el('div', { class: 'bm-inline-row' }, emailIn, roleSel, el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void invite() }, bt('ppl.invite')))),
    people.length ? makeDataTable(cols, people) : el('div', { class: 'empty-state' }, bt('ppl.empty')),
  );
}

export function renderSystemUsersPage(ctx) {
  const biz = (ctx.portfolios || []).find((b) => b.id === ctx.activeBizId) || ctx.portfolios?.[0];
  const err = errorSlot();
  const bizSel = el('select', { class: 'select bm-inline-select', onChange: () => { ctx.activeBizId = bizSel.value; ctx.rerender(); } },
    (ctx.portfolios || []).map((b) => el('option', { value: b.id, selected: biz?.id === b.id }, b.name)),
  );
  const suIds = new Set((biz?.system_users || []).map((s) => s.id));
  const items = (ctx.objects || []).filter((o) => o.type === 'SystemUser' && (suIds.size === 0 || suIds.has(o.id)));
  const nameIn = el('input', { type: 'text', class: 'input', placeholder: 'CRM Integration Bot' });
  const roleSel = el('select', { class: 'select bm-inline-select' },
    el('option', { value: 'ADMIN' }, 'ADMIN'),
    el('option', { value: 'EMPLOYEE' }, 'EMPLOYEE'),
  );

  const create = async () => {
    if (!biz) return;
    err.clear();
    try {
      await graph.post(`/${biz.id}/system_users`, { name: nameIn.value.trim(), role: roleSel.value });
      nameIn.value = '';
      toastOk(bt('common.created'));
      await ctx.reload();
    } catch (e) { err.show(e); }
  };

  const cols = [
    { label: bt('common.name'), render: (u) => el('span', { class: 'bm-cell-title' }, u.fields?.name || u.id) },
    { label: bt('common.id'), render: (u) => copyableId(u.id) },
    { label: bt('ppl.role'), render: (u) => el('select', {
      class: 'select bm-compact-select',
      onChange: async (ev) => {
        err.clear();
        try {
          await graph.post(`/${u.id}`, { role: ev.target.value });
          toastOk(bt('common.updated'));
          await ctx.reload();
        } catch (e) { err.show(e); }
      },
    }, ['ADMIN', 'EMPLOYEE'].map((r) => el('option', { value: r, selected: String(u.fields?.role || 'ADMIN').toUpperCase() === r }, enumLabel('role', r)))) },
    { label: bt('common.actions'), num: true, render: (u) => el('button', {
      type: 'button',
      class: 'btn btn-danger btn-sm',
      onClick: () => confirmDelete(u.fields?.name || u.id, bt('su.deleteWarn', { name: u.fields?.name || u.id }), async () => {
        await graph.del(`/${u.id}`);
        toastOk(bt('common.deleted'));
        await ctx.reload();
      }),
    }, bt('common.delete')) },
  ];

  return el('div', { class: 'bm-page' },
    pageHead(bt('su.title'), biz ? copyableId(biz.id) : null, [bizSel]),
    err.el,
    section(bt('su.new'), el('div', { class: 'bm-inline-row' }, nameIn, roleSel, el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void create() }, bt('common.create')))),
    items.length ? makeDataTable(cols, items) : el('div', { class: 'empty-state' }, bt('su.empty')),
  );
}

export function renderPartnersPage(ctx) {
  const biz = (ctx.portfolios || []).find((b) => b.id === ctx.activeBizId) || ctx.portfolios?.[0];
  const err = errorSlot();
  const bizSel = el('select', { class: 'select bm-inline-select', onChange: () => { ctx.activeBizId = bizSel.value; ctx.rerender(); } },
    (ctx.portfolios || []).map((b) => el('option', { value: b.id, selected: biz?.id === b.id }, b.name)),
  );
  const others = (ctx.portfolios || []).filter((b) => b.id !== biz?.id);
  const partnerSel = el('select', { class: 'select bm-inline-select' },
    others.map((b) => el('option', { value: b.id }, `${b.name} (${b.id})`)),
  );
  const dirSel = el('select', { class: 'select bm-inline-select' },
    el('option', { value: 'agency' }, bt('ptn.agencies')),
    el('option', { value: 'client' }, bt('ptn.clients')),
  );

  const listHost = el('div', { class: 'bm-stack' });
  const loadPartners = async () => {
    if (!biz) return;
    err.clear();
    try {
      const [ag, cl] = await Promise.all([
        graph.get(`/${biz.id}/agencies`),
        graph.get(`/${biz.id}/clients`),
      ]);
      const mkTable = (rows, edge) => rows.length ? makeDataTable([
        { label: bt('common.name'), render: (r) => el('span', { class: 'bm-cell-title' }, r.name || r.id) },
        { label: bt('common.id'), render: (r) => copyableId(r.id) },
        { label: bt('common.status'), render: (r) => statusPill(r.verification_status || 'not_verified', enumLabel('verify', r.verification_status || 'not_verified'), { hideWhenOk: false }) },
        { label: bt('common.actions'), num: true, render: (r) => el('button', {
          type: 'button',
          class: 'btn btn-danger btn-sm',
          onClick: async () => {
            err.clear();
            try {
              await graph.del(`/${biz.id}/${edge}`, { business: r.id });
              toastOk(bt('common.deleted'));
              void loadPartners();
            } catch (e) { err.show(e); }
          },
        }, bt('common.remove')) },
      ], rows) : el('div', { class: 'inline-hint' }, bt('ptn.empty'));
      listHost.replaceChildren(
        section(bt('ptn.agencies'), mkTable(ag?.data || [], 'agencies')),
        section(bt('ptn.clients'), mkTable(cl?.data || [], 'clients')),
      );
    } catch (e) { err.show(e); }
  };
  void loadPartners();

  const reqs = (ctx.agencyRequests || []).filter((r) => !biz || r.from_business_id === biz.id || r.target_business_id === biz.id);

  return el('div', { class: 'bm-page' },
    pageHead(bt('ptn.title'), biz ? copyableId(biz.id) : null, [bizSel]),
    err.el,
    section(bt('ptn.add'), others.length > 0
      ? el('div', { class: 'bm-inline-row' },
        fieldRow(bt('ptn.direction'), dirSel),
        fieldRow(bt('common.name'), partnerSel),
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          style: { alignSelf: 'flex-end' },
          onClick: async () => {
            err.clear();
            try {
              await ctrlReq('POST', `/_sim/business/portfolios/${encodeURIComponent(biz.id)}/partners`, { partner_id: partnerSel.value, direction: dirSel.value });
              toastOk(bt('common.saved'));
              void loadPartners();
            } catch (e) { err.show(e); }
          },
        }, bt('ptn.add')),
      )
      : el('div', { class: 'inline-hint' }, bt('ptn.empty'))),
    listHost,
    reqs.length > 0 ? section(bt('ptn.requests'), makeDataTable([
      { label: 'Edge', render: (r) => el('span', { class: 'mono' }, r.edge) },
      { label: 'Asset', render: (r) => copyableId(r.asset_id) },
      { label: bt('common.status'), render: (r) => statusPill(r.status) },
      { label: bt('common.actions'), num: true, render: (r) => r.status === 'pending' ? el('div', { class: 'biz-row-actions' },
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: async () => { await ctrlReq('POST', `/_sim/business/agency-requests/${encodeURIComponent(r.id)}/resolve`, { action: 'approve' }); await ctx.reload(); } }, bt('ptn.approve')),
        el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: async () => { await ctrlReq('POST', `/_sim/business/agency-requests/${encodeURIComponent(r.id)}/resolve`, { action: 'reject' }); await ctx.reload(); } }, bt('ptn.reject')),
      ) : null },
    ], reqs)) : null,
  );
}
