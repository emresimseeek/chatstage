// Graph API router: /{version}/{node}[/{edge}], module routes first, then the generic spec engine.
import { assertScopes, resolveAuth } from './auth.ts';
import { handleBatchRequest, handleIdsLookup } from './batch.ts';
import {
  adAccountPermissionError,
  appTokenMeError,
  GraphError,
  internalError,
  toErrorBody,
  unknownField,
  unknownObject,
  unknownPath,
  unsupportedRequest,
} from './errors.ts';
import { buildNestedEdgeRequest, formatFieldSelections, getNumericModifier, parseFields, tryGetNumericModifier, type FieldSelection } from './fields.ts';
import { applyErrorHeaders, buildBaseGraphHeaders } from './headers.ts';
import { paginate, parsePagingParams } from './paging.ts';
import { assertNodeEdgePermission } from './permissions.ts';
import { applyFilterClauses, applySortClauses, getSpecFieldSet, isInvalidVersionSegment, isSuppressHttpCode, parseFilteringParam, parseSortParam } from './query.ts';
import {
  collectSimulatedEdges, compareRouteSpecificity, isEdgeSimulated, matchPattern, nodeType, type CompiledRoute,
} from './route-match.ts';
import { unwrapListType } from './spec.ts';
import type { GraphObject, IncomingRequest, NodeHooks, OutgoingResponse, Params, RequestContext, SimContext, SimModule } from './types.ts';
import { isValidateOnly, validateParams } from './validate.ts';
export { collectSimulatedEdges, isEdgeSimulated, matchPattern, nodeType, type CompiledRoute };

export class GraphRouter {
  readonly #sim: SimContext;
  readonly #routes: CompiledRoute[] = [];
  readonly #hooks = new Map<string, NodeHooks[]>();
  readonly simulatedEdges = new Set<string>();

  constructor(sim: SimContext, modules: readonly SimModule[]) {
    this.#sim = sim;
    this.simulatedEdges = collectSimulatedEdges(modules);
    let order = 0;
    for (const mod of modules) {
      for (const route of mod.routes ?? []) {
        const segments = route.pattern.split('/').filter((s) => s.length > 0);
        this.#routes.push({ route, segments, moduleName: mod.name, order: order++, literalCount: segments.filter((s) => !s.startsWith(':')).length });
      }
      for (const [hookKey, hook] of Object.entries(mod.hooks ?? {})) {
        const list = this.#hooks.get(hookKey) ?? [];
        list.push(hook);
        this.#hooks.set(hookKey, list);
      }
    }
    this.#routes.sort(compareRouteSpecificity);
  }

  #getHooks(key: string): NodeHooks[] {
    return this.#hooks.get(key) ?? [];
  }

  async handle(req: IncomingRequest): Promise<OutgoingResponse> {
    const started = performance.now();
    const traceId = this.#sim.ids.nextTraceId();
    const responseHeaders: Record<string, string> = buildBaseGraphHeaders(req, traceId);
    let appIdForUsage: string | undefined;
    let ctx: RequestContext | null = null;
    const done = (res: OutgoingResponse): OutgoingResponse => {
      const hook = this.#sim.onGraphCall;
      if (hook && ctx) {
        const snapshot = { req, res, durationMs: performance.now() - started, at: this.#sim.clock.nowMs(), token: ctx.token, app: ctx.app };
        queueMicrotask(() => { try { hook(snapshot); } catch (e) { console.error(`[chatstage] onGraphCall error: ${e instanceof Error ? e.message : String(e)}`); } });
      }
      return res;
    };
    try {
      if (req.explicitVersion && this.#sim.spec.isFutureVersion(req.version)) {
        const suffix = req.segments.length > 0 ? `/${req.segments.join('/')}` : `/${req.version}`;
        throw unknownPath(suffix);
      }
      if (!req.explicitVersion && req.segments.length >= 2 && isInvalidVersionSegment(req.segments[0] ?? '', true) && !this.#sim.store.getObject(req.segments[0] ?? '')) {
        throw unknownPath(`/${req.segments.slice(1).join('/')}`);
      }

      ctx = {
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
        Object.assign(responseHeaders, this.#sim.usage.headers(auth.app?.id, undefined, undefined, undefined, { enforce: true }));
        if (req.method === 'POST' && req.params.batch !== undefined) {
          return this.#finalize(await handleBatchRequest(ctx), responseHeaders, req);
        }
        if (req.method === 'GET' && (req.query.has('ids') || typeof req.params.ids === 'string')) {
          return this.#finalize(await handleIdsLookup(ctx), responseHeaders, req);
        }
        throw unsupportedRequest(req.method, '/');
      }

      const moduleResponse = await this.#tryModuleRoutes(ctx, req, responseHeaders);
      if (moduleResponse) return done(moduleResponse);

      // Generic specification engine: require valid access token.
      const auth = resolveAuth(req, this.#sim.store, this.#sim.clock, true);
      ctx.token = auth.token; ctx.app = auth.app; appIdForUsage = auth.app?.id;
      const nodeId = req.segments[0] ?? ''; const edgeName = req.segments[1];
      const targetObj = this.#sim.store.getObject(nodeId);
      const usageOpts = this.#sim.usage.routeOptions(this.#sim.store, nodeId, edgeName, targetObj?.type);
      Object.assign(responseHeaders, this.#sim.usage.headers(auth.app?.id, nodeId, usageOpts.useCaseType, targetObj?.type, usageOpts));
      if (this.#sim.faults.isAccountRestricted(nodeId)) throw new GraphError({ status: 403, code: 1404163, type: 'OAuthException', message: `Account ${nodeId} is restricted` });

      if (req.segments.length === 1) return done(this.#finalize(await this.#handleNode(ctx, this.#resolveMeId(ctx, nodeId)), responseHeaders, req));
      if (req.segments.length === 2 && edgeName) return done(this.#finalize(await this.#handleEdge(ctx, this.#resolveMeId(ctx, nodeId), edgeName), responseHeaders, req));
      throw unknownPath(`/${req.segments.slice(1).join('/')}`);
    } catch (err) {
      if (err instanceof GraphError) {
      const attached = (err as GraphError & { responseHeaders?: Record<string, string> }).responseHeaders;
      if (attached) Object.assign(responseHeaders, attached);
        applyErrorHeaders(responseHeaders, err);
        if (!responseHeaders['X-App-Usage'] && err.code !== 104 && err.code !== 190 && err.code < 130000) {
          Object.assign(responseHeaders, this.#sim.usage.headers(appIdForUsage));
        } else if (!responseHeaders['X-App-Usage'] && err.code === 190 && err.message.includes('Page Access Token')) {
          Object.assign(responseHeaders, this.#sim.usage.headers(appIdForUsage));
        }
        return done(this.#finalize({ status: err.status, body: toErrorBody(err, traceId) }, responseHeaders, req));
      }
      const cause = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      console.error(`[chatstage] unhandled error on ${req.method} ${req.path} (${traceId}): ${cause}`);
      const fallback = internalError();
      applyErrorHeaders(responseHeaders, fallback);
      return this.#finalize({ status: 500, body: toErrorBody(fallback, traceId) }, responseHeaders, req);
    }
  }

  async #tryModuleRoutes(
    ctx: RequestContext,
    req: IncomingRequest,
    responseHeaders: Record<string, string>,
  ): Promise<OutgoingResponse | null> {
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
      let auth: { token: typeof ctx.token; app: typeof ctx.app } = { token: null, app: null };
      if (entry.route.public) {
        try {
          auth = resolveAuth(req, this.#sim.store, this.#sim.clock, false);
        } catch {
          auth = { token: null, app: null };
        }
      } else {
        auth = resolveAuth(req, this.#sim.store, this.#sim.clock, true);
      }
      ctx.token = auth.token;
      ctx.app = auth.app;
      assertScopes(auth.token, entry.route.scopes);
      const targetId = req.segments[0];
      const targetObj = targetId ? this.#sim.store.getObject(targetId) : undefined;
      if (!entry.route.public && ctx.token && targetObj) {
        assertNodeEdgePermission(ctx, targetObj, req.segments[1], req.method);
      }
      const usageOpts = this.#sim.usage.routeOptions(this.#sim.store, targetId, req.segments[1], targetObj?.type);
      Object.assign(responseHeaders, this.#sim.usage.headers(auth.app?.id, targetId, usageOpts.useCaseType, targetObj?.type, usageOpts));
      return this.#finalize(await entry.route.handler(ctx, matched), responseHeaders, req);
    }
    return null;
  }

  #finalize(res: OutgoingResponse, headers: Record<string, string>, req: IncomingRequest): OutgoingResponse {
    const status = res.status >= 400 && isSuppressHttpCode(req) ? 200 : res.status;
    return { ...res, status, headers: { ...headers, ...(res.headers ?? {}) } };
  }

  #resolveMeId(ctx: RequestContext, nodeId: string): string {
    if (nodeId !== 'me') return nodeId;
    if (ctx.token?.type === 'app') throw appTokenMeError();
    if (ctx.token?.type === 'page' && ctx.token.pageId) return ctx.token.pageId;
    return ctx.token?.userId ?? nodeId;
  }

  #requireNode(id: string, method = 'GET'): GraphObject {
    const obj = this.#sim.store.getObject(id);
    if (obj) return obj;
    if (method === 'GET' && /^act_\d+$/.test(id)) throw adAccountPermissionError();
    throw unknownObject(id, method);
  }

  async #handleNode(ctx: RequestContext, nodeId: string): Promise<OutgoingResponse> {
    const method = ctx.req.method;
    const obj = this.#requireNode(nodeId, method);
    if (method === 'GET') {
      assertNodeEdgePermission(ctx, obj, undefined, method);
      const api = this.#sim.spec.getNodeApi(obj.type, 'GET');
      if (api) {
        validateParams(api, ctx.req.params, this.#sim.spec);
      }
      const fieldsParam = ctx.req.query.get('fields') ?? (typeof ctx.req.params.fields === 'string' ? ctx.req.params.fields : undefined);
      const selections = parseFields(fieldsParam);
      const fieldNames = selections.map((s) => s.name);
      for (const hook of this.#getHooks(obj.type)) {
        hook.beforeRead?.(ctx, obj, fieldNames);
      }
      return { status: 200, body: await this.serializeObject(ctx, obj, selections) };
    }
    if (method === 'POST') {
      const api = this.#sim.spec.getNodeApi(obj.type, 'POST');
      let params: Params = api ? validateParams(api, ctx.req.params, this.#sim.spec) : { ...ctx.req.params };
      delete params.access_token;
      delete params.appsecret_proof;
      delete params.method;
      for (const hook of this.#getHooks(obj.type)) {
        if (hook.beforeUpdate) {
          params = await hook.beforeUpdate(ctx, obj, params);
        }
      }
      if (isValidateOnly(params)) {
        return { status: 200, body: { success: true } };
      }
      delete params.execution_options;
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

  async #handleEdge(ctx: RequestContext, nodeId: string, edge: string): Promise<OutgoingResponse> {
    const method = ctx.req.method;
    const parent = this.#requireNode(nodeId, method);
    assertNodeEdgePermission(ctx, parent, edge, method);
    const edgeSpec = this.#sim.spec.getEdge(parent.type, edge, method);
    if (!edgeSpec) {
      if (this.#sim.spec.hasEdgeAnywhere(edge)) {
        if (method === 'GET') throw unknownField(edge, parent.type);
        throw unsupportedRequest(method, ctx.req.segments[0] ?? nodeId);
      }
      const hasAnyEdge = this.#sim.spec.getObject(parent.type)?.apis.some((a) => a.endpoint === edge) ?? false;
      if (!hasAnyEdge) throw unknownPath(`/${edge}`);
      throw unsupportedRequest(method, `${nodeId}/${edge}`);
    }
    const validated = validateParams(edgeSpec, ctx.req.params, this.#sim.spec);
    const hookKey = `${parent.type}/${edge}`;

    if (method === 'GET') {
      const allowedFields = getSpecFieldSet(this.#sim.spec, edgeSpec.return);
      const filters = parseFilteringParam(ctx.req.query.get('filtering') ?? ctx.req.params.filtering, allowedFields);
      const sort = parseSortParam(ctx.req.query.get('sort') ?? ctx.req.params.sort, allowedFields);
      const items = this.#sim.store.listConnected(parent.id, edge);
      const fieldsParam = ctx.req.query.get('fields') ?? (typeof ctx.req.params.fields === 'string' ? ctx.req.params.fields : undefined);
      const selections = parseFields(fieldsParam);
      const fieldNames = selections.map((s) => s.name);
      for (const hook of this.#getHooks(hookKey)) hook.beforeRead?.(ctx, parent, fieldNames);
      let serialized = await Promise.all(
        items.map((child) => {
          for (const hook of this.#getHooks(child.type)) hook.beforeRead?.(ctx, child, fieldNames);
          return this.serializeObject(ctx, child, selections);
        }),
      );
      serialized = applySortClauses(applyFilterClauses(serialized, filters), sort);
      const pagingInput = parsePagingParams(ctx.req.query, ctx.req.params);
      const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
      return { status: 200, body: paginate(serialized, pagingInput, baseUrl, ctx.req.query) };
    }

    if (method === 'POST') {
      let params: Params = { ...validated };
      const returnType = edgeSpec.return && edgeSpec.return !== 'Object' ? edgeSpec.return : edge;
      for (const hook of [...this.#getHooks(hookKey), ...this.#getHooks(returnType)]) {
        if (hook.beforeCreate) {
          params = hook.beforeCreate(ctx, params);
        }
      }
      if (isValidateOnly(params)) {
        return { status: 200, body: { success: true } };
      }
      delete params.execution_options;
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
      let customResponse: Record<string, unknown> | undefined;
      for (const hook of [...this.#getHooks(hookKey), ...this.#getHooks(returnType)]) {
        const res = hook.afterCreate?.(ctx, obj);
        if (res && typeof res === 'object' && !Array.isArray(res)) {
          customResponse = res;
        }
      }
      this.#sim.events.emit('object.created', { id: obj.id, type: obj.type, parentId: parent.id, edge });
      return { status: 200, body: customResponse ?? { id: obj.id } };
    }

    if (method === 'DELETE') {
      for (const hook of this.#getHooks(hookKey)) {
        hook.beforeDelete?.(ctx, parent);
      }
      return { status: 200, body: { success: true } };
    }

    throw unsupportedRequest(method, `${nodeId}/${edge}`);
  }

  async serializeObject(
    ctx: RequestContext,
    obj: GraphObject,
    selections: readonly FieldSelection[],
    isNested = false,
  ): Promise<Record<string, unknown>> {
    if (selections.length === 0) {
      const nodeHooks = this.#getHooks(obj.type);
      const defaultHook = nodeHooks.find((h) => h.defaultFields && h.defaultFields.length > 0);
      if (defaultHook?.defaultFields) {
        return this.serializeObject(
          ctx,
          obj,
          defaultHook.defaultFields.map((name) => ({ name, modifiers: [] })),
        );
      }
      const defaults: Record<string, unknown> = { id: obj.id };
      if (typeof obj.fields.name === 'string') {
        defaults.name = obj.fields.name;
      }
      return defaults;
    }

    const out: Record<string, unknown> = {};
    const nodeHooks = this.#getHooks(obj.type);
    const objSpec = this.#sim.spec.getObject(obj.type);
    // Observed on real API: top-level nodes reject unknown fields even alongside known ones (except WABA multi-field lists); edge sub-selections ignore unknowns.
    const ignoreUnknown = isNested || (obj.type === 'WhatsAppBusinessAccount' && selections.length > 1);

    for (const sel of selections) {
      const computed = this.#readComputedField(nodeHooks, ctx, obj, sel.name);
      if (computed.found) {
        const val = await this.#expandValue(ctx, computed.value, sel, isNested);
        if (val !== undefined && val !== null && val !== '') out[sel.name] = val;
        continue;
      }
      const fieldType = this.#sim.spec.getFieldType(obj.type, sel.name);
      const getEdge = this.#sim.spec.getEdge(obj.type, sel.name, 'GET');

      if (fieldType !== undefined) {
        const val = await this.#readSpecField(ctx, obj, sel, fieldType, isNested);
        if (val !== undefined && val !== null && val !== '') out[sel.name] = val;
        continue;
      }
      if (getEdge) {
        const expanded = await this.#expandEdge(ctx, obj, sel);
        if (expanded !== undefined) out[sel.name] = expanded;
        continue;
      }
      if (!objSpec && Object.hasOwn(obj.fields, sel.name)) {
        const val = obj.fields[sel.name];
        if (val !== undefined && val !== null && val !== '') out[sel.name] = val;
        continue;
      }
      if (ignoreUnknown) continue;
      throw unknownField(sel.name, obj.type);
    }

    if (!Object.hasOwn(out, 'id') && obj.id) out.id = obj.id;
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

  async #expandObjectRef(
    ctx: RequestContext,
    rec: Record<string, unknown>,
    subfields: readonly FieldSelection[],
    isNested: boolean,
  ): Promise<unknown> {
    if (typeof rec.id === 'string') {
      const linked = this.#sim.store.getObject(rec.id);
      if (linked) return this.serializeObject(ctx, linked, subfields, true);
    }
    const out: Record<string, unknown> = {};
    for (const sub of subfields) {
      if (Object.hasOwn(rec, sub.name)) {
        out[sub.name] = rec[sub.name];
      } else if (!isNested) {
        throw unknownField(sub.name);
      }
    }
    return out;
  }

  async #readSpecField(ctx: RequestContext, obj: GraphObject, sel: FieldSelection, fieldType: string, isNested: boolean): Promise<unknown> {
    const raw = obj.fields[sel.name];
    if (sel.subfields && sel.subfields.length > 0) {
      const { inner } = unwrapListType(fieldType);
      if (typeof raw === 'string') {
        const linked = this.#sim.store.getObject(raw);
        if (linked && (inner === linked.type || this.#sim.spec.getObject(linked.type))) return this.serializeObject(ctx, linked, sel.subfields, true);
      }
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) return this.#expandObjectRef(ctx, raw as Record<string, unknown>, sel.subfields, isNested);
      if (!isNested && sel.subfields[0]) throw unknownField(sel.subfields[0].name);
    }
    if (raw !== undefined) return raw;
    if (sel.name === 'created_time') return new Date(obj.created).toISOString().replace(/\.\d{3}Z$/, '+0000');
    if (sel.name === 'updated_time') return new Date(obj.updated).toISOString().replace(/\.\d{3}Z$/, '+0000');
    return undefined;
  }

  async #expandEdge(ctx: RequestContext, obj: GraphObject, sel: FieldSelection): Promise<unknown> {
    const limitRes = tryGetNumericModifier(sel, 'limit');
    // Observed on real API: unreadable modifier (e.g. `.limit(x)`) omits the edge rather than returning 400.
    if (!limitRes.valid) return undefined;
    const subReq = buildNestedEdgeRequest(ctx, obj, sel);
    const subCtx: RequestContext = { ...ctx, req: subReq, responseHeaders: {} };
    const routed = await this.#tryModuleRoutes(subCtx, subReq, {});
    if (routed) return routed.body;
    const items = this.#sim.store.listConnected(obj.id, sel.name);
    const serialized = await Promise.all(items.map((child) => this.serializeObject(ctx, child, sel.subfields ?? [], true)));
    const limit = limitRes.value ?? getNumericModifier(sel, 'limit');
    const afterMod = sel.modifiers.find((m) => m.name === 'after')?.args[0];
    const beforeMod = sel.modifiers.find((m) => m.name === 'before')?.args[0];
    const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${subReq.path}`;
    const edgeQuery = new URLSearchParams(subReq.query);
    if (sel.subfields?.length) edgeQuery.set('fields', formatFieldSelections(sel.subfields));
    return paginate(serialized, { limit, ...(afterMod ? { after: afterMod } : {}), ...(beforeMod ? { before: beforeMod } : {}) }, baseUrl, edgeQuery);
  }

  async #expandValue(ctx: RequestContext, value: unknown, sel: FieldSelection, isNested: boolean): Promise<unknown> {
    if (!sel.subfields || sel.subfields.length === 0) return value;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return this.#expandObjectRef(ctx, value as Record<string, unknown>, sel.subfields, isNested);
    }
    return value;
  }
}
