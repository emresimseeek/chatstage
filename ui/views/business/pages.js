// Facebook Pages manager: list (no ID col), detail with tabs, profile & settings, posts & comments.
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { graph } from '../../lib/graph.js';
import { getLang } from '../../i18n/index.js';
import { icon } from '../../components/icons.js';
import { button, dialog, emptyState, head, keyValue, table, tabs, toggle } from '../../components/kit.js';
import { bt } from './text.js';
import {
  confirmDelete,
  ctrlReq,
  detailHead,
  errorSlot,
  fieldRow,
  findPageToken,
  rowMoreButton,
  section,
  statusCell,
  toastOk,
} from './ui.js';
import { renderMessengerSettings } from './pages-messenger.js';
import { renderPageHandover, renderPagePersonasLabels } from './pages-tools.js';

function openAddPageDialog(ctx) {
  const err = errorSlot();
  const nameIn = el('input', { type: 'text', class: 'k-input', placeholder: 'Example Retail Page' });
  const catIn = el('input', { type: 'text', class: 'k-input', value: 'Business' });
  const bizSel = el('select', { class: 'k-select' },
    (ctx.portfolios || []).map((b) => el('option', { value: b.id }, b.name)),
  );
  let dlg;
  const submit = button({
    label: bt('common.create'),
    variant: 'main',
    onClick: async () => {
      err.clear();
      try {
        const created = await ctrlReq('POST', '/_sim/business/assets/pages', {
          name: nameIn.value.trim(),
          category: catIn.value.trim() || 'Business',
          business_id: bizSel.value || undefined,
        });
        toastOk(bt('common.created'));
        dlg.close();
        await ctx.reload();
        if (created?.id) ctx.go(`pages/${created.id}`);
      } catch (e) { err.show(e); }
    },
  });
  dlg = dialog({
    title: bt('ast.new'),
    body: el('div', { class: 'bm-form' },
      err.el,
      fieldRow(bt('common.name'), nameIn),
      fieldRow(bt('ast.category'), catIn),
      (ctx.portfolios || []).length > 0 ? fieldRow(bt('ast.portfolio'), bizSel) : null,
    ),
    footer: [button({ label: bt('common.cancel'), onClick: () => dlg.close() }), submit],
  });
}

export function renderPagesList(ctx) {
  const pages = (ctx.objects || []).filter((o) => o.type === 'Page');
  const addBtn = button({ label: bt('ast.new'), variant: 'main', onClick: () => openAddPageDialog(ctx) });
  const cols = [
    { label: bt('common.name'), render: (p) => el('span', { class: 'bm-cell-title' }, p.fields?.name || p.id) },
    { label: bt('ast.category'), render: (p) => el('span', { class: 'k-muted' }, p.fields?.category || '—') },
    { label: bt('common.status'), render: (p) => statusCell(p.fields?.is_published === false ? 'warn' : 'ok', p.fields?.is_published === false ? 'Unpublished' : bt('pg.published')) },
    {
      label: '',
      align: 'right',
      render: (p) => rowMoreButton([
        { icon: icon.edit(15), label: bt('common.open'), onSelect: () => ctx.go(`pages/${p.id}`) },
        { type: 'sep' },
        {
          icon: icon.trash(15),
          label: bt('common.delete'),
          danger: true,
          onSelect: () => confirmDelete(p.fields?.name || p.id, bt('ast.deleteWarn', { name: p.fields?.name || p.id }), async () => {
            await ctrlReq('DELETE', `/_sim/business/assets/pages/${encodeURIComponent(p.id)}`);
            toastOk(bt('common.deleted'));
            await ctx.reload();
          }),
        },
      ]),
    },
  ];
  return [
    head({ title: bt('pg.title'), ruled: true, actions: pages.length > 0 ? [addBtn] : [] }),
    pages.length > 0
      ? table({ columns: cols, rows: pages, onRowClick: (p) => ctx.go(`pages/${p.id}`) })
      : emptyState({ message: bt('common.empty'), action: addBtn }),
  ];
}

export function renderPageDetail(ctx, pageId, tab = 'profile') {
  const page = (ctx.objects || []).find((o) => o.type === 'Page' && o.id === pageId);
  if (!page) {
    return [
      detailHead({ title: bt('pg.title'), onBack: () => ctx.go('pages?list=1') }),
      emptyState({ message: bt('common.empty') }),
    ];
  }
  const activeTab = ['profile', 'posts', 'messenger', 'personas', 'handover'].includes(tab) ? tab : 'profile';
  const pageTok = findPageToken(ctx, page.id);
  const tabBar = tabs({
    items: [
      { id: 'profile', label: bt('pg.tab.profile') },
      { id: 'posts', label: bt('pg.tab.posts') },
      { id: 'messenger', label: bt('pg.tab.messenger') },
      { id: 'personas', label: bt('pg.tab.personas') },
      { id: 'handover', label: bt('pg.tab.handover') },
    ],
    active: activeTab,
    onChange: (k) => ctx.go(`pages/${page.id}/${k}`),
  });

  let body;
  if (activeTab === 'posts') body = renderPagePosts(ctx, page, pageTok);
  else if (activeTab === 'messenger') body = renderMessengerSettings(ctx, page, pageTok);
  else if (activeTab === 'personas') body = renderPagePersonasLabels(ctx, page, pageTok);
  else if (activeTab === 'handover') body = renderPageHandover(ctx, page, pageTok);
  else body = renderPageProfile(ctx, page, pageTok);

  return [
    detailHead({
      title: page.fields?.name || page.id,
      onBack: () => ctx.go('pages?list=1'),
    }),
    tabBar.el,
    el('div', { class: 'bm-content-body' }, body),
  ];
}

function renderPageProfile(ctx, page, pageTok) {
  const f = page.fields || {};
  const err = errorSlot();
  const nameIn = el('input', { type: 'text', class: 'k-input', value: f.name || '' });
  const catIn = el('input', { type: 'text', class: 'k-input', value: f.category || '' });
  const aboutIn = el('textarea', { class: 'k-textarea', rows: 2, value: f.about || '' });
  const webIn = el('input', { type: 'url', class: 'k-input', value: f.website || '' });
  const phoneIn = el('input', { type: 'text', class: 'k-input', value: f.phone || '' });
  const emailIn = el('input', { type: 'email', class: 'k-input', value: Array.isArray(f.emails) ? (f.emails[0] || '') : '' });
  const saveProfile = async () => {
    err.clear();
    try {
      await ctrlReq('POST', `/_sim/business/assets/pages/${encodeURIComponent(page.id)}`, {
        name: nameIn.value.trim(), category: catIn.value.trim(), about: aboutIn.value.trim(),
        website: webIn.value.trim(), phone: phoneIn.value.trim(),
        emails: emailIn.value.trim() ? [emailIn.value.trim()] : [],
      });
      toastOk(bt('common.saved'));
      await ctx.reload();
    } catch (e) { err.show(e); }
  };

  const settingsHost = el('div', { class: 'bm-stack' });
  const loadSettings = async () => {
    try {
      const res = await graph.get(`/${page.id}/settings`, undefined, pageTok);
      clear(settingsHost);
      const list = el('div', { class: 'bm-toggle-list' }, ...(res?.data || []).map((row) => el('div', { class: 'bm-toggle-row' },
        el('span', { class: 'bm-toggle-label' }, row.setting),
        toggle({
          checked: Boolean(row.value),
          ariaLabel: row.setting,
          onChange: async (on) => {
            err.clear();
            try {
              await graph.post(`/${page.id}/settings`, { option: { [row.setting]: on } }, pageTok);
              toastOk(bt('common.updated'));
              void loadSettings();
            } catch (e) { err.show(e); }
          },
        }),
      )));
      if ((res?.data || []).length > 0) settingsHost.appendChild(list);
    } catch (e) {
      clear(settingsHost);
      settingsHost.appendChild(el('span', { class: 'k-muted' }, e.message));
    }
  };
  void loadSettings();

  return el('div', { class: 'bm-stack' },
    err.el,
    keyValue([{ key: bt('common.id'), value: page.id, copy: true }]),
    section(bt('pg.tab.profile'), [
      el('div', { class: 'bm-grid-2' }, fieldRow(bt('common.name'), nameIn), fieldRow(bt('ast.category'), catIn)),
      fieldRow(bt('pg.about'), aboutIn),
      el('div', { class: 'bm-grid-2' }, fieldRow(bt('pg.website'), webIn), fieldRow(bt('pg.phone'), phoneIn)),
      fieldRow('Email', emailIn),
      el('div', { class: 'bm-btn-row' }, button({ label: bt('common.save'), variant: 'main', onClick: () => void saveProfile() })),
    ]),
    section(bt('pg.settings'), settingsHost),
  );
}

function renderPagePosts(ctx, page, pageTok) {
  const err = errorSlot();
  const listHost = el('div', { class: 'bm-stack' });

  const openPostDialog = (asCustomer) => {
    const dErr = errorSlot();
    const msgIn = el('textarea', { class: 'k-textarea', rows: 3, placeholder: bt('pg.postMessage') });
    const linkIn = el('input', { type: 'url', class: 'k-input', placeholder: bt('pg.postLink') });
    let dlg;
    const submit = button({
      label: asCustomer ? bt('pg.postAsCustomer') : bt('pg.postAsPage'),
      variant: 'main',
      onClick: async () => {
        dErr.clear();
        try {
          if (asCustomer) {
            await ctrlReq('POST', `/_sim/pages/${encodeURIComponent(page.id)}/feed/visitor-post`, { message: msgIn.value.trim() || 'Hello from a visitor!', from_name: 'Visitor Customer' });
          } else {
            await graph.post(`/${page.id}/feed`, { message: msgIn.value.trim(), ...(linkIn.value.trim() ? { link: linkIn.value.trim() } : {}) }, pageTok);
          }
          toastOk(bt('common.created'));
          dlg.close();
          void loadPosts();
        } catch (e) { dErr.show(e); }
      },
    });
    dlg = dialog({
      title: asCustomer ? bt('pg.postAsCustomer') : bt('pg.postAsPage'),
      body: el('div', { class: 'bm-form' }, dErr.el, fieldRow(bt('pg.postMessage'), msgIn), !asCustomer ? fieldRow(bt('pg.postLink'), linkIn) : null),
      footer: [button({ label: bt('common.cancel'), onClick: () => dlg.close() }), submit],
    });
  };

  const loadPosts = async () => {
    err.clear();
    try {
      const res = await graph.get(`/${page.id}/feed`, { fields: 'id,message,link,created_time,from', limit: 25 }, pageTok);
      const posts = res?.data || [];
      clear(listHost);
      if (posts.length === 0) {
        listHost.appendChild(emptyState({ message: bt('pg.noPosts'), action: button({ label: bt('pg.postAsPage'), variant: 'main', onClick: () => openPostDialog(false) }) }));
        return;
      }
      for (const post of posts) {
        const commentHost = el('div', { class: 'bm-comment-list' });
        const replyIn = el('input', { type: 'text', class: 'k-input', placeholder: bt('pg.commentAsPage') });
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
              el('span', { class: 'k-muted', style: { marginLeft: '8px', fontSize: '12px' } }, post.created_time ? formatDateTime(Date.parse(post.created_time) || Date.now(), getLang()) : ''),
            ),
            rowMoreButton([{
              icon: icon.trash(15),
              label: bt('common.delete'),
              danger: true,
              onSelect: () => confirmDelete(post.id, `${bt('common.delete')} post?`, async () => {
                await graph.del(`/${post.id}`, undefined, pageTok);
                toastOk(bt('common.deleted'));
                void loadPosts();
              }),
            }]),
          ),
          post.message ? el('div', { class: 'bm-post-body' }, post.message) : null,
          post.link ? el('div', { class: 'k-mono k-muted' }, post.link) : null,
          commentHost,
          el('div', { class: 'bm-inline-row' },
            replyIn,
            button({
              label: bt('pg.commentAsPage'),
              size: 'sm',
              onClick: async () => {
                if (!replyIn.value.trim()) return;
                try {
                  await graph.post(`/${post.id}/comments`, { message: replyIn.value.trim() }, pageTok);
                  replyIn.value = '';
                  void loadComments();
                } catch (e) { err.show(e); }
              },
            }),
            button({
              label: bt('pg.commentAsCustomer'),
              size: 'sm',
              onClick: async () => {
                const text = replyIn.value.trim() || 'Sample customer comment';
                try {
                  await ctrlReq('POST', `/_sim/pages/${encodeURIComponent(page.id)}/posts/${encodeURIComponent(post.id)}/comments`, { message: text, from_name: 'Visitor Customer' });
                  replyIn.value = '';
                  void loadComments();
                } catch (e) { err.show(e); }
              },
            }),
          ),
        ));
      }
    } catch (e) { err.show(e); }
  };
  void loadPosts();

  return el('div', { class: 'bm-stack' },
    err.el,
    el('div', { class: 'bm-btn-row' },
      button({ label: bt('pg.postAsPage'), variant: 'main', onClick: () => openPostDialog(false) }),
      button({ label: bt('pg.postAsCustomer'), onClick: () => openPostDialog(true) }),
    ),
    listHost,
  );
}
