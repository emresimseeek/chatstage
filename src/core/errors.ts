// Graph API error envelope and documented error codes.
// docs: ads-commerce/marketing-api/error-reference.md
// docs: pages-api/error-codes.md
export interface GraphErrorOptions {
  status: number;
  code: number;
  type: string;
  message: string;
  subcode?: number;
  errorData?: Record<string, unknown>;
  userTitle?: string;
  userMessage?: string;
  isTransient?: boolean;
  fbtraceId?: string;
}

export class GraphError extends Error {
  readonly status: number;
  readonly code: number;
  readonly errorType: string;
  readonly subcode?: number;
  readonly errorData?: Record<string, unknown>;
  readonly userTitle?: string;
  readonly userMessage?: string;
  readonly isTransient?: boolean;
  readonly fbtraceId?: string;

  constructor(options: GraphErrorOptions) {
    super(options.message);
    this.name = 'GraphError';
    this.status = options.status;
    this.code = options.code;
    this.errorType = options.type;
    this.subcode = options.subcode;
    this.errorData = options.errorData;
    this.userTitle = options.userTitle;
    this.userMessage = options.userMessage;
    this.isTransient = options.isTransient;
    this.fbtraceId = options.fbtraceId;
  }
}

export function toErrorBody(err: GraphError, traceId: string): { error: Record<string, unknown> } {
  const payload: Record<string, unknown> = {
    message: err.message,
    type: err.errorType,
    code: err.code,
    fbtrace_id: err.fbtraceId ?? traceId,
  };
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

export function unknownField(field: string, nodeType: string): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message: `(#100) Tried accessing nonexisting field (${field}) on node type (${nodeType})`,
    errorData: { blame_field_specs: [[field]] },
  });
}

export function invalidParameter(message: string, blameField?: string): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message: message.startsWith('(#100)') ? message : `(#100) ${message}`,
    ...(blameField ? { errorData: { blame_field_specs: [[blameField]] } } : {}),
  });
}

export function missingParameter(param: string): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message: `(#100) The parameter ${param} is required`,
    errorData: { blame_field_specs: [[param]] },
  });
}

export function invalidEnum(param: string, value: unknown, allowed: readonly string[]): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message: `(#100) ${param} must be one of the following values: ${allowed.join(', ')} (got ${String(value)})`,
    errorData: { blame_field_specs: [[param]] },
  });
}

export function unsupportedRequest(method: string, target: string): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    subcode: 33,
    type: 'GraphMethodException',
    message: `Unsupported ${method.toLowerCase()} request. Object with ID '${target}' does not exist, cannot be loaded due to missing permissions, or does not support this operation.`,
  });
}

export function unknownObject(id: string): GraphError {
  return new GraphError({
    status: 400,
    code: 803,
    type: 'OAuthException',
    message: `(#803) Some of the aliases you requested do not exist: ${id}`,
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

export function incorrectSignature(message = '(#104) Invalid appsecret_proof provided in the API argument'): GraphError {
  return new GraphError({
    status: 400,
    code: 104,
    type: 'OAuthException',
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
    isTransient: true,
  });
}
