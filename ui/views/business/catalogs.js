// Commerce Manager: Catalog list (no ID col), Products table, Product editor with live preview.
import { clear, el, safeUrl } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { icon } from '../../components/icons.js';
import { button, dialog, emptyState, head, keyValue, table, tabs } from '../../components/kit.js';
import { bt, enumLabel } from './text.js';
import {
  confirmDelete,
  ctrlReq,
  detailHead,
  editorSplit,
  errorSlot,
  fieldRow,
  rowMoreButton,
  section,
  statusCell,
  toastOk,
} from './ui.js';
import { renderCatalogBatch, renderCatalogDiagnostics, renderCatalogSets } from './catalogs-extra.js';

function openAddCatalogDialog(ctx) {
  const err = errorSlot();
  const nameIn = el('input', { type: 'text', class: 'k-input', placeholder: 'Retail Catalog' });
  const vertIn = el('input', { type: 'text', class: 'k-input', value: 'commerce' });
  const bizSel = el('select', { class: 'k-select' }, (ctx.portfolios || []).map((b) => el('option', { value: b.id }, b.name)));
  let dlg;
  const submit = button({
    label: bt('common.create'),
    variant: 'main',
    onClick: async () => {
      err.clear();
      try {
        const created = await ctrlReq('POST', '/_sim/business/assets/catalogs', {
          name: nameIn.value.trim(),
          vertical: vertIn.value.trim() || 'commerce',
          business_id: bizSel.value || undefined,
        });
        toastOk(bt('common.created'));
        dlg.close();
        await ctx.reload();
        if (created?.id) ctx.go(`catalogs/${created.id}`);
      } catch (e) { err.show(e); }
    },
  });
  dlg = dialog({
    title: bt('ast.new'),
    body: el('div', { class: 'bm-form' },
      err.el,
      fieldRow(bt('common.name'), nameIn),
      fieldRow(bt('ast.vertical'), vertIn),
      (ctx.portfolios || []).length > 0 ? fieldRow(bt('ast.portfolio'), bizSel) : null,
    ),
    footer: [button({ label: bt('common.cancel'), onClick: () => dlg.close() }), submit],
  });
}

export function renderCatalogsList(ctx) {
  const catalogs = (ctx.objects || []).filter((o) => o.type === 'ProductCatalog');
  const addBtn = button({ label: bt('ast.new'), variant: 'main', onClick: () => openAddCatalogDialog(ctx) });
  const cols = [
    { label: bt('common.name'), render: (c) => el('span', { class: 'bm-cell-title' }, c.fields?.name || c.id) },
    { label: bt('ast.vertical'), render: (c) => el('span', { class: 'k-muted' }, c.fields?.vertical || 'commerce') },
    {
      label: '',
      align: 'right',
      render: (c) => rowMoreButton([
        { icon: icon.edit(15), label: bt('common.open'), onSelect: () => ctx.go(`catalogs/${c.id}`) },
        { type: 'sep' },
        {
          icon: icon.trash(15),
          label: bt('common.delete'),
          danger: true,
          onSelect: () => confirmDelete(c.fields?.name || c.id, bt('ast.deleteWarn', { name: c.fields?.name || c.id }), async () => {
            await ctrlReq('DELETE', `/_sim/business/assets/catalogs/${encodeURIComponent(c.id)}`);
            toastOk(bt('common.deleted'));
            await ctx.reload();
          }),
        },
      ]),
    },
  ];
  return [
    head({ title: bt('cat.title'), ruled: true, actions: catalogs.length > 0 ? [addBtn] : [] }),
    catalogs.length > 0
      ? table({ columns: cols, rows: catalogs, onRowClick: (c) => ctx.go(`catalogs/${c.id}`) })
      : emptyState({ message: bt('common.empty'), action: addBtn }),
  ];
}

export function renderCatalogDetail(ctx, catalogId, tab = 'products', extraId = '') {
  const catalog = (ctx.objects || []).find((o) => o.type === 'ProductCatalog' && o.id === catalogId);
  if (!catalog) {
    return [
      detailHead({ title: bt('cat.title'), onBack: () => ctx.go('catalogs?list=1') }),
      emptyState({ message: bt('common.empty') }),
    ];
  }
  if (tab === 'new-product') return renderProductEditor(ctx, catalog, null);
  if (tab === 'edit-product' && extraId) {
    const prod = (ctx.objects || []).find((o) => o.type === 'ProductItem' && o.id === extraId);
    return renderProductEditor(ctx, catalog, prod || null);
  }

  const activeTab = ['products', 'sets', 'batch', 'diagnostics'].includes(tab) ? tab : 'products';
  const tabBar = tabs({
    items: [
      { id: 'products', label: bt('cat.tab.products') },
      { id: 'sets', label: bt('cat.tab.sets') },
      { id: 'batch', label: bt('cat.tab.batch') },
      { id: 'diagnostics', label: bt('cat.tab.diagnostics') },
    ],
    active: activeTab,
    onChange: (k) => ctx.go(`catalogs/${catalog.id}/${k}`),
  });

  let body;
  if (activeTab === 'sets') body = renderCatalogSets(ctx, catalog);
  else if (activeTab === 'batch') body = renderCatalogBatch(ctx, catalog);
  else if (activeTab === 'diagnostics') body = renderCatalogDiagnostics(ctx, catalog);
  else body = renderCatalogProducts(ctx, catalog);

  return [
    detailHead({
      title: catalog.fields?.name || catalog.id,
      onBack: () => ctx.go('catalogs?list=1'),
      actions: [button({ label: bt('cat.newProduct'), variant: 'main', onClick: () => ctx.go(`catalogs/${catalog.id}/new-product`) })],
    }),
    tabBar.el,
    el('div', { class: 'bm-content-body' }, body),
  ];
}

function renderCatalogProducts(ctx, catalog) {
  const err = errorSlot();
  const listHost = el('div', {});
  const load = async () => {
    try {
      const res = await graph.get(`/${catalog.id}/products`, {
        fields: 'id,retailer_id,name,title,description,price,availability,condition,brand,image_url,image_link,review_status',
        limit: 100,
      });
      const rows = res?.data || [];
      clear(listHost);
      const cols = [
        {
          label: '',
          render: (p) => {
            const src = safeUrl(p.image_link || p.image_url || '');
            return src ? el('img', { class: 'cat-thumb', src, alt: p.title || p.name || '' }) : el('div', { class: 'cat-thumb' });
          },
        },
        { label: bt('cat.titleField'), render: (p) => el('span', { class: 'bm-cell-title' }, p.title || p.name || '—') },
        { label: bt('cat.availability'), render: (p) => statusCell(p.availability === 'in stock' ? 'ok' : 'warn', enumLabel('availability', p.availability || 'in stock')) },
        { label: bt('cat.review'), render: (p) => statusCell(p.review_status || 'approved', enumLabel('review', p.review_status || 'approved')) },
        { label: bt('cat.price').split('(')[0].trim(), align: 'right', render: (p) => el('span', { class: 'k-num' }, p.price || '—') },
        {
          label: '',
          align: 'right',
          render: (p) => {
            const nm = p.title || p.name || p.retailer_id || p.id;
            return rowMoreButton([
              { icon: icon.edit(15), label: bt('common.edit'), onSelect: () => ctx.go(`catalogs/${catalog.id}/edit-product/${p.id}`) },
              { type: 'sep' },
              {
                icon: icon.trash(15),
                label: bt('common.delete'),
                danger: true,
                onSelect: () => confirmDelete(nm, bt('cat.deleteWarn', { name: nm }), async () => {
                  await graph.post(`/${catalog.id}/items_batch`, {
                    item_type: 'PRODUCT_ITEM',
                    requests: [{ method: 'DELETE', data: { id: p.retailer_id || p.id } }],
                  });
                  toastOk(bt('common.deleted'));
                  await ctx.reload();
                  void load();
                }),
              },
            ]);
          },
        },
      ];
      listHost.appendChild(rows.length > 0
        ? table({ columns: cols, rows, onRowClick: (p) => ctx.go(`catalogs/${catalog.id}/edit-product/${p.id}`) })
        : emptyState({ message: bt('common.empty') }));
    } catch (e) { err.show(e); }
  };
  void load();
  return el('div', { class: 'bm-stack' }, err.el, listHost);
}

function renderProductPreview(draft) {
  const src = safeUrl(draft.image_link);
  const blank = () => el('div', { class: 'bm-product-img bm-media-blank' }, 'No image');
  const imgNode = src
    ? el('img', { class: 'bm-product-img', src, alt: draft.title || 'Product', onError: () => imgNode.replaceWith(blank()) })
    : blank();
  return el('div', { class: 'bm-product-preview' },
    imgNode,
    el('div', { class: 'bm-product-body' },
      el('div', { class: 'k-muted', style: { fontSize: '12px' } }, draft.brand || 'Brand'),
      el('div', { class: 'bm-product-title' }, draft.title || bt('cat.newProduct')),
      el('div', { class: 'bm-product-price k-num' }, draft.price || '0.00 USD'),
      statusCell(draft.availability === 'in stock' ? 'ok' : 'warn', `${enumLabel('availability', draft.availability)} · ${enumLabel('condition', draft.condition)}`),
      draft.description ? el('div', { class: 'bm-product-desc' }, draft.description) : null,
    ),
  );
}

function renderProductEditor(ctx, catalog, existing) {
  const isNew = !existing;
  const f = existing?.fields || {};
  const draft = {
    id: String(f.retailer_id || ''),
    title: String(f.title || f.name || ''),
    description: String(f.description || ''),
    price: String(f.price || '19.99 USD'),
    availability: String(f.availability || 'in stock'),
    condition: String(f.condition || 'new'),
    brand: String(f.brand || 'Example Goods'),
    link: String(f.link || f.url || ''),
    image_link: String(f.image_link || f.image_url || ''),
  };
  const err = errorSlot();
  const previewHost = el('div', {});
  const sync = () => { clear(previewHost); previewHost.appendChild(renderProductPreview(draft)); };
  const touch = (k, v) => { draft[k] = v; ctx.setDirty(true); sync(); };

  const mkIn = (key, type = 'text', cls = 'k-input') => {
    const inp = el('input', { type, class: cls, value: draft[key], disabled: key === 'id' && !isNew, onInput: () => touch(key, inp.value) });
    return inp;
  };
  const descIn = el('textarea', { class: 'k-textarea', rows: 3, value: draft.description, onInput: () => touch('description', descIn.value) });
  const avSel = el('select', { class: 'k-select', onChange: () => touch('availability', avSel.value) },
    ['in stock', 'out of stock', 'available for order', 'discontinued', 'preorder'].map((v) => el('option', { value: v, selected: draft.availability === v }, enumLabel('availability', v))),
  );
  const condSel = el('select', { class: 'k-select', onChange: () => touch('condition', condSel.value) },
    ['new', 'refurbished', 'used'].map((v) => el('option', { value: v, selected: draft.condition === v }, enumLabel('condition', v))),
  );

  const saveBtn = button({
    label: isNew ? bt('common.create') : bt('common.save'),
    variant: 'main',
    onClick: async () => {
      err.clear();
      saveBtn.disabled = true;
      try {
        const res = await graph.post(`/${catalog.id}/items_batch`, {
          item_type: 'PRODUCT_ITEM',
          allow_upsert: true,
          requests: [{ method: isNew ? 'CREATE' : 'UPDATE', data: { ...draft } }],
        });
        const vErrs = res?.validation_status?.[0]?.errors || [];
        if (vErrs.length > 0) {
          saveBtn.disabled = false;
          err.show(new Error(vErrs.map((e) => e.message).join('; ')));
          return;
        }
        ctx.setDirty(false);
        toastOk(bt('common.saved'));
        await ctx.reload();
        ctx.go(`catalogs/${catalog.id}/products`);
      } catch (e) { saveBtn.disabled = false; err.show(e); }
    },
  });

  const setReview = async (status) => {
    if (!existing) return;
    err.clear();
    try {
      await ctrlReq('POST', `/_sim/catalog/products/${encodeURIComponent(existing.id)}/review`, { status });
      toastOk(bt('common.updated'));
      await ctx.reload();
    } catch (e) { err.show(e); }
  };

  sync();
  const form = [
    err.el,
    !isNew ? keyValue([{ key: bt('common.id'), value: existing.id, copy: true }]) : null,
    el('div', { class: 'bm-grid-2' }, fieldRow(bt('cat.sku'), mkIn('id', 'text', 'k-input k-mono')), fieldRow(bt('cat.brand'), mkIn('brand'))),
    fieldRow(bt('cat.titleField'), mkIn('title')),
    fieldRow(bt('cat.description'), descIn),
    el('div', { class: 'bm-grid-3' }, fieldRow(bt('cat.price'), mkIn('price', 'text', 'k-input k-mono')), fieldRow(bt('cat.availability'), avSel), fieldRow(bt('cat.condition'), condSel)),
    fieldRow(bt('cat.link'), mkIn('link', 'url')),
    fieldRow(bt('cat.image'), mkIn('image_link', 'url')),
    !isNew ? section(bt('cat.review'), el('div', { class: 'bm-btn-row' },
      statusCell(f.review_status || 'approved', enumLabel('review', f.review_status || 'approved')),
      button({ label: bt('cat.approve'), size: 'sm', onClick: () => void setReview('approved') }),
      button({ label: bt('cat.pending'), size: 'sm', onClick: () => void setReview('pending') }),
      button({ label: bt('cat.reject'), size: 'sm', variant: 'danger', onClick: () => void setReview('rejected') }),
    )) : null,
    el('div', { class: 'bm-btn-row' },
      saveBtn,
      button({ label: bt('common.cancel'), onClick: () => ctx.go(`catalogs/${catalog.id}/products`) }),
    ),
  ];

  return [
    detailHead({
      title: isNew ? bt('cat.newProduct') : (f.title || f.name || existing.id),
      onBack: () => ctx.go(`catalogs/${catalog.id}/products`),
    }),
    el('div', { class: 'bm-content-body' }, editorSplit(form, bt('common.preview'), previewHost)),
  ];
}
