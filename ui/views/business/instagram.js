// Instagram accounts manager: list (no ID col), detail with tabs, profile & link, posts & stories.
import { clear, el, safeUrl } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { icon } from '../../components/icons.js';
import { button, copyValue, dialog, emptyState, head, keyValue, table, tabs } from '../../components/kit.js';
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
  toastOk,
} from './ui.js';
import { renderIgComments, renderIgMentions, renderIgMessenger } from './instagram-extra.js';

function openAddIgDialog(ctx) {
  const err = errorSlot();
  const nameIn = el('input', { type: 'text', class: 'k-input', placeholder: 'Example Retail' });
  const userIn = el('input', { type: 'text', class: 'k-input k-mono', placeholder: 'example_retail' });
  const bizSel = el('select', { class: 'k-select' }, (ctx.portfolios || []).map((b) => el('option', { value: b.id }, b.name)));
  let dlg;
  const submit = button({
    label: bt('common.create'),
    variant: 'main',
    onClick: async () => {
      err.clear();
      try {
        const created = await ctrlReq('POST', '/_sim/business/assets/instagram', {
          name: nameIn.value.trim(),
          username: userIn.value.trim(),
          business_id: bizSel.value || undefined,
        });
        toastOk(bt('common.created'));
        dlg.close();
        await ctx.reload();
        if (created?.id) ctx.go(`instagram/${created.id}`);
      } catch (e) { err.show(e); }
    },
  });
  dlg = dialog({
    title: bt('ast.new'),
    body: el('div', { class: 'bm-form' },
      err.el,
      fieldRow(bt('common.name'), nameIn),
      fieldRow(bt('ast.username'), userIn),
      (ctx.portfolios || []).length > 0 ? fieldRow(bt('ast.portfolio'), bizSel) : null,
    ),
    footer: [button({ label: bt('common.cancel'), onClick: () => dlg.close() }), submit],
  });
}

export function renderIgList(ctx) {
  const accounts = (ctx.objects || []).filter((o) => o.type === 'IGUser');
  const pages = (ctx.objects || []).filter((o) => o.type === 'Page');
  const pageByIg = new Map();
  for (const p of pages) {
    if (p.fields?.instagram_business_account) pageByIg.set(String(p.fields.instagram_business_account), p);
  }
  const addBtn = button({ label: bt('ast.new'), variant: 'main', onClick: () => openAddIgDialog(ctx) });
  const cols = [
    { label: bt('common.name'), render: (a) => el('span', { class: 'bm-cell-title' }, a.fields?.name || a.fields?.username || a.id) },
    { label: bt('ast.username'), render: (a) => el('span', { class: 'k-mono' }, a.fields?.username ? `@${a.fields.username}` : '—') },
    {
      label: bt('ig.linkedPage'),
      render: (a) => {
        const pg = pageByIg.get(a.id);
        return pg ? el('span', {}, pg.fields?.name || pg.id) : el('span', { class: 'k-muted' }, bt('common.none'));
      },
    },
    {
      label: '',
      align: 'right',
      render: (a) => rowMoreButton([
        { icon: icon.edit(15), label: bt('common.open'), onSelect: () => ctx.go(`instagram/${a.id}`) },
        { type: 'sep' },
        {
          icon: icon.trash(15),
          label: bt('common.delete'),
          danger: true,
          onSelect: () => confirmDelete(a.fields?.name || a.id, bt('ast.deleteWarn', { name: a.fields?.name || a.id }), async () => {
            await ctrlReq('DELETE', `/_sim/business/assets/instagram/${encodeURIComponent(a.id)}`);
            toastOk(bt('common.deleted'));
            await ctx.reload();
          }),
        },
      ]),
    },
  ];
  return [
    head({ title: bt('ig.title'), ruled: true, actions: accounts.length > 0 ? [addBtn] : [] }),
    accounts.length > 0
      ? table({ columns: cols, rows: accounts, onRowClick: (a) => ctx.go(`instagram/${a.id}`) })
      : emptyState({ message: bt('common.empty'), action: addBtn }),
  ];
}

export function renderIgDetail(ctx, igId, tab = 'profile') {
  const ig = (ctx.objects || []).find((o) => o.type === 'IGUser' && o.id === igId);
  if (!ig) {
    return [
      detailHead({ title: bt('ig.title'), onBack: () => ctx.go('instagram?list=1') }),
      emptyState({ message: bt('common.empty') }),
    ];
  }
  const activeTab = ['profile', 'media', 'comments', 'mentions', 'messenger'].includes(tab) ? tab : 'profile';
  const tabBar = tabs({
    items: [
      { id: 'profile', label: bt('ig.tab.profile') },
      { id: 'media', label: bt('ig.tab.media') },
      { id: 'comments', label: bt('ig.tab.comments') },
      { id: 'mentions', label: bt('ig.tab.mentions') },
      { id: 'messenger', label: bt('ig.tab.messenger') },
    ],
    active: activeTab,
    onChange: (k) => ctx.go(`instagram/${ig.id}/${k}`),
  });

  let body;
  if (activeTab === 'media') body = renderIgMedia(ctx, ig);
  else if (activeTab === 'comments') body = renderIgComments(ctx, ig);
  else if (activeTab === 'mentions') body = renderIgMentions(ctx, ig);
  else if (activeTab === 'messenger') body = renderIgMessenger(ctx, ig);
  else body = renderIgProfile(ctx, ig);

  return [
    detailHead({
      title: ig.fields?.name || ig.fields?.username || ig.id,
      onBack: () => ctx.go('instagram?list=1'),
    }),
    tabBar.el,
    el('div', { class: 'bm-content-body' }, body),
  ];
}

function renderIgProfile(ctx, ig) {
  const f = ig.fields || {};
  const err = errorSlot();
  const pages = (ctx.objects || []).filter((o) => o.type === 'Page');
  const linked = pages.find((p) => String(p.fields?.instagram_business_account || '') === ig.id);

  const nameIn = el('input', { type: 'text', class: 'k-input', value: f.name || '' });
  const userIn = el('input', { type: 'text', class: 'k-input k-mono', value: f.username || '' });
  const bioIn = el('textarea', { class: 'k-textarea', rows: 2, value: f.biography || '' });
  const webIn = el('input', { type: 'url', class: 'k-input', value: f.website || '' });
  const picIn = el('input', { type: 'url', class: 'k-input', value: f.profile_picture_url || '' });
  const pageSel = el('select', { class: 'k-select' },
    el('option', { value: '' }, bt('common.none')),
    ...pages.map((p) => el('option', { value: p.id, selected: linked?.id === p.id }, p.fields?.name || p.id)),
  );

  return el('div', { class: 'bm-stack' },
    err.el,
    keyValue([{ key: bt('common.id'), value: ig.id, copy: true }]),
    section(bt('ig.tab.profile'), [
      el('div', { class: 'bm-grid-2' }, fieldRow(bt('common.name'), nameIn), fieldRow(bt('ast.username'), userIn)),
      fieldRow(bt('ig.bio'), bioIn),
      el('div', { class: 'bm-grid-2' }, fieldRow(bt('pg.website'), webIn), fieldRow(bt('ig.pic'), picIn)),
      el('div', { class: 'bm-btn-row' }, button({
        label: bt('common.save'),
        variant: 'main',
        onClick: async () => {
          err.clear();
          try {
            await ctrlReq('POST', `/_sim/business/assets/instagram/${encodeURIComponent(ig.id)}`, {
              name: nameIn.value.trim(), username: userIn.value.trim(), biography: bioIn.value.trim(),
              website: webIn.value.trim(), profile_picture_url: picIn.value.trim(),
            });
            toastOk(bt('common.saved'));
            await ctx.reload();
          } catch (e) { err.show(e); }
        },
      })),
    ]),
    section(bt('ig.linkedPage'), el('div', { class: 'bm-inline-row' },
      pageSel,
      button({
        label: bt('ig.linkBtn'),
        onClick: async () => {
          err.clear();
          try {
            await ctrlReq('POST', `/_sim/business/instagram/${encodeURIComponent(ig.id)}/link-page`, { page_id: pageSel.value || undefined });
            toastOk(bt('common.updated'));
            await ctx.reload();
          } catch (e) { err.show(e); }
        },
      }),
    )),
  );
}

function renderIgPostPreview(username, draft) {
  const imgSrc = safeUrl(draft.url);
  return el('div', { class: 'bm-ig-preview' },
    el('div', { class: 'bm-ig-head' },
      el('div', { class: 'bm-msg-avatar' }, (username || 'I').slice(0, 1).toUpperCase()),
      el('span', { class: 'bm-ig-user' }, `@${username || 'account'}`),
      el('span', { class: 'k-muted', style: { marginLeft: 'auto', fontSize: '12px' } }, draft.mediaType),
    ),
    imgSrc
      ? el('img', { class: 'bm-ig-media', src: imgSrc, alt: draft.caption || '' })
      : el('div', { class: 'bm-ig-media-empty' }, bt('ig.mediaUrl')),
    draft.caption ? el('div', { class: 'bm-ig-caption' }, el('strong', {}, `${username || 'account'} `), draft.caption) : null,
  );
}

function renderIgMedia(ctx, ig) {
  const err = errorSlot();
  const draft = { mediaType: 'IMAGE', url: '', caption: '' };
  const previewHost = el('div', {});
  const sync = () => { clear(previewHost); previewHost.appendChild(renderIgPostPreview(ig.fields?.username || ig.id, draft)); };
  const touch = (k, v) => { draft[k] = v; ctx.setDirty(true); sync(); };

  const typeSel = el('select', { class: 'k-select', onChange: () => touch('mediaType', typeSel.value) },
    ['IMAGE', 'VIDEO', 'REELS', 'STORIES'].map((tp) => el('option', { value: tp }, tp)),
  );
  const urlIn = el('input', { type: 'url', class: 'k-input', placeholder: 'https://example.invalid/photo.jpg', onInput: () => touch('url', urlIn.value) });
  const capIn = el('textarea', { class: 'k-textarea', rows: 3, onInput: () => touch('caption', capIn.value) });
  const mediaHost = el('div', { class: 'bm-stack' });

  const loadMedia = async () => {
    try {
      const [postsRes, storiesRes] = await Promise.all([
        graph.get(`/${ig.id}/media`, { fields: 'id,caption,media_type,media_product_type,media_url,timestamp' }),
        graph.get(`/${ig.id}/stories`, { fields: 'id,media_type,media_url,timestamp' }),
      ]);
      const mkGrid = (items) => items.length > 0 ? el('div', { class: 'bm-media-grid' }, items.map((m) => {
        const src = safeUrl(m.media_url || '');
        return el('div', { class: 'bm-media-card' },
          src ? el('img', { class: 'bm-media-thumb', src, alt: m.caption || '' }) : el('div', { class: 'bm-media-thumb bm-media-blank' }, m.media_type || 'MEDIA'),
          el('div', { class: 'bm-media-meta' },
            copyValue(m.id),
            m.caption ? el('div', { class: 'bm-media-cap' }, m.caption) : null,
          ),
        );
      })) : el('span', { class: 'k-muted' }, bt('common.empty'));
      clear(mediaHost);
      mediaHost.append(
        section(`${bt('ig.stories')} (${(storiesRes?.data || []).length})`, mkGrid(storiesRes?.data || [])),
        section(`${bt('ig.posts')} (${(postsRes?.data || []).length})`, mkGrid(postsRes?.data || [])),
      );
    } catch (e) { err.show(e); }
  };
  void loadMedia();
  sync();

  const publishBtn = button({
    label: bt('ig.publishBtn'),
    variant: 'main',
    onClick: async () => {
      err.clear();
      try {
        const body = { media_type: draft.mediaType, caption: draft.caption.trim() || undefined };
        if (draft.mediaType === 'VIDEO' || draft.mediaType === 'REELS') body.video_url = draft.url.trim();
        else body.image_url = draft.url.trim();
        const c = await graph.post(`/${ig.id}/media`, body);
        await graph.post(`/${ig.id}/media_publish`, { creation_id: c.id });
        ctx.setDirty(false);
        urlIn.value = ''; capIn.value = ''; draft.url = ''; draft.caption = '';
        sync();
        toastOk(bt('common.created'));
        void loadMedia();
      } catch (e) { err.show(e); }
    },
  });

  return el('div', { class: 'bm-stack' },
    err.el,
    editorSplit([
      section(bt('ig.publishTitle'), [
        fieldRow(bt('ig.mediaType'), typeSel),
        fieldRow(bt('ig.mediaUrl'), urlIn),
        fieldRow(bt('ig.caption'), capIn),
        el('div', { class: 'bm-btn-row' }, publishBtn),
      ]),
    ], bt('common.preview'), previewHost),
    mediaHost,
  );
}
