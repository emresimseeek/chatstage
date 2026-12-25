// Graph API error envelope and documented error codes.
// docs: ads-commerce/marketing-api/error-reference.md
// docs: pages-api/error-codes.md
import type { IncomingRequest } from './types.ts';

export type ErrorLocale = 'en' | 'tr';

export interface GraphErrorOptions {
  status: number;
  code: number;
  type: string;
  message: string;
  omitCode?: boolean;
  subcode?: number;
  errorData?: Record<string, unknown>;
  userTitle?: string;
  userMessage?: string;
  isTransient?: boolean;
  fbtraceId?: string;
  omitWwwAuthenticate?: boolean;
}

export class GraphError extends Error {
  readonly status: number;
  readonly code: number;
  readonly errorType: string;
  readonly omitCode: boolean;
  readonly subcode?: number;
  readonly errorData?: Record<string, unknown>;
  readonly userTitle?: string;
  readonly userMessage?: string;
  readonly isTransient?: boolean;
  readonly fbtraceId?: string;
  readonly omitWwwAuthenticate: boolean;

  constructor(options: GraphErrorOptions) {
    super(options.message);
    this.name = 'GraphError';
    this.status = options.status;
    this.code = options.code;
    this.errorType = options.type;
    this.omitCode = options.omitCode ?? false;
    this.subcode = options.subcode;
    this.errorData = options.errorData;
    this.userTitle = options.userTitle;
    this.userMessage = options.userMessage;
    this.isTransient = options.isTransient;
    this.fbtraceId = options.fbtraceId;
    this.omitWwwAuthenticate = options.omitWwwAuthenticate ?? false;
  }
}

export function toErrorBody(err: GraphError, traceId: string): { error: Record<string, unknown> } {
  const payload: Record<string, unknown> = {
    message: err.message,
    type: err.errorType,
    fbtrace_id: err.fbtraceId ?? traceId,
  };
  if (!err.omitCode) {
    payload.code = err.code;
  }
  if (err.subcode !== undefined) {
    payload.error_subcode = err.subcode;
  }
  if (err.errorData !== undefined) {
    payload.error_data = err.errorData;
  }
  if (err.userTitle !== undefined) {
    payload.error_user_title = err.userTitle;
  }
  if (err.userMessage !== undefined) {
    payload.error_user_msg = err.userMessage;
  }
  if (err.isTransient !== undefined) {
    payload.is_transient = err.isTransient;
  }
  return { error: payload };
}

const LOCALIZED_ERRORS: Record<string, { en: string; tr: string }> = {
  calling_not_enabled_title: {
    en: 'Calling Not Enabled',
    tr: 'Arama Etkin Değil',
  },
  calling_not_enabled_msg: {
    en: 'WhatsApp Cloud API Calling is not enabled for this phone number.',
    tr: 'Bu telefon numarası için WhatsApp Cloud API Çağrısı etkinleştirilmedi.',
  },
  oauth_domain_mismatch: {
    en: "Can't Load URL: The domain of this URL isn't included in the app's domains. To be able to load this URL, add all domains and subdomains of your app to the App Domains field in your app settings.",
    tr: 'URL Yüklenemedi: Bu bağlantının domaini uygulamanın domainlerinde yer almıyor. Bu bağlantıyı yükleyebilmek için, uygulama ayarlarından uygulamanın tüm domainlerini ve alt domainlerini Uygulama Domainleri alanına ekle.',
  },
  no_metric_specified_title: {
    en: 'No Metric Specified',
    tr: 'Ölçüm Belirtilmedi',
  },
  no_metric_specified_msg: {
    en: 'No metric was specified to be fetched. Please specify one or more metrics to be fetched and try again.',
    tr: 'Çekilecek bir ölçüm belirtilmedi. Lütfen çekilecek bir veya daha fazla ölçüm belirtin ve tekrar deneyin.',
  },
};

export function resolveLocale(req?: IncomingRequest): ErrorLocale {
  if (!req) return 'en';
  const raw = req.query.get('locale') ?? (typeof req.params.locale === 'string' ? req.params.locale : '');
  const lower = raw.trim().toLowerCase();
  if (lower.startsWith('tr')) return 'tr';
  const accept = (req.headers['accept-language'] ?? '').toLowerCase();
  if (accept.startsWith('tr') && !lower) return 'tr';
  return 'en';
}

export function localizedErrorText(key: string, locale: ErrorLocale): string | undefined {
  const entry = LOCALIZED_ERRORS[key];
  return entry ? entry[locale] : undefined;
}

export function shouldSendWwwAuthenticate(err: GraphError): boolean {
  if (err.omitWwwAuthenticate) return false;
  if (err.code >= 130000) return false;
  if (err.code === 190 && err.message === 'Authentication Error') return false;
  if (err.code === 100 && err.message === 'name is required') return false;
  if (err.message.startsWith('Your request has violated JSON schema')) return false;
  if (err.message.startsWith('The parameter to is required')) return false;
  if (err.message.startsWith('Unexpected key ')) return false;
  return true;
}

export function buildWwwAuthenticate(err: GraphError): string {
  const kind = err.code === 190 ? 'invalid_token' : 'invalid_request';
  // HTTP header values must stay within visible ASCII/Latin-1; escape non-ASCII and control chars.
  const safeMsg = err.message
    .replace(/"/g, "'")
    .replace(/[\r\n\t]/g, ' ')
    .replace(/[^\x20-\x7e]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `OAuth "Facebook Platform" "${kind}" "${safeMsg}"`;
}

export function unknownField(field: string, _nodeType?: string): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message: `(#100) Tried accessing nonexisting field (${field})`,
  });
}

export function invalidParameter(
  message: string,
  _blameField?: string,
  errorData?: Record<string, unknown>,
): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message: message.startsWith('(#100)') ? message : `(#100) ${message}`,
    ...(errorData ? { errorData } : {}),
  });
}

export function missingParameter(param: string, options?: { period?: boolean; field?: string }): GraphError {
  if (options?.field) {
    const dot = options.period ? '.' : '';
    return new GraphError({
      status: 400,
      code: 100,
      type: 'OAuthException',
      message: `(#100) For field '${options.field}': The parameter ${param} is required${dot}`,
    });
  }
  const dot = options?.period === false ? '' : '.';
  return new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message: `(#100) The parameter ${param} is required${dot}`,
  });
}

export function invalidEnum(param: string, value: unknown, allowed: readonly string[]): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message: `(#100) Param ${param} must be one of {${allowed.join(', ')}} - got "${String(value)}".`,
  });
}

export function unknownPath(pathSuffix: string): GraphError {
  const normalized = pathSuffix.startsWith('/') ? pathSuffix : `/${pathSuffix}`;
  return new GraphError({
    status: 400,
    code: 2500,
    type: 'OAuthException',
    message: `Unknown path components: ${normalized}`,
  });
}

export function fieldSyntaxError(expected: string, got: string, position: number, input: string): GraphError {
  return new GraphError({
    status: 400,
    code: 2500,
    type: 'OAuthException',
    message: `Syntax error "Expected ${expected}, got ${got}" at character ${position}: ${input}`,
  });
}

export function duplicateFieldError(field: string, position: number, input: string): GraphError {
  return new GraphError({
    status: 400,
    code: 2500,
    type: 'OAuthException',
    message: `Syntax error "Field ${field} specified more than once. This is only possible before version 2.1" at character ${position}: ${input}`,
  });
}

export function unsupportedRequest(method: string, target: string): GraphError {
  const verb = method.toLowerCase();
  if (target === '/' || target === '' || target === '0') {
    return new GraphError({
      status: 400,
      code: 100,
      subcode: 33,
      type: 'GraphMethodException',
      message: `Unsupported ${verb} request. Please read the Graph API documentation at https://developers.facebook.com/docs/graph-api`,
    });
  }
  return new GraphError({
    status: 400,
    code: 100,
    subcode: 33,
    type: 'GraphMethodException',
    message: `Unsupported ${verb} request. Object with ID '${target}' does not exist, cannot be loaded due to missing permissions, or does not support this operation. Please read the Graph API documentation at https://developers.facebook.com/docs/graph-api`,
  });
}

export function unknownObject(id: string, method = 'GET'): GraphError {
  return unsupportedRequest(method, id);
}

export function missingAccessToken(omitWwwAuthenticate = false): GraphError {
  return new GraphError({
    status: 400,
    code: 104,
    type: 'OAuthException',
    message: 'An access token is required to request this resource.',
    omitWwwAuthenticate,
  });
}

export function unparsableToken(status = 401): GraphError {
  return new GraphError({
    status,
    code: 190,
    type: 'OAuthException',
    message: 'Invalid OAuth access token - Cannot parse access token',
  });
}

export function userTokenRequiredError(): GraphError {
  return new GraphError({
    status: 400,
    code: 102,
    type: 'OAuthException',
    message: 'A user access token is required to request this resource.',
  });
}

export function invalidToken(message = 'Invalid OAuth access token.', subcode?: number): GraphError {
  return new GraphError({
    status: 401,
    code: 190,
    subcode,
    type: 'OAuthException',
    message,
  });
}

export function pageTokenRequired(subcode?: number): GraphError {
  return new GraphError({
    status: 400,
    code: 190,
    ...(subcode !== undefined ? { subcode } : {}),
    type: 'OAuthException',
    message: '(#190) This method must be called with a Page Access Token',
  });
}

export function pageReadPermissionError(): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message:
      "(#100) Object does not exist, cannot be loaded due to missing permission or reviewable feature, or does not support this operation. This endpoint requires the 'pages_read_engagement' permission or the 'Page Public Content Access' feature or the 'Page Public Metadata Access' feature. Refer to https://developers.facebook.com/docs/apps/review/login-permissions#manage-pages, https://developers.facebook.com/docs/apps/review/feature#reference-PAGES_ACCESS and https://developers.facebook.com/docs/apps/review/feature#page-public-metadata-access for details.",
  });
}

export function pageFeedPermissionError(): GraphError {
  return new GraphError({
    status: 400,
    code: 10,
    type: 'OAuthException',
    message:
      "(#10) This endpoint requires the 'pages_read_engagement' permission or the 'Page Public Content Access' feature. Refer to https://developers.facebook.com/docs/apps/review/login-permissions#manage-pages and https://developers.facebook.com/docs/apps/review/feature#reference-PAGES_ACCESS for details.",
  });
}

export function idsDeprecatedError(): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    type: 'FacebookApiException',
    message: 'The ids query parameter is deprecated in v26.0+.',
  });
}

export function missingPermission(permission?: string): GraphError {
  const detail = permission
    ? `(#200) Requires ${permission} permission to manage the object`
    : '(#200) Permissions error';
  return new GraphError({
    status: 403,
    code: 200,
    type: 'OAuthException',
    message: detail,
  });
}

export function appPermissionDenied(permission?: string): GraphError {
  return new GraphError({
    status: 403,
    code: 10,
    type: 'OAuthException',
    message: permission
      ? `(#10) Application does not have permission for this action: ${permission}`
      : '(#10) Application does not have permission for this action',
  });
}

export function incorrectSignature(message = 'Invalid appsecret_proof provided in the API argument'): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    type: 'GraphMethodException',
    message,
  });
}

export function rateLimitError(code: 4 | 17 | 613, message: string, subcode?: number): GraphError {
  return new GraphError({
    status: 429,
    code,
    subcode,
    type: 'OAuthException',
    message,
    isTransient: true,
  });
}

export function internalError(message = 'An unknown error has occurred.'): GraphError {
  return new GraphError({
    status: 500,
    code: 1,
    type: 'OAuthException',
    message,
  });
}

export function appTokenMeError(): GraphError {
  return new GraphError({
    status: 400,
    code: 2500,
    type: 'OAuthException',
    message: 'An active access token must be used to query information about the current user.',
  });
}

export function authError(): GraphError {
  return new GraphError({
    status: 401,
    code: 190,
    type: 'OAuthException',
    message: 'Authentication Error',
  });
}

export function adAccountPermissionError(): GraphError {
  return new GraphError({
    status: 403,
    code: 200,
    type: 'OAuthException',
    message:
      '(#200) Ad account owner has NOT grant ads_management or ads_read permission, refer to https://developers.facebook.com/docs/marketing-api/get-started/authorization/#permissions-and-features for details.',
  });
}

export function batchException(): GraphError {
  return new GraphError({
    status: 400,
    code: 0,
    omitCode: true,
    type: 'GraphBatchException',
    message: 'An error has occurred. No further information is available.',
  });
}
