// Business portfolios list, detail view (verification, restriction, owned assets), and full-page editor.
import { clear, el } from '../../lib/dom.js';
import { copyableId, statusPill } from '../../components/controls.js';
import { bt, enumLabel } from './text.js';
import {
  confirmDelete,
  ctrlReq,
  editorSplit,
  errorSlot,
  fieldRow,
  kv,
  makeDataTable,
  pageHead,
  section,
  toastOk,
} from './ui.js';

const VERIFY_STATES = [
  'verified', 'not_verified', 'pending', 'pending_need_more_info',
  'pending_submission', 'rejected', 'failed', 'expired', 'revoked', 'ineligible',
];

function renderPortfolioPreview(draft, existing) {
  const assetCount = existing
    ? (existing.owned_pages?.length || 0)
      + (existing.owned_instagram_accounts?.length || 0)
      + (existing.owned_whatsapp_business_accounts?.length || 0)
      + (existing.owned_ad_accounts?.length || 0)
      + (existing.owned_apps?.length || 0)
    : 0;
  return el('div', { class: 'bm-preview-card' },
    el('div', { class: 'bm-app-preview-head' },
      el('div', { class: 'bm-app-preview-icon bm-app-preview-fallback' }, (draft.name || 'B').slice(0, 2).toUpperCase()),
      el('div', { class: 'bm-app-preview-meta' },
        el('div', { class: 'bm-app-preview-name' }, draft.name || bt('pf.new')),
        el('div', { class: 'bm-app-preview-sub' }, draft.vertical || 'OTHER'),
      ),
    ),
    el('div', { class: 'bm-preview-rows' },
      el('div', { class: 'bm-preview-row' }, el('span', {}, bt('pf.verification')), statusPill(draft.verification_status || 'not_verified', enumLabel('verify', draft.verification_status || 'not_verified'), { hideWhenOk: false })),
      el('div', { class: 'bm-preview-row' }, el('span', {}, bt('pf.owned')), el('span', { class: 'tabular' }, String(assetCount))),
    ),
  );
}

export function renderPortfoliosList(ctx) {
  const list = ctx.portfolios || [];
  const head = pageHead(bt('pf.title'), null, [
    el('button', { type: 'button', class: 'btn btn-primary', onClick: () => ctx.go('portfolios/new') }, bt('pf.new')),
  ]);
  const cols = [
    { label: bt('common.name'), render: (p) => el('span', { class: 'bm-cell-title' }, p.name || p.id) },
    { label: bt('common.id'), render: (p) => copyableId(p.id) },
    { label: bt('pf.verification'), render: (p) => statusPill(p.verification_status || 'not_verified', enumLabel('verify', p.verification_status || 'not_verified'), { hideWhenOk: false }) },
    { label: bt('pf.restriction'), render: (p) => statusPill(p.restriction?.restricted ? 'RESTRICTED' : 'ACTIVE', p.restriction?.restricted ? bt('pf.restricted') : bt('pf.active'), { hideWhenOk: true }) || el('span', { class: 'status-quiet' }, bt('pf.active')) },
    { label: bt('common.actions'), num: true, render: (p) => el('button', {
      type: 'button',
      class: 'btn btn-sm',
      onClick: (ev) => { ev.stopPropagation(); ctx.go(`portfolios/${p.id}/edit`); },
    }, bt('common.edit')) },
  ];
  return el('div', { class: 'bm-page' }, head, list.length ? makeDataTable(cols, list, (p) => ctx.go(`portfolios/${p.id}`)) : el('div', { class: 'empty-state' }, bt('pf.empty')));
}

export function renderPortfolioEditor(ctx, existing) {
  const isNew = !existing;
  const obj = existing ? (ctx.objects || []).find((o) => o.id === existing.id) : null;
  const draft = {
    name: existing?.name || '',
    legal_name: String(obj?.fields?.legal_name || ''),
    link: String(obj?.fields?.link || ''),
    vertical: String(obj?.fields?.vertical || 'OTHER'),
    verification_status: existing?.verification_status || 'not_verified',
  };
  const err = errorSlot();
  const previewHost = el('div', {});
  const sync = () => { clear(previewHost); previewHost.appendChild(renderPortfolioPreview(draft, existing)); };
  const touch = (k, v) => { draft[k] = v; ctx.setDirty(true); sync(); };

  const nameIn = el('input', { type: 'text', class: 'input', value: draft.name, onInput: () => touch('name', nameIn.value) });
  const legalIn = el('input', { type: 'text', class: 'input', value: draft.legal_name, onInput: () => touch('legal_name', legalIn.value) });
  const linkIn = el('input', { type: 'url', class: 'input', value: draft.link, placeholder: 'https://…', onInput: () => touch('link', linkIn.value) });
  const vertIn = el('input', { type: 'text', class: 'input', value: draft.vertical, onInput: () => touch('vertical', vertIn.value) });
  const verSel = el('select', { class: 'select', onChange: () => touch('verification_status', verSel.value) },
    VERIFY_STATES.map((s) => el('option', { value: s, selected: draft.verification_status === s }, enumLabel('verify', s))),
  );

  const saveBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary',
    onClick: async () => {
      err.clear();
      saveBtn.disabled = true;
      try {
        if (isNew) {
          const created = await ctrlReq('POST', '/_sim/business/portfolios', draft);
          ctx.setDirty(false);
          toastOk(bt('common.created'));
          await ctx.reload();
          ctx.go(`portfolios/${created.id}`);
        } else {
          await ctrlReq('POST', `/_sim/business/portfolios/${encodeURIComponent(existing.id)}`, { name: draft.name.trim(), legal_name: draft.legal_name.trim(), link: draft.link.trim(), vertical: draft.vertical.trim() });
          if (draft.verification_status !== existing.verification_status) {
            await ctrlReq('POST', `/_sim/business/portfolios/${encodeURIComponent(existing.id)}/verification`, { status: draft.verification_status });
          }
          ctx.setDirty(false);
          toastOk(`${draft.name} saved`);
          await ctx.reload();
          ctx.go(`portfolios/${existing.id}`);
        }
      } catch (e) {
        saveBtn.disabled = false;
        err.show(e);
      }
    },
  }, isNew ? bt('common.create') : bt('common.save'));

  sync();
  const form = [
    err.el,
    fieldRow(bt('common.name'), nameIn),
    el('div', { class: 'bm-grid-2' }, fieldRow('Legal name', legalIn), fieldRow('Website', linkIn)),
    el('div', { class: 'bm-grid-2' }, fieldRow(bt('pf.vertical'), vertIn), fieldRow(bt('pf.verification'), verSel)),
  ];
  return el('div', { class: 'bm-page' },
    pageHead(isNew ? bt('pf.new') : existing.name, isNew ? null : copyableId(existing.id), [
      el('button', { type: 'button', class: 'btn', onClick: () => ctx.go(isNew ? 'portfolios' : `portfolios/${existing.id}`) }, bt('common.cancel')),
      saveBtn,
    ]),
    editorSplit(form, bt('common.preview'), previewHost),
  );
}

export function renderPortfolioDetail(ctx, bizId) {
  const pf = (ctx.portfolios || []).find((p) => p.id === bizId);
  if (!pf) {
    return el('div', { class: 'bm-page' },
      pageHead(bt('pf.title'), null, [el('button', { type: 'button', class: 'btn btn-sm', onClick: () => ctx.go('portfolios') }, bt('common.back'))]),
      el('div', { class: 'empty-state' }, bt('common.empty')),
    );
  }
  const restriction = ctx.restrictions?.get(pf.id) || pf.restriction || null;
  const err = errorSlot();

  const verSel = el('select', {
    class: 'select bm-inline-select',
    onChange: async () => {
      err.clear();
      try {
        await ctrlReq('POST', `/_sim/business/portfolios/${encodeURIComponent(pf.id)}/verification`, { status: verSel.value });
        toastOk(bt('common.updated'));
        await ctx.reload();
      } catch (e) { err.show(e); }
    },
  }, VERIFY_STATES.map((s) => el('option', { value: s, selected: (pf.verification_status || 'not_verified') === s }, enumLabel('verify', s))));

  const reasonIn = el('input', { type: 'text', class: 'input', value: restriction?.reason || '', placeholder: bt('common.reason') });
  const blockChk = el('input', { type: 'checkbox', checked: Boolean(restriction?.block_api) });
  const applyRestr = async (restricted) => {
    err.clear();
    try {
      await ctrlReq('POST', '/_sim/business/restrictions', {
        object_id: pf.id,
        restricted,
        restriction_types: restricted ? ['POLICY_VIOLATION'] : [],
        reason: reasonIn.value.trim() || undefined,
        block_api: restricted && blockChk.checked,
      });
      toastOk(bt('common.updated'));
      await ctx.reload();
    } catch (e) { err.show(e); }
  };

  const owned = [
    [bt('ast.pages'), pf.owned_pages || [], 'pages'],
    [bt('ast.instagram'), pf.owned_instagram_accounts || [], 'instagram'],
    [bt('ast.wabas'), pf.owned_whatsapp_business_accounts || [], 'assets/wabas'],
    [bt('ast.ad_accounts'), pf.owned_ad_accounts || [], 'assets/ad_accounts'],
    [bt('nav.apps'), pf.owned_apps || [], 'apps'],
  ].filter(([, ids]) => ids.length > 0);

  return el('div', { class: 'bm-page' },
    pageHead(pf.name || pf.id, el('div', { class: 'bm-sub-inline' }, copyableId(pf.id), statusPill(pf.verification_status || 'not_verified', undefined, { hideWhenOk: false })), [
      el('button', { type: 'button', class: 'btn', onClick: () => ctx.go('portfolios') }, bt('common.back')),
      el('button', { type: 'button', class: 'btn', onClick: () => ctx.go(`portfolios/${pf.id}/edit`) }, bt('common.edit')),
      el('button', {
        type: 'button',
        class: 'btn btn-danger',
        onClick: () => confirmDelete(pf.name, bt('pf.deleteWarn', { name: pf.name }), async () => {
          await ctrlReq('DELETE', `/_sim/business/portfolios/${encodeURIComponent(pf.id)}`);
          toastOk(bt('common.deleted'));
          await ctx.reload();
          ctx.go('portfolios');
        }),
      }, bt('common.delete')),
    ]),
    err.el,
    el('div', { class: 'bm-stack' },
      section(bt('pf.verification'), kv(bt('pf.verification'), verSel)),
      section(bt('pf.restriction'), [
        el('div', { class: 'bm-inline-row' },
          statusPill(restriction?.restricted ? 'RESTRICTED' : 'ACTIVE', restriction?.restricted ? bt('pf.restricted') : bt('pf.active'), { hideWhenOk: false }),
          reasonIn,
          el('label', { class: 'check-row' }, blockChk, el('span', {}, bt('pf.blockApi'))),
        ),
        el('div', { class: 'bm-btn-row' },
          el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: () => void applyRestr(true) }, bt('common.apply')),
          restriction?.restricted ? el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void applyRestr(false) }, bt('common.clear')) : null,
        ),
      ]),
      section(bt('pf.owned'), owned.length > 0
        ? owned.map(([label, ids, route]) => el('div', { class: 'bm-kv' },
          el('span', { class: 'bm-kv-label' }, label),
          el('div', { class: 'chip-list' }, ids.map((id) => el('button', {
            type: 'button',
            class: 'copy-id mono',
            onClick: () => ctx.go(route.startsWith('assets/') ? route : `${route}/${id}`),
          }, id))),
        ))
        : el('div', { class: 'inline-hint' }, bt('common.none'))),
    ),
  );
}
