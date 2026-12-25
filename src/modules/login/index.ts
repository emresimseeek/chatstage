// Login, token, /me, /me/accounts, app subscriptions and node subscribed_apps module.
// docs: business-messaging/whatsapp/access-tokens.md
// docs: business-messaging/whatsapp/webhooks/create-webhook-endpoint.md
import {
  appTokenMeError,
  internalError,
  invalidParameter,
  missingAccessToken,
  missingParameter,
  missingPermission,
  pageTokenRequired,
  unknownField,
  unknownObject,
} from '../../core/errors.ts';
import { buildNestedEdgeRequest, parseFields } from '../../core/fields.ts';
import { paginate, parsePagingParams } from '../../core/paging.ts';
import { assertPageReadPermission } from '../../core/permissions.ts';
import { nodeType } from '../../core/route-match.ts';
import { validateEndpointParams } from '../../core/validate.ts';
import type { OutgoingResponse, RequestContext, SimContext, SimModule } from '../../core/types.ts';
import {
  assertValidSubscriptionFields,
  handleAppUploadsAlias,
  missingCallbackUrlError,
  VALID_SUBSCRIPTION_OBJECTS,
  wabaSubscribedAppsDeniedError,
} from './subscriptions.ts';
import { buildLoginManageControlRoutes } from './manage-control.ts';

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function parseFieldList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          return parsed.map((item) => String(item).trim()).filter(Boolean);
        }
      } catch {
        // Fall through to comma splitting.
      }
    }
    return trimmed.split(',').map((part) => part.trim()).filter(Boolean);
  }
  return [];
}

function resolveMeObject(ctx: RequestContext) {
  // docs: instagram-platform/instagram-api-with-instagram-login.md
  if (ctx.req.host === 'graph.instagram.com' || ctx.token?.type === 'instagram_user') {
    if (ctx.token?.userId) {
      const direct = ctx.store.getObject(ctx.token.userId);
      if (direct?.type === 'IGUser') return direct;
    }
    if (ctx.token?.pageId) {
      const page = ctx.store.getObject(ctx.token.pageId);
      const igId = page?.fields.instagram_business_account;
      if (typeof igId === 'string') return ctx.store.getObject(igId);
    }
    if (ctx.token?.userId) {
      const pages = ctx.store.listConnected(ctx.token.userId, 'accounts');
      const igId = pages[0]?.fields.instagram_business_account;
      if (typeof igId === 'string') return ctx.store.getObject(igId);
    }
    return null;
  }
  if (ctx.token?.type === 'page' && ctx.token.pageId) {
    return ctx.store.getObject(ctx.token.pageId);
  }
  if (ctx.token?.userId) {
    return ctx.store.getObject(ctx.token.userId);
  }
  return null;
}

function serializeMeFields(ctx: RequestContext, obj: { id: string; type: string; fields: Record<string, unknown> }) {
  const rawFields = ctx.req.query.get('fields') ?? asString(ctx.req.params.fields);
  const selections = parseFields(rawFields);
  if (selections.length === 0) {
    return {
      id: obj.id,
      ...(typeof obj.fields.name === 'string' ? { name: obj.fields.name } : {}),
    };
  }
  const out: Record<string, unknown> = { id: obj.id };
  const ignoreUnknown = selections.length > 1;
  for (const sel of selections) {
    const val = obj.fields[sel.name];
    if (sel.subfields && sel.subfields.length > 0 && typeof val === 'string') {
      const linked = ctx.store.getObject(val);
      if (linked) {
        const nested: Record<string, unknown> = { id: linked.id };
        for (const sub of sel.subfields) {
          if (Object.hasOwn(linked.fields, sub.name)) {
            nested[sub.name] = linked.fields[sub.name];
          }
        }
        out[sel.name] = nested;
        continue;
      }
    }
    if (val !== undefined) {
      out[sel.name] = val;
    } else if (sel.name === 'id') {
      out.id = obj.id;
    } else if (!ignoreUnknown) {
      throw unknownField(sel.name, obj.type);
    }
  }
  return out;
}

async function handleMe(ctx: RequestContext): Promise<{ status: number; body: Record<string, unknown> }> {
  if (ctx.token?.type === 'app') {
    throw appTokenMeError();
  }
  const obj = resolveMeObject(ctx);
  if (!obj) {
    throw unknownObject('me');
  }
  if (obj.type === 'Page') {
    assertPageReadPermission(ctx, obj);
  }
  const rawFields = ctx.req.query.get('fields') ?? asString(ctx.req.params.fields);
  const selections = parseFields(rawFields);
  const hasEdge = selections.some((sel) => !Object.hasOwn(obj.fields, sel.name) && ctx.spec.getEdge(obj.type, sel.name, 'GET'));
  if (!hasEdge) {
    return { status: 200, body: serializeMeFields(ctx, obj) };
  }
  const out: Record<string, unknown> = { id: obj.id };
  const ignoreUnknown = selections.length > 1;
  for (const sel of selections) {
    const val = obj.fields[sel.name];
    if (sel.subfields && sel.subfields.length > 0 && typeof val === 'string') {
      const linked = ctx.store.getObject(val);
      if (linked) {
        const nested: Record<string, unknown> = { id: linked.id };
        for (const sub of sel.subfields) {
          if (Object.hasOwn(linked.fields, sub.name)) nested[sub.name] = linked.fields[sub.name];
        }
        out[sel.name] = nested;
        continue;
      }
    }
    if (val !== undefined && val !== null && val !== '') {
      out[sel.name] = val;
    } else if (sel.name === 'id') {
      out.id = obj.id;
    } else if (ctx.dispatchGraph && ctx.spec.getEdge(obj.type, sel.name, 'GET')) {
      const res = await ctx.dispatchGraph(buildNestedEdgeRequest(ctx, obj, sel));
      if (res.status === 200) out[sel.name] = res.body;
    } else if (!ignoreUnknown) {
      throw unknownField(sel.name, obj.type);
    }
  }
  return { status: 200, body: out };
}

function handleMeAccounts(ctx: RequestContext): { status: number; body: unknown } {
  const user = resolveMeObject(ctx);
  if (!user) {
    throw unknownObject('me');
  }
  const pages = ctx.store.listConnected(user.id, 'accounts');
  const rawFields = ctx.req.query.get('fields') ?? asString(ctx.req.params.fields);
  const selections = parseFields(rawFields);

  const items = pages.map((page) => {
    // docs: pages-api/manage-pages.md
    if (selections.length === 0) {
      return {
        id: page.id,
        name: page.fields.name,
        category: page.fields.category,
        category_list: page.fields.category_list ?? [],
        access_token: page.fields.access_token,
        tasks: page.fields.tasks ?? ['ANALYZE', 'ADVERTISE', 'MODERATE', 'CREATE_CONTENT', 'MANAGE'],
      };
    }
    return serializeMeFields(ctx, page);
  });

  const pagingInput = parsePagingParams(ctx.req.query, ctx.req.params);
  const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
  return { status: 200, body: paginate(items, pagingInput, baseUrl, ctx.req.query) };
}

async function handleAppSubscriptions(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const appId = pathParams.appId ?? '';
  const app = ctx.store.getApp(appId);
  if (!app) {
    throw unknownObject(appId);
  }
  if (ctx.token?.type !== 'app' || ctx.token.appId !== app.id) {
    // Observed on real API: non-app token on /{app}/subscriptions returns 400 code 104 without www-authenticate.
    throw missingAccessToken(true);
  }

  if (ctx.req.method === 'GET') {
    const filterObj = asString(ctx.req.query.get('object') ?? ctx.req.params.object);
    const subs = ctx.store.getSubscriptions(app.id, filterObj);
    return {
      status: 200,
      body: {
        data: subs.map((s) => ({
          object: s.object,
          callback_url: s.callbackUrl,
          active: s.active,
          fields: s.fields.map((name) => ({ name, version: ctx.spec.latestVersion })),
        })),
      },
    };
  }

  if (ctx.req.method === 'POST') {
    validateEndpointParams(ctx.spec, 'Application', 'subscriptions', 'POST', ctx.req.params);
    const object = asString(ctx.req.params.object);
    if (!object) throw missingParameter('object');
    if (!VALID_SUBSCRIPTION_OBJECTS.has(object.toLowerCase())) {
      // Observed on real API (December 2026): unsupported subscription object returns code 1 unknown error.
      throw internalError();
    }
    const callbackUrl = asString(ctx.req.params.callback_url);
    const existing = ctx.store.getSubscriptions(app.id, object)[0];
    const finalUrl = callbackUrl ?? existing?.callbackUrl;
    if (!finalUrl) throw missingCallbackUrlError();
    const verifyToken = asString(ctx.req.params.verify_token) ?? '';
    const fields = parseFieldList(ctx.req.params.fields);
    assertValidSubscriptionFields(object, fields);
    if (callbackUrl) {
      const check = await ctx.webhooks.verifyEndpoint(callbackUrl, verifyToken);
      if (!check.ok) {
        throw invalidParameter(`The URL couldn't be validated. Callback verification failed: ${check.error ?? 'unknown'}`, 'callback_url');
      }
    }
    ctx.store.putSubscription({
      appId: app.id,
      object,
      callbackUrl: finalUrl,
      verifyToken: verifyToken || existing?.verifyToken || '',
      fields: fields.length > 0 ? fields : existing?.fields ?? [],
      active: true,
      updatedAt: ctx.clock.nowMs(),
    });
    ctx.events.emit('subscription.updated', { appId: app.id, object, fields });
    return { status: 200, body: { success: true } };
  }

  if (ctx.req.method === 'DELETE') {
    const object = asString(ctx.req.params.object);
    if (!object) throw missingParameter('object');
    ctx.store.deleteSubscription(app.id, object);
    ctx.events.emit('subscription.deleted', { appId: app.id, object });
    return { status: 200, body: { success: true } };
  }

  throw invalidParameter(`Unsupported method ${ctx.req.method}`);
}

function handleSubscribedApps(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): { status: number; body: Record<string, unknown> } {
  const rawObjectId = pathParams.id ?? '';
  const obj = rawObjectId === 'me' ? resolveMeObject(ctx) : ctx.store.getObject(rawObjectId);
  if (!obj) {
    throw unknownObject(rawObjectId, ctx.req.method);
  }
  const objectId = obj.id;
  if (obj.type === 'Page' && ctx.token?.type !== 'page' && ctx.token?.type !== 'app' && !ctx.token?.scopes.includes('*')) {
    throw pageTokenRequired(2069032);
  }
  if (obj.type === 'WhatsAppBusinessAccount' && ctx.token?.type === 'page') {
    throw wabaSubscribedAppsDeniedError();
  }
  const appId = ctx.app?.id ?? ctx.token?.appId;

  if (ctx.req.method === 'GET') {
    const rows = ctx.store.getSubscribedApps(objectId);
    const data = rows.map((row) => {
      const app = ctx.store.getApp(row.appId);
      if (obj.type === 'WhatsAppBusinessAccount') {
        const appObj = ctx.store.getObject(row.appId);
        const link = typeof appObj?.fields.link === 'string' ? appObj.fields.link : 'https://example.invalid/app';
        return {
          whatsapp_business_api_data: {
            id: row.appId,
            link,
            name: app?.name ?? row.appId,
          },
          ...(row.overrideCallbackUri ? { override_callback_uri: row.overrideCallbackUri } : {}),
        };
      }
      return {
        id: row.appId,
        name: app?.name ?? row.appId,
        subscribed_fields: row.subscribedFields,
      };
    });
    return { status: 200, body: { data } };
  }

  if (ctx.req.method === 'POST') {
    if (!appId) throw missingPermission('valid app token');
    const validated = validateEndpointParams(ctx.spec, obj.type, 'subscribed_apps', 'POST', ctx.req.params);
    const fields = Array.isArray(validated?.subscribed_fields)
      ? validated.subscribed_fields.map((f) => String(f).trim()).filter(Boolean)
      : parseFieldList(ctx.req.params.subscribed_fields);
    if ((obj.type === 'Page' || obj.type === 'IGUser') && fields.length === 0) {
      throw missingParameter('subscribed_fields');
    }
    const override = asString(ctx.req.params.override_callback_uri);
    const verifyToken = asString(ctx.req.params.verify_token);
    ctx.store.putSubscribedApp({
      objectId,
      appId,
      subscribedFields: fields,
      ...(override ? { overrideCallbackUri: override } : {}),
      ...(verifyToken ? { verifyToken } : {}),
      updatedAt: ctx.clock.nowMs(),
    });
    ctx.events.emit('subscribed_apps.updated', { objectId, objectType: obj.type, appId, fields });
    return { status: 200, body: { success: true } };
  }

  if (ctx.req.method === 'DELETE') {
    ctx.store.deleteSubscribedApp(objectId, appId);
    ctx.events.emit('subscribed_apps.deleted', { objectId, appId });
    return { status: 200, body: { success: true } };
  }

  throw invalidParameter(`Unsupported method ${ctx.req.method}`);
}

function handlePicture(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  // docs: graph-api/reference/user/picture
  const rawId = pathParams.id ?? 'me';
  const obj = rawId === 'me' ? resolveMeObject(ctx) : ctx.store.getObject(rawId);
  if (!obj) {
    if (ctx.token?.type === 'app' && rawId === 'me') throw appTokenMeError();
    throw unknownObject(rawId);
  }
  const typeSizes: Record<string, number> = { small: 50, normal: 100, large: 200, square: 50 };
  const picType = asString(ctx.req.query.get('type') ?? ctx.req.params.type)?.toLowerCase() ?? 'square';
  const defaultSize = typeSizes[picType] ?? 50;
  const parseDim = (v: unknown) => {
    const n = Number.parseInt(String(v ?? ''), 10);
    return Number.isFinite(n) && n > 0 ? n : defaultSize;
  };
  const width = parseDim(ctx.req.query.get('width') ?? ctx.req.params.width);
  const height = parseDim(ctx.req.query.get('height') ?? ctx.req.params.height);
  const baseUrl = ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl;
  const storedPic = asString(obj.fields.picture) ?? asString(obj.fields.profile_pic);
  const isSilhouette = !storedPic;
  const url = storedPic
    ? (/^https?:\/\//i.test(storedPic) ? storedPic : `${baseUrl}${storedPic.startsWith('/') ? '' : '/'}${storedPic}`)
    : `${baseUrl}/_sim/media/${encodeURIComponent(obj.id)}-silhouette`;
  const redirectRaw = String(ctx.req.query.get('redirect') ?? ctx.req.params.redirect ?? 'true').toLowerCase();
  const redirect = redirectRaw !== '0' && redirectRaw !== 'false';
  if (!redirect) {
    return { status: 200, body: { data: { height, is_silhouette: isSilhouette, url, width } } };
  }
  return { status: 302, headers: { Location: url }, body: null, raw: Buffer.alloc(0), contentType: 'text/plain' };
}

function handleAppTestUsers(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): { status: number; body: Record<string, unknown> } {
  const appId = pathParams.appId ?? '';
  const app = ctx.store.getApp(appId);
  if (!app) throw unknownObject(appId);
  if (ctx.token?.type !== 'app' || ctx.token.appId !== app.id) {
    throw missingAccessToken(true);
  }
  const users = ctx.store.listConnected(app.id, 'test_users').map((u) => ({
    id: u.id,
    login_url: typeof u.fields.login_url === 'string' ? u.fields.login_url : '',
  }));
  return { status: 200, body: { data: users } };
}

const loginModule: SimModule = {
  name: 'login',
  routes: [
    {
      method: 'POST',
      pattern: '/app/uploads',
      handler: handleAppUploadsAlias,
    },
    {
      method: 'GET',
      pattern: '/:appId/accounts/test-users',
      match: (ctx, p) => nodeType(ctx, p.appId ?? '') === 'Application',
      handler: handleAppTestUsers,
    },
    {
      method: 'GET',
      pattern: '/me',
      handler: handleMe,
    },
    {
      method: 'GET',
      pattern: '/me/accounts',
      coverage: ['User/accounts'],
      handler: handleMeAccounts,
    },
    {
      method: 'GET',
      pattern: '/me/picture',
      coverage: ['User/picture', 'Page/picture'],
      handler: handlePicture,
    },
    {
      method: 'GET',
      pattern: '/:id/picture',
      match: (ctx, p) => {
        const t = nodeType(ctx, p.id ?? '');
        return t === 'User' || t === 'Page';
      },
      coverage: ['User/picture', 'Page/picture'],
      handler: handlePicture,
    },
    {
      method: 'GET',
      pattern: '/:appId/subscriptions',
      coverage: ['Application/subscriptions'],
      handler: handleAppSubscriptions,
    },
    {
      method: 'POST',
      pattern: '/:appId/subscriptions',
      coverage: ['Application/subscriptions'],
      handler: handleAppSubscriptions,
    },
    {
      method: 'DELETE',
      pattern: '/:appId/subscriptions',
      coverage: ['Application/subscriptions'],
      handler: handleAppSubscriptions,
    },
    {
      method: 'GET',
      pattern: '/:id/subscribed_apps',
      coverage: ['Page/subscribed_apps', 'IGUser/subscribed_apps', 'WhatsAppBusinessAccount/subscribed_apps'],
      handler: handleSubscribedApps,
    },
    {
      method: 'POST',
      pattern: '/:id/subscribed_apps',
      coverage: ['Page/subscribed_apps', 'IGUser/subscribed_apps', 'WhatsAppBusinessAccount/subscribed_apps'],
      handler: handleSubscribedApps,
    },
    {
      method: 'DELETE',
      pattern: '/:id/subscribed_apps',
      coverage: ['Page/subscribed_apps', 'IGUser/subscribed_apps', 'WhatsAppBusinessAccount/subscribed_apps'],
      handler: handleSubscribedApps,
    },
  ],
  hooks: {
    Application: {
      // Observed on real API: default Application fields include link.
      defaultFields: ['id', 'link', 'name'],
    },
  },
  control: buildLoginManageControlRoutes(),
  seed(ctx: SimContext): void {
    // Observed on real API: the owning app is subscribed to the seeded WABA by default.
    const app = ctx.store.listApps()[0];
    const waba = ctx.store.listObjects('WhatsAppBusinessAccount', 1)[0];
    if (app && waba && ctx.store.getSubscribedApps(waba.id).length === 0) {
      ctx.store.putSubscribedApp({
        objectId: waba.id,
        appId: app.id,
        subscribedFields: [],
        updatedAt: ctx.clock.nowMs(),
      });
    }
  },
};

export default loginModule;
