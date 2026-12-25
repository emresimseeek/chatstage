// Graph API batch requests, multi-object `ids=` lookup and `method=` override support.
import { batchException, GraphError, idsDeprecatedError, invalidParameter, toErrorBody } from './errors.ts';
import type { IncomingRequest, OutgoingResponse, Params, RequestContext } from './types.ts';

interface BatchItemInput {
  method?: string;
  relative_url?: string;
  body?: string;
  name?: string;
  depends_on?: string;
  omit_response_on_success?: boolean;
  headers?: Record<string, string>;
}

interface BatchItemOutput {
  code: number;
  headers: Array<{ name: string; value: string }>;
  body: string;
}

function getJsonPath(obj: unknown, pathExpr: string): unknown {
  const cleaned = pathExpr.replace(/^\$\.?/, '');
  if (cleaned === '') return obj;
  let current: unknown = obj;
  for (const part of cleaned.split('.')) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current) && /^\d+$/.test(part)) {
      current = current[Number.parseInt(part, 10)];
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return current;
}

function resolveBatchPlaceholders(value: string, namedResults: Map<string, unknown>): string {
  return value.replace(/\{result=([^:}]+):([^}]+)\}/g, (_match, refName: string, jsonPath: string) => {
    const resolved = getJsonPath(namedResults.get(refName), jsonPath);
    return resolved === undefined || resolved === null ? '' : String(resolved);
  });
}

function parseBatchItem(
  item: BatchItemInput,
  parent: IncomingRequest,
  namedResults: Map<string, unknown>,
  latestVersion: string,
): IncomingRequest {
  if (!item.relative_url || typeof item.relative_url !== 'string') {
    throw invalidParameter('Each batch item must include relative_url', 'batch');
  }
  const relUrl = resolveBatchPlaceholders(item.relative_url, namedResults);
  const url = new URL(relUrl.startsWith('/') ? relUrl : `/${relUrl}`, `${parent.isHttps ? 'https' : 'http'}://${parent.host}`);
  const rawMethod = (item.method ?? 'GET').toUpperCase();
  const bodyParams: Params = {};
  if (typeof item.body === 'string' && item.body.length > 0) {
    const resolvedBody = resolveBatchPlaceholders(item.body, namedResults);
    const sp = new URLSearchParams(resolvedBody);
    for (const [k, v] of sp.entries()) {
      bodyParams[k] = v;
    }
  }
  const mergedParams: Params = {};
  for (const [k, v] of url.searchParams.entries()) {
    mergedParams[k] = v;
  }
  Object.assign(mergedParams, bodyParams);

  const override = mergedParams.method;
  const method =
    typeof override === 'string' && ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(override.toUpperCase())
      ? override.toUpperCase()
      : rawMethod;

  const parts = url.pathname.split('/').filter((s) => s.length > 0);
  const first = parts[0];
  const hasVer = Boolean(first && /^v\d+\.\d+$/.test(first));
  const version = hasVer && first ? first : parent.version || latestVersion;
  const segments = (hasVer ? parts.slice(1) : parts).map((s) => decodeURIComponent(s));

  const headers: Record<string, string> = { ...parent.headers };
  if (item.headers) {
    for (const [k, v] of Object.entries(item.headers)) {
      headers[k.toLowerCase()] = v;
    }
  }
  // Inherit access_token if the batch item does not provide its own.
  if (!url.searchParams.has('access_token') && typeof mergedParams.access_token !== 'string') {
    const parentToken = parent.query.get('access_token') ?? parent.params.access_token;
    if (typeof parentToken === 'string') {
      mergedParams.access_token = parentToken;
    }
  }

  return {
    method,
    rawMethod,
    host: parent.host,
    path: url.pathname,
    version,
    explicitVersion: hasVer,
    segments,
    query: url.searchParams,
    headers,
    params: mergedParams,
    files: [],
    rawBody: Buffer.from(item.body ?? '', 'utf8'),
    remoteAddress: parent.remoteAddress,
    isHttps: parent.isHttps,
    isBatchItem: true,
  };
}

export async function handleBatchRequest(ctx: RequestContext): Promise<OutgoingResponse> {
  if (!ctx.dispatchGraph) {
    throw invalidParameter('Batch dispatch is unavailable');
  }
  const rawBatch = ctx.req.params.batch;
  let items: unknown;
  if (typeof rawBatch === 'string') {
    try {
      items = JSON.parse(rawBatch) as unknown;
    } catch {
      throw batchException();
    }
  } else {
    items = rawBatch;
  }
  if (!Array.isArray(items)) {
    throw batchException();
  }
  if (items.length > ctx.config.maxBatchSize) {
    throw invalidParameter(`Batch requests are limited to ${ctx.config.maxBatchSize} items`, 'batch');
  }

  const namedResults = new Map<string, unknown>();
  const referencedNames = new Set<string>();
  for (const entry of items) {
    if (entry !== null && typeof entry === 'object') {
      const b = entry as BatchItemInput;
      for (const text of [b.relative_url, b.body]) {
        if (typeof text !== 'string') continue;
        for (const m of text.matchAll(/\{result=([^:}]+):[^}]+\}/g)) {
          if (m[1]) referencedNames.add(m[1]);
        }
      }
    }
  }
  const outputs: Array<BatchItemOutput | null> = [];
  const isJsonBody = (ctx.req.headers['content-type'] ?? '').toLowerCase().includes('application/json');
  const queryIncludeHeaders = ctx.req.query.get('include_headers');
  // Observed on real API: include_headers=false inside a JSON batch body is ignored; query/form controls it.
  const includeHeaders = queryIncludeHeaders !== null
    ? queryIncludeHeaders !== 'false'
    : (isJsonBody ? true : ctx.req.params.include_headers !== 'false' && ctx.req.params.include_headers !== false);

  for (const entry of items) {
    if (entry === null || typeof entry !== 'object') {
      const err = invalidParameter('Each batch item must be an object', 'batch');
      outputs.push({
        code: err.status,
        headers: includeHeaders ? [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }] : [],
        body: JSON.stringify(toErrorBody(err, ctx.traceId)),
      });
      continue;
    }
    const spec = entry as BatchItemInput;
    if (spec.depends_on && !namedResults.has(spec.depends_on)) {
      outputs.push(null);
      continue;
    }
    let res: OutgoingResponse;
    try {
      const subReq = parseBatchItem(spec, ctx.req, namedResults, ctx.spec.latestVersion);
      res = await ctx.dispatchGraph(subReq);
    } catch (err) {
      if (err instanceof GraphError) {
        res = { status: err.status, body: toErrorBody(err, ctx.traceId) };
      } else {
        throw err;
      }
    }
    if (spec.name && res.status >= 200 && res.status < 300) {
      namedResults.set(spec.name, res.body);
    }
    const implicitOmit = Boolean(spec.name && referencedNames.has(spec.name) && spec.omit_response_on_success !== false);
    if ((spec.omit_response_on_success || implicitOmit) && res.status >= 200 && res.status < 300) {
      outputs.push(null);
      continue;
    }
    const headerList: Array<{ name: string; value: string }> = includeHeaders
      ? [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }]
      : [];
    if (includeHeaders && res.headers) {
      for (const [name, value] of Object.entries(res.headers)) {
        headerList.push({ name, value });
      }
    }
    outputs.push({
      code: res.status,
      headers: headerList,
      body: JSON.stringify(res.body),
    });
  }

  return { status: 200, body: outputs };
}

export async function handleIdsLookup(ctx: RequestContext): Promise<OutgoingResponse> {
  const verMatch = /^v(\d+)\.(\d+)$/.exec(ctx.req.version);
  const major = verMatch?.[1] ? Number.parseInt(verMatch[1], 10) : 0;
  // Observed on real API: ids= is deprecated in v26.0+.
  if (major >= 26) {
    throw idsDeprecatedError();
  }
  if (!ctx.dispatchGraph) {
    throw invalidParameter('ids lookup dispatch is unavailable');
  }
  const rawIds = ctx.req.query.get('ids') ?? (typeof ctx.req.params.ids === 'string' ? ctx.req.params.ids : '');
  const idList = rawIds
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  if (idList.length === 0) {
    throw invalidParameter('ids parameter must list at least one object ID', 'ids');
  }
  if (idList.length > 50) {
    throw invalidParameter('ids lookup is limited to 50 IDs per request', 'ids');
  }
  const out: Record<string, unknown> = {};
  for (const id of idList) {
    const query = new URLSearchParams(ctx.req.query);
    query.delete('ids');
    const params: Params = { ...ctx.req.params };
    delete params.ids;
    const subReq: IncomingRequest = {
      ...ctx.req,
      method: 'GET',
      rawMethod: 'GET',
      path: `/${ctx.req.version}/${encodeURIComponent(id)}`,
      segments: [id],
      query,
      params,
      isBatchItem: true,
    };
    const res = await ctx.dispatchGraph(subReq);
    if (res.status >= 400) {
      return res;
    }
    out[id] = res.body;
  }
  return { status: 200, body: out };
}
