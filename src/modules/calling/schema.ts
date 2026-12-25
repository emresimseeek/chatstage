// JSON schema body validator for WhatsApp Calling API POST /{phone}/calls.
// Matches real API schema constraint wording (observed on the real API, December 2026).
// docs: business-messaging/whatsapp/calling/reference.md
import { GraphError } from '../../core/errors.ts';

export const CALL_ACTIONS: readonly (string | null)[] = [
  'accept',
  'connect',
  'media_update',
  'pre_accept',
  'reject',
  'terminate',
  null,
];

const NESTED_ALLOWED_KEYS: Record<string, ReadonlySet<string>> = {
  session: new Set(['sdp_type', 'sdp']),
  recording: new Set(['status', 'purpose', 'announcement_language']),
  transcription: new Set(['status', 'purpose', 'announcement_language']),
  connection: new Set(['webrtc']),
};

function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

export function callSchemaError(message: string): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message,
  });
}

function formatConstraint(constraint: string, target: string, detail: string): string {
  return `Your request has violated JSON schema constraint '${constraint}' for the ${target}, please check the JSON schema for the ${target} and make sure your request is valid for ${detail}`;
}

function formatRequired(target: string, missingKey: string): string {
  return formatConstraint('required', target, `missing : '${missingKey}'`);
}

function formatEnum(field: string, expectedDisplay: string, got: unknown): string {
  return formatConstraint(
    'enum',
    `JSON field '${field}'`,
    `expected : '${expectedDisplay}' but got '${String(got)}'`,
  );
}

function formatType(field: string, expectedType: string, actual: unknown): string {
  const actualType = actual === null ? 'null' : Array.isArray(actual) ? 'array' : typeof actual;
  return formatConstraint(
    'type',
    `JSON field '${field}'`,
    `expected : '${expectedType}' but got '${actualType}'`,
  );
}

function checkUnexpectedKeys(params: Record<string, unknown>): void {
  for (const [paramName, allowed] of Object.entries(NESTED_ALLOWED_KEYS)) {
    const val = asRecord(params[paramName]);
    if (!val) continue;
    for (const key of Object.keys(val)) {
      if (!allowed.has(key)) {
        throw callSchemaError(`Unexpected key "${key}" on param "${paramName}".`);
      }
    }
  }
}

export function formatCallSchemaEnum(field: string, expectedValues: readonly (string | null)[], got: unknown): string {
  return formatEnum(field, JSON.stringify(expectedValues), got);
}

export function callSchemaEnumError(field: string, expectedValues: readonly (string | null)[], got: unknown): GraphError {
  return callSchemaError(formatCallSchemaEnum(field, expectedValues, got));
}

export function validateCallRequestBody(params: Record<string, unknown>): string {
  const rootTarget = 'main request body(JSON root)';
  if (!Object.hasOwn(params, 'messaging_product') || params.messaging_product === undefined) {
    throw callSchemaError(formatRequired(rootTarget, 'messaging_product'));
  }
  if (params.messaging_product !== 'whatsapp') {
    throw callSchemaError(formatEnum('messaging_product', '[whatsapp]', params.messaging_product));
  }
  if (!Object.hasOwn(params, 'action') || params.action === undefined) {
    throw callSchemaError(formatRequired(rootTarget, 'action'));
  }
  if (params.action !== null && typeof params.action !== 'string') {
    throw callSchemaError(formatType('action', 'string', params.action));
  }
  if (!CALL_ACTIONS.includes(params.action as string | null)) {
    throw callSchemaError(formatEnum('action', JSON.stringify(CALL_ACTIONS), params.action));
  }
  if (params.action === null) {
    throw callSchemaError(formatRequired(rootTarget, 'action'));
  }
  checkUnexpectedKeys(params);
  return params.action;
}
