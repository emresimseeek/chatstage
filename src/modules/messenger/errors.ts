// Documented Messenger Platform error builders.
// docs: business-messaging/messenger-platform/send-messages.md
// docs: business-messaging/messenger-platform/send-messages/saving-assets.md
// docs: business-messaging/messenger-platform/send-messages/template/media.md
// docs: business-messaging/messenger-platform/send-messages/template/product.md
// docs: business-messaging/messenger-platform/identity/user-profile.md
import { GraphError, type ErrorLocale } from '../../core/errors.ts';

export function isWellFormedPsid(id: string): boolean {
  return /^\d{10,}$/.test(id);
}

export function messengerInvalidParam(message: string, subcode?: number, blameField?: string): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    subcode,
    type: 'OAuthException',
    message: message.startsWith('(#100)') ? message : `(#100) ${message}`,
    ...(blameField ? { errorData: { blame_field_specs: [[blameField]] } } : {}),
  });
}

export function messengerEnumError(param: string, allowed: readonly string[], got: string): GraphError {
  return messengerInvalidParam(`Param ${param} must be one of {${allowed.join(', ')}} - got "${got}".`);
}

export function messengerCannotSendToId(): GraphError {
  return messengerInvalidParam('Parameter error: You cannot send messages to this id');
}

export function messengerUnexpectedInternalError(locale: ErrorLocale = 'en'): GraphError {
  // Observed on real API, December 2026: well-formed but foreign PSID returns 400 (#-1)/2018012.
  return new GraphError({
    status: 400,
    code: -1,
    subcode: 2018012,
    type: 'OAuthException',
    message: locale === 'tr' ? '(#-1) Beklenmeyen dahili hata' : '(#-1) Unexpected internal error',
  });
}

export function messengerOnlyOneMessageField(): GraphError {
  // Observed on real API, December 2026: text + attachment together returns (#100)/2018191.
  return messengerInvalidParam(
    'Only one of the text, attachment, and dynamic_text fields can be specified',
    2018191,
  );
}

export function messengerQuickReplyTitleRequired(): GraphError {
  // Observed on real API, December 2026: text quick reply without title returns (#100)/2018098.
  return messengerInvalidParam(
    'Title is required for this quick reply content type',
    2018098,
  );
}

export function messengerTooManyQuickReplies(): GraphError {
  // Observed on real API, December 2026: >13 quick replies returns code 105.
  return new GraphError({
    status: 400,
    code: 105,
    type: 'OAuthException',
    message: '(#105) param message[quick_replies] has too many elements.',
  });
}

export function messengerServiceUnavailable(): GraphError {
  // Observed on real API, December 2026: conversations?user_id=<unknown> returns code 2 transient error.
  return new GraphError({
    status: 400,
    code: 2,
    type: 'OAuthException',
    isTransient: true,
    message: '(#2) Service temporarily unavailable',
  });
}

export function messengerInvalidRecipientId(): GraphError {
  return messengerInvalidParam('Param recipient is not a valid PSID/live_chat_id/IGSID ID');
}

export function invalidAttachmentId(): GraphError {
  return messengerInvalidParam(
    'Possible invalid ID or you do not own the attachment.',
    2018074,
    'message',
  );
}

export function attachmentFetchFailed(detail = 'Failed to fetch the file from the URL.'): GraphError {
  return messengerInvalidParam(detail, 2018008, 'message');
}

export function attachmentUploadFailed(detail = 'Upload attachment failure.'): GraphError {
  return messengerInvalidParam(detail, 2018047, 'message');
}

export function attachmentVideoTimeout(): GraphError {
  return messengerInvalidParam('Video upload timed out or video is corrupted.', 2018294, 'message');
}

export function mediaTemplateError(subcode: 2018173 | 2018175 | 2018182 | 2018183 | 2018184 | 2018185 | 2018186 | 2018187 | 2018188, message: string): GraphError {
  return messengerInvalidParam(message, subcode, 'message');
}

export function invalidProductId(productId?: string): GraphError {
  const detail = productId ? `Invalid product id: ${productId}` : 'Invalid product id.';
  return messengerInvalidParam(detail, 2018320, 'message');
}

export function productTemplateVersionUnsupported(): GraphError {
  return messengerInvalidParam(
    'Product template is not supported below version 8. Use api version 8 or higher to use product templates.',
    2018328,
    'message',
  );
}

export function noProfileAvailable(): GraphError {
  return new GraphError({
    status: 400,
    code: 100,
    subcode: 2018218,
    type: 'OAuthException',
    message: 'No profile available for this user.',
  });
}

export function outsideMessagingWindow(): GraphError {
  return new GraphError({
    status: 400,
    code: 10,
    subcode: 2018278,
    type: 'OAuthException',
    message: '(#10) This message is sent outside of allowed window. Learn more about the new policy here: https://developers.facebook.com/docs/messenger-platform/policy-overview',
  });
}

export function messengerPermissionDenied(permission = 'pages_messaging'): GraphError {
  return new GraphError({
    status: 403,
    code: 10,
    type: 'OAuthException',
    message: `(#10) Requires ${permission} permission to perform this action`,
  });
}

export function pageAccessTokenRequired(): GraphError {
  // Observed on the real API, December 2026: calling Page messaging edges with a non-Page token returns 400 #190 without subcode.
  return new GraphError({
    status: 400,
    code: 190,
    type: 'OAuthException',
    message: '(#190) This method must be called with a Page Access Token',
  });
}

export function personNotAvailable(recipientId?: string): GraphError {
  return new GraphError({
    status: 400,
    code: 551,
    subcode: 1545041,
    type: 'OAuthException',
    message: recipientId
      ? `(#551) This person isn't available right now (${recipientId}).`
      : "(#551) This person isn't available right now.",
  });
}
