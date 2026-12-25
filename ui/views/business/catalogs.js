// Commerce Manager: Catalog list, Products list, full-page Product editor with live card preview & review state.
import { clear, el, safeUrl } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { copyableId, statusPill } from '../../components/controls.js';
import { bt, enumLabel } from './text.js';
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
import { renderCatalogBatch, renderCatalogDiagnostics, renderCatalogSets } from './catalogs-extra.js';

export function renderCatalogsList(ctx) {
  const catalogs = (ctx.objects || []).filter((o) => o.type === 'ProductCatalog');
  const cols = [
    { label: bt('common.name'), render: (c) => el('span', { class: 'bm-cell-title' }, c.fields?.name || c.id) },
    { label: bt('common.id'), render: (c) => copyableId(c.id) },
    { label: bt('ast.vertical'), render: (c) => el('span', { class: 'muted' }, c.fields?.vertical || 'commerce') },
  ];
  return el('div', { class: 'bm-page' },
    pageHead(bt('cat.title'), null, [
      el('button', { type: 'button', class: 'btn btn-primary', onClick: () => ctx.go('assets/catalogs/new') }, bt('ast.new')),
    ]),
    catalogs.length ? makeDataTable(cols, catalogs, (c) => ctx.go(`catalogs/${c.id}`)) : el('div', { class: 'empty-state' }, bt('common.empty')),
  );
}

export function renderCatalogDetail(ctx, catalogId, tab = 'products', extraId = '') {
  const catalog = (ctx.objects || []).find((o) => o.type === 'ProductCatalog' && o.id === catalogId);
  if (!catalog) {
    return el('div', { class: 'bm-page' },
      pageHead(bt('cat.title'), null, [el('button', { type: 'button', class: 'btn', onClick: () => ctx.go('catalogs') }, bt('common.back'))]),
      el('div', { class: 'empty-state' }, bt('common.empty')),
    );
  }
  if (tab === 'new-product') return renderProductEditor(ctx, catalog, null);
  if (tab === 'edit-product' && extraId) {
    const prod = (ctx.objects || []).find((o) => o.type === 'ProductItem' && o.id === extraId);
    return renderProductEditor(ctx, catalog, prod || null);
  }

  const activeTab = ['products', 'sets', 'batch', 'diagnostics'].includes(tab) ? tab : 'products';
  const tabs = [
    { key: 'products', label: bt('cat.tab.products') },
    { key: 'sets', label: bt('cat.tab.sets') },
    { key: 'batch', label: bt('cat.tab.batch') },
    { key: 'diagnostics', label: bt('cat.tab.diagnostics') },
  ];

  let body;
  if (activeTab === 'sets') body = renderCatalogSets(ctx, catalog);
  else if (activeTab === 'batch') body = renderCatalogBatch(ctx, catalog);
  else if (activeTab === 'diagnostics') body = renderCatalogDiagnostics(ctx, catalog);
  else body = renderCatalogProducts(ctx, catalog);

  return el('div', { class: 'bm-page' },
    pageHead(catalog.fields?.name || catalog.id, copyableId(catalog.id), [
      el('button', { type: 'button', class: 'btn', onClick: () => ctx.go('catalogs') }, bt('common.back')),
      el('button', { type: 'button', class: 'btn btn-primary', onClick: () => ctx.go(`catalogs/${catalog.id}/new-product`) }, bt('cat.newProduct')),
    ]),
    subTabs(tabs, activeTab, (k) => ctx.go(`catalogs/${catalog.id}/${k}`)),
    body,
  );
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
        { label: '', render: (p) => {
          const src = safeUrl(p.image_link || p.image_url || '');
          return src ? el('img', { class: 'cat-thumb', src, alt: p.title || p.name || '' }) : el('div', { class: 'cat-thumb' });
        } },
        { label: 'SKU', render: (p) => el('span', { class: 'mono bm-xs' }, p.retailer_id || p.id) },
        { label: bt('cat.titleField'), render: (p) => el('span', { class: 'bm-cell-title' }, p.title || p.name || '—') },
        { label: bt('cat.availability'), render: (p) => statusPill(p.availability === 'in stock' ? 'AVAILABLE' : 'LIMITED', enumLabel('availability', p.availability || 'in stock'), { hideWhenOk: false }) },
        { label: bt('cat.review'), render: (p) => statusPill(p.review_status || 'approved', enumLabel('review', p.review_status || 'approved'), { hideWhenOk: true }) || el('span', { class: 'status-quiet' }, enumLabel('review', 'approved')) },
        { label: bt('cat.price').split('(')[0].trim(), num: true, render: (p) => el('span', { class: 'tabular' }, p.price || '—') },
        { label: bt('common.actions'), num: true, render: (p) => el('div', { class: 'biz-row-actions' },
          el('button', { type: 'button', class: 'btn btn-sm', onClick: (ev) => { ev.stopPropagation(); ctx.go(`catalogs/${catalog.id}/edit-product/${p.id}`); } }, bt('common.edit')),
          el('button', {
            type: 'button',
            class: 'btn btn-danger btn-sm',
            onClick: (ev) => {
              ev.stopPropagation();
              const nm = p.title || p.name || p.retailer_id || p.id;
              confirmDelete(nm, bt('cat.deleteWarn', { name: nm }), async () => {
                await graph.post(`/${catalog.id}/items_batch`, {
                  item_type: 'PRODUCT_ITEM',
                  requests: [{ method: 'DELETE', data: { id: p.retailer_id || p.id } }],
                });
                toastOk(`${nm} deleted`);
                await ctx.reload();
                void load();
              });
            },
          }, bt('common.delete')),
        ) },
      ];
      listHost.appendChild(rows.length ? makeDataTable(cols, rows, (p) => ctx.go(`catalogs/${catalog.id}/edit-product/${p.id}`)) : el('div', { class: 'empty-state' }, bt('common.empty')));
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
      el('div', { class: 'bm-product-brand muted bm-xs' }, draft.brand || 'Brand'),
      el('div', { class: 'bm-product-title' }, draft.title || bt('cat.newProduct')),
      el('div', { class: 'bm-product-price tabular' }, draft.price || '0.00 USD'),
      el('div', { class: 'bm-sub-inline' },
        statusPill(draft.availability === 'in stock' ? 'AVAILABLE' : 'LIMITED', enumLabel('availability', draft.availability), { hideWhenOk: false }),
        el('span', { class: 'muted bm-xs' }, enumLabel('condition', draft.condition)),
      ),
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

  const mkIn = (key, type = 'text', cls = 'input') => {
    const inp = el('input', { type, class: cls, value: draft[key], disabled: key === 'id' && !isNew, onInput: () => touch(key, inp.value) });
    return inp;
  };
  const descIn = el('textarea', { class: 'textarea', rows: 3, value: draft.description, onInput: () => touch('description', descIn.value) });
  const avSel = el('select', { class: 'select', onChange: () => touch('availability', avSel.value) },
    ['in stock', 'out of stock', 'available for order', 'discontinued', 'preorder'].map((v) => el('option', { value: v, selected: draft.availability === v }, enumLabel('availability', v))),
  );
  const condSel = el('select', { class: 'select', onChange: () => touch('condition', condSel.value) },
    ['new', 'refurbished', 'used'].map((v) => el('option', { value: v, selected: draft.condition === v }, enumLabel('condition', v))),
  );

  const saveBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary',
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
        toastOk(`${draft.title || draft.id} saved`);
        await ctx.reload();
        ctx.go(`catalogs/${catalog.id}/products`);
      } catch (e) { saveBtn.disabled = false; err.show(e); }
    },
  }, isNew ? bt('common.create') : bt('common.save'));

  const setReview = async (status) => {
    if (!existing) return;
    err.clear();
    try {
      await ctrlReq('POST', `/_sim/catalog/products/${encodeURIComponent(existing.id)}/review`, { status });
      toastOk(`Review set to ${enumLabel('review', status)}`);
      await ctx.reload();
    } catch (e) { err.show(e); }
  };

  sync();
  const form = [
    err.el,
    el('div', { class: 'bm-grid-2' }, fieldRow(bt('cat.sku'), mkIn('id', 'text', 'input mono')), fieldRow(bt('cat.brand'), mkIn('brand'))),
    fieldRow(bt('cat.titleField'), mkIn('title')),
    fieldRow(bt('cat.description'), descIn),
    el('div', { class: 'bm-grid-3' }, fieldRow(bt('cat.price'), mkIn('price', 'text', 'input mono')), fieldRow(bt('cat.availability'), avSel), fieldRow(bt('cat.condition'), condSel)),
    fieldRow(bt('cat.link'), mkIn('link', 'url')),
    fieldRow(bt('cat.image'), mkIn('image_link', 'url')),
    !isNew ? section(bt('cat.review'), el('div', { class: 'bm-btn-row' },
      statusPill(f.review_status || 'approved', enumLabel('review', f.review_status || 'approved'), { hideWhenOk: false }),
      el('button', { type: 'button', class: 'btn btn-sm btn-primary', onClick: () => void setReview('approved') }, bt('cat.approve')),
      el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void setReview('pending') }, bt('cat.pending')),
      el('button', { type: 'button', class: 'btn btn-sm btn-danger', onClick: () => void setReview('rejected') }, bt('cat.reject')),
    )) : null,
  ];

  return el('div', { class: 'bm-page' },
    pageHead(isNew ? bt('cat.newProduct') : (f.title || f.name || existing.id), isNew ? null : copyableId(existing.id), [
      el('button', { type: 'button', class: 'btn', onClick: () => ctx.go(`catalogs/${catalog.id}/products`) }, bt('common.cancel')),
      saveBtn,
    ]),
    editorSplit(form, bt('common.preview'), previewHost),
  );
}
