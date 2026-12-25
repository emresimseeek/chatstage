// Documented WhatsApp Cloud API error codes, GraphError builders and webhook error objects.
// docs: business-messaging/whatsapp/webhooks/reference/messages/status.md
// docs: business-messaging/whatsapp/webhooks/reference/messages/errors.md
// docs: business-messaging/whatsapp/business-phone-numbers/media.md
// docs: business-messaging/whatsapp/business-phone-numbers/registration.md
// docs: business-messaging/whatsapp/block-users.md
import { GraphError, type ErrorLocale } from '../../core/errors.ts';
import type { WaErrorDescriptor } from './types.ts';

export const WA_ERROR_DOCS_HREF = '/documentation/business-messaging/whatsapp/support/error-codes';

export const WA_ERRORS: Record<number, WaErrorDescriptor> = {
  100: {
    code: 100,
    title: 'Invalid parameter',
    details: 'One or more required parameters are missing or invalid.',
    httpStatus: 400,
  },
  200: {
    code: 200,
    title: 'Permissions error',
    details: 'Missing required WhatsApp Business permission.',
    httpStatus: 403,
  },
  130429: {
    code: 130429,
    title: 'Rate limit hit',
    details: 'Message failed to send because there were too many messages sent from this phone number in a short period of time',
    httpStatus: 429,
    isTransient: true,
  },
  131000: {
    code: 131000,
    title: 'Something went wrong',
    details: 'Message failed to send due to an unknown error.',
    httpStatus: 500,
    isTransient: true,
  },
  131009: {
    code: 131009,
    title: 'Parameter value is not valid',
    details: 'One or more parameter values are not valid.',
    httpStatus: 400,
  },
  131021: {
    code: 131021,
    title: 'Recipient cannot be sender',
    details: 'Sender and recipient phone number cannot be the same.',
    httpStatus: 400,
  },
  131026: {
    code: 131026,
    title: 'Message undeliverable',
    details: 'Message could not be delivered to the recipient.',
    httpStatus: 400,
  },
  131030: {
    code: 131030,
    title: 'Recipient phone number not in allowed list',
    details: 'Recipient phone number not in allowed list: Add recipient phone number to recipient list and try again.',
    httpStatus: 400,
  },
  131031: {
    code: 131031,
    title: 'Business Account locked',
    details: 'Business account has been locked due to a policy violation or restriction.',
    httpStatus: 400,
  },
  131047: {
    code: 131047,
    title: 'Re-engagement message',
    details: 'More than 24 hours have passed since the customer last replied to this number.',
    httpStatus: 400,
  },
  131048: {
    code: 131048,
    title: 'Spam rate limit hit',
    details: 'Message failed to send because there are restrictions on how many messages can be sent from this phone number.',
    httpStatus: 400,
  },
  131049: {
    code: 131049,
    title: 'This message was not delivered to maintain healthy ecosystem engagement.',
    details: 'In order to maintain a healthy ecosystem engagement, the message failed to be delivered.',
    httpStatus: 400,
  },
  131051: {
    code: 131051,
    title: 'Message type unknown',
    details: 'Message type is currently not supported.',
    httpStatus: 400,
  },
  131052: {
    code: 131052,
    title: 'Media download error',
    details: 'Media file size too big. Max file size we currently support: 100MB. Please communicate with your customer to send a media file that is smaller than 100MB',
    httpStatus: 400,
  },
  131053: {
    code: 131053,
    title: 'Media upload error',
    details: 'Unsupported or mismatched media MIME type or file size exceeds limit.',
    httpStatus: 400,
  },
  131056: {
    code: 131056,
    title: 'Pair rate limit hit',
    details: 'Too many messages sent from the sender phone number to the same recipient phone number in a short period of time.',
    httpStatus: 429,
    isTransient: true,
  },
  131057: {
    code: 131057,
    title: 'Account in maintenance mode',
    details: 'Business phone number is temporarily unavailable while upgrading throughput level.',
    httpStatus: 429,
    isTransient: true,
  },
  131060: {
    code: 131060,
    title: 'This message is currently unavailable.',
    details: 'This message is currently unavailable.',
    httpStatus: 400,
  },
  131062: {
    code: 131062,
    title: 'Business-scoped User ID (BSUID) recipients are not supported for this message.',
    details: 'Authentication messages do not support business-scoped user ID recipients. Address the message with to and the WhatsApp user phone number.',
    httpStatus: 400,
  },
  132000: {
    code: 132000,
    title: 'Template Param Count Mismatch',
    details: 'Number of parameters does not match the expected number of params.',
    httpStatus: 400,
  },
  132001: {
    code: 132001,
    title: 'Template name does not exist in the translation',
    details: 'Template does not exist or is not approved in the requested language.',
    httpStatus: 404,
  },
  132012: {
    code: 132012,
    title: 'Template Parameter Format Mismatch',
    details: 'Parameter format does not match format in the created template.',
    httpStatus: 400,
  },
  132018: {
    code: 132018,
    title: 'There’s an issue with the parameters in your template',
    details: 'One or more template component parameters are invalid.',
    httpStatus: 400,
  },
  133010: {
    code: 133010,
    title: 'Account not registered',
    details: 'Account does not exist in Cloud API, please use /register API to create an account first.',
    httpStatus: 400,
  },
  133016: {
    code: 133016,
    title: 'Account register/deregister rate limit exceeded',
    details: 'Too many register or deregister requests for this phone number within 72 hours.',
    httpStatus: 429,
    isTransient: true,
  },
  136024: {
    code: 136024,
    title: 'Already verified',
    details: 'Phone number is already verified.',
    httpStatus: 400,
  },
  137000: {
    code: 137000,
    title: 'User identity key hash mismatch',
    details: 'The recipient identity key hash does not match the current user identity.',
    httpStatus: 400,
  },
  139100: {
    code: 139100,
    title: 'Failed to block/unblock users',
    details: 'Failed to block some users, see the block_users response list for details',
    httpStatus: 400,
  },
  139101: {
    code: 139101,
    title: 'Blocklist limit reached',
    details: 'The blocklist has reached its 64,000 user limit.',
    httpStatus: 400,
  },
  139103: {
    code: 139103,
    title: 'Internal error',
    details: 'Internal error while updating blocklist.',
    httpStatus: 500,
    isTransient: true,
  },
  141002: {
    code: 141002,
    title: 'Template not approved',
    details: 'Message templates can only be sent out if they are approved.',
    httpStatus: 400,
  },
  141006: {
    code: 141006,
    title: 'There is an error with the payment method',
    details: 'There was an error with your payment method. This will block business initiated conversations.',
    httpStatus: 400,
  },
};

export function waGraphError(code: number, details?: string, subcode?: number): GraphError {
  const desc = WA_ERRORS[code] ?? WA_ERRORS[131000]!;
  const detailText = details ?? desc.details;
  return new GraphError({
    status: desc.httpStatus,
    code: desc.code,
    subcode,
    type: desc.type ?? 'OAuthException',
    message: `(#${desc.code}) ${desc.title}`,
    errorData: {
      messaging_product: 'whatsapp',
      details: detailText,
    },
    isTransient: desc.isTransient,
  });
}

export function waExactError(message: string, code = 100, subcode?: number): GraphError {
  return new GraphError({
    status: 400,
    code,
    subcode,
    type: 'OAuthException',
    message,
  });
}

export function waParamError(details: string, code = 100, subcode?: number): GraphError {
  return new GraphError({
    status: 400,
    code,
    subcode,
    type: 'OAuthException',
    message: code === 100 ? `(#100) ${details}` : `(#${code}) Parameter value is not valid`,
    errorData: {
      messaging_product: 'whatsapp',
      details,
    },
  });
}

export function waNullParamError(paramName: string, locale: ErrorLocale = 'en'): GraphError {
  const prefix = locale === 'tr' ? 'Geçersiz Parametre' : 'Invalid parameter';
  return new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message: '(#100) Invalid parameter',
    errorData: {
      messaging_product: 'whatsapp',
      details: `${prefix}: The parameter '${paramName}' cannot be null`,
    },
  });
}

export function waInvalidParamDetails(details: string): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    type: 'OAuthException',
    message: '(#100) Invalid parameter',
    errorData: {
      messaging_product: 'whatsapp',
      details,
    },
  });
}

export function waRecipientNotAllowedError(locale: ErrorLocale = 'en'): GraphError {
  const details = locale === 'tr'
    ? 'Alıcı telefon numarası izin verilenler listesinde değil: Alıcı telefon numarasını alıcı listesine ekle ve tekrar dene.'
    : 'Recipient phone number not in allowed list: Add recipient phone number to recipient list and try again.';
  return waGraphError(131030, details);
}

export interface WaUserErrorInput {
  code?: number;
  subcode: number;
  status?: number;
  message?: string;
  userTitle: { en: string; tr: string };
  userMsg: { en: string; tr: string };
  locale: ErrorLocale;
  blameFieldSpecs?: string[][];
  errorDataString?: string;
  isTransient?: boolean;
}

export function waUserError(input: WaUserErrorInput): GraphError {
  const errorData = input.errorDataString !== undefined
    ? input.errorDataString
    : input.blameFieldSpecs
      ? { blame_field_specs: input.blameFieldSpecs }
      : undefined;
  return new GraphError({
    status: input.status ?? 400,
    code: input.code ?? 100,
    subcode: input.subcode,
    type: 'OAuthException',
    message: input.message ?? 'Invalid parameter',
    userTitle: input.userTitle[input.locale],
    userMessage: input.userMsg[input.locale],
    isTransient: input.isTransient ?? false,
    // error_data can be a string on real analytics lookback errors (observed Dec 2026)
    ...(errorData !== undefined ? { errorData: errorData as Record<string, unknown> } : {}),
  });
}

export function waWebhookError(code: number, details?: string): Record<string, unknown> {
  const desc = WA_ERRORS[code] ?? WA_ERRORS[131000]!;
  return {
    code: desc.code,
    title: desc.title,
    message: desc.title,
    error_data: {
      details: details ?? desc.details,
    },
    href: WA_ERROR_DOCS_HREF,
  };
}

export function controlError(status: number, code: string, message: string): { status: number; body: Record<string, unknown> } {
  return {
    status,
    body: {
      error: {
        code,
        message,
      },
    },
  };
}
