// Catalog sub-tabs: Product Sets (dialog + table), Batch Import (folded raw response), Diagnostics.
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { icon } from '../../components/icons.js';
import { button, dialog, emptyState, keyValue, sheet, table } from '../../components/kit.js';
import { createFilterRulesEditor, showRequestFold } from './rows.js';
import { bt } from './text.js';
import { confirmDelete, errorSlot, fieldRow, foldedJson, rowMoreButton, section, statusCell, toastOk } from './ui.js';

export function renderCatalogSets(_ctx, catalog) {
  const err = errorSlot();
  const listHost = el('div', {});

  const openCreateSetDialog = () => {
    const dErr = errorSlot();
    const nameIn = el('input', { type: 'text', class: 'k-input', placeholder: 'In stock items' });
    let filterObj = { availability: { eq: 'in stock' } };
    const filterEd = createFilterRulesEditor({ onChange: (f) => { filterObj = f; } });
    let dlg;
    const submit = button({
      label: bt('cat.createSet'),
      variant: 'main',
      onClick: async () => {
        dErr.clear();
        try {
          await graph.post(`/${catalog.id}/product_sets`, { name: nameIn.value.trim(), filter: filterObj });
          toastOk(bt('common.created'));
          dlg.close();
          void load();
        } catch (e) { dErr.show(e); }
      },
    });
    dlg = dialog({
      title: bt('cat.createSet'),
      wide: true,
      body: el('div', { class: 'bm-form' },
        dErr.el,
        fieldRow(bt('cat.setName'), nameIn),
        fieldRow('Filter rules', filterEd.el),
        showRequestFold(bt('common.rawJson'), () => ({ name: nameIn.value.trim(), filter: filterObj })),
      ),
      footer: [button({ label: bt('common.cancel'), onClick: () => dlg.close() }), submit],
    });
  };

  const load = async () => {
    try {
      const res = await graph.get(`/${catalog.id}/product_sets`, { fields: 'id,name,product_count,filter' });
      const rows = res?.data || [];
      clear(listHost);
      const createBtn = button({ label: bt('cat.createSet'), variant: 'main', onClick: openCreateSetDialog });
      listHost.appendChild(rows.length > 0 ? table({
        columns: [
          { label: bt('common.name'), render: (s) => el('span', { class: 'bm-cell-title' }, s.name || s.id) },
          { label: 'Products', align: 'right', render: (s) => el('span', { class: 'k-num' }, String(s.product_count ?? 0)) },
          {
            label: '',
            align: 'right',
            render: (s) => rowMoreButton([{
              icon: icon.trash(15),
              label: bt('common.delete'),
              danger: true,
              onSelect: () => confirmDelete(s.name || s.id, `${bt('common.delete')} "${s.name || s.id}"?`, async () => {
                await graph.del(`/${s.id}`);
                toastOk(bt('common.deleted'));
                void load();
              }),
            }]),
          },
        ],
        rows,
        onRowClick: (s) => sheet({
          title: s.name || s.id,
          body: el('div', { class: 'bm-stack' },
            keyValue([
              { key: bt('common.id'), value: s.id, copy: true },
              { key: 'Products', value: String(s.product_count ?? 0) },
            ]),
            s.filter ? foldedJson(bt('common.rawJson'), s.filter) : null,
          ),
        }),
      }) : emptyState({ message: bt('common.empty'), action: createBtn }));
    } catch (e) { err.show(e); }
  };
  void load();

  return el('div', { class: 'bm-stack' },
    err.el,
    section('', listHost, button({ label: bt('cat.createSet'), size: 'sm', onClick: openCreateSetDialog })),
  );
}

export function renderCatalogBatch(ctx, catalog) {
  const err = errorSlot();
  const sample = JSON.stringify([
    {
      method: 'CREATE',
      data: {
        id: 'SKU-BATCH-1',
        title: 'Batch Sample Item',
        description: 'Added via items_batch import.',
        availability: 'in stock',
        condition: 'new',
        price: '12.50 USD',
        brand: 'Example Goods',
        link: 'https://example.invalid/batch-1',
        image_link: 'https://example.invalid/batch-1.png',
      },
    },
  ], null, 2);
  const jsonIn = el('textarea', { class: 'k-textarea k-mono', rows: 10, value: sample });
  const outHost = el('div', { class: 'bm-stack' });
  let lastHandle = '';

  return el('div', { class: 'bm-stack' },
    err.el,
    el('span', { class: 'k-muted' }, bt('cat.batchHint')),
    jsonIn,
    el('div', { class: 'bm-btn-row' },
      button({
        label: bt('cat.batchRun'),
        variant: 'main',
        onClick: async () => {
          err.clear();
          clear(outHost);
          try {
            const requests = JSON.parse(jsonIn.value);
            const res = await graph.post(`/${catalog.id}/items_batch`, { item_type: 'PRODUCT_ITEM', allow_upsert: true, requests });
            lastHandle = res?.handles?.[0] || '';
            outHost.appendChild(foldedJson(bt('common.rawJson'), res));
            toastOk(bt('common.created'));
            await ctx.reload();
          } catch (e) { err.show(e); }
        },
      }),
      button({
        label: bt('cat.batchCheck'),
        onClick: async () => {
          if (!lastHandle) return;
          err.clear();
          try {
            const st = await graph.get(`/${catalog.id}/check_batch_request_status`, { handle: lastHandle, load_ids_of_invalid_requests: 'true' });
            outHost.appendChild(foldedJson('check_batch_request_status', st));
          } catch (e) { err.show(e); }
        },
      }),
    ),
    outHost,
  );
}

export function renderCatalogDiagnostics(_ctx, catalog) {
  const err = errorSlot();
  const host = el('div', {});
  const load = async () => {
    try {
      const res = await graph.get(`/${catalog.id}/diagnostics`);
      const groups = res?.data || [];
      clear(host);
      host.appendChild(groups.length > 0 ? table({
        columns: [
          { label: 'Severity', render: (g) => statusCell(g.severity === 'MUST_FIX' ? 'bad' : 'warn', g.severity) },
          { label: 'Issue', render: (g) => el('span', { class: 'bm-cell-title' }, g.title) },
          { label: 'Affected', align: 'right', render: (g) => el('span', { class: 'k-num' }, String(g.number_of_affected_entities ?? 0)) },
          { label: 'Action', align: 'right', render: (g) => el('span', { class: 'k-muted' }, g.call_to_action || '') },
        ],
        rows: groups,
      }) : emptyState({ message: bt('cat.diagEmpty') }));
    } catch (e) { err.show(e); }
  };
  void load();
  return el('div', { class: 'bm-stack' }, err.el, host);
}
