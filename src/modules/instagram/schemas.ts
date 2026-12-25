// Data-driven validation tables for Instagram Messaging Send API and Messenger Profile.
// docs: business-messaging/instagram-messaging/features/send-message.md
// docs: business-messaging/instagram-messaging/features/ice-breakers.md
// docs: business-messaging/instagram-messaging/features/persistent-menu.md
import { invalidParameter } from '../../core/errors.ts';
import { isPlainObject, type ParamExclusiveRule, type ParamFieldRule } from '../../core/param-check.ts';
import { MAX_BUTTONS, MAX_QUICK_REPLIES, MAX_QUICK_REPLY_TITLE_CHARS, MAX_TEXT_BYTES } from './types.ts';

export const IG_ALLOWED_MESSAGE_KEYS = [
  'text',
  'attachment',
  'attachments',
  'quick_replies',
] as const;

export const IG_SEND_EXCLUSIVES: readonly ParamExclusiveRule[] = [
  {
    keys: ['message', 'sender_action'],
    code: 100,
    subcode: 2018014,
    message: '(#100) Cannot send both message and state at the same time',
  },
];

export const IG_MESSAGE_PRECHECK_RULES: readonly ParamFieldRule[] = [
  {
    path: 'message',
    expected: 'object',
    allowedKeys: IG_ALLOWED_MESSAGE_KEYS,
    unknownKeyParam: 'message',
  },
  {
    path: 'message.text',
    maxUtf8Bytes: MAX_TEXT_BYTES,
    message: () => `(#100) Message text must be ${String(MAX_TEXT_BYTES)} UTF-8 bytes or less`,
  },
  {
    path: 'message.quick_replies',
    expected: 'array',
    maxItems: MAX_QUICK_REPLIES,
    code: 105,
    message: (p) => `(#105) param ${p} has too many elements.`,
  },
  {
    path: 'message.quick_replies.*.title',
    required: true,
    when: (_root, parent) => parent.content_type === 'text',
    subcode: 2018098,
    message: '(#100) Title is required for this quick reply content type',
  },
  {
    path: 'message.attachment.type',
    required: true,
    when: (_root, parent) => isPlainObject(parent),
    message: (p) => `(#100) The parameter ${p} is required`,
  },
];

export const IG_PERSISTENT_MENU_RULES: readonly ParamFieldRule[] = [
  {
    path: 'persistent_menu',
    expected: 'array',
    message: '(#100) persistent_menu must be an array',
  },
  {
    path: 'persistent_menu.*.call_to_actions',
    expected: 'array',
    minItems: 1,
    maxItems: MAX_BUTTONS,
    message: () => `(#100) call_to_actions requires 1-${String(MAX_BUTTONS)} items`,
  },
  {
    path: 'persistent_menu.*.call_to_actions.*.type',
    required: true,
    enum: ['web_url', 'postback'],
    message: (p) => `(#100) Param ${p} is not supported. Please check developer docs for details.`,
  },
  {
    path: 'persistent_menu.*.call_to_actions.*.title',
    required: true,
    message: () => '(#100) Button title is required',
  },
];

function parseObj(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw.trim()) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch { return null; }
  }
  return null;
}

function nonEmpty(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function validateIgQuickReplies(raw: unknown): Array<Record<string, unknown>> | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw invalidParameter('quick_replies must be an array', 'message');
  if (raw.length > MAX_QUICK_REPLIES) {
    throw invalidParameter(`Maximum of ${String(MAX_QUICK_REPLIES)} quick replies are supported`, 'message');
  }
  return raw.map((item) => {
    const obj = parseObj(item);
    if (!obj) throw invalidParameter('Each quick reply must be an object', 'message');
    const contentType = nonEmpty(obj.content_type);
    if (contentType === 'user_phone_number' || contentType === 'user_email') {
      throw invalidParameter(`Quick reply content_type '${contentType}' is disabled for Instagram`, 'message');
    }
    if (contentType !== 'text') throw invalidParameter("Quick reply content_type must be 'text'", 'message');
    const title = nonEmpty(obj.title);
    if (!title) throw invalidParameter('Quick reply title is required', 'message');
    return {
      content_type: 'text',
      title: title.slice(0, MAX_QUICK_REPLY_TITLE_CHARS),
      payload: nonEmpty(obj.payload) ?? title,
    };
  });
}

export function validateIgButtons(raw: unknown, allowEmpty = true): Array<Record<string, unknown>> {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw invalidParameter('buttons must be an array', 'message');
  if (!allowEmpty && raw.length === 0) throw invalidParameter('At least 1 button is required', 'message');
  if (raw.length > MAX_BUTTONS) {
    throw invalidParameter(`Maximum of ${String(MAX_BUTTONS)} buttons are supported`, 'message');
  }
  return raw.map((btn) => {
    const obj = parseObj(btn);
    if (!obj) throw invalidParameter('Each button must be an object', 'message');
    const btnType = nonEmpty(obj.type);
    if (btnType !== 'web_url' && btnType !== 'postback') {
      throw invalidParameter("Only 'web_url' and 'postback' buttons are supported on Instagram", 'message');
    }
    const title = nonEmpty(obj.title);
    if (!title) throw invalidParameter('Button title is required', 'message');
    if (btnType === 'web_url') {
      const url = nonEmpty(obj.url);
      if (!url || !isHttpUrl(url)) throw invalidParameter('Button url must be a valid HTTP(S) URL', 'message');
      return { type: 'web_url', title, url };
    }
    const payload = nonEmpty(obj.payload);
    if (!payload) throw invalidParameter('Postback button payload is required', 'message');
    return { type: 'postback', title, payload };
  });
}
