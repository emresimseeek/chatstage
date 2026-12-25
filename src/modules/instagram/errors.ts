// Documented Instagram Platform and Instagram Messaging errors.
// docs: instagram-platform/instagram-graph-api/reference/error-codes.md
// docs: instagram-platform/reference/instagram-media/insights.md
// docs: business-messaging/instagram-messaging/features/send-message.md
import { GraphError, type ErrorLocale } from '../../core/errors.ts';

export function igError(options: {
  status?: number;
  code: number;
  subcode?: number;
  message: string;
  userTitle?: string;
  userMessage?: string;
  isTransient?: boolean;
}): GraphError {
  return new GraphError({
    status: options.status ?? 400,
    code: options.code,
    subcode: options.subcode,
    type: 'OAuthException',
    message: options.message,
    userTitle: options.userTitle,
    userMessage: options.userMessage,
    isTransient: options.isTransient,
  });
}

// docs: instagram-platform/instagram-graph-api/reference/error-codes.md
export function igQuotaExceeded(): GraphError {
  return igError({
    code: 9,
    subcode: 2207042,
    message: 'You reached maximum number of posts that is allowed to be published by Content Publishing API.',
    userTitle: 'Publishing limit reached',
    userMessage: 'The app user has reached their daily publishing limit.',
  });
}

export function igMediaNotFound(mediaId: string): GraphError {
  return igError({
    code: 24,
    subcode: 2207006,
    message: `The media with ${mediaId} cannot be found`,
  });
}

export function igContainerNotFound(creationId: string): GraphError {
  return igError({
    code: 24,
    subcode: 2207008,
    message: `The media builder with creation id = ${creationId} does not exist or has been expired.`,
  });
}

export function igMediaExpired(): GraphError {
  return igError({
    code: -2,
    subcode: 2207020,
    message: 'The media you are trying to access has expired. Please try to upload again.',
  });
}

export function igUnknownMediaType(mediaType: string): GraphError {
  return igError({
    code: 100,
    subcode: 2207023,
    message: `The media type ${mediaType} is unknown.`,
  });
}

export function igCarouselCountInvalid(maxItems: number): GraphError {
  return igError({
    code: 100,
    subcode: 2207028,
    message: `Your post won't work as a carousel. Carousels need at least 2 photos/videos and no more than ${String(maxItems)} photos/videos.`,
  });
}

export function igTagLimitExceeded(maxTags: number): GraphError {
  return igError({
    code: 100,
    subcode: 2207040,
    message: `Cannot use more than ${String(maxTags)} tags per created media.`,
  });
}

export function igUnsupportedVideoFormat(): GraphError {
  return igError({
    code: 352,
    subcode: 2207026,
    message: 'The video format is not supported. Please check spec for supported video format.',
  });
}

export function igInvalidMediaUrl(uri: string): GraphError {
  return igError({
    code: 9004,
    subcode: 2207052,
    message: `The media could not be fetched from this uri: ${uri}`,
  });
}

export function igMediaNotReady(): GraphError {
  return igError({
    code: 9007,
    subcode: 2207027,
    message: 'The media is not ready for publishing, please wait for a moment',
  });
}

export function igImageTooLarge(limitLabel = '8 MiB'): GraphError {
  return igError({
    code: 36000,
    subcode: 2207004,
    message: `The image is too large to download. It should be less than ${limitLabel}.`,
    userTitle: 'Image size too large',
    userMessage: `The image is too large to download. It should be less than ${limitLabel}.`,
  });
}

export function igUnsupportedImageFormat(current: string, supported = 'JPEG'): GraphError {
  return igError({
    code: 36001,
    subcode: 2207005,
    message: `The image format ${current} is not supported. Supported formats are: ${supported}.`,
  });
}

export function igInvalidAspectRatio(ratio: string): GraphError {
  return igError({
    code: 36003,
    subcode: 2207009,
    message: `The submitted image with aspect ratio ${ratio} cannot be published. Please submit an image with a valid aspect ratio.`,
  });
}

export function igCaptionTooLong(length: number, maxLength = 2200): GraphError {
  return igError({
    code: 36004,
    subcode: 2207010,
    message: `The submitted image's caption was ${String(length)} characters long. The maximum number of characters permitted for a caption is ${String(maxLength)}. Please submit media with a shorter caption.`,
  });
}

export function igRestrictedAccount(): GraphError {
  return igError({
    code: 25,
    subcode: 2207050,
    message: 'The Instagram account is restricted.',
  });
}

// docs: instagram-platform/reference/instagram-media/insights.md
export function igNotEnoughViewers(): GraphError {
  return igError({
    status: 400,
    code: 10,
    message: '(#10) Not enough viewers for the media to show insights',
  });
}

// docs: business-messaging/instagram-messaging/features/send-message.md
// Error code 10, subcode 2534022 for messages sent outside the allowed messaging window.
export function igOutsideMessagingWindow(windowLabel: string): GraphError {
  return igError({
    status: 400,
    code: 10,
    subcode: 2534022,
    message: `(#10) This message is sent outside of allowed window (${windowLabel}).`,
  });
}

export function igUserConsentRequired(): GraphError {
  return igError({
    status: 400,
    code: 100,
    message: '(#100) User consent is required to access user profile.',
  });
}

export function igPrivateReplyUnavailable(reason: string): GraphError {
  return igError({
    status: 400,
    code: 100,
    message: `(#100) Private reply cannot be sent: ${reason}`,
  });
}

export function igParamError(message: string): GraphError {
  return igError({ status: 400, code: 100, message: message.startsWith('(#100)') ? message : `(#100) ${message}` });
}

export function igEnumParamError(param: string, allowed: readonly string[], got: string): GraphError {
  return igParamError(`Param ${param} must be one of {${allowed.join(', ')}} - got "${got}".`);
}

export function igFacebookLoginOnly(feature: string): GraphError {
  return igError({
    status: 400,
    code: 100,
    message: `(#100) ${feature} is only available for the Instagram API with Facebook Login.`,
  });
}

export function igPageNotLinked(locale: ErrorLocale = 'en'): GraphError {
  // Observed on real API, December 2026: conversations?platform=instagram on an unlinked Page returns (#100)/2534013.
  return igError({
    status: 400,
    code: 100,
    subcode: 2534013,
    message: locale === 'tr'
      ? '(#100) Sayfa bir Instagram hesabına bağlı değil veya bağlı IG hesabı, profesyonel hesap değil'
      : '(#100) The Page is not linked to an Instagram account or the linked IG account is not a professional account',
  });
}
