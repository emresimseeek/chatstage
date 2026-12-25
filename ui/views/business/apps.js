// Applications list, detail shell, and full-page create/edit editor with live preview.
import { clear, el, safeUrl } from '../../lib/dom.js';
import { copyableId, secretField, statusPill } from '../../components/controls.js';
import { bt } from './text.js';
import {
  confirmDelete,
  ctrlReq,
  editorSplit,
  errorSlot,
  fieldRow,
  kv,
  makeDataTable,
  pageHead,
  parseLines,
  section,
  subTabs,
  toastErr,
  toastOk,
} from './ui.js';
import { renderAppPermissions, renderAppRoles, renderAppWebhooks } from './apps-config.js';
import { renderAppTokens } from './apps-tokens.js';

function renderAppPreviewCard(draft) {
  const iconSrc = safeUrl(draft.icon_url);
  const avatar = iconSrc
    ? el('img', { class: 'bm-app-preview-icon', src: iconSrc, alt: draft.name || 'App' })
    : el('div', { class: 'bm-app-preview-icon bm-app-preview-fallback' }, (draft.name || 'A').slice(0, 2).toUpperCase());
  return el('div', { class: 'bm-preview-card' },
    el('div', { class: 'bm-app-preview-head' },
      avatar,
      el('div', { class: 'bm-app-preview-meta' },
        el('div', { class: 'bm-app-preview-name' }, draft.name || bt('apps.new')),
        el('div', { class: 'bm-app-preview-sub' }, `${draft.category || 'Business'} · ${draft.app_mode === 'development' ? bt('apps.mode.development') : bt('apps.mode.live')}`),
      ),
    ),
    el('div', { class: 'bm-preview-rows' },
      el('div', { class: 'bm-preview-row' }, el('span', {}, bt('apps.domains').split('(')[0].trim()), el('span', { class: 'tabular' }, String(parseLines(draft.app_domains).length))),
      el('div', { class: 'bm-preview-row' }, el('span', {}, bt('apps.redirects').split('(')[0].trim()), el('span', { class: 'tabular' }, String(parseLines(draft.valid_oauth_redirect_uris).length))),
    ),
    draft.privacy_policy_url ? el('div', { class: 'bm-preview-foot mono' }, draft.privacy_policy_url) : null,
  );
}

export function renderAppsList(ctx) {
  const apps = ctx.apps || [];
  const head = pageHead(bt('apps.title'), null, [
    el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => ctx.go('apps/new') }, bt('apps.new')),
  ]);
  const cols = [
    { label: bt('common.name'), render: (a) => el('span', { class: 'bm-cell-title' }, a.name) },
    { label: bt('common.id'), render: (a) => copyableId(a.id) },
    { label: bt('apps.mode'), render: (a) => statusPill(a.app_mode === 'development' ? 'DEVELOPMENT' : 'LIVE', a.app_mode === 'development' ? bt('apps.mode.development') : bt('apps.mode.live'), { hideWhenOk: false }) },
    { label: bt('apps.wh.fields'), num: true, render: (a) => el('span', { class: 'tabular' }, String((a.subscriptions || []).length)) },
    { label: bt('common.actions'), num: true, render: (a) => el('div', { class: 'biz-row-actions' },
      el('button', { type: 'button', class: 'btn btn-sm', onClick: (ev) => { ev.stopPropagation(); ctx.go(`apps/${a.id}/edit`); } }, bt('common.edit')),
      el('button', { type: 'button', class: 'btn btn-sm', onClick: (ev) => { ev.stopPropagation(); ctx.go(`apps/${a.id}/webhooks`); } }, bt('apps.tab.webhooks')),
    ) },
  ];
  return el('div', { class: 'bm-page' }, head, apps.length ? makeDataTable(cols, apps, (a) => ctx.go(`apps/${a.id}`)) : el('div', { class: 'empty-state' }, bt('apps.empty')));
}

export function renderAppEditor(ctx, existing) {
  const isNew = !existing;
  const draft = {
    name: existing?.name || '',
    category: existing?.category || 'Business',
    app_mode: existing?.app_mode || 'live',
    icon_url: existing?.icon_url || '',
    privacy_policy_url: existing?.privacy_policy_url || '',
    owner_business: existing?.owner_business || ctx.portfolios?.[0]?.id || '',
    app_domains: (existing?.app_domains || []).join('\n'),
    valid_oauth_redirect_uris: (existing?.valid_oauth_redirect_uris || []).join('\n'),
  };
  const err = errorSlot();
  const previewHost = el('div', {});
  const syncPreview = () => {
    clear(previewHost);
    previewHost.appendChild(renderAppPreviewCard(draft));
  };
  const touch = (key, val) => {
    draft[key] = val;
    ctx.setDirty(true);
    syncPreview();
  };

  const nameIn = el('input', { type: 'text', class: 'input', value: draft.name, onInput: () => touch('name', nameIn.value) });
  const catIn = el('input', { type: 'text', class: 'input', value: draft.category, onInput: () => touch('category', catIn.value) });
  const modeSel = el('select', { class: 'select', onChange: () => touch('app_mode', modeSel.value) },
    el('option', { value: 'live', selected: draft.app_mode === 'live' }, bt('apps.mode.live')),
    el('option', { value: 'development', selected: draft.app_mode === 'development' }, bt('apps.mode.development')),
  );
  const iconIn = el('input', { type: 'url', class: 'input', value: draft.icon_url, placeholder: 'https://…', onInput: () => touch('icon_url', iconIn.value) });
  const privacyIn = el('input', { type: 'url', class: 'input', value: draft.privacy_policy_url, placeholder: 'https://…', onInput: () => touch('privacy_policy_url', privacyIn.value) });
  const bizSel = el('select', { class: 'select', onChange: () => touch('owner_business', bizSel.value) },
    el('option', { value: '' }, bt('common.none')),
    ...(ctx.portfolios || []).map((b) => el('option', { value: b.id, selected: draft.owner_business === b.id }, `${b.name} (${b.id})`)),
  );
  const domainsIn = el('textarea', { class: 'textarea mono', rows: 3, value: draft.app_domains, onInput: () => touch('app_domains', domainsIn.value) });
  const redirectsIn = el('textarea', { class: 'textarea mono', rows: 4, value: draft.valid_oauth_redirect_uris, onInput: () => touch('valid_oauth_redirect_uris', redirectsIn.value) });

  const saveBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary',
    onClick: async () => {
      err.clear();
      saveBtn.disabled = true;
      const payload = {
        name: draft.name.trim(),
        category: draft.category.trim() || 'Business',
        app_mode: draft.app_mode,
        icon_url: draft.icon_url.trim(),
        privacy_policy_url: draft.privacy_policy_url.trim(),
        owner_business: draft.owner_business || undefined,
        app_domains: parseLines(draft.app_domains),
        valid_oauth_redirect_uris: parseLines(draft.valid_oauth_redirect_uris),
      };
      try {
        if (isNew) {
          const created = await ctrlReq('POST', '/_sim/business/apps', payload);
          ctx.setDirty(false);
          toastOk(bt('common.created'));
          await ctx.reload();
          ctx.go(`apps/${created.id}`);
        } else {
          await ctrlReq('POST', `/_sim/business/apps/${encodeURIComponent(existing.id)}/settings`, payload);
          ctx.setDirty(false);
          toastOk(bt('common.saved'));
          await ctx.reload();
          ctx.go(`apps/${existing.id}`);
        }
      } catch (e) {
        saveBtn.disabled = false;
        err.show(e);
      }
    },
  }, isNew ? bt('common.create') : bt('common.save'));

  syncPreview();
  const form = [
    err.el,
    section(isNew ? bt('apps.new') : bt('apps.tab.overview'), [
      el('div', { class: 'bm-grid-2' }, fieldRow(bt('common.name'), nameIn), fieldRow(bt('apps.category'), catIn)),
      el('div', { class: 'bm-grid-2' }, fieldRow(bt('apps.mode'), modeSel), fieldRow(bt('apps.ownerBiz'), bizSel)),
      fieldRow(bt('apps.iconUrl'), iconIn),
      fieldRow(bt('apps.privacyUrl'), privacyIn),
      fieldRow(bt('apps.domains'), domainsIn),
      fieldRow(bt('apps.redirects'), redirectsIn),
    ]),
  ];

  return el('div', { class: 'bm-page' },
    pageHead(isNew ? bt('apps.new') : existing.name, isNew ? null : copyableId(existing.id), [
      el('button', { type: 'button', class: 'btn btn-sm', onClick: () => ctx.go(isNew ? 'apps' : `apps/${existing.id}`) }, bt('common.cancel')),
      saveBtn,
    ]),
    editorSplit(form, bt('common.preview'), previewHost),
  );
}

export function renderAppDetail(ctx, appId, tab = 'overview') {
  const app = (ctx.apps || []).find((a) => a.id === appId);
  if (!app) {
    return el('div', { class: 'bm-page' },
      pageHead(bt('apps.title'), null, [el('button', { type: 'button', class: 'btn btn-sm', onClick: () => ctx.go('apps') }, bt('common.back'))]),
      el('div', { class: 'empty-state' }, bt('common.empty')),
    );
  }
  const activeTab = ['overview', 'permissions', 'webhooks', 'roles', 'tokens'].includes(tab) ? tab : 'overview';
  const tabs = [
    { key: 'overview', label: bt('apps.tab.overview') },
    { key: 'permissions', label: bt('apps.tab.permissions') },
    { key: 'webhooks', label: bt('apps.tab.webhooks') },
    { key: 'roles', label: bt('apps.tab.roles') },
    { key: 'tokens', label: bt('apps.tab.tokens') },
  ];
  const head = pageHead(app.name, el('div', { class: 'bm-sub-inline' },
    copyableId(app.id),
    statusPill(app.app_mode === 'development' ? 'DEVELOPMENT' : 'LIVE', app.app_mode === 'development' ? bt('apps.mode.development') : bt('apps.mode.live'), { hideWhenOk: false }),
  ), [
    el('button', { type: 'button', class: 'btn btn-sm', onClick: () => ctx.go('apps') }, bt('common.back')),
    el('button', { type: 'button', class: 'btn btn-sm', onClick: () => ctx.go(`apps/${app.id}/edit`) }, bt('common.edit')),
    el('button', {
      type: 'button',
      class: 'btn btn-danger btn-sm',
      onClick: () => confirmDelete(app.name, bt('apps.deleteWarn', { name: app.name }), async () => {
        await ctrlReq('DELETE', `/_sim/business/apps/${encodeURIComponent(app.id)}`);
        toastOk(bt('common.deleted'));
        await ctx.reload();
        ctx.go('apps');
      }),
    }, bt('common.delete')),
  ]);

  let body;
  if (activeTab === 'permissions') body = renderAppPermissions(ctx, app);
  else if (activeTab === 'webhooks') body = renderAppWebhooks(ctx, app);
  else if (activeTab === 'roles') body = renderAppRoles(ctx, app);
  else if (activeTab === 'tokens') body = renderAppTokens(ctx, app);
  else body = renderAppOverview(ctx, app);

  return el('div', { class: 'bm-page' },
    head,
    subTabs(tabs, activeTab, (key) => ctx.go(`apps/${app.id}/${key}`)),
    body,
  );
}

function renderAppOverview(ctx, app) {
  const modeSel = el('select', {
    class: 'select bm-inline-select',
    onChange: async () => {
      try {
        await ctrlReq('POST', `/_sim/business/apps/${encodeURIComponent(app.id)}/settings`, { app_mode: modeSel.value });
        toastOk(bt('common.updated'));
        await ctx.reload();
      } catch (e) { toastErr(e); }
    },
  },
    el('option', { value: 'live', selected: app.app_mode === 'live' }, bt('apps.mode.live')),
    el('option', { value: 'development', selected: app.app_mode === 'development' }, bt('apps.mode.development')),
  );

  const renewBtn = el('button', {
    type: 'button',
    class: 'btn btn-sm',
    onClick: async () => {
      try {
        await ctrlReq('POST', `/_sim/business/apps/${encodeURIComponent(app.id)}/renew-secret`, {});
        toastOk(bt('apps.secretRenewed'));
        await ctx.reload();
      } catch (e) { toastErr(e); }
    },
  }, bt('apps.renewSecret'));

  return el('div', { class: 'bm-stack' },
    section(bt('apps.tab.overview'), [
      el('div', { class: 'bm-grid-2' },
        kv(bt('common.id'), copyableId(app.id)),
        kv(bt('apps.category'), el('span', {}, app.category || 'Business')),
        kv(bt('apps.mode'), modeSel),
        kv(bt('apps.ownerBiz'), app.owner_business ? copyableId(app.owner_business) : el('span', { class: 'muted' }, bt('common.none'))),
      ),
      secretField(bt('apps.secret'), app.secret || ''),
      el('div', { class: 'bm-btn-row' }, renewBtn),
    ]),
    section(bt('apps.domains').split('(')[0].trim(),
      (app.app_domains || []).length > 0
        ? el('div', { class: 'chip-list' }, app.app_domains.map((d) => el('span', { class: 'chip mono' }, d)))
        : el('span', { class: 'inline-hint' }, bt('common.none'))),
    section(bt('apps.redirects').split('(')[0].trim(),
      (app.valid_oauth_redirect_uris || []).length > 0
        ? el('div', { class: 'bm-list-plain' }, app.valid_oauth_redirect_uris.map((u) => el('div', { class: 'mono bm-small' }, u)))
        : el('span', { class: 'inline-hint' }, bt('common.none'))),
  );
}
