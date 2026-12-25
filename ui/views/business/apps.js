// Applications list, detail with developer-first overview (ID, secret, connected addresses),
// and tabbed settings/tokens/roles/webhooks/access level.
import { clear, el, safeUrl } from '../../lib/dom.js';
import { openConnect } from '../../lib/connect.js';
import { icon } from '../../components/icons.js';
import {
  button,
  emptyState,
  head,
  iconButton,
  keyValue,
  openMenu,
  statusDot,
  table,
  tabs,
} from '../../components/kit.js';
import { bt } from './text.js';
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
  toastErr,
  toastOk,
} from './ui.js';
import { createStringListEditor } from './rows.js';
import { renderAppPermissions, renderAppRoles, renderAppWebhooks } from './apps-config.js';
import { renderAppTokens } from './apps-tokens.js';

function channelMark(channel) {
  const fn = channel === 'whatsapp' ? icon.chWhatsapp : channel === 'messenger' ? icon.chMessenger : icon.chInstagram;
  return el('span', { class: `bm-ch-mark ch-${channel}`, 'aria-hidden': 'true' }, fn(14));
}

function renderAppPreviewCard(draft) {
  const iconSrc = safeUrl(draft.icon_url);
  const avatar = iconSrc
    ? el('img', {
      class: 'bm-app-preview-icon',
      src: iconSrc,
      alt: draft.name || 'App',
      onError: () => avatar.replaceWith(el('div', { class: 'bm-app-preview-icon bm-app-preview-fallback' }, (draft.name || 'A').slice(0, 2).toUpperCase())),
    })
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
      el('div', { class: 'bm-preview-row' }, el('span', {}, 'App domains'), el('span', { class: 'k-num' }, String(draft.app_domains.length))),
      el('div', { class: 'bm-preview-row' }, el('span', {}, 'Redirect URIs'), el('span', { class: 'k-num' }, String(draft.valid_oauth_redirect_uris.length))),
      draft.contact_email ? el('div', { class: 'bm-preview-row' }, el('span', {}, 'Contact'), el('span', { class: 'k-mono' }, draft.contact_email)) : null,
    ),
    draft.privacy_policy_url ? el('div', { class: 'bm-preview-foot k-mono' }, draft.privacy_policy_url) : null,
  );
}

export function renderAppsList(ctx) {
  const apps = ctx.apps || [];
  const newBtn = button({ label: bt('apps.new'), variant: 'main', onClick: () => ctx.go('apps/new') });
  const cols = [
    { label: bt('common.name'), render: (a) => el('span', { class: 'bm-cell-title' }, a.name) },
    { label: bt('apps.mode'), render: (a) => statusCell(a.app_mode === 'development' ? 'warn' : 'ok', a.app_mode === 'development' ? bt('apps.mode.development') : bt('apps.mode.live')) },
    { label: bt('apps.wh.fields'), align: 'right', render: (a) => el('span', { class: 'k-num' }, String((a.subscriptions || []).length)) },
    {
      label: '',
      align: 'right',
      render: (a) => rowMoreButton([
        { icon: icon.edit(15), label: bt('common.edit'), onSelect: () => ctx.go(`apps/${a.id}/settings`) },
        { icon: icon.webhooks(15), label: bt('apps.tab.webhooks'), onSelect: () => ctx.go(`apps/${a.id}/webhooks`) },
        { type: 'sep' },
        {
          icon: icon.trash(15),
          label: bt('common.delete'),
          danger: true,
          onSelect: () => confirmDelete(a.name, bt('apps.deleteWarn', { name: a.name }), async () => {
            await ctrlReq('DELETE', `/_sim/business/apps/${encodeURIComponent(a.id)}`);
            toastOk(bt('common.deleted'));
            await ctx.reload();
          }),
        },
      ]),
    },
  ];
  return [
    head({ title: bt('apps.title'), ruled: true, actions: apps.length > 0 ? [newBtn] : [] }),
    apps.length > 0
      ? table({ columns: cols, rows: apps, onRowClick: (a) => ctx.go(`apps/${a.id}`) })
      : emptyState({ message: bt('apps.empty'), action: newBtn }),
  ];
}

function buildAppForm(ctx, existing, { onSaved, onCancel } = {}) {
  const isNew = !existing;
  const draft = {
    name: existing?.name || '',
    category: existing?.category || 'Business',
    subcategory: existing?.subcategory || '',
    namespace: existing?.namespace || '',
    contact_email: existing?.contact_email || '',
    app_mode: existing?.app_mode || 'live',
    icon_url: existing?.icon_url || '',
    privacy_policy_url: existing?.privacy_policy_url || '',
    terms_of_service_url: existing?.terms_of_service_url || '',
    owner_business: existing?.owner_business || ctx.portfolios?.[0]?.id || '',
    app_domains: [...(existing?.app_domains || [])],
    valid_oauth_redirect_uris: [...(existing?.valid_oauth_redirect_uris || [])],
  };
  const err = errorSlot();
  const previewHost = el('div', {});
  const syncPreview = () => { clear(previewHost); previewHost.appendChild(renderAppPreviewCard(draft)); };
  const touch = (key, val) => { draft[key] = val; ctx.setDirty(true); syncPreview(); };

  const mkIn = (key, type = 'text', placeholder = '') => {
    const inp = el('input', { type, class: 'k-input', value: draft[key], placeholder, onInput: () => touch(key, inp.value) });
    return inp;
  };
  const modeSel = el('select', { class: 'k-select', onChange: () => touch('app_mode', modeSel.value) },
    el('option', { value: 'live', selected: draft.app_mode === 'live' }, bt('apps.mode.live')),
    el('option', { value: 'development', selected: draft.app_mode === 'development' }, bt('apps.mode.development')),
  );
  const bizSel = el('select', { class: 'k-select', onChange: () => touch('owner_business', bizSel.value) },
    el('option', { value: '' }, bt('common.none')),
    ...(ctx.portfolios || []).map((b) => el('option', { value: b.id, selected: draft.owner_business === b.id }, b.name)),
  );
  const domainsEd = createStringListEditor({
    items: draft.app_domains,
    placeholder: 'example.com',
    addLabel: `+ ${bt('common.add')}`,
    onChange: (vals) => touch('app_domains', vals),
    validate: (v) => (v && /^https?:\/\//i.test(v) ? 'Enter domain without http(s)://' : ''),
  });
  const redirectsEd = createStringListEditor({
    items: draft.valid_oauth_redirect_uris,
    placeholder: 'https://example.com/oauth/callback',
    addLabel: `+ ${bt('common.add')}`,
    onChange: (vals) => touch('valid_oauth_redirect_uris', vals),
    validate: (v) => (v && !/^https?:\/\//i.test(v) ? 'Must start with http:// or https://' : ''),
  });

  const saveBtn = button({
    label: isNew ? bt('common.create') : bt('common.save'),
    variant: 'main',
    onClick: async () => {
      err.clear();
      saveBtn.disabled = true;
      const payload = {
        ...draft,
        name: draft.name.trim(),
        category: draft.category.trim() || 'Business',
        owner_business: draft.owner_business || undefined,
      };
      try {
        if (isNew) {
          const created = await ctrlReq('POST', '/_sim/business/apps', payload);
          ctx.setDirty(false);
          toastOk(bt('common.created'));
          await ctx.reload();
          onSaved?.(created.id);
        } else {
          await ctrlReq('POST', `/_sim/business/apps/${encodeURIComponent(existing.id)}/settings`, payload);
          ctx.setDirty(false);
          toastOk(bt('common.saved'));
          await ctx.reload();
          onSaved?.(existing.id);
        }
      } catch (e) {
        saveBtn.disabled = false;
        err.show(e);
      }
    },
  });

  syncPreview();
  const form = [
    err.el,
    el('div', { class: 'bm-grid-2' }, fieldRow(bt('common.name'), mkIn('name')), fieldRow('Namespace', mkIn('namespace', 'text', 'my_app_ns'))),
    el('div', { class: 'bm-grid-2' }, fieldRow(bt('apps.category'), mkIn('category')), fieldRow('Subcategory', mkIn('subcategory'))),
    el('div', { class: 'bm-grid-2' }, fieldRow(bt('apps.mode'), modeSel), fieldRow(bt('apps.ownerBiz'), bizSel)),
    el('div', { class: 'bm-grid-2' }, fieldRow('Contact email', mkIn('contact_email', 'email', 'dev@example.invalid')), fieldRow(bt('apps.iconUrl'), mkIn('icon_url', 'url', 'https://…'))),
    el('div', { class: 'bm-grid-2' }, fieldRow(bt('apps.privacyUrl'), mkIn('privacy_policy_url', 'url', 'https://…')), fieldRow('Terms of service URL', mkIn('terms_of_service_url', 'url', 'https://…'))),
    fieldRow('App domains', domainsEd.el),
    fieldRow('OAuth redirect URIs', redirectsEd.el),
    el('div', { class: 'bm-btn-row' },
      saveBtn,
      onCancel ? button({ label: bt('common.cancel'), onClick: onCancel }) : null,
    ),
  ];

  return { body: editorSplit(form, bt('common.preview'), previewHost), saveBtn };
}

export function renderAppEditor(ctx, existing) {
  const isNew = !existing;
  const built = buildAppForm(ctx, existing, {
    onSaved: (id) => ctx.go(`apps/${id}`),
    onCancel: () => ctx.go(isNew ? 'apps?list=1' : `apps/${existing.id}`),
  });
  return [
    detailHead({
      title: isNew ? bt('apps.new') : existing.name,
      onBack: () => ctx.go(isNew ? 'apps?list=1' : `apps/${existing.id}`),
    }),
    el('div', { class: 'bm-content-body' }, built.body),
  ];
}

export function renderAppDetail(ctx, appId, tab = 'overview') {
  const app = (ctx.apps || []).find((a) => a.id === appId);
  if (!app) {
    return [
      detailHead({ title: bt('apps.title'), onBack: () => ctx.go('apps?list=1') }),
      emptyState({ message: bt('common.empty') }),
    ];
  }
  const activeTab = ['overview', 'tokens', 'roles', 'webhooks', 'permissions', 'settings'].includes(tab) ? tab : 'overview';
  const tabBar = tabs({
    items: [
      { id: 'overview', label: bt('apps.tab.overview') },
      { id: 'tokens', label: bt('apps.tab.tokens') },
      { id: 'roles', label: bt('apps.tab.roles') },
      { id: 'webhooks', label: bt('apps.tab.webhooks') },
      { id: 'permissions', label: bt('apps.tab.permissions') },
      { id: 'settings', label: bt('apps.tab.settings') },
    ],
    active: activeTab,
    onChange: (key) => ctx.go(`apps/${app.id}/${key}`),
  });

  const moreBtn = iconButton({
    icon: icon.dots(18),
    label: bt('common.more'),
    ghost: true,
    onClick: (ev) => openMenu(ev.currentTarget, [
      { icon: icon.connect(15), label: bt('apps.conn.connect'), onSelect: () => openConnect('whatsapp') },
      {
        icon: icon.edit(15),
        label: bt('apps.renewSecret'),
        onSelect: async () => {
          try {
            await ctrlReq('POST', `/_sim/business/apps/${encodeURIComponent(app.id)}/renew-secret`, {});
            toastOk(bt('apps.secretRenewed'));
            await ctx.reload();
          } catch (e) { toastErr(e); }
        },
      },
      { type: 'sep' },
      {
        icon: icon.trash(15),
        label: bt('common.delete'),
        danger: true,
        onSelect: () => confirmDelete(app.name, bt('apps.deleteWarn', { name: app.name }), async () => {
          await ctrlReq('DELETE', `/_sim/business/apps/${encodeURIComponent(app.id)}`);
          toastOk(bt('common.deleted'));
          await ctx.reload();
          ctx.go('apps?list=1');
        }),
      },
    ]),
  });

  let body;
  if (activeTab === 'tokens') body = renderAppTokens(ctx, app);
  else if (activeTab === 'roles') body = renderAppRoles(ctx, app);
  else if (activeTab === 'webhooks') body = renderAppWebhooks(ctx, app);
  else if (activeTab === 'permissions') body = renderAppPermissions(ctx, app);
  else if (activeTab === 'settings') body = buildAppForm(ctx, app, { onSaved: () => ctx.go(`apps/${app.id}/settings`) }).body;
  else body = renderAppOverview(ctx, app);

  return [
    detailHead({
      title: app.name,
      onBack: () => ctx.go('apps?list=1'),
      actions: [moreBtn],
    }),
    tabBar.el,
    el('div', { class: 'bm-content-body' }, body),
  ];
}

function renderConnectedChannels(ctx, app) {
  const subs = Array.isArray(app.subscriptions) ? app.subscriptions : [];
  const connectChannels = Array.isArray(ctx.connectInfo?.channels) ? ctx.connectInfo.channels : [];
  const mapObj = { whatsapp: 'whatsapp_business_account', messenger: 'page', instagram: 'instagram' };
  const list = ['whatsapp', 'messenger', 'instagram'].map((ch) => {
    const info = connectChannels.find((c) => c.channel === ch);
    const sub = subs.find((s) => s.object === mapObj[ch]);
    const url = info?.callback_url || sub?.callback_url || '';
    const connected = Boolean(info?.connected || sub?.callback_url);
    const ld = info?.last_delivery || null;
    const failed = Boolean(connected && ld && (ld.http_status === null || ld.http_status >= 400));
    const failText = failed
      ? (ld.http_status !== null ? bt('apps.conn.lastFailedHttp', { status: ld.http_status }) : bt('apps.conn.lastFailed'))
      : '';
    return el('div', { class: 'bm-conn-row' },
      channelMark(ch),
      el('div', { class: 'bm-conn-main' },
        el('div', { class: 'bm-conn-name' }, bt(`ch.${ch}`)),
        el('div', { class: 'bm-conn-sub' },
          statusDot(failed ? 'bad' : connected ? 'ok' : 'off'),
          el('span', { class: url ? 'k-mono k-ellipsis' : 'k-muted' }, url || bt('apps.conn.notConnected')),
        ),
        failed ? el('div', { class: 'bm-conn-err' }, failText) : null,
      ),
      el('button', {
        type: 'button',
        class: 'bm-link-btn',
        onClick: () => openConnect(ch),
      }, bt(connected ? 'apps.conn.change' : 'apps.conn.connect')),
    );
  });
  return el('div', { class: 'bm-conn-list' }, ...list);
}

function renderAppOverview(ctx, app) {
  const modeSel = el('select', {
    class: 'k-select bm-compact-select',
    ariaLabel: bt('apps.mode'),
    onChange: async () => {
      try {
        await ctrlReq('POST', `/_sim/business/apps/${encodeURIComponent(app.id)}/settings`, { app_mode: modeSel.value });
        toastOk(bt('common.saved'));
        await ctx.reload();
      } catch (e) { toastErr(e); }
    },
  },
  el('option', { value: 'live', selected: app.app_mode === 'live' }, bt('apps.mode.live')),
  el('option', { value: 'development', selected: app.app_mode === 'development' }, bt('apps.mode.development')));

  const credEntries = [
    { key: bt('common.id'), value: app.id, copy: true },
    { key: bt('apps.secret'), value: app.secret || '', secret: true },
  ];
  const metaEntries = [
    { key: bt('apps.mode'), value: modeSel },
    { key: bt('apps.category'), value: app.category || 'Business' },
    app.owner_business ? { key: bt('apps.ownerBiz'), value: app.owner_business, copy: true } : null,
    app.contact_email ? { key: 'Contact email', value: app.contact_email, mono: true } : null,
    app.namespace ? { key: 'Namespace', value: app.namespace, mono: true } : null,
  ].filter(Boolean);

  return el('div', { class: 'bm-stack' },
    keyValue(credEntries),
    section(bt('apps.conn.title'), renderConnectedChannels(ctx, app)),
    keyValue(metaEntries),
    (app.app_domains || []).length > 0
      ? section('App domains', el('div', { class: 'bm-chips' }, ...app.app_domains.map((d) => el('span', { class: 'bm-chip k-mono' }, d))))
      : null,
    (app.valid_oauth_redirect_uris || []).length > 0
      ? section('OAuth redirect URIs', el('div', { class: 'bm-chips' }, ...app.valid_oauth_redirect_uris.map((u) => el('span', { class: 'bm-chip k-mono' }, u))))
      : null,
  );
}
