// Facebook Pages API module entrypoint.
// docs: pages-api/overview.md
// docs: pages-api/manage-pages.md
// docs: pages-api/posts.md
// docs: pages-api/comments-mentions.md
// docs: pages-api/webhooks-for-pages.md
import { nodeType } from '../../core/route-match.ts';
import type { SimContext, SimModule } from '../../core/types.ts';
import {
  createPagePostDeleteHook,
  createPagePostUpdateHook,
  handleCommentsEdge,
  handlePageFeed,
  handlePagePhotos,
} from './feed.ts';
import {
  DEFAULT_PAGE_SETTINGS,
  handlePageBlocked,
  handlePageInsights,
  handlePageRatings,
  handlePageRoles,
  handlePageSettings,
  handlePageTabs,
  pagesControlRoutes,
} from './manage.ts';
import {
  ALL_PAGE_TASKS,
  assertCanReadPage,
  assertCanReadPageField,
  assertPageAccess,
} from './permissions.ts';

const RESTRICTED_PAGE_FIELDS = [
  'about',
  'attire',
  'bio',
  'emails',
  'fan_count',
  'followers_count',
  'hours',
  'location',
  'parking',
  'phone',
  'website',
] as const;

function seedPageDefaults(ctx: SimContext): void {
  const pages = ctx.store.listObjects('Page', 100);
  for (const page of pages) {
    if (page.fields.tasks && page.fields.page_settings) continue;
    ctx.store.putObject({
      ...page,
      fields: {
        ...page.fields,
        category_list: page.fields.category_list ?? [{ id: '2200', name: String(page.fields.category ?? 'Business') }],
        tasks: page.fields.tasks ?? [...ALL_PAGE_TASKS],
        page_settings: page.fields.page_settings ?? { ...DEFAULT_PAGE_SETTINGS },
        is_published: page.fields.is_published ?? true,
        about: page.fields.about ?? 'Local retail example page',
        website: page.fields.website ?? 'https://example.invalid',
      },
      updated: ctx.clock.nowMs(),
    });
  }
}

const pageReadHooks = Object.fromEntries(
  RESTRICTED_PAGE_FIELDS.map((field) => [
    field,
    (ctx: Parameters<typeof assertCanReadPageField>[0], obj: Parameters<typeof assertCanReadPageField>[1]) => {
      assertCanReadPageField(ctx, obj, field);
      return obj.fields[field];
    },
  ]),
);

const pagesModule: SimModule = {
  name: 'pages',
  routes: [
    { method: 'GET', pattern: '/me/feed', coverage: ['Page/feed'], handler: handlePageFeed },
    { method: 'POST', pattern: '/me/feed', coverage: ['Page/feed'], handler: handlePageFeed },
    { method: 'GET', pattern: '/:id/feed', coverage: ['Page/feed'], handler: handlePageFeed },
    { method: 'POST', pattern: '/:id/feed', coverage: ['Page/feed'], handler: handlePageFeed },
    { method: 'GET', pattern: '/me/posts', coverage: ['Page/posts'], handler: handlePageFeed },
    { method: 'GET', pattern: '/:id/posts', coverage: ['Page/posts'], handler: handlePageFeed },
    { method: 'GET', pattern: '/me/published_posts', coverage: ['Page/published_posts'], handler: handlePageFeed },
    { method: 'GET', pattern: '/:id/published_posts', coverage: ['Page/published_posts'], handler: handlePageFeed },
    { method: 'GET', pattern: '/me/photos', coverage: ['Page/photos'], handler: handlePagePhotos },
    { method: 'POST', pattern: '/me/photos', coverage: ['Page/photos'], handler: handlePagePhotos },
    { method: 'GET', pattern: '/:id/photos', coverage: ['Page/photos'], handler: handlePagePhotos },
    { method: 'POST', pattern: '/:id/photos', coverage: ['Page/photos'], handler: handlePagePhotos },
    { method: 'GET', pattern: '/:id/comments', match: (ctx, p) => { const t = nodeType(ctx, p.id ?? ''); return t === 'PagePost' || t === 'Comment' || t === 'Photo'; }, coverage: ['PagePost/comments', 'Comment/comments'], handler: handleCommentsEdge },
    { method: 'POST', pattern: '/:id/comments', match: (ctx, p) => { const t = nodeType(ctx, p.id ?? ''); return t === 'PagePost' || t === 'Comment' || t === 'Photo'; }, coverage: ['PagePost/comments', 'Comment/comments'], handler: handleCommentsEdge },
    { method: 'GET', pattern: '/me/settings', coverage: ['Page/settings'], handler: handlePageSettings },
    { method: 'POST', pattern: '/me/settings', coverage: ['Page/settings'], handler: handlePageSettings },
    { method: 'GET', pattern: '/:id/settings', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'Page', coverage: ['Page/settings'], handler: handlePageSettings },
    { method: 'POST', pattern: '/:id/settings', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'Page', coverage: ['Page/settings'], handler: handlePageSettings },
    { method: 'GET', pattern: '/me/roles', coverage: ['Page/roles'], handler: handlePageRoles },
    { method: 'GET', pattern: '/:id/roles', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'Page', coverage: ['Page/roles'], handler: handlePageRoles },
    { method: 'GET', pattern: '/me/insights', match: (ctx) => nodeType(ctx, 'me') === 'Page', coverage: ['Page/insights'], handler: handlePageInsights },
    { method: 'GET', pattern: '/:id/insights', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'Page', coverage: ['Page/insights'], handler: handlePageInsights },
    { method: 'GET', pattern: '/me/ratings', coverage: ['Page/ratings'], handler: handlePageRatings },
    { method: 'GET', pattern: '/:id/ratings', coverage: ['Page/ratings'], handler: handlePageRatings },
    { method: 'GET', pattern: '/me/tabs', coverage: ['Page/tabs'], handler: handlePageTabs },
    { method: 'GET', pattern: '/:id/tabs', match: (ctx, p) => nodeType(ctx, p.id ?? '') === 'Page', coverage: ['Page/tabs'], handler: handlePageTabs },
    { method: 'GET', pattern: '/me/blocked', coverage: ['Page/blocked'], handler: handlePageBlocked },
    { method: 'POST', pattern: '/me/blocked', coverage: ['Page/blocked'], handler: handlePageBlocked },
    { method: 'DELETE', pattern: '/me/blocked', coverage: ['Page/blocked'], handler: handlePageBlocked },
    { method: 'GET', pattern: '/:id/blocked', coverage: ['Page/blocked'], handler: handlePageBlocked },
    { method: 'POST', pattern: '/:id/blocked', coverage: ['Page/blocked'], handler: handlePageBlocked },
    { method: 'DELETE', pattern: '/:id/blocked', coverage: ['Page/blocked'], handler: handlePageBlocked },
  ],
  hooks: {
    Page: {
      beforeRead: (ctx, obj) => {
        assertCanReadPage(ctx, obj);
      },
      beforeUpdate: (ctx, obj, params) => {
        assertPageAccess(ctx, obj, {
          requirePageToken: true,
          anyScopes: ['pages_manage_metadata'],
          anyTasks: ['MANAGE'],
        });
        return params;
      },
      read: pageReadHooks,
    },
    PagePost: {
      beforeUpdate: (ctx, obj, params) => {
        createPagePostUpdateHook(ctx, obj);
        return params;
      },
      beforeDelete: (ctx, obj) => {
        createPagePostDeleteHook(ctx, obj);
      },
    },
  },
  control: pagesControlRoutes,
  seed: seedPageDefaults,
};

export default pagesModule;
