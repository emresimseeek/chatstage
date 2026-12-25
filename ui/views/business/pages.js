// Facebook Pages manager: list, profile & settings, posts & comments (as Page and as customer).
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { graph } from '../../lib/graph.js';
import { getLang } from '../../i18n/index.js';
import { copyableId, statusPill, toggleSwitch } from '../../components/controls.js';
import { bt } from './text.js';
import {
  confirmDelete,
  ctrlReq,
  errorSlot,
  fieldRow,
  findPageToken,
  makeDataTable,
  pageHead,
  section,
  subTabs,
  toastOk,
} from './ui.js';
import { renderMessengerSettings } from './pages-messenger.js';
import { renderPageHandover, renderPagePersonasLabels } from './pages-tools.js';

export function renderPagesList(ctx) {
  const pages = (ctx.objects || []).filter((o) => o.type === 'Page');
  const cols = [
    { label: bt('common.name'), render: (p) => el('span', { class: 'bm-cell-title' }, p.fields?.name || p.id) },
    { label: bt('common.id'), render: (p) => copyableId(p.id) },
    { label: bt('ast.category'), render: (p) => el('span', { class: 'muted' }, p.fields?.category || '—') },
    { label: bt('common.status'), render: (p) => statusPill(p.fields?.is_published === false ? 'PAUSED' : 'ACTIVE', p.fields?.is_published === false ? 'Unpublished' : 'Published', { hideWhenOk: true }) || el('span', { class: 'status-quiet' }, bt('pg.published')) },
  ];
  return el('div', { class: 'bm-page' },
    pageHead(bt('pg.title'), null, [
      el('button', { type: 'button', class: 'btn btn-primary', onClick: () => ctx.go('assets/pages/new') }, bt('ast.new')),
    ]),
    pages.length ? makeDataTable(cols, pages, (p) => ctx.go(`pages/${p.id}`)) : el('div', { class: 'empty-state' }, bt('common.empty')),
  );
}

export function renderPageDetail(ctx, pageId, tab = 'profile') {
  const page = (ctx.objects || []).find((o) => o.type === 'Page' && o.id === pageId);
  if (!page) {
    return el('div', { class: 'bm-page' },
      pageHead(bt('pg.title'), null, [el('button', { type: 'button', class: 'btn btn-sm', onClick: () => ctx.go('pages') }, bt('common.back'))]),
      el('div', { class: 'empty-state' }, bt('common.empty')),
    );
  }
  const activeTab = ['profile', 'posts', 'messenger', 'personas', 'handover'].includes(tab) ? tab : 'profile';
  const pageTok = findPageToken(ctx, page.id);
  const tabs = [
    { key: 'profile', label: bt('pg.tab.profile') },
    { key: 'posts', label: bt('pg.tab.posts') },
    { key: 'messenger', label: bt('pg.tab.messenger') },
    { key: 'personas', label: bt('pg.tab.personas') },
    { key: 'handover', label: bt('pg.tab.handover') },
  ];

  let body;
  if (activeTab === 'posts') body = renderPagePosts(ctx, page, pageTok);
  else if (activeTab === 'messenger') body = renderMessengerSettings(ctx, page, pageTok);
  else if (activeTab === 'personas') body = renderPagePersonasLabels(ctx, page, pageTok);
  else if (activeTab === 'handover') body = renderPageHandover(ctx, page, pageTok);
  else body = renderPageProfile(ctx, page, pageTok);

  return el('div', { class: 'bm-page' },
    pageHead(page.fields?.name || page.id, copyableId(page.id), [
      el('button', { type: 'button', class: 'btn', onClick: () => ctx.go('pages') }, bt('common.back')),
    ]),
    subTabs(tabs, activeTab, (k) => ctx.go(`pages/${page.id}/${k}`)),
    body,
  );
}

function renderPageProfile(ctx, page, pageTok) {
  const f = page.fields || {};
  const err = errorSlot();
  const nameIn = el('input', { type: 'text', class: 'input', value: f.name || '' });
  const catIn = el('input', { type: 'text', class: 'input', value: f.category || '' });
  const aboutIn = el('textarea', { class: 'textarea', rows: 2, value: f.about || '' });
  const webIn = el('input', { type: 'url', class: 'input', value: f.website || '' });
  const phoneIn = el('input', { type: 'text', class: 'input', value: f.phone || '' });
  const emailIn = el('input', { type: 'email', class: 'input', value: Array.isArray(f.emails) ? (f.emails[0] || '') : '' });
  const saveProfile = async () => {
    err.clear();
    try {
      await ctrlReq('POST', `/_sim/business/assets/pages/${encodeURIComponent(page.id)}`, {
        name: nameIn.value.trim(), category: catIn.value.trim(), about: aboutIn.value.trim(),
        website: webIn.value.trim(), phone: phoneIn.value.trim(),
        emails: emailIn.value.trim() ? [emailIn.value.trim()] : [],
      });
      toastOk(`${nameIn.value.trim() || page.id} saved`);
      await ctx.reload();
    } catch (e) { err.show(e); }
  };

  const settingsHost = el('div', { class: 'bm-stack' });
  const loadSettings = async () => {
    try {
      const res = await graph.get(`/${page.id}/settings`, undefined, pageTok);
      clear(settingsHost);
      for (const row of res?.data || []) {
        settingsHost.appendChild(el('div', { class: 'bm-kv' },
          el('span', { class: 'mono bm-xs' }, row.setting),
          toggleSwitch(Boolean(row.value), async (on) => {
            err.clear();
            try {
              await graph.post(`/${page.id}/settings`, { option: { [row.setting]: on } }, pageTok);
              toastOk(bt('common.updated'));
              void loadSettings();
            } catch (e) { err.show(e); }
          }, row.setting),
        ));
      }
    } catch (e) {
      clear(settingsHost);
      settingsHost.appendChild(el('div', { class: 'inline-hint' }, e.message));
    }
  };
  void loadSettings();

  return el('div', { class: 'bm-stack' },
    err.el,
    section(bt('pg.tab.profile'), [
      el('div', { class: 'bm-grid-2' }, fieldRow(bt('common.name'), nameIn), fieldRow(bt('ast.category'), catIn)),
      fieldRow(bt('pg.about'), aboutIn),
      el('div', { class: 'bm-grid-2' }, fieldRow(bt('pg.website'), webIn), fieldRow(bt('pg.phone'), phoneIn)),
      fieldRow('Email', emailIn),
      el('div', { class: 'bm-btn-row' }, el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void saveProfile() }, bt('common.save'))),
    ]),
    section(bt('pg.settings'), settingsHost),
  );
}

function renderPagePosts(ctx, page, pageTok) {
  const err = errorSlot();
  const msgIn = el('textarea', { class: 'textarea', rows: 2, placeholder: bt('pg.postMessage') });
  const linkIn = el('input', { type: 'url', class: 'input', placeholder: bt('pg.postLink') });
  const listHost = el('div', { class: 'bm-stack' });

  const loadPosts = async () => {
    err.clear();
    try {
      const res = await graph.get(`/${page.id}/feed`, { fields: 'id,message,link,created_time,from', limit: 25 }, pageTok);
      const posts = res?.data || [];
      clear(listHost);
      if (posts.length === 0) { listHost.appendChild(el('div', { class: 'empty-state' }, bt('pg.noPosts'))); return; }
      for (const post of posts) {
        const commentHost = el('div', { class: 'bm-comment-list' });
        const replyIn = el('input', { type: 'text', class: 'input', placeholder: bt('pg.commentAsPage') });
        const loadComments = async () => {
          try {
            const cr = await graph.get(`/${post.id}/comments`, { fields: 'id,message,from,created_time' }, pageTok);
            clear(commentHost);
            for (const c of cr?.data || []) {
              commentHost.appendChild(el('div', { class: 'bm-comment-row' },
                el('strong', {}, `${c.from?.name || 'User'}: `),
                el('span', {}, c.message || ''),
              ));
            }
          } catch { /* ignore */ }
        };
        void loadComments();
        listHost.appendChild(el('div', { class: 'bm-post-card' },
          el('div', { class: 'bm-post-head' },
            el('div', {},
              el('strong', {}, post.from?.name || page.fields?.name || page.id),
              el('span', { class: 'muted bm-xs', style: { marginLeft: '8px' } }, post.created_time ? formatDateTime(Date.parse(post.created_time) || Date.now(), getLang()) : ''),
            ),
            el('button', {
              type: 'button',
              class: 'btn btn-danger btn-sm',
              onClick: () => confirmDelete(post.id, bt('common.delete') + ` ${post.id}?`, async () => {
                await graph.del(`/${post.id}`, undefined, pageTok);
                toastOk(bt('common.deleted'));
                void loadPosts();
              }),
            }, bt('common.delete')),
          ),
          post.message ? el('div', { class: 'bm-post-body' }, post.message) : null,
          post.link ? el('div', { class: 'mono bm-xs muted' }, post.link) : null,
          commentHost,
          el('div', { class: 'bm-inline-row' },
            replyIn,
            el('button', {
              type: 'button',
              class: 'btn btn-sm',
              onClick: async () => {
                if (!replyIn.value.trim()) return;
                try {
                  await graph.post(`/${post.id}/comments`, { message: replyIn.value.trim() }, pageTok);
                  replyIn.value = '';
                  void loadComments();
                } catch (e) { err.show(e); }
              },
            }, bt('pg.commentAsPage')),
            el('button', {
              type: 'button',
              class: 'btn btn-sm',
              onClick: async () => {
                const text = replyIn.value.trim() || 'Sample customer comment';
                try {
                  await ctrlReq('POST', `/_sim/pages/${encodeURIComponent(page.id)}/posts/${encodeURIComponent(post.id)}/comments`, { message: text, from_name: 'Visitor Customer' });
                  replyIn.value = '';
                  void loadComments();
                } catch (e) { err.show(e); }
              },
            }, bt('pg.commentAsCustomer')),
          ),
        ));
      }
    } catch (e) { err.show(e); }
  };
  void loadPosts();

  return el('div', { class: 'bm-stack' },
    err.el,
    section(bt('pg.postAsPage'), [
      fieldRow(bt('pg.postMessage'), msgIn),
      fieldRow(bt('pg.postLink'), linkIn),
      el('div', { class: 'bm-btn-row' },
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          onClick: async () => {
            err.clear();
            try {
              await graph.post(`/${page.id}/feed`, { message: msgIn.value.trim(), ...(linkIn.value.trim() ? { link: linkIn.value.trim() } : {}) }, pageTok);
              msgIn.value = ''; linkIn.value = '';
              toastOk(bt('common.created'));
              void loadPosts();
            } catch (e) { err.show(e); }
          },
        }, bt('pg.postAsPage')),
        el('button', {
          type: 'button',
          class: 'btn btn-sm',
          onClick: async () => {
            err.clear();
            try {
              await ctrlReq('POST', `/_sim/pages/${encodeURIComponent(page.id)}/feed/visitor-post`, { message: msgIn.value.trim() || 'Hello from a visitor!', from_name: 'Visitor Customer' });
              msgIn.value = '';
              toastOk(bt('common.created'));
              void loadPosts();
            } catch (e) { err.show(e); }
          },
        }, bt('pg.postAsCustomer')),
      ),
    ]),
    listHost,
  );
}
