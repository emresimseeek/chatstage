// Route matching helpers, specificity sorting and nodeType lookup (including `me` resolution).
import type { RequestContext, Route, SimModule } from './types.ts';

export interface CompiledRoute {
  route: Route;
  segments: string[];
  moduleName: string;
  order: number;
  literalCount: number;
}

export function matchPattern(pattern: string, segments: readonly string[]): Record<string, string> | null {
  const pat = pattern.split('/').filter((s) => s.length > 0);
  if (pat.length !== segments.length) {
    return null;
  }
  const params: Record<string, string> = {};
  for (let i = 0; i < pat.length; i += 1) {
    const p = pat[i];
    const s = segments[i];
    if (p === undefined || s === undefined) return null;
    if (p.startsWith(':')) {
      params[p.slice(1)] = s;
    } else if (p !== s) {
      return null;
    }
  }
  return params;
}

export function compareRouteSpecificity(a: CompiledRoute, b: CompiledRoute): number {
  const len = Math.max(a.segments.length, b.segments.length);
  for (let i = 0; i < len; i += 1) {
    const sa = a.segments[i];
    const sb = b.segments[i];
    const aLit = sa !== undefined && !sa.startsWith(':');
    const bLit = sb !== undefined && !sb.startsWith(':');
    if (aLit !== bLit) return aLit ? -1 : 1;
  }
  if (a.literalCount !== b.literalCount) return b.literalCount - a.literalCount;
  return a.order - b.order;
}

/** Resolves a node id (including `me` by token type and host) and returns its specification type name. */
export function nodeType(ctx: RequestContext, id: string): string | undefined {
  let targetId = id;
  if (id === 'me') {
    const isIgHost = ctx.req.host === 'graph.instagram.com';
    const token = ctx.token;
    if (!token) return undefined;
    if (isIgHost || token.type === 'instagram_user') {
      if (token.pageId) {
        const page = ctx.store.getObject(token.pageId);
        const linked = page?.fields.instagram_business_account;
        if (typeof linked === 'string') return ctx.store.getObject(linked)?.type ?? 'IGUser';
      }
      if (token.userId) {
        const u = ctx.store.getObject(token.userId);
        if (u?.type === 'IGUser') return 'IGUser';
        const pages = ctx.store.listConnected(token.userId, 'accounts');
        const ig = pages[0]?.fields.instagram_business_account;
        if (typeof ig === 'string') return ctx.store.getObject(ig)?.type ?? 'IGUser';
      }
      return undefined;
    }
    if (token.type === 'page' && token.pageId) {
      targetId = token.pageId;
    } else if (token.userId) {
      targetId = token.userId;
    } else {
      return undefined;
    }
  }
  return ctx.store.getObject(targetId)?.type;
}

export function collectSimulatedEdges(modules: readonly SimModule[]): Set<string> {
  const simulated = new Set<string>();
  for (const mod of modules) {
    for (const route of mod.routes ?? []) {
      for (const edgeKey of route.coverage ?? []) {
        simulated.add(`${route.method} ${edgeKey}`);
      }
    }
    for (const [hookKey, hook] of Object.entries(mod.hooks ?? {})) {
      if (!hookKey.includes('/')) continue;
      if (hook.beforeRead) simulated.add(`GET ${hookKey}`);
      if (hook.beforeCreate || hook.afterCreate || hook.beforeUpdate || hook.afterUpdate) {
        simulated.add(`POST ${hookKey}`);
      }
      if (hook.beforeDelete) simulated.add(`DELETE ${hookKey}`);
    }
  }
  return simulated;
}

export function isEdgeSimulated(
  simulated: ReadonlySet<string>,
  objectType: string,
  method: string,
  endpoint: string,
): boolean {
  const key = `${objectType}/${endpoint}`;
  return simulated.has(`${method.toUpperCase()} ${key}`) || simulated.has(`* ${key}`);
}
