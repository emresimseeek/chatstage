// Instagram accounts manager: list, profile & Page link, posts & stories with live publish preview.
import { clear, el, safeUrl } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { copyableId } from '../../components/controls.js';
import { bt } from './text.js';
import { ctrlReq, editorSplit, errorSlot, fieldRow, makeDataTable, pageHead, section, subTabs, toastOk } from './ui.js';
import { renderIgComments, renderIgMentions, renderIgMessenger } from './instagram-extra.js';

export function renderIgList(ctx) {
  const accounts = (ctx.objects || []).filter((o) => o.type === 'IGUser');
  const pages = (ctx.objects || []).filter((o) => o.type === 'Page');
  const pageByIg = new Map();
  for (const p of pages) {
    if (p.fields?.instagram_business_account) pageByIg.set(String(p.fields.instagram_business_account), p);
  }
  const cols = [
    { label: bt('common.name'), render: (a) => el('span', { class: 'bm-cell-title' }, a.fields?.name || a.fields?.username || a.id) },
    { label: bt('ast.username'), render: (a) => el('span', { class: 'mono' }, a.fields?.username ? `@${a.fields.username}` : '—') },
    { label: bt('common.id'), render: (a) => copyableId(a.id) },
    { label: bt('ig.linkedPage'), render: (a) => {
      const pg = pageByIg.get(a.id);
      return pg ? copyableId(pg.id, pg.fields?.name || pg.id) : el('span', { class: 'muted' }, bt('common.none'));
    } },
  ];
  return el('div', { class: 'bm-page' },
    pageHead(bt('ig.title'), null, [
      el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => ctx.go('assets/instagram/new') }, bt('ast.new')),
    ]),
    accounts.length ? makeDataTable(cols, accounts, (a) => ctx.go(`instagram/${a.id}`)) : el('div', { class: 'empty-state' }, bt('common.empty')),
  );
}

export function renderIgDetail(ctx, igId, tab = 'profile') {
  const ig = (ctx.objects || []).find((o) => o.type === 'IGUser' && o.id === igId);
  if (!ig) {
    return el('div', { class: 'bm-page' },
      pageHead(bt('ig.title'), null, [el('button', { type: 'button', class: 'btn btn-sm', onClick: () => ctx.go('instagram') }, bt('common.back'))]),
      el('div', { class: 'empty-state' }, bt('common.empty')),
    );
  }
  const activeTab = ['profile', 'media', 'comments', 'mentions', 'messenger'].includes(tab) ? tab : 'profile';
  const tabs = [
    { key: 'profile', label: bt('ig.tab.profile') },
    { key: 'media', label: bt('ig.tab.media') },
    { key: 'comments', label: bt('ig.tab.comments') },
    { key: 'mentions', label: bt('ig.tab.mentions') },
    { key: 'messenger', label: bt('ig.tab.messenger') },
  ];

  let body;
  if (activeTab === 'media') body = renderIgMedia(ctx, ig);
  else if (activeTab === 'comments') body = renderIgComments(ctx, ig);
  else if (activeTab === 'mentions') body = renderIgMentions(ctx, ig);
  else if (activeTab === 'messenger') body = renderIgMessenger(ctx, ig);
  else body = renderIgProfile(ctx, ig);

  return el('div', { class: 'bm-page' },
    pageHead(ig.fields?.name || ig.fields?.username || ig.id, el('div', { class: 'bm-sub-inline' }, copyableId(ig.id), ig.fields?.username ? el('span', { class: 'mono muted' }, `@${ig.fields.username}`) : null), [
      el('button', { type: 'button', class: 'btn btn-sm', onClick: () => ctx.go('instagram') }, bt('common.back')),
    ]),
    subTabs(tabs, activeTab, (k) => ctx.go(`instagram/${ig.id}/${k}`)),
    body,
  );
}

function renderIgProfile(ctx, ig) {
  const f = ig.fields || {};
  const err = errorSlot();
  const pages = (ctx.objects || []).filter((o) => o.type === 'Page');
  const linked = pages.find((p) => String(p.fields?.instagram_business_account || '') === ig.id);

  const nameIn = el('input', { type: 'text', class: 'input', value: f.name || '' });
  const userIn = el('input', { type: 'text', class: 'input mono', value: f.username || '' });
  const bioIn = el('textarea', { class: 'textarea', rows: 2, value: f.biography || '' });
  const webIn = el('input', { type: 'url', class: 'input', value: f.website || '' });
  const picIn = el('input', { type: 'url', class: 'input', value: f.profile_picture_url || '' });
  const pageSel = el('select', { class: 'select bm-inline-select' },
    el('option', { value: '' }, bt('common.none')),
    ...pages.map((p) => el('option', { value: p.id, selected: linked?.id === p.id }, `${p.fields?.name || p.id} (${p.id})`)),
  );

  return el('div', { class: 'bm-stack' },
    err.el,
    section(bt('ig.tab.profile'), [
      el('div', { class: 'bm-grid-2' }, fieldRow(bt('common.name'), nameIn), fieldRow(bt('ast.username'), userIn)),
      fieldRow(bt('ig.bio'), bioIn),
      el('div', { class: 'bm-grid-2' }, fieldRow(bt('pg.website'), webIn), fieldRow(bt('ig.pic'), picIn)),
      el('div', { class: 'bm-btn-row' }, el('button', {
        type: 'button',
        class: 'btn btn-primary btn-sm',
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
      }, bt('common.save'))),
    ]),
    section(bt('ig.linkedPage'), el('div', { class: 'bm-inline-row' },
      pageSel,
      el('button', {
        type: 'button',
        class: 'btn btn-primary btn-sm',
        onClick: async () => {
          err.clear();
          try {
            await ctrlReq('POST', `/_sim/business/instagram/${encodeURIComponent(ig.id)}/link-page`, { page_id: pageSel.value || undefined });
            toastOk(bt('common.updated'));
            await ctx.reload();
          } catch (e) { err.show(e); }
        },
      }, bt('ig.linkBtn')),
    )),
  );
}

function renderIgPostPreview(username, draft) {
  const imgSrc = safeUrl(draft.url);
  return el('div', { class: 'bm-ig-preview' },
    el('div', { class: 'bm-ig-head' },
      el('div', { class: 'bm-msg-avatar' }, (username || 'I').slice(0, 1).toUpperCase()),
      el('span', { class: 'bm-ig-user' }, `@${username || 'account'}`),
      el('span', { class: 'muted bm-xs', style: { marginLeft: 'auto' } }, draft.mediaType),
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

  const typeSel = el('select', { class: 'select', onChange: () => touch('mediaType', typeSel.value) },
    ['IMAGE', 'VIDEO', 'REELS', 'STORIES'].map((tp) => el('option', { value: tp }, tp)),
  );
  const urlIn = el('input', { type: 'url', class: 'input', placeholder: 'https://example.invalid/photo.jpg', onInput: () => touch('url', urlIn.value) });
  const capIn = el('textarea', { class: 'textarea', rows: 3, onInput: () => touch('caption', capIn.value) });
  const mediaHost = el('div', { class: 'bm-stack' });

  const loadMedia = async () => {
    try {
      const [postsRes, storiesRes] = await Promise.all([
        graph.get(`/${ig.id}/media`, { fields: 'id,caption,media_type,media_product_type,media_url,timestamp' }),
        graph.get(`/${ig.id}/stories`, { fields: 'id,media_type,media_url,timestamp' }),
      ]);
      const mkGrid = (items) => items.length ? el('div', { class: 'bm-media-grid' }, items.map((m) => {
        const src = safeUrl(m.media_url || '');
        return el('div', { class: 'bm-media-card' },
          src ? el('img', { class: 'bm-media-thumb', src, alt: m.caption || '' }) : el('div', { class: 'bm-media-thumb bm-media-blank' }, m.media_type || 'MEDIA'),
          el('div', { class: 'bm-media-meta' },
            copyableId(m.id),
            m.caption ? el('div', { class: 'bm-media-cap' }, m.caption) : null,
          ),
        );
      })) : el('div', { class: 'inline-hint' }, bt('common.empty'));
      clear(mediaHost);
      mediaHost.append(
        section(`${bt('ig.stories')} (${(storiesRes?.data || []).length})`, mkGrid(storiesRes?.data || [])),
        section(`${bt('ig.posts')} (${(postsRes?.data || []).length})`, mkGrid(postsRes?.data || [])),
      );
    } catch (e) { err.show(e); }
  };
  void loadMedia();
  sync();

  const publishBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary btn-sm',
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
  }, bt('ig.publishBtn'));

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
