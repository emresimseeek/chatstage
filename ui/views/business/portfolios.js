// Business portfolios list (no ID col), detail view, and editor with live preview.
import { clear, el } from '../../lib/dom.js';
import { icon } from '../../components/icons.js';
import { button, emptyState, head, iconButton, keyValue, openMenu, table } from '../../components/kit.js';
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
      el('div', { class: 'bm-preview-row' }, el('span', {}, bt('pf.verification')), statusCell(draft.verification_status, enumLabel('verify', draft.verification_status || 'not_verified'))),
      el('div', { class: 'bm-preview-row' }, el('span', {}, bt('pf.owned')), el('span', { class: 'k-num' }, String(assetCount))),
    ),
  );
}

export function renderPortfoliosList(ctx) {
  const list = ctx.portfolios || [];
  const newBtn = button({ label: bt('pf.new'), variant: 'main', onClick: () => ctx.go('portfolios/new') });
  const cols = [
    { label: bt('common.name'), render: (p) => el('span', { class: 'bm-cell-title' }, p.name || p.id) },
    { label: bt('pf.verification'), render: (p) => statusCell(p.verification_status || 'off', enumLabel('verify', p.verification_status || 'not_verified')) },
    { label: bt('pf.restriction'), render: (p) => statusCell(p.restriction?.restricted ? 'bad' : 'ok', p.restriction?.restricted ? bt('pf.restricted') : bt('pf.active')) },
    {
      label: '',
      align: 'right',
      render: (p) => rowMoreButton([
        { icon: icon.edit(15), label: bt('common.edit'), onSelect: () => ctx.go(`portfolios/${p.id}/edit`) },
        { type: 'sep' },
        {
          icon: icon.trash(15),
          label: bt('common.delete'),
          danger: true,
          onSelect: () => confirmDelete(p.name, bt('pf.deleteWarn', { name: p.name }), async () => {
            await ctrlReq('DELETE', `/_sim/business/portfolios/${encodeURIComponent(p.id)}`);
            toastOk(bt('common.deleted'));
            await ctx.reload();
          }),
        },
      ]),
    },
  ];
  return [
    head({ title: bt('pf.title'), ruled: true, actions: list.length > 0 ? [newBtn] : [] }),
    list.length > 0
      ? table({ columns: cols, rows: list, onRowClick: (p) => ctx.go(`portfolios/${p.id}`) })
      : emptyState({ message: bt('pf.empty'), action: newBtn }),
  ];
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

  const nameIn = el('input', { type: 'text', class: 'k-input', value: draft.name, onInput: () => touch('name', nameIn.value) });
  const legalIn = el('input', { type: 'text', class: 'k-input', value: draft.legal_name, onInput: () => touch('legal_name', legalIn.value) });
  const linkIn = el('input', { type: 'url', class: 'k-input', value: draft.link, placeholder: 'https://…', onInput: () => touch('link', linkIn.value) });
  const vertIn = el('input', { type: 'text', class: 'k-input', value: draft.vertical, onInput: () => touch('vertical', vertIn.value) });
  const verSel = el('select', { class: 'k-select', onChange: () => touch('verification_status', verSel.value) },
    VERIFY_STATES.map((s) => el('option', { value: s, selected: draft.verification_status === s }, enumLabel('verify', s))),
  );

  const saveBtn = button({
    label: isNew ? bt('common.create') : bt('common.save'),
    variant: 'main',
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
          toastOk(bt('common.saved'));
          await ctx.reload();
          ctx.go(`portfolios/${existing.id}`);
        }
      } catch (e) { saveBtn.disabled = false; err.show(e); }
    },
  });

  sync();
  const form = [
    err.el,
    fieldRow(bt('common.name'), nameIn),
    el('div', { class: 'bm-grid-2' }, fieldRow('Legal name', legalIn), fieldRow('Website', linkIn)),
    el('div', { class: 'bm-grid-2' }, fieldRow(bt('pf.vertical'), vertIn), fieldRow(bt('pf.verification'), verSel)),
    el('div', { class: 'bm-btn-row' },
      saveBtn,
      button({ label: bt('common.cancel'), onClick: () => ctx.go(isNew ? 'portfolios?list=1' : `portfolios/${existing.id}`) }),
    ),
  ];
  return [
    detailHead({
      title: isNew ? bt('pf.new') : existing.name,
      onBack: () => ctx.go(isNew ? 'portfolios?list=1' : `portfolios/${existing.id}`),
    }),
    el('div', { class: 'bm-content-body' }, editorSplit(form, bt('common.preview'), previewHost)),
  ];
}

export function renderPortfolioDetail(ctx, bizId) {
  const pf = (ctx.portfolios || []).find((p) => p.id === bizId);
  if (!pf) {
    return [
      detailHead({ title: bt('pf.title'), onBack: () => ctx.go('portfolios?list=1') }),
      emptyState({ message: bt('common.empty') }),
    ];
  }
  const restriction = ctx.restrictions?.get(pf.id) || pf.restriction || null;
  const err = errorSlot();

  const verSel = el('select', {
    class: 'k-select bm-compact-select',
    onChange: async () => {
      err.clear();
      try {
        await ctrlReq('POST', `/_sim/business/portfolios/${encodeURIComponent(pf.id)}/verification`, { status: verSel.value });
        toastOk(bt('common.updated'));
        await ctx.reload();
      } catch (e) { err.show(e); }
    },
  }, VERIFY_STATES.map((s) => el('option', { value: s, selected: (pf.verification_status || 'not_verified') === s }, enumLabel('verify', s))));

  const reasonIn = el('input', { type: 'text', class: 'k-input', value: restriction?.reason || '', placeholder: bt('common.reason') });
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

  const moreBtn = iconButton({
    icon: icon.dots(18),
    label: bt('common.more'),
    ghost: true,
    onClick: (ev) => openMenu(ev.currentTarget, [
      { icon: icon.edit(15), label: bt('common.edit'), onSelect: () => ctx.go(`portfolios/${pf.id}/edit`) },
      { type: 'sep' },
      {
        icon: icon.trash(15),
        label: bt('common.delete'),
        danger: true,
        onSelect: () => confirmDelete(pf.name, bt('pf.deleteWarn', { name: pf.name }), async () => {
          await ctrlReq('DELETE', `/_sim/business/portfolios/${encodeURIComponent(pf.id)}`);
          toastOk(bt('common.deleted'));
          await ctx.reload();
          ctx.go('portfolios?list=1');
        }),
      },
    ]),
  });

  return [
    detailHead({ title: pf.name || pf.id, onBack: () => ctx.go('portfolios?list=1'), actions: [moreBtn] }),
    el('div', { class: 'bm-content-body' },
      err.el,
      keyValue([
        { key: bt('common.id'), value: pf.id, copy: true },
        { key: bt('pf.verification'), value: verSel },
      ]),
      section(bt('pf.restriction'), [
        el('div', { class: 'bm-inline-row' },
          statusCell(restriction?.restricted ? 'bad' : 'ok', restriction?.restricted ? bt('pf.restricted') : bt('pf.active')),
          reasonIn,
          el('label', { class: 'bm-check-row' }, blockChk, el('span', {}, bt('pf.blockApi'))),
        ),
        el('div', { class: 'bm-btn-row' },
          button({ label: bt('common.apply'), variant: 'danger', onClick: () => void applyRestr(true) }),
          restriction?.restricted ? button({ label: bt('common.clear'), onClick: () => void applyRestr(false) }) : null,
        ),
      ]),
      section(bt('pf.owned'), owned.length > 0
        ? keyValue(owned.map(([label, ids, route]) => ({
          key: label,
          value: el('div', { class: 'bm-chips' }, ...ids.map((id) => el('button', {
            type: 'button',
            class: 'bm-link-row',
            onClick: () => ctx.go(route.startsWith('assets/') ? route : `${route}/${id}`),
          }, id))),
        })))
        : el('span', { class: 'k-muted' }, bt('common.none'))),
    ),
  ];
}
