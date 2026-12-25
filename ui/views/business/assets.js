// Business detail renderers for ProductCatalog (with products), BusinessUser, SystemUser, and Tokens.
import { el, safeUrl } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { getLang, t } from '../../i18n/index.js';
import { copyableId, foldableJson, secretField, statusPill } from '../../components/controls.js';

function kv(label, valueNode) {
  return el('div', { class: 'biz-kv' }, el('span', {}, label), valueNode);
}

function section(title, body) {
  return el('div', { class: 'biz-section' },
    el('div', { class: 'biz-section-head' }, el('span', {}, title)),
    el('div', { class: 'biz-section-body' }, body),
  );
}

function detailHead(title, id, status) {
  return el('div', { class: 'biz-detail-head' },
    el('div', { class: 'biz-detail-title-wrap' },
      el('h3', { class: 'biz-detail-title' }, title),
      el('div', { class: 'biz-detail-subrow' }, copyableId(id), status ? statusPill(status) : null),
    ),
  );
}

export function renderCatalogDetail(item, ctx) {
  const f = item.raw?.fields || {};
  const products = ctx.products.filter((p) => p.fields?.catalog_id === item.id || p.fields?.product_catalog === item.id || true);
  const items = Array.isArray(ctx.rawGraph?.products?.data) ? ctx.rawGraph.products.data : products.map((p) => p.fields || { id: p.id });

  return el('div', { class: 'biz-detail-inner' },
    detailHead(f.name || item.id, item.id, f.vertical || 'commerce'),
    section(`${t('biz.cat.products')} (${items.length})`, items.length > 0
      ? el('table', { class: 'biz-table' },
        el('thead', {}, el('tr', {},
          el('th', {}, ''),
          el('th', {}, t('biz.cat.sku')),
          el('th', {}, 'Name'),
          el('th', {}, t('biz.cat.availability')),
          el('th', {}, t('biz.cat.condition')),
          el('th', { class: 'num' }, t('biz.cat.price')),
        )),
        el('tbody', {}, items.map((p) => {
          const imgSrc = safeUrl(p.image_link || p.image_url || '');
          return el('tr', {},
            el('td', { style: { width: '48px' } }, imgSrc ? el('img', { class: 'cat-thumb', src: imgSrc, alt: p.title || p.name || '' }) : el('div', { class: 'cat-thumb' })),
            el('td', { class: 'mono' }, p.retailer_id || p.id || '—'),
            el('td', { style: { fontWeight: '500' } }, p.title || p.name || '—'),
            el('td', {}, statusPill(p.availability === 'in stock' ? 'AVAILABLE' : 'LIMITED', p.availability === 'in stock' ? 'In stock' : (p.availability || '—'))),
            el('td', {}, p.condition || '—'),
            el('td', { class: 'num' }, p.price || '—'),
          );
        })),
      )
      : el('div', { class: 'inline-hint' }, t('biz.cat.empty'))),
    foldableJson(t('biz.rawJson'), ctx.rawGraph || item.raw, false),
  );
}

export function renderUserDetail(item, ctx) {
  const f = item.raw?.fields || {};
  const userTokens = ctx.tokens.filter((tk) => tk.userId === item.id || (f.user_id && tk.userId === f.user_id));

  return el('div', { class: 'biz-detail-inner' },
    detailHead(f.name || f.email || item.id, item.id, f.role || item.kind),
    section(t(item.kind === 'systemUsers' ? 'biz.sec.systemUsers' : 'biz.sec.people'), [
      el('div', { class: 'biz-kv-grid' },
        kv('ID', copyableId(item.id)),
        kv('Role', el('span', { class: 'mono' }, f.role || '—')),
        f.email ? kv('Email', el('span', {}, f.email)) : null,
        f.two_fac_status ? kv('2FA', statusPill(f.two_fac_status)) : null,
      ),
    ]),
    userTokens.length > 0 ? section(t('biz.sec.tokens'), userTokens.map((tk) => el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
      secretField(`${tk.type} token`, tk.token),
      el('div', { class: 'chip-list' }, (tk.scopes || []).map((sc) => el('span', { class: 'chip mono' }, sc))),
    ))) : null,
    foldableJson(t('biz.rawJson'), ctx.rawGraph || item.raw, false),
  );
}

export function renderTokenDetail(item) {
  const tk = item.tokenRec || {};
  const scopes = Array.isArray(tk.scopes) ? tk.scopes : [];
  const granular = Array.isArray(tk.granularScopes) ? tk.granularScopes : [];
  const expText = tk.expiresAt ? formatDateTime(tk.expiresAt * 1000, getLang()) : t('biz.never');

  return el('div', { class: 'biz-detail-inner' },
    detailHead(`${tk.type || 'user'} token`, tk.appId || item.id, tk.isValid === false ? 'REVOKED' : 'ACTIVE'),
    section(t('biz.token'), [
      secretField(t('biz.token'), tk.token || ''),
      el('div', { class: 'biz-kv-grid' },
        kv('Type', el('span', { class: 'mono' }, tk.type || 'user')),
        kv('App ID', copyableId(tk.appId)),
        tk.userId ? kv('User ID', copyableId(tk.userId)) : null,
        tk.pageId ? kv('Page ID', copyableId(tk.pageId)) : null,
        kv(t('biz.expires'), el('span', { class: 'tabular' }, expText)),
      ),
    ]),
    section(t('biz.scopes'), scopes.length > 0
      ? el('div', { class: 'chip-list' }, scopes.map((s) => el('span', { class: 'chip mono' }, s)))
      : el('div', { class: 'inline-hint' }, '—')),
    granular.length > 0 ? section(t('biz.granularScopes'), el('div', { class: 'biz-note-list' },
      granular.map((g) => el('div', { class: 'biz-note-item' },
        el('span', { class: 'mono' }, g.scope),
        el('div', { class: 'chip-list' }, (g.target_ids || []).map((id) => copyableId(id))),
      )),
    )) : null,
    foldableJson(t('biz.rawJson'), { ...tk, token: '***hidden***' }, false),
  );
}
