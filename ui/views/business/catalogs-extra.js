// Catalog sub-tabs: Product Sets (structured rule editor), Batch Import, and Diagnostics.
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { copyableId, foldableJson, statusPill } from '../../components/controls.js';
import { createFilterRulesEditor, showRequestFold } from './rows.js';
import { bt } from './text.js';
import { confirmDelete, errorSlot, fieldRow, makeDataTable, section, toastOk } from './ui.js';

export function renderCatalogSets(ctx, catalog) {
  const err = errorSlot();
  const listHost = el('div', {});
  const nameIn = el('input', { type: 'text', class: 'input', placeholder: 'In stock items' });
  let filterObj = { availability: { eq: 'in stock' } };
  const filterEd = createFilterRulesEditor({ onChange: (f) => { filterObj = f; } });

  const load = async () => {
    try {
      const res = await graph.get(`/${catalog.id}/product_sets`, { fields: 'id,name,product_count,filter' });
      const rows = res?.data || [];
      clear(listHost);
      listHost.appendChild(rows.length ? makeDataTable([
        { label: bt('common.name'), render: (s) => el('span', { class: 'bm-cell-title' }, s.name || s.id) },
        { label: bt('common.id'), render: (s) => copyableId(s.id) },
        { label: 'Products', num: true, render: (s) => el('span', { class: 'tabular' }, String(s.product_count ?? 0)) },
        { label: bt('common.actions'), num: true, render: (s) => el('button', {
          type: 'button',
          class: 'btn btn-danger btn-sm',
          onClick: () => confirmDelete(s.name || s.id, `${bt('common.delete')} "${s.name || s.id}"?`, async () => {
            await graph.del(`/${s.id}`);
            toastOk(`${s.name || s.id} deleted`);
            void load();
          }),
        }, bt('common.delete')) },
      ], rows) : el('div', { class: 'inline-hint' }, bt('common.empty')));
    } catch (e) { err.show(e); }
  };
  void load();

  return el('div', { class: 'bm-stack' },
    err.el,
    section(bt('cat.createSet'), [
      fieldRow(bt('cat.setName'), nameIn),
      fieldRow('Filter rules', filterEd.el),
      el('div', { class: 'bm-btn-row' },
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          onClick: async () => {
            err.clear();
            try {
              const name = nameIn.value.trim();
              await graph.post(`/${catalog.id}/product_sets`, { name, filter: filterObj });
              nameIn.value = '';
              toastOk(`${name || 'Set'} created`);
              void load();
            } catch (e) { err.show(e); }
          },
        }, bt('cat.createSet')),
        showRequestFold('Show request', () => ({ name: nameIn.value.trim(), filter: filterObj })),
      ),
    ]),
    section(bt('cat.tab.sets'), listHost),
  );
  void ctx;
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
  const jsonIn = el('textarea', { class: 'textarea mono', rows: 10, value: sample });
  const outHost = el('div', { class: 'bm-stack' });
  let lastHandle = '';

  return el('div', { class: 'bm-stack' },
    err.el,
    el('div', { class: 'inline-hint' }, bt('cat.batchHint')),
    jsonIn,
    el('div', { class: 'bm-btn-row' },
      el('button', {
        type: 'button',
        class: 'btn btn-primary btn-sm',
        onClick: async () => {
          err.clear();
          clear(outHost);
          try {
            const requests = JSON.parse(jsonIn.value);
            const res = await graph.post(`/${catalog.id}/items_batch`, { item_type: 'PRODUCT_ITEM', allow_upsert: true, requests });
            lastHandle = res?.handles?.[0] || '';
            outHost.appendChild(foldableJson('items_batch response', res, true));
            toastOk(`Batch submitted (${requests.length} items)`);
            await ctx.reload();
          } catch (e) { err.show(e); }
        },
      }, bt('cat.batchRun')),
      el('button', {
        type: 'button',
        class: 'btn btn-sm',
        onClick: async () => {
          if (!lastHandle) return;
          err.clear();
          try {
            const st = await graph.get(`/${catalog.id}/check_batch_request_status`, { handle: lastHandle, load_ids_of_invalid_requests: 'true' });
            outHost.appendChild(foldableJson('check_batch_request_status', st, true));
          } catch (e) { err.show(e); }
        },
      }, bt('cat.batchCheck')),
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
      host.appendChild(groups.length ? makeDataTable([
        { label: 'Severity', render: (g) => statusPill(g.severity === 'MUST_FIX' ? 'FAILED' : 'PENDING', g.severity, { hideWhenOk: false }) },
        { label: 'Issue', render: (g) => el('span', { class: 'bm-cell-title' }, g.title) },
        { label: 'Affected', num: true, render: (g) => el('span', { class: 'tabular' }, String(g.number_of_affected_entities ?? 0)) },
        { label: 'Action', render: (g) => el('span', { class: 'muted bm-xs' }, g.call_to_action || '') },
      ], groups) : el('div', { class: 'empty-state' }, bt('cat.diagEmpty')));
    } catch (e) { err.show(e); }
  };
  void load();
  return el('div', { class: 'bm-stack' }, err.el, host);
}
