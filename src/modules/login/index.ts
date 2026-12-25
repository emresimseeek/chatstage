// Login, token, /me, /me/accounts, app subscriptions and node subscribed_apps module.
// docs: business-messaging/whatsapp/access-tokens.md
// docs: business-messaging/whatsapp/webhooks/create-webhook-endpoint.md
import { buildDebugTokenData } from '../../core/auth.ts';
import { invalidParameter, missingParameter, missingPermission, unknownObject } from '../../core/errors.ts';
import { parseFields } from '../../core/fields.ts';
import { paginate, parsePagingParams } from '../../core/paging.ts';
import type { RequestContext, SimModule } from '../../core/types.ts';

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

function handleOauthAccessToken(ctx: RequestContext): { status: number; body: Record<string, unknown> } {
  const grantType = asString(ctx.req.params.grant_type);
  const clientId = asString(ctx.req.params.client_id);
  const clientSecret = asString(ctx.req.params.client_secret);

  if (grantType === 'client_credentials') {
    if (!clientId) throw missingParameter('client_id');
    if (!clientSecret) throw missingParameter('client_secret');
    const app = ctx.store.getApp(clientId);
    if (!app || app.secret !== clientSecret) {
      throw invalidParameter('Invalid client_id or client_secret');
    }
    return {
      status: 200,
      body: {
        access_token: `${app.id}|${app.secret}`,
        token_type: 'bearer',
      },
    };
  }

  if (grantType === 'fb_exchange_token') {
    const exchangeToken = asString(ctx.req.params.fb_exchange_token);
    if (!clientId) throw missingParameter('client_id');
    if (!clientSecret) throw missingParameter('client_secret');
    if (!exchangeToken) throw missingParameter('fb_exchange_token');
    const app = ctx.store.getApp(clientId);
    if (!app || app.secret !== clientSecret) {
      throw invalidParameter('Invalid client_id or client_secret');
    }
    const existing = ctx.store.getToken(exchangeToken);
    if (!existing || !existing.isValid) {
      throw invalidParameter('Invalid fb_exchange_token');
    }
    const newToken = ctx.ids.nextOpaque('long-token');
    const expiresIn = 60 * 24 * 60 * 60;
    const now = ctx.clock.nowSeconds();
    ctx.store.putToken({
      token: newToken,
      appId: app.id,
      type: existing.type,
      userId: existing.userId,
      pageId: existing.pageId,
      scopes: existing.scopes,
      expiresAt: now + expiresIn,
      isValid: true,
      issuedAt: now,
    });
    return {
      status: 200,
      body: {
        access_token: newToken,
        token_type: 'bearer',
        expires_in: expiresIn,
      },
    };
  }

  const code = asString(ctx.req.params.code);
  if (code) {
    if (!clientId) throw missingParameter('client_id');
    if (!clientSecret) throw missingParameter('client_secret');
    const app = ctx.store.getApp(clientId);
    if (!app || app.secret !== clientSecret) {
      throw invalidParameter('Invalid client_id or client_secret');
    }
    const newToken = ctx.ids.nextOpaque('oauth-token');
    const user = ctx.store.listObjects('User', 1)[0];
    const now = ctx.clock.nowSeconds();
    const expiresIn = 60 * 60;
    ctx.store.putToken({
      token: newToken,
      appId: app.id,
      type: 'user',
      userId: user?.id,
      scopes: ['public_profile', 'pages_show_list', 'pages_messaging', 'whatsapp_business_management', 'whatsapp_business_messaging'],
      expiresAt: now + expiresIn,
      isValid: true,
      issuedAt: now,
    });
    return {
      status: 200,
      body: {
        access_token: newToken,
        token_type: 'bearer',
        expires_in: expiresIn,
      },
    };
  }

  throw invalidParameter('Unsupported or missing grant_type / code parameter', 'grant_type');
}

function handleDebugToken(ctx: RequestContext): { status: number; body: Record<string, unknown> } {
  const inputToken = asString(ctx.req.query.get('input_token') ?? ctx.req.params.input_token);
  if (!inputToken) {
    throw missingParameter('input_token');
  }
  return {
    status: 200,
    body: {
      data: buildDebugTokenData(inputToken, ctx.store, ctx.clock),
    },
  };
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
    } else {
      throw invalidParameter(`Tried accessing nonexisting field (${sel.name}) on node type (${obj.type})`, 'fields');
    }
  }
  return out;
}

function handleMe(ctx: RequestContext): { status: number; body: Record<string, unknown> } {
  const obj = resolveMeObject(ctx);
  if (!obj) {
    throw unknownObject('me');
  }
  return { status: 200, body: serializeMeFields(ctx, obj) };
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
    throw missingPermission('app access token required for subscriptions');
  }

  if (ctx.req.method === 'GET') {
    const subs = ctx.store.getSubscriptions(app.id);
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
    const object = asString(ctx.req.params.object);
    if (!object) throw missingParameter('object');
    const callbackUrl = asString(ctx.req.params.callback_url);
    const verifyToken = asString(ctx.req.params.verify_token) ?? '';
    const fields = parseFieldList(ctx.req.params.fields);
    if (callbackUrl) {
      const check = await ctx.webhooks.verifyEndpoint(callbackUrl, verifyToken);
      if (!check.ok) {
        throw invalidParameter(`The URL couldn't be validated. Callback verification failed: ${check.error ?? 'unknown'}`, 'callback_url');
      }
    }
    const existing = ctx.store.getSubscriptions(app.id, object)[0];
    const finalUrl = callbackUrl ?? existing?.callbackUrl;
    if (!finalUrl) throw missingParameter('callback_url');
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
  const objectId = pathParams.id ?? '';
  const obj = ctx.store.getObject(objectId);
  if (!obj) {
    throw unknownObject(objectId);
  }
  const appId = ctx.app?.id ?? ctx.token?.appId;

  if (ctx.req.method === 'GET') {
    const rows = ctx.store.getSubscribedApps(objectId);
    const data = rows.map((row) => {
      const app = ctx.store.getApp(row.appId);
      if (obj.type === 'WhatsAppBusinessAccount') {
        return {
          whatsapp_business_api_data: {
            id: row.appId,
            name: app?.name ?? row.appId,
            link: 'https://example.invalid/app',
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
    const fields = parseFieldList(ctx.req.params.subscribed_fields);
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

const loginModule: SimModule = {
  name: 'login',
  routes: [
    {
      method: 'GET',
      pattern: '/oauth/access_token',
      public: true,
      handler: handleOauthAccessToken,
    },
    {
      method: 'POST',
      pattern: '/oauth/access_token',
      public: true,
      handler: handleOauthAccessToken,
    },
    {
      method: 'GET',
      pattern: '/debug_token',
      handler: handleDebugToken,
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
};

export default loginModule;
