// Cursor-based pagination (before, after, limit, next/previous URLs, summary).
export const DEFAULT_PAGE_LIMIT = 25;
export const MAX_PAGE_LIMIT = 1000;

export interface PagingInput {
  limit?: number;
  after?: string;
  before?: string;
  summary?: boolean;
  summaryFields?: string[];
}

export interface PagedResult<T> {
  data: T[];
  paging?: {
    cursors: {
      before: string;
      after: string;
    };
    previous?: string;
    next?: string;
  };
  summary?: Record<string, number>;
}

export function encodeCursor(index: number): string {
  return Buffer.from(`idx:${index}`, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): number | null {
  const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  const m = /^idx:(\d+)$/.exec(decoded);
  if (!m?.[1]) {
    return null;
  }
  return Number.parseInt(m[1], 10);
}

export function parseLimit(raw: unknown, fallback = DEFAULT_PAGE_LIMIT): number {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  const parsed = typeof raw === 'number' ? raw : Number.parseInt(String(raw), 10);
  if (!Number.isInteger(parsed)) {
    // Observed on real API: non-numeric limit values return an empty page (no 400).
    return 0;
  }
  if (parsed < 0) {
    // Observed on real API: negative limit values fall back to the default page size.
    return fallback;
  }
  return Math.min(parsed, MAX_PAGE_LIMIT);
}

export function parsePagingParams(query: URLSearchParams, params: Record<string, unknown>): PagingInput {
  const limitRaw = query.get('limit') ?? params.limit;
  const afterRaw = query.get('after') ?? (typeof params.after === 'string' ? params.after : undefined);
  const beforeRaw = query.get('before') ?? (typeof params.before === 'string' ? params.before : undefined);
  const summaryRaw = query.get('summary') ?? params.summary;
  let summaryFields: string[] | undefined;
  if (summaryRaw === true || summaryRaw === 'true' || summaryRaw === '1') {
    summaryFields = ['total_count'];
  } else if (typeof summaryRaw === 'string' && summaryRaw.trim().length > 0 && summaryRaw !== 'false' && summaryRaw !== '0') {
    summaryFields = summaryRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  const summary = summaryFields !== undefined && summaryFields.length > 0;
  return {
    limit: parseLimit(limitRaw),
    ...(afterRaw ? { after: afterRaw } : {}),
    ...(beforeRaw ? { before: beforeRaw } : {}),
    ...(summary ? { summary: true, summaryFields } : {}),
  };
}

function buildPageUrl(baseUrl: string, query: URLSearchParams, paramName: 'after' | 'before', cursor: string): string {
  const next = new URLSearchParams(query);
  next.delete('after');
  next.delete('before');
  next.set(paramName, cursor);
  return `${baseUrl}?${next.toString()}`;
}

export function paginate<T>(
  items: readonly T[],
  input: PagingInput,
  baseUrl?: string,
  baseQuery?: URLSearchParams,
  extraSummary?: Readonly<Record<string, number>>,
): PagedResult<T> {
  const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
  let start = 0;
  let end = items.length;

  if (input.after) {
    const idx = decodeCursor(input.after);
    start = idx === null ? 0 : Math.min(items.length, idx + 1);
    end = Math.min(items.length, start + limit);
  } else if (input.before) {
    const beforeIdx = decodeCursor(input.before);
    if (beforeIdx === null) {
      end = Math.min(items.length, limit);
    } else {
      end = Math.max(0, Math.min(items.length, beforeIdx));
      start = Math.max(0, end - limit);
    }
  } else {
    end = Math.min(items.length, limit);
  }

  const slice = items.slice(start, end);
  const result: PagedResult<T> = { data: slice };

  if (slice.length > 0) {
    const beforeCursor = encodeCursor(start);
    const afterCursor = encodeCursor(end - 1);
    const paging: NonNullable<PagedResult<T>['paging']> = {
      cursors: { before: beforeCursor, after: afterCursor },
    };
    if (baseUrl && baseQuery) {
      if (start > 0) {
        paging.previous = buildPageUrl(baseUrl, baseQuery, 'before', beforeCursor);
      }
      if (end < items.length) {
        paging.next = buildPageUrl(baseUrl, baseQuery, 'after', afterCursor);
      }
    }
    result.paging = paging;
  }

  if (input.summary) {
    const requested = input.summaryFields ?? ['total_count'];
    const summaryObj: Record<string, number> = {};
    for (const key of requested) {
      if (key === 'total_count') {
        summaryObj.total_count = items.length;
      } else if (extraSummary && Object.hasOwn(extraSummary, key)) {
        summaryObj[key] = extraSummary[key]!;
      }
    }
    if (Object.keys(summaryObj).length > 0) {
      result.summary = summaryObj;
    }
  }
  return result;
}
