// Graph API router: /{version}/{node}[/{edge}], module routes first, then the generic spec engine.
import { assertScopes, resolveAuth } from './auth.ts';
import { handleBatchRequest, handleIdsLookup } from './batch.ts';
import {
  GraphError,
  invalidParameter,
  toErrorBody,
  unknownField,
  unknownObject,
  unsupportedRequest,
} from './errors.ts';
import { getNumericModifier, parseFields, type FieldSelection } from './fields.ts';
import { paginate, parsePagingParams } from './paging.ts';
import { unwrapListType } from './spec.ts';
import type {
  GraphObject,
  IncomingRequest,
  NodeHooks,
  OutgoingResponse,
  Params,
  RequestContext,
  Route,
  SimContext,
  SimModule,
} from './types.ts';
import { validateParams } from './validate.ts';

export interface CompiledRoute {
  route: Route;
  segments: string[];
  moduleName: string;
  order: number;
  literalCount: number;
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

function compareRouteSpecificity(a: CompiledRoute, b: CompiledRoute): number {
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

export class GraphRouter {
  readonly #sim: SimContext;
  readonly #routes: CompiledRoute[] = [];
  readonly #hooks = new Map<string, NodeHooks[]>();
  readonly simulatedEdges = new Set<string>();

  constructor(sim: SimContext, modules: readonly SimModule[]) {
    this.#sim = sim;
    let order = 0;
    for (const mod of modules) {
      for (const route of mod.routes ?? []) {
        const segments = route.pattern.split('/').filter((s) => s.length > 0);
        const literalCount = segments.filter((s) => !s.startsWith(':')).length;
        this.#routes.push({ route, segments, moduleName: mod.name, order: order++, literalCount });
        for (const edgeKey of route.coverage ?? []) {
          this.simulatedEdges.add(edgeKey);
        }
      }
      for (const [hookKey, hook] of Object.entries(mod.hooks ?? {})) {
        const list = this.#hooks.get(hookKey) ?? [];
        list.push(hook);
        this.#hooks.set(hookKey, list);
        if (hookKey.includes('/')) {
          this.simulatedEdges.add(hookKey);
        }
      }
    }
    this.#routes.sort(compareRouteSpecificity);
  }

  #getHooks(key: string): NodeHooks[] {
    return this.#hooks.get(key) ?? [];
  }

  async handle(req: IncomingRequest): Promise<OutgoingResponse> {
    const traceId = this.#sim.ids.nextTraceId();
    const responseHeaders: Record<string, string> = {};
    try {
      if (req.explicitVersion && !this.#sim.spec.isSupportedVersion(req.version)) {
        throw invalidParameter(
          `Unsupported Graph API version '${req.version}'. Supported range: ${this.#sim.spec.minVersion} to ${this.#sim.spec.latestVersion}`,
        );
      }

      const ctx: RequestContext = {
        ...this.#sim,
        req,
        token: null,
        app: null,
        traceId,
        responseHeaders,
        dispatchGraph: (sub) => this.handle(sub),
      };

      const faultRule = this.#sim.faults.matchRequest(req.path, req.segments[0]);
      if (faultRule) {
        if (faultRule.delayMs && faultRule.delayMs > 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, faultRule.delayMs));
        }
        if (faultRule.errorCode !== undefined || faultRule.httpStatus !== undefined) {
          throw this.#sim.faults.toGraphError(faultRule);
        }
      }

      // Root batch & multi-id lookup endpoints.
      if (req.segments.length === 0) {
        const auth = resolveAuth(req, this.#sim.store, this.#sim.clock, false);
        ctx.token = auth.token;
        ctx.app = auth.app;
        Object.assign(responseHeaders, this.#sim.usage.headers(auth.app?.id));
        if (req.method === 'POST' && req.params.batch !== undefined) {
          return this.#finalize(await handleBatchRequest(ctx), responseHeaders);
        }
        if (req.method === 'GET' && (req.query.has('ids') || typeof req.params.ids === 'string')) {
          return this.#finalize(await handleIdsLookup(ctx), responseHeaders);
        }
        throw unsupportedRequest(req.method, '/');
      }

      // Module routes take precedence over the generic engine, ordered by specificity.
      let softAuth: { token: typeof ctx.token; app: typeof ctx.app } | null = null;
      let softAuthTried = false;
      for (const entry of this.#routes) {
        if (entry.route.method !== '*' && entry.route.method !== req.method) continue;
        const matched = matchPattern(entry.route.pattern, req.segments);
        if (!matched) continue;
        if (entry.route.match) {
          if (!softAuthTried) {
            softAuthTried = true;
            try {
              softAuth = resolveAuth(req, this.#sim.store, this.#sim.clock, false);
            } catch {
              softAuth = { token: null, app: null };
            }
          }
          ctx.token = softAuth?.token ?? null;
          ctx.app = softAuth?.app ?? null;
          if (!entry.route.match(ctx, matched)) continue;
        }
        const auth = resolveAuth(req, this.#sim.store, this.#sim.clock, !entry.route.public);
        ctx.token = auth.token;
        ctx.app = auth.app;
        assertScopes(auth.token, entry.route.scopes);
        Object.assign(responseHeaders, this.#sim.usage.headers(auth.app?.id, req.segments[0]));
        const out = await entry.route.handler(ctx, matched);
        return this.#finalize(out, responseHeaders);
      }

      // Generic specification engine: require valid access token.
      const auth = resolveAuth(req, this.#sim.store, this.#sim.clock, true);
      ctx.token = auth.token;
      ctx.app = auth.app;
      const nodeId = req.segments[0] ?? '';
      const edgeName = req.segments[1];
      Object.assign(responseHeaders, this.#sim.usage.headers(auth.app?.id, nodeId));

      if (this.#sim.faults.isAccountRestricted(nodeId)) {
        throw new GraphError({
          status: 403,
          code: 1404163,
          type: 'OAuthException',
          message: `Account ${nodeId} is restricted`,
        });
      }

      if (req.segments.length === 1) {
        return this.#finalize(await this.#handleNode(ctx, nodeId), responseHeaders);
      }
      if (req.segments.length === 2 && edgeName) {
        return this.#finalize(await this.#handleEdge(ctx, nodeId, edgeName), responseHeaders);
      }
      throw unsupportedRequest(req.method, req.path);
    } catch (err) {
      if (err instanceof GraphError) {
        return this.#finalize({ status: err.status, body: toErrorBody(err, traceId) }, responseHeaders);
      }
      const message = err instanceof Error ? err.message : 'Unexpected simulator error';
      const fallback = new GraphError({ status: 500, code: 1, type: 'OAuthException', message });
      return this.#finalize({ status: 500, body: toErrorBody(fallback, traceId) }, responseHeaders);
    }
  }

  #finalize(res: OutgoingResponse, headers: Record<string, string>): OutgoingResponse {
    return {
      ...res,
      headers: { ...headers, ...(res.headers ?? {}) },
    };
  }

  #requireNode(id: string): GraphObject {
    const obj = this.#sim.store.getObject(id);
    if (!obj) {
      throw unknownObject(id);
    }
    return obj;
  }

  #handleNode(ctx: RequestContext, nodeId: string): OutgoingResponse {
    const obj = this.#requireNode(nodeId);
    const method = ctx.req.method;
    if (method === 'GET') {
      const api = this.#sim.spec.getNodeApi(obj.type, 'GET');
      if (api) {
        validateParams(api, ctx.req.params, this.#sim.spec);
      }
      const fieldsParam = ctx.req.query.get('fields') ?? (typeof ctx.req.params.fields === 'string' ? ctx.req.params.fields : undefined);
      const selections = parseFields(fieldsParam);
      return { status: 200, body: this.serializeObject(ctx, obj, selections) };
    }
    if (method === 'POST') {
      const api = this.#sim.spec.getNodeApi(obj.type, 'POST');
      let params: Params = api ? validateParams(api, ctx.req.params, this.#sim.spec) : { ...ctx.req.params };
      delete params.access_token;
      delete params.appsecret_proof;
      delete params.method;
      for (const hook of this.#getHooks(obj.type)) {
        if (hook.beforeUpdate) {
          params = hook.beforeUpdate(ctx, obj, params);
        }
      }
      const updated: GraphObject = {
        ...obj,
        fields: { ...obj.fields, ...params, id: obj.id },
        updated: this.#sim.clock.nowMs(),
      };
      this.#sim.store.putObject(updated);
      for (const hook of this.#getHooks(obj.type)) {
        hook.afterUpdate?.(ctx, updated);
      }
      this.#sim.events.emit('object.updated', { id: updated.id, type: updated.type });
      return { status: 200, body: { success: true } };
    }
    if (method === 'DELETE') {
      for (const hook of this.#getHooks(obj.type)) {
        hook.beforeDelete?.(ctx, obj);
      }
      this.#sim.store.deleteObject(obj.id, this.#sim.clock.nowMs());
      this.#sim.events.emit('object.deleted', { id: obj.id, type: obj.type });
      return { status: 200, body: { success: true } };
    }
    throw unsupportedRequest(method, nodeId);
  }

  #handleEdge(ctx: RequestContext, nodeId: string, edge: string): OutgoingResponse {
    const parent = this.#requireNode(nodeId);
    const method = ctx.req.method;
    const edgeSpec = this.#sim.spec.getEdge(parent.type, edge, method);
    if (!edgeSpec) {
      throw unsupportedRequest(method, `${nodeId}/${edge}`);
    }
    const validated = validateParams(edgeSpec, ctx.req.params, this.#sim.spec);
    const hookKey = `${parent.type}/${edge}`;

    if (method === 'GET') {
      const items = this.#sim.store.listConnected(parent.id, edge);
      const fieldsParam = ctx.req.query.get('fields') ?? (typeof ctx.req.params.fields === 'string' ? ctx.req.params.fields : undefined);
      const selections = parseFields(fieldsParam);
      const serialized = items.map((child) => this.serializeObject(ctx, child, selections));
      const pagingInput = parsePagingParams(ctx.req.query, ctx.req.params);
      const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
      const paged = paginate(serialized, pagingInput, baseUrl, ctx.req.query);
      return { status: 200, body: paged };
    }

    if (method === 'POST') {
      let params: Params = { ...validated };
      const returnType = edgeSpec.return && edgeSpec.return !== 'Object' ? edgeSpec.return : edge;
      for (const hook of [...this.#getHooks(hookKey), ...this.#getHooks(returnType)]) {
        if (hook.beforeCreate) {
          params = hook.beforeCreate(ctx, params);
        }
      }
      const newId = this.#sim.ids.nextId();
      const now = this.#sim.clock.nowMs();
      const obj: GraphObject = {
        id: newId,
        type: returnType,
        fields: { ...params, id: newId },
        created: now,
        updated: now,
        deleted: false,
      };
      this.#sim.store.putObject(obj);
      this.#sim.store.connect(parent.id, edge, obj.id);
      for (const hook of [...this.#getHooks(hookKey), ...this.#getHooks(returnType)]) {
        hook.afterCreate?.(ctx, obj);
      }
      this.#sim.events.emit('object.created', { id: obj.id, type: obj.type, parentId: parent.id, edge });
      return { status: 200, body: { id: obj.id } };
    }

    if (method === 'DELETE') {
      for (const hook of this.#getHooks(hookKey)) {
        hook.beforeDelete?.(ctx, parent);
      }
      return { status: 200, body: { success: true } };
    }

    throw unsupportedRequest(method, `${nodeId}/${edge}`);
  }

  serializeObject(ctx: RequestContext, obj: GraphObject, selections: readonly FieldSelection[]): Record<string, unknown> {
    if (selections.length === 0) {
      const defaults: Record<string, unknown> = { id: obj.id };
      if (typeof obj.fields.name === 'string') {
        defaults.name = obj.fields.name;
      }
      return defaults;
    }

    const out: Record<string, unknown> = {};
    const nodeHooks = this.#getHooks(obj.type);
    const objSpec = this.#sim.spec.getObject(obj.type);

    for (const sel of selections) {
      const computed = this.#readComputedField(nodeHooks, ctx, obj, sel.name);
      if (computed.found) {
        out[sel.name] = this.#expandValue(ctx, computed.value, sel);
        continue;
      }
      const fieldType = this.#sim.spec.getFieldType(obj.type, sel.name);
      const getEdge = this.#sim.spec.getEdge(obj.type, sel.name, 'GET');

      if (fieldType !== undefined) {
        out[sel.name] = this.#readSpecField(ctx, obj, sel, fieldType);
        continue;
      }
      if (getEdge) {
        out[sel.name] = this.#expandEdge(ctx, obj, sel);
        continue;
      }
      if (objSpec) {
        throw unknownField(sel.name, obj.type);
      }
      if (Object.hasOwn(obj.fields, sel.name)) {
        out[sel.name] = obj.fields[sel.name];
        continue;
      }
      throw unknownField(sel.name, obj.type);
    }

    // Graph API always includes `id` when present on the object unless omitted by caller?
    // Meta returns `id` alongside requested fields for nodes.
    if (!Object.hasOwn(out, 'id') && obj.id) {
      out.id = obj.id;
    }
    return out;
  }

  #readComputedField(
    hooks: readonly NodeHooks[],
    ctx: RequestContext,
    obj: GraphObject,
    fieldName: string,
  ): { found: boolean; value: unknown } {
    for (const hook of hooks) {
      const reader = hook.read?.[fieldName];
      if (reader) {
        return { found: true, value: reader(ctx, obj) };
      }
    }
    return { found: false, value: undefined };
  }

  #readSpecField(ctx: RequestContext, obj: GraphObject, sel: FieldSelection, fieldType: string): unknown {
    const raw = obj.fields[sel.name];
    if (sel.subfields && sel.subfields.length > 0) {
      const { inner } = unwrapListType(fieldType);
      if (typeof raw === 'string') {
        const linked = this.#sim.store.getObject(raw);
        if (linked && (inner === linked.type || this.#sim.spec.getObject(linked.type))) {
          return this.serializeObject(ctx, linked, sel.subfields);
        }
      }
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const rec = raw as Record<string, unknown>;
        if (typeof rec.id === 'string') {
          const linked = this.#sim.store.getObject(rec.id);
          if (linked) {
            return this.serializeObject(ctx, linked, sel.subfields);
          }
        }
        return this.#pickInlineSubfields(rec, sel.subfields);
      }
    }
    if (raw !== undefined) {
      return raw;
    }
    if (sel.name === 'created_time') return new Date(obj.created).toISOString().replace(/\.\d{3}Z$/, '+0000');
    if (sel.name === 'updated_time') return new Date(obj.updated).toISOString().replace(/\.\d{3}Z$/, '+0000');
    return undefined;
  }

  #pickInlineSubfields(rec: Record<string, unknown>, subfields: readonly FieldSelection[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const sub of subfields) {
      if (Object.hasOwn(rec, sub.name)) {
        out[sub.name] = rec[sub.name];
      }
    }
    return out;
  }

  #expandEdge(ctx: RequestContext, obj: GraphObject, sel: FieldSelection): unknown {
    const items = this.#sim.store.listConnected(obj.id, sel.name);
    const serialized = items.map((child) => this.serializeObject(ctx, child, sel.subfields ?? []));
    const limit = getNumericModifier(sel, 'limit');
    const afterMod = sel.modifiers.find((m) => m.name === 'after')?.args[0];
    const beforeMod = sel.modifiers.find((m) => m.name === 'before')?.args[0];
    return paginate(serialized, {
      limit,
      ...(afterMod ? { after: afterMod } : {}),
      ...(beforeMod ? { before: beforeMod } : {}),
    });
  }

  #expandValue(ctx: RequestContext, value: unknown, sel: FieldSelection): unknown {
    if (!sel.subfields || sel.subfields.length === 0) {
      return value;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const rec = value as Record<string, unknown>;
      if (typeof rec.id === 'string') {
        const linked = this.#sim.store.getObject(rec.id);
        if (linked) {
          return this.serializeObject(ctx, linked, sel.subfields);
        }
      }
      return this.#pickInlineSubfields(rec, sel.subfields);
    }
    return value;
  }
}
