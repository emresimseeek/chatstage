// Login mode detection, target IG account resolution and permission checks.
// docs: business-messaging/instagram-messaging/features/send-message.md
// docs: instagram-platform/instagram-api-with-instagram-login/messaging-api.md
// docs: instagram-platform/content-publishing.md
import { invalidToken, missingPermission, unknownObject } from '../../core/errors.ts';
import type { GraphObject, RequestContext, TokenRecord } from '../../core/types.ts';
import { igFacebookLoginOnly } from './errors.ts';
import { IG_SCOPES_FB, IG_SCOPES_IG_LOGIN, type IgLoginMode } from './types.ts';

export interface IgTarget {
  igUser: GraphObject;
  linkedPage: GraphObject | null;
  loginMode: IgLoginMode;
}

export function isInstagramHost(host: string): boolean {
  const normalized = host.split(':')[0]?.toLowerCase() ?? '';
  return normalized === 'graph.instagram.com' || normalized === 'api.instagram.com';
}

export function isInstagramLoginToken(token: TokenRecord | null): boolean {
  if (!token) return false;
  return token.scopes.some((s) => s.startsWith('instagram_business_'));
}

export function detectLoginMode(ctx: RequestContext): IgLoginMode {
  if (isInstagramHost(ctx.req.host) || isInstagramLoginToken(ctx.token)) {
    return 'instagram';
  }
  return 'facebook';
}

export function findLinkedPage(ctx: RequestContext, igUserId: string): GraphObject | null {
  const pages = ctx.store.listObjects('Page', 200);
  for (const page of pages) {
    if (page.fields.instagram_business_account === igUserId) {
      return page;
    }
    const connected = ctx.store.listConnected(page.id, 'instagram_accounts');
    if (connected.some((c) => c.id === igUserId)) {
      return page;
    }
  }
  return null;
}

export function findLinkedIgUser(ctx: RequestContext, page: GraphObject): GraphObject | null {
  const linkedId = page.fields.instagram_business_account;
  if (typeof linkedId === 'string') {
    const obj = ctx.store.getObject(linkedId);
    if (obj && obj.type === 'IGUser') return obj;
  }
  const connected = ctx.store.listConnected(page.id, 'instagram_accounts');
  return connected.find((c) => c.type === 'IGUser') ?? null;
}

export function resolvePrimaryIgUser(ctx: { store: RequestContext['store'] }): GraphObject | null {
  return ctx.store.listObjects('IGUser', 1)[0] ?? null;
}

export function resolveIgTarget(ctx: RequestContext, rawId: string): IgTarget {
  const loginMode = detectLoginMode(ctx);
  if (rawId === 'me') {
    if (ctx.token?.type === 'page' && ctx.token.pageId) {
      const page = ctx.store.getObject(ctx.token.pageId);
      const igUser = page ? findLinkedIgUser(ctx, page) : null;
      if (page && igUser) {
        return { igUser, linkedPage: page, loginMode };
      }
    }
    const fallback = resolvePrimaryIgUser(ctx);
    if (!fallback) throw unknownObject('me');
    return {
      igUser: fallback,
      linkedPage: findLinkedPage(ctx, fallback.id),
      loginMode,
    };
  }

  const obj = ctx.store.getObject(rawId);
  if (!obj) throw unknownObject(rawId);

  if (obj.type === 'IGUser') {
    return {
      igUser: obj,
      linkedPage: findLinkedPage(ctx, obj.id),
      loginMode,
    };
  }
  if (obj.type === 'Page') {
    const igUser = findLinkedIgUser(ctx, obj);
    if (!igUser) throw unknownObject(rawId);
    return { igUser, linkedPage: obj, loginMode };
  }
  throw unknownObject(rawId);
}

export function assertIgPermission(
  ctx: RequestContext,
  loginMode: IgLoginMode,
  fbScope: string,
  igScope: string,
): void {
  const token = ctx.token;
  if (!token) {
    throw invalidToken('An active access token is required.');
  }
  if (token.type === 'app' || token.scopes.includes('*')) {
    return;
  }
  if (loginMode === 'instagram') {
    if (token.scopes.includes(igScope) || token.scopes.includes(fbScope)) {
      // Allow FB scopes only when explicitly on non-IG host? Keep strict on IG login token.
      if (token.scopes.includes(igScope)) return;
      if (isInstagramLoginToken(token)) {
        throw missingPermission(igScope);
      }
      return;
    }
    throw missingPermission(igScope);
  }
  if (!token.scopes.includes(fbScope)) {
    throw missingPermission(fbScope);
  }
}

export function assertBasicScope(ctx: RequestContext, loginMode: IgLoginMode): void {
  assertIgPermission(ctx, loginMode, IG_SCOPES_FB.basic, IG_SCOPES_IG_LOGIN.basic);
}

export function assertMessagesScope(ctx: RequestContext, loginMode: IgLoginMode): void {
  assertIgPermission(ctx, loginMode, IG_SCOPES_FB.messages, IG_SCOPES_IG_LOGIN.messages);
}

export function assertCommentsScope(ctx: RequestContext, loginMode: IgLoginMode): void {
  assertIgPermission(ctx, loginMode, IG_SCOPES_FB.comments, IG_SCOPES_IG_LOGIN.comments);
}

export function assertPublishScope(ctx: RequestContext, loginMode: IgLoginMode): void {
  assertIgPermission(ctx, loginMode, IG_SCOPES_FB.publish, IG_SCOPES_IG_LOGIN.publish);
}

export function assertInsightsScope(ctx: RequestContext, loginMode: IgLoginMode): void {
  assertIgPermission(ctx, loginMode, IG_SCOPES_FB.insights, IG_SCOPES_IG_LOGIN.insights);
}

export function assertFacebookLoginOnly(ctx: RequestContext, feature: string): void {
  if (detectLoginMode(ctx) === 'instagram') {
    throw igFacebookLoginOnly(feature);
  }
}

export function isIgNodeOrPageWithIg(ctx: RequestContext, id: string): boolean {
  if (id === 'me') {
    return isInstagramHost(ctx.req.host) || isInstagramLoginToken(ctx.token);
  }
  const obj = ctx.store.getObject(id);
  if (!obj) return false;
  if (obj.type === 'IGUser') return true;
  if (obj.type === 'Page') return findLinkedIgUser(ctx, obj) !== null;
  return false;
}
