// People (BusinessUser), System Users (SystemUser), and Partners (Agencies / Clients).
// Every creation form is a dialog; every row click opens a side sheet with ID copy and actions.
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { icon } from '../../components/icons.js';
import { button, dialog, emptyState, head, keyValue, sheet, table } from '../../components/kit.js';
import { bt, enumLabel } from './text.js';
import { confirmDelete, ctrlReq, errorSlot, fieldRow, rowMoreButton, section, statusCell, toastErr, toastOk } from './ui.js';

function portfolioPicker(ctx) {
  if ((ctx.portfolios || []).length <= 1) return null;
  const biz = (ctx.portfolios || []).find((b) => b.id === ctx.activeBizId) || ctx.portfolios?.[0];
  return el('select', {
    class: 'k-select bm-head-actions-select',
    ariaLabel: bt('ast.portfolio'),
    onChange: (ev) => { ctx.activeBizId = ev.target.value; ctx.rerender(); },
  }, (ctx.portfolios || []).map((b) => el('option', { value: b.id, selected: biz?.id === b.id }, b.name)));
}

function activeBiz(ctx) {
  return (ctx.portfolios || []).find((b) => b.id === ctx.activeBizId) || ctx.portfolios?.[0] || null;
}

export function renderPeoplePage(ctx) {
  const biz = activeBiz(ctx);
  const people = biz ? (ctx.objects || []).filter((o) => o.type === 'BusinessUser' && (!o.fields?.business || o.fields.business === biz.id)) : [];

  const openInviteDialog = () => {
    if (!biz) return;
    const err = errorSlot();
    const emailIn = el('input', { type: 'email', class: 'k-input', placeholder: 'alex@example.invalid' });
    const roleSel = el('select', { class: 'k-select' },
      el('option', { value: 'EMPLOYEE' }, enumLabel('role', 'EMPLOYEE')),
      el('option', { value: 'ADMIN' }, enumLabel('role', 'ADMIN')),
    );
    let dlg;
    const submit = button({
      label: bt('ppl.invite'),
      variant: 'main',
      onClick: async () => {
        err.clear();
        try {
          await graph.post(`/${biz.id}/business_users`, { email: emailIn.value.trim(), role: roleSel.value });
          toastOk(bt('common.created'));
          dlg.close();
          await ctx.reload();
        } catch (e) { err.show(e); }
      },
    });
    dlg = dialog({
      title: bt('ppl.invite'),
      body: el('div', { class: 'bm-form' }, err.el, fieldRow(bt('ppl.email'), emailIn), fieldRow(bt('ppl.role'), roleSel)),
      footer: [button({ label: bt('common.cancel'), onClick: () => dlg.close() }), submit],
    });
  };

  const openDetail = (u) => {
    const err = errorSlot();
    const name = u.fields?.name || u.fields?.email || u.id;
    const roleSel = el('select', { class: 'k-select' },
      ['ADMIN', 'EMPLOYEE'].map((r) => el('option', { value: r, selected: String(u.fields?.role || 'ADMIN').toUpperCase() === r }, enumLabel('role', r))),
    );
    let sh;
    const saveBtn = button({
      label: bt('common.save'),
      variant: 'main',
      onClick: async () => {
        err.clear();
        try {
          await graph.post(`/${u.id}`, { role: roleSel.value });
          toastOk(bt('common.updated'));
          sh.close();
          await ctx.reload();
        } catch (e) { err.show(e); }
      },
    });
    const removeBtn = button({
      label: bt('common.remove'),
      variant: 'danger',
      onClick: () => confirmDelete(name, bt('ppl.deleteWarn', { name }), async () => {
        await graph.del(`/${u.id}`);
        toastOk(bt('common.deleted'));
        sh.close();
        await ctx.reload();
      }),
    });
    sh = sheet({
      title: name,
      body: el('div', { class: 'bm-form' },
        err.el,
        keyValue([
          { key: bt('common.id'), value: u.id, copy: true },
          { key: bt('ppl.email'), value: u.fields?.email || '—' },
        ]),
        fieldRow(bt('ppl.role'), roleSel),
      ),
      footer: [removeBtn, saveBtn],
    });
  };

  const inviteBtn = button({ label: bt('ppl.invite'), variant: 'main', onClick: openInviteDialog });
  const cols = [
    { label: bt('common.name'), render: (u) => el('span', { class: 'bm-cell-title' }, u.fields?.name || u.fields?.email || u.id) },
    { label: bt('ppl.email'), render: (u) => el('span', { class: 'k-muted' }, u.fields?.email || '—') },
    { label: bt('ppl.role'), render: (u) => el('span', {}, enumLabel('role', String(u.fields?.role || 'ADMIN').toUpperCase())) },
    {
      label: '',
      align: 'right',
      render: (u) => {
        const name = u.fields?.name || u.fields?.email || u.id;
        return rowMoreButton([
          { icon: icon.edit(15), label: bt('common.edit'), onSelect: () => openDetail(u) },
          { type: 'sep' },
          {
            icon: icon.trash(15),
            label: bt('common.remove'),
            danger: true,
            onSelect: () => confirmDelete(name, bt('ppl.deleteWarn', { name }), async () => {
              await graph.del(`/${u.id}`);
              toastOk(bt('common.deleted'));
              await ctx.reload();
            }),
          },
        ]);
      },
    },
  ];

  const picker = portfolioPicker(ctx);
  return [
    head({ title: bt('ppl.title'), ruled: true, actions: [picker, people.length > 0 ? inviteBtn : null].filter(Boolean) }),
    people.length > 0
      ? table({ columns: cols, rows: people, onRowClick: openDetail })
      : emptyState({ message: bt('ppl.empty'), action: inviteBtn }),
  ];
}

export function renderSystemUsersPage(ctx) {
  const biz = activeBiz(ctx);
  const suIds = new Set((biz?.system_users || []).map((s) => s.id));
  const items = (ctx.objects || []).filter((o) => o.type === 'SystemUser' && (suIds.size === 0 || suIds.has(o.id)));

  const openCreateDialog = () => {
    if (!biz) return;
    const err = errorSlot();
    const nameIn = el('input', { type: 'text', class: 'k-input', placeholder: 'CRM Integration Bot' });
    const roleSel = el('select', { class: 'k-select' },
      el('option', { value: 'ADMIN' }, enumLabel('role', 'ADMIN')),
      el('option', { value: 'EMPLOYEE' }, enumLabel('role', 'EMPLOYEE')),
    );
    let dlg;
    const submit = button({
      label: bt('common.create'),
      variant: 'main',
      onClick: async () => {
        err.clear();
        try {
          await graph.post(`/${biz.id}/system_users`, { name: nameIn.value.trim(), role: roleSel.value });
          toastOk(bt('common.created'));
          dlg.close();
          await ctx.reload();
        } catch (e) { err.show(e); }
      },
    });
    dlg = dialog({
      title: bt('su.new'),
      body: el('div', { class: 'bm-form' }, err.el, fieldRow(bt('common.name'), nameIn), fieldRow(bt('ppl.role'), roleSel)),
      footer: [button({ label: bt('common.cancel'), onClick: () => dlg.close() }), submit],
    });
  };

  const openDetail = (u) => {
    const err = errorSlot();
    const name = u.fields?.name || u.id;
    const roleSel = el('select', { class: 'k-select' },
      ['ADMIN', 'EMPLOYEE'].map((r) => el('option', { value: r, selected: String(u.fields?.role || 'ADMIN').toUpperCase() === r }, enumLabel('role', r))),
    );
    let sh;
    const saveBtn = button({
      label: bt('common.save'),
      variant: 'main',
      onClick: async () => {
        err.clear();
        try {
          await graph.post(`/${u.id}`, { role: roleSel.value });
          toastOk(bt('common.updated'));
          sh.close();
          await ctx.reload();
        } catch (e) { err.show(e); }
      },
    });
    const delBtn = button({
      label: bt('common.delete'),
      variant: 'danger',
      onClick: () => confirmDelete(name, bt('su.deleteWarn', { name }), async () => {
        await graph.del(`/${u.id}`);
        toastOk(bt('common.deleted'));
        sh.close();
        await ctx.reload();
      }),
    });
    sh = sheet({
      title: name,
      body: el('div', { class: 'bm-form' }, err.el, keyValue([{ key: bt('common.id'), value: u.id, copy: true }]), fieldRow(bt('ppl.role'), roleSel)),
      footer: [delBtn, saveBtn],
    });
  };

  const newBtn = button({ label: bt('su.new'), variant: 'main', onClick: openCreateDialog });
  const cols = [
    { label: bt('common.name'), render: (u) => el('span', { class: 'bm-cell-title' }, u.fields?.name || u.id) },
    { label: bt('ppl.role'), render: (u) => el('span', {}, enumLabel('role', String(u.fields?.role || 'ADMIN').toUpperCase())) },
    {
      label: '',
      align: 'right',
      render: (u) => {
        const name = u.fields?.name || u.id;
        return rowMoreButton([
          { icon: icon.edit(15), label: bt('common.edit'), onSelect: () => openDetail(u) },
          { type: 'sep' },
          {
            icon: icon.trash(15),
            label: bt('common.delete'),
            danger: true,
            onSelect: () => confirmDelete(name, bt('su.deleteWarn', { name }), async () => {
              await graph.del(`/${u.id}`);
              toastOk(bt('common.deleted'));
              await ctx.reload();
            }),
          },
        ]);
      },
    },
  ];

  const picker = portfolioPicker(ctx);
  return [
    head({ title: bt('su.title'), ruled: true, actions: [picker, items.length > 0 ? newBtn : null].filter(Boolean) }),
    items.length > 0
      ? table({ columns: cols, rows: items, onRowClick: openDetail })
      : emptyState({ message: bt('su.empty'), action: newBtn }),
  ];
}

export function renderPartnersPage(ctx) {
  const biz = activeBiz(ctx);
  const others = (ctx.portfolios || []).filter((b) => b.id !== biz?.id);
  const listHost = el('div', { class: 'bm-stack' });
  const err = errorSlot();

  const openAddDialog = () => {
    if (!biz) return;
    const dErr = errorSlot();
    const dirSel = el('select', { class: 'k-select' },
      el('option', { value: 'agency' }, bt('ptn.agencies')),
      el('option', { value: 'client' }, bt('ptn.clients')),
    );
    const partnerSel = el('select', { class: 'k-select' },
      others.map((b) => el('option', { value: b.id }, b.name)),
    );
    let dlg;
    const submit = button({
      label: bt('ptn.add'),
      variant: 'main',
      disabled: others.length === 0,
      onClick: async () => {
        dErr.clear();
        try {
          await ctrlReq('POST', `/_sim/business/portfolios/${encodeURIComponent(biz.id)}/partners`, { partner_id: partnerSel.value, direction: dirSel.value });
          toastOk(bt('common.saved'));
          dlg.close();
          void loadPartners();
        } catch (e) { dErr.show(e); }
      },
    });
    dlg = dialog({
      title: bt('ptn.add'),
      body: others.length > 0
        ? el('div', { class: 'bm-form' }, dErr.el, fieldRow(bt('ptn.direction'), dirSel), fieldRow(bt('common.name'), partnerSel))
        : el('p', { class: 'k-muted', style: { margin: '0' } }, bt('ptn.empty')),
      footer: [button({ label: bt('common.cancel'), onClick: () => dlg.close() }), submit],
    });
  };

  const loadPartners = async () => {
    if (!biz) return;
    err.clear();
    try {
      const [ag, cl] = await Promise.all([
        graph.get(`/${biz.id}/agencies`),
        graph.get(`/${biz.id}/clients`),
      ]);
      const mkTable = (rows, edge) => rows.length > 0 ? table({
        columns: [
          { label: bt('common.name'), render: (r) => el('span', { class: 'bm-cell-title' }, r.name || r.id) },
          { label: bt('common.status'), render: (r) => statusCell(r.verification_status || 'off', enumLabel('verify', r.verification_status || 'not_verified')) },
          {
            label: '',
            align: 'right',
            render: (r) => rowMoreButton([{
              icon: icon.trash(15),
              label: bt('common.remove'),
              danger: true,
              onSelect: () => confirmDelete(r.name || r.id, `${bt('common.remove')} "${r.name || r.id}"?`, async () => {
                await graph.del(`/${biz.id}/${edge}`, { business: r.id });
                toastOk(bt('common.deleted'));
                void loadPartners();
              }),
            }]),
          },
        ],
        rows,
        onRowClick: (r) => sheet({
          title: r.name || r.id,
          body: keyValue([
            { key: bt('common.id'), value: r.id, copy: true },
            { key: bt('pf.verification'), value: enumLabel('verify', r.verification_status || 'not_verified') },
          ]),
        }),
      }) : el('span', { class: 'k-muted' }, bt('ptn.empty'));
      clear(listHost);
      listHost.append(
        section(bt('ptn.agencies'), mkTable(ag?.data || [], 'agencies')),
        section(bt('ptn.clients'), mkTable(cl?.data || [], 'clients')),
      );
      const reqs = (ctx.agencyRequests || []).filter((r) => !biz || r.from_business_id === biz.id || r.target_business_id === biz.id);
      if (reqs.length > 0) {
        listHost.appendChild(section(bt('ptn.requests'), table({
          columns: [
            { label: 'Edge', render: (r) => el('span', { class: 'k-mono' }, r.edge) },
            { label: bt('common.status'), render: (r) => statusCell(r.status === 'approved' ? 'ok' : r.status === 'rejected' ? 'bad' : 'warn', r.status) },
            {
              label: '',
              align: 'right',
              render: (r) => r.status === 'pending' ? rowMoreButton([
                { icon: icon.check(15), label: bt('ptn.approve'), onSelect: async () => { try { await ctrlReq('POST', `/_sim/business/agency-requests/${encodeURIComponent(r.id)}/resolve`, { action: 'approve' }); await ctx.reload(); } catch (e) { toastErr(e); } } },
                { icon: icon.close(15), label: bt('ptn.reject'), danger: true, onSelect: async () => { try { await ctrlReq('POST', `/_sim/business/agency-requests/${encodeURIComponent(r.id)}/resolve`, { action: 'reject' }); await ctx.reload(); } catch (e) { toastErr(e); } } },
              ]) : el('span', {}),
            },
          ],
          rows: reqs,
        })));
      }
    } catch (e) { err.show(e); }
  };
  void loadPartners();

  const addBtn = button({ label: bt('ptn.add'), variant: 'main', onClick: openAddDialog });
  const picker = portfolioPicker(ctx);
  return [
    head({ title: bt('ptn.title'), ruled: true, actions: [picker, addBtn].filter(Boolean) }),
    el('div', { class: 'bm-content-body' }, err.el, listHost),
  ];
}
