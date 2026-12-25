// Management control routes for Commerce Manager UI under /_sim/catalog/*.
// Allows changing a product item's review status (no public Graph API endpoint exists).
// Login and same-origin enforcement are handled by src/control/index.ts.
import type { OutgoingResponse, RequestContext, Route } from '../../core/types.ts';

const VALID_REVIEW_STATES = new Set(['approved', 'pending', 'rejected']);

function handleReviewProduct(ctx: RequestContext, pp: Record<string, string>): OutgoingResponse {
  const id = pp.id ?? '';
  const obj = ctx.store.getObject(id);
  if (!obj || obj.type !== 'ProductItem') {
    return { status: 404, body: { error: { code: 'not_found', message: `ProductItem '${id}' not found` } } };
  }
  const status = typeof ctx.req.params.status === 'string' ? ctx.req.params.status.trim().toLowerCase() : '';
  if (!VALID_REVIEW_STATES.has(status)) {
    return { status: 400, body: { error: { code: 'invalid_status', message: 'status must be approved, pending, or rejected' } } };
  }
  const reason = typeof ctx.req.params.reason === 'string' ? ctx.req.params.reason.trim() : '';
  const updated = {
    ...obj,
    fields: {
      ...obj.fields,
      review_status: status,
      review_rejection_reasons: status === 'rejected' && reason ? [reason] : [],
    },
    updated: ctx.clock.nowMs(),
  };
  ctx.store.putObject(updated);
  ctx.events.emit('catalog.product.reviewed', { id, status, reason });
  return { status: 200, body: { id, review_status: status, review_rejection_reasons: updated.fields.review_rejection_reasons } };
}

export const catalogManageControlRoutes: Route[] = [
  { method: 'POST', pattern: '/products/:id/review', handler: handleReviewProduct },
];
