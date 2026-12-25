// Permission and token-type rules derived from Meta's Graph, Pages and Marketing API docs.
// docs: pages-api/manage-pages.md
// docs: pages-api/error-codes.md
// docs: ads-commerce/marketing-api/error-reference.md
import {
  authError,
  missingPermission,
  pageFeedPermissionError,
  pageReadPermissionError,
  pageTokenRequired,
  userTokenRequiredError,
} from './errors.ts';
import type { GraphObject, RequestContext, TokenRecord } from './types.ts';

const PAGE_ONLY_EDGES = new Set([
  'conversations',
  'messages',
  'messenger_profile',
  'personas',
  'messaging_feature_review',
  'thread_owner',
  'custom_labels',
  'pass_thread_control',
  'take_thread_control',
  'request_thread_control',
  'notification_message_tokens',
]);

const AD_ACCOUNT_WRITE_EDGES = new Set([
  'campaigns',
  'adsets',
  'ads',
  'adcreatives',
  'customaudiences',
  'adimages',
  'advideos',
  'adlabels',
  'customconversions',
  'adrules_library',
  'adrules',
  'adspixels',
  'tracking',
]);

const AD_ACCOUNT_READ_EDGES = new Set([
  'campaigns',
  'adsets',
  'ads',
  'adcreatives',
  'insights',
  'customaudiences',
  'activities',
  'adimages',
  'advideos',
]);

function hasScope(token: TokenRecord, scope: string): boolean {
  if (token.type === 'app' || token.scopes.includes('*')) {
    return true;
  }
  return token.scopes.includes(scope);
}

/** Checks permission for reading a Page node (including GET /me with a Page token). */
export function assertPageReadPermission(ctx: RequestContext, _page: GraphObject): void {
  const token = ctx.token;
  if (!token) {
    return;
  }
  if (!hasScope(token, 'pages_read_engagement')) {
    throw pageReadPermissionError();
  }
}

/** Checks permission and token-type rules before dispatching a node or edge request. */
export function assertNodeEdgePermission(
  ctx: RequestContext,
  obj: GraphObject,
  edge: string | undefined,
  method: string,
): void {
  const token = ctx.token;
  if (!token) {
    return;
  }
  const upperMethod = method.toUpperCase();

  if (obj.type === 'Page') {
    if (!edge && upperMethod === 'GET') {
      assertPageReadPermission(ctx, obj);
      return;
    }
    if (edge === 'subscribed_apps' && token.type !== 'page' && token.type !== 'app' && !token.scopes.includes('*')) {
      // Observed on real API: code 190 message; pages-api/error-codes.md documents subcode 2069032.
      throw pageTokenRequired(2069032);
    }
    if (edge && PAGE_ONLY_EDGES.has(edge) && token.type !== 'page' && token.type !== 'app' && !token.scopes.includes('*')) {
      // Observed on real API (GET /{page}/conversations with non-Page token): 400 code 190, no subcode.
      throw pageTokenRequired();
    }
    if (edge === 'feed' && upperMethod === 'GET' && !hasScope(token, 'pages_read_engagement')) {
      throw pageFeedPermissionError();
    }
    if (edge === 'leadgen_forms' && (upperMethod === 'GET' || upperMethod === 'POST') && !hasScope(token, 'pages_manage_ads')) {
      throw missingPermission('pages_manage_ads');
    }
    return;
  }

  if (obj.type === 'WhatsAppBusinessAccount' || obj.type === 'WhatsAppBusinessPhoneNumber') {
    if (token.type === 'app') {
      // Observed on the real API, December 2026: reading a phone node with an app token returns code 102; WABA and phone edges return 401/190.
      if (obj.type === 'WhatsAppBusinessPhoneNumber' && !edge) {
        throw userTokenRequiredError();
      }
      throw authError();
    }
    return;
  }

  if (obj.type === 'AdAccount' && edge) {
    if (upperMethod === 'POST' && AD_ACCOUNT_WRITE_EDGES.has(edge) && !hasScope(token, 'ads_management')) {
      throw missingPermission('ads_management');
    }
    if (upperMethod === 'GET' && AD_ACCOUNT_READ_EDGES.has(edge) && !hasScope(token, 'ads_read') && !hasScope(token, 'ads_management')) {
      throw missingPermission('ads_read');
    }
  }
}
