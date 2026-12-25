// Custom Audiences manager: list (no ID col), dialog for New/Edit, side sheet for detail.
import { el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { icon } from '../../components/icons.js';
import { button, dialog, emptyState, head, keyValue, sheet, table } from '../../components/kit.js';
import { bt } from './text.js';
import { confirmDelete, ctrlReq, errorSlot, fieldRow, rowMoreButton, toastOk } from './ui.js';

function getAdAccount(ctx) {
  const accounts = (ctx.objects || []).filter((o) => o.type === 'AdAccount');
  return accounts.find((a) => a.id === ctx.activeAdAccountId) || accounts[0] || null;
}

function openAudienceDialog(ctx, act, existing, onDone) {
  const isNew = !existing;
  const err = errorSlot();
  const nameIn = el('input', { type: 'text', class: 'k-input', value: String(existing?.name || existing?.fields?.name || '') });
  const descIn = el('textarea', { class: 'k-textarea', rows: 2, value: String(existing?.description || existing?.fields?.description || '') });
  const subSel = el('select', { class: 'k-select', disabled: !isNew },
    ['CUSTOM', 'WEBSITE', 'ENGAGEMENT'].map((s) => el('option', { value: s, selected: String(existing?.subtype || existing?.fields?.subtype || 'CUSTOM') === s }, s)),
  );
  const retIn = el('input', { type: 'number', class: 'k-input k-num', value: String(existing?.retention_days ?? existing?.fields?.retention_days ?? 30) });
  let dlg;
  const saveBtn = button({
    label: isNew ? bt('common.create') : bt('common.save'),
    variant: 'main',
    onClick: async () => {
      err.clear();
      try {
        if (isNew) {
          await graph.post(`/${act.id}/customaudiences`, {
            name: nameIn.value.trim(),
            description: descIn.value.trim(),
            subtype: subSel.value,
            customer_file_source: 'USER_PROVIDED_ONLY',
            retention_days: Number(retIn.value) || 30,
          });
          toastOk(bt('common.created'));
        } else {
          await graph.post(`/${existing.id}`, { name: nameIn.value.trim(), description: descIn.value.trim() });
          toastOk(bt('common.saved'));
        }
        dlg.close();
        await ctx.reload();
        onDone?.();
      } catch (e) { err.show(e); }
    },
  });
  dlg = dialog({
    title: isNew ? bt('aud.new') : (existing.name || existing.id),
    body: el('div', { class: 'bm-form' },
      err.el,
      fieldRow(bt('common.name'), nameIn),
      fieldRow(bt('cat.description'), descIn),
      el('div', { class: 'bm-grid-2' }, fieldRow(bt('aud.subtype'), subSel), fieldRow(bt('aud.retention'), retIn)),
    ),
    footer: [button({ label: bt('common.cancel'), onClick: () => dlg.close() }), saveBtn],
  });
}

async function openAudienceSheet(ctx, act, audId, onReload) {
  const err = errorSlot();
  const [aud, mem] = await Promise.all([
    graph.get(`/${audId}`, { fields: 'id,name,description,subtype,approximate_count_lower_bound,approximate_count_upper_bound,operation_status' }).catch(() => ({ id: audId })),
    ctrlReq('GET', `/_sim/audiences/${encodeURIComponent(audId)}/members`).catch(() => ({ exact_count: 0 })),
  ]);
  const name = aud.name || aud.id;
  let sh;
  const uploadBtn = button({
    label: bt('aud.uploadBtn'),
    variant: 'main',
    onClick: async () => {
      err.clear();
      const hash = `${Date.now().toString(16).padStart(64, 'a').slice(0, 64)}`;
      try {
        await graph.post(`/${aud.id}/users`, { payload: { schema: ['EMAIL'], data: [[hash]] } });
        toastOk(bt('common.updated'));
        sh.close();
        onReload?.();
      } catch (e) { err.show(e); }
    },
  });
  const delBtn = button({
    label: bt('common.delete'),
    variant: 'danger',
    onClick: () => confirmDelete(name, bt('aud.deleteWarn', { name }), async () => {
      await graph.del(`/${aud.id}`);
      toastOk(bt('common.deleted'));
      sh.close();
      await ctx.reload();
      onReload?.();
    }),
  });
  sh = sheet({
    title: name,
    body: el('div', { class: 'bm-stack' },
      err.el,
      keyValue([
        { key: bt('common.id'), value: aud.id, copy: true },
        { key: bt('aud.subtype'), value: aud.subtype || 'CUSTOM', mono: true },
        { key: bt('aud.size'), value: `${aud.approximate_count_lower_bound ?? 0}–${aud.approximate_count_upper_bound ?? 0}` },
        { key: bt('aud.exact'), value: String(mem.exact_count ?? 0) },
      ]),
      el('div', { class: 'bm-btn-row' },
        button({ label: bt('common.edit'), size: 'sm', onClick: () => { sh.close(); openAudienceDialog(ctx, act, aud, onReload); } }),
        button({ label: bt('aud.flag'), size: 'sm', onClick: async () => { await ctrlReq('POST', `/_sim/audiences/${encodeURIComponent(aud.id)}/flag`, { flagged: true }); toastOk(bt('common.updated')); } }),
        button({ label: bt('aud.unflag'), size: 'sm', onClick: async () => { await ctrlReq('POST', `/_sim/audiences/${encodeURIComponent(aud.id)}/flag`, { flagged: false }); toastOk(bt('common.updated')); } }),
      ),
    ),
    footer: [delBtn, uploadBtn],
  });
}

export function renderAudiencesPage(ctx) {
  const act = getAdAccount(ctx);
  const err = errorSlot();
  const host = el('div', { style: { display: 'flex', flexDirection: 'column', flex: '1', minHeight: '0' } });

  const load = async () => {
    if (!act) { host.replaceChildren(emptyState({ message: bt('aud.empty') })); return; }
    try {
      const res = await graph.get(`/${act.id}/customaudiences`, { fields: 'id,name,description,subtype,retention_days,approximate_count_lower_bound,approximate_count_upper_bound,operation_status' });
      const rows = res?.data || [];
      const newBtn = button({ label: bt('aud.new'), variant: 'main', onClick: () => openAudienceDialog(ctx, act, null, load) });
      const cols = [
        { label: bt('common.name'), render: (a) => el('span', { class: 'bm-cell-title' }, a.name || a.id) },
        { label: bt('aud.subtype'), render: (a) => el('span', { class: 'k-mono' }, a.subtype || 'CUSTOM') },
        { label: bt('aud.size'), align: 'right', render: (a) => el('span', { class: 'k-num' }, `${a.approximate_count_lower_bound ?? 0}–${a.approximate_count_upper_bound ?? 0}`) },
        { label: bt('common.status'), render: (a) => el('span', { class: 'k-muted' }, a.operation_status?.description || 'Normal') },
        {
          label: '',
          align: 'right',
          render: (a) => rowMoreButton([
            { icon: icon.edit(15), label: bt('common.edit'), onSelect: () => openAudienceDialog(ctx, act, a, load) },
            { type: 'sep' },
            {
              icon: icon.trash(15),
              label: bt('common.delete'),
              danger: true,
              onSelect: () => confirmDelete(a.name || a.id, bt('aud.deleteWarn', { name: a.name || a.id }), async () => {
                await graph.del(`/${a.id}`);
                toastOk(bt('common.deleted'));
                await ctx.reload();
                void load();
              }),
            },
          ]),
        },
      ];
      const headActions = headEl.querySelector('.k-head-actions');
      if (headActions) headActions.remove();
      if (rows.length > 0) headEl.appendChild(el('div', { class: 'k-head-actions' }, newBtn));
      host.replaceChildren(rows.length > 0
        ? table({ columns: cols, rows, onRowClick: (a) => void openAudienceSheet(ctx, act, a.id, load) })
        : emptyState({ message: bt('aud.empty'), action: newBtn }));
    } catch (e) { err.show(e); }
  };
  void load();

  const newBtn = button({ label: bt('aud.new'), variant: 'main', disabled: !act, onClick: () => openAudienceDialog(ctx, act, null, load) });
  const headEl = head({ title: bt('aud.title'), ruled: true, actions: [] });
  return [
    headEl,
    err.el,
    host,
  ];
}
