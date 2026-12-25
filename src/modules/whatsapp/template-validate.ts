// Validation helpers and supported language list for WhatsApp message templates.
// docs: business-messaging/whatsapp/templates/template-management.md
// docs: business-messaging/whatsapp/templates/supported-languages.md
import type { ErrorLocale } from '../../core/errors.ts';
import { waExactError, waParamError, waUserError } from './errors.ts';
import type { WaTemplateComponent } from './types.ts';

export const VALID_CATEGORY_LIST = ['UTILITY', 'MARKETING', 'AUTHENTICATION'] as const;
export const VALID_CATEGORIES = new Set<string>(VALID_CATEGORY_LIST);

// Full historical + current category filter enum observed on GET /{waba}/message_templates (December 2026).
export const VALID_FILTER_CATEGORY_LIST = [
  'ACCOUNT_UPDATE', 'PAYMENT_UPDATE', 'PERSONAL_FINANCE_UPDATE', 'SHIPPING_UPDATE',
  'RESERVATION_UPDATE', 'ISSUE_RESOLUTION', 'APPOINTMENT_UPDATE', 'TRANSPORTATION_UPDATE',
  'TICKET_UPDATE', 'ALERT_UPDATE', 'AUTO_REPLY', 'TRANSACTIONAL', 'OTP', 'UTILITY',
  'MARKETING', 'AUTHENTICATION', 'FREE_SERVICE',
] as const;
export const VALID_FILTER_CATEGORIES = new Set<string>(VALID_FILTER_CATEGORY_LIST);

// Exact orders observed on the real API (December 2026).
const VALID_COMPONENT_TYPE_LIST = [
  'GREETING', 'HEADER', 'BODY', 'FOOTER', 'BUTTONS', 'CAROUSEL', 'ALBUM',
  'LIMITED_TIME_OFFER', 'CALL_PERMISSION_REQUEST', 'TAP_TARGET_CONFIGURATION', 'ATTACHMENT',
] as const;
const VALID_COMPONENT_TYPES = new Set<string>(VALID_COMPONENT_TYPE_LIST);

const VALID_HEADER_FORMAT_LIST = ['TEXT', 'IMAGE', 'DOCUMENT', 'VIDEO', 'LOCATION', 'GIF', 'COLLECTION'] as const;
const VALID_HEADER_FORMATS = new Set<string>(VALID_HEADER_FORMAT_LIST);

const VALID_BUTTON_TYPE_LIST = [
  'QUICK_REPLY', 'URL', 'PHONE_NUMBER', 'OTP', 'MPM', 'CATALOG', 'FLOW',
  'VOICE_CALL', 'VIDEO_CALL', 'POSTBACK', 'BOOKING_STATUS', 'PAYMENT_REQUEST',
  'REQUEST_CONTACT_INFO',
] as const;
const VALID_BUTTON_TYPES = new Set<string>(VALID_BUTTON_TYPE_LIST);

// docs: business-messaging/whatsapp/templates/supported-languages.md
export const SUPPORTED_TEMPLATE_LANGUAGES = new Set<string>([
  'af', 'sq', 'ar', 'ar_EG', 'ar_AE', 'ar_LB', 'ar_MA', 'ar_QA', 'az', 'be_BY', 'bn', 'bn_IN',
  'bg', 'ca', 'zh_CN', 'zh_HK', 'zh_TW', 'hr', 'cs', 'da', 'prs_AF', 'nl', 'nl_BE',
  'en', 'en_GB', 'en_US', 'en_AE', 'en_AU', 'en_CA', 'en_GH', 'en_IE', 'en_IN', 'en_JM',
  'en_MY', 'en_NZ', 'en_QA', 'en_SG', 'en_UG', 'en_ZA', 'et', 'fil', 'fi', 'fr', 'fr_BE',
  'fr_CA', 'fr_CH', 'fr_CI', 'fr_MA', 'ka', 'de', 'de_AT', 'de_CH', 'el', 'gu', 'ha', 'he',
  'hi', 'hu', 'id', 'ga', 'it', 'ja', 'kn', 'kk', 'rw_RW', 'ko', 'ky_KG', 'lo', 'lv', 'lt',
  'mk', 'ms', 'ml', 'mr', 'nb', 'ps_AF', 'fa', 'pl', 'pt_BR', 'pt_PT', 'pa', 'ro', 'ru',
  'sr', 'si_LK', 'sk', 'sl', 'es', 'es_AR', 'es_CL', 'es_CO', 'es_CR', 'es_DO', 'es_EC',
  'es_HN', 'es_MX', 'es_PA', 'es_PE', 'es_ES', 'es_UY', 'sw', 'sv', 'ta', 'te', 'th', 'tr',
  'uk', 'ur', 'uz', 'vi', 'zu',
]);

const VALID_NAME_RE = /^[a-z0-9_]+$/;
const VAR_RE = /\{\{[^{}]+\}\}/g;

function missingComponentFieldsError(type: string, missing: readonly string[], locale: ErrorLocale): never {
  const list = missing.join(', ');
  throw waUserError({
    subcode: 2388043,
    locale,
    userTitle: {
      en: 'Message template "components" parameter is missing expected field(s)',
      tr: 'Mesaj şablonu "bileşenler" parametresinde beklenen alan veya alanlar eksik',
    },
    userMsg: {
      en: `Component of type ${type} is missing expected field(s) (${list})`,
      tr: `${type} türünün bileşeninde beklenen alan veya alanlar eksik (${list})`,
    },
  });
}

function checkVariableWordRatio(text: string, category: string, locale: ErrorLocale): void {
  if (category === 'AUTHENTICATION') return;
  const vars = text.match(VAR_RE) ?? [];
  if (vars.length === 0) return;
  const staticWords = text.replace(VAR_RE, ' ').trim().split(/\s+/).filter(Boolean);
  // Real API triggers 2388293 when non-variable words are too few for the number of variables.
  if (staticWords.length < 2 * vars.length + 1) {
    throw waUserError({
      subcode: 2388293,
      locale,
      userTitle: {
        en: 'Parameters Exceeds Word Ratio Limit',
        tr: 'Parametreler Sözcük Oranı Sınırı Aştı',
      },
      userMsg: {
        en: 'This template contains too many variables for its length. Reduce the number of variables or increase the message length.',
        tr: 'Bu şablon, uzunluğuna göre çok fazla değişken içeriyor. Değişken sayısını azaltın veya mesaj uzunluğunu artırın.',
      },
    });
  }
}

function validateButtonsGrouping(buttons: Array<Record<string, unknown>>): void {
  if (buttons.length > 10) throw waParamError('Templates can have at most 10 buttons.');
  let transitions = 0;
  let prevIsQuick: boolean | null = null;
  for (const btn of buttons) {
    const isQuick = String(btn.type ?? '').toUpperCase() === 'QUICK_REPLY';
    if (prevIsQuick !== null && isQuick !== prevIsQuick) transitions += 1;
    prevIsQuick = isQuick;
  }
  if (transitions > 1) {
    throw waParamError('Invalid button grouping: QUICK_REPLY buttons must be grouped together.');
  }
}

function validateComponentPreChecks(components: unknown, category: string, locale: ErrorLocale): void {
  if (!Array.isArray(components)) {
    throw waExactError('(#100) Param components[0] must be a JSON object.');
  }
  for (let i = 0; i < components.length; i += 1) {
    const raw = components[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw waExactError(`(#100) Param components[${i}] must be a JSON object.`);
    }
    const comp = raw as WaTemplateComponent;
    const rawType = comp.type === undefined || comp.type === null ? '' : String(comp.type);
    if (!rawType) missingComponentFieldsError('UNKNOWN', ['type'], locale);
    if (!VALID_COMPONENT_TYPES.has(rawType)) {
      throw waExactError(
        `(#100) Param components[${i}]['type'] must be one of {${VALID_COMPONENT_TYPE_LIST.join(', ')}} - got "${rawType}".`,
      );
    }
    if (rawType === 'HEADER') {
      if (comp.format === undefined || comp.format === null || String(comp.format) === '') {
        missingComponentFieldsError('HEADER', ['format'], locale);
      }
      const fmt = String(comp.format);
      if (!VALID_HEADER_FORMATS.has(fmt)) {
        throw waExactError(
          `(#100) Param components[${i}]['format'] must be one of {${VALID_HEADER_FORMAT_LIST.join(', ')}} - got "${fmt}".`,
        );
      }
      if (fmt === 'TEXT' && (typeof comp.text !== 'string' || comp.text.length === 0)) {
        missingComponentFieldsError('HEADER', ['text'], locale);
      }
    } else if (rawType === 'BODY') {
      if (typeof comp.text !== 'string' || comp.text.length === 0) {
        missingComponentFieldsError('BODY', ['text'], locale);
      }
      checkVariableWordRatio(comp.text, category, locale);
    } else if (rawType === 'FOOTER') {
      if (typeof comp.text !== 'string' || comp.text.length === 0) {
        missingComponentFieldsError('FOOTER', ['text'], locale);
      }
    } else if (rawType === 'BUTTONS') {
      if (!Array.isArray(comp.buttons) || comp.buttons.length === 0) {
        missingComponentFieldsError('BUTTONS', ['buttons'], locale);
      }
      for (let j = 0; j < comp.buttons.length; j += 1) {
        const btn = comp.buttons[j];
        if (!btn || typeof btn !== 'object' || Array.isArray(btn)) {
          throw waExactError(`(#100) Param components[${i}]['buttons'][${j}] must be a JSON object.`);
        }
        const bType = btn.type === undefined || btn.type === null ? '' : String(btn.type);
        if (!bType) missingComponentFieldsError('BUTTONS', ['type'], locale);
        if (!VALID_BUTTON_TYPES.has(bType)) {
          throw waExactError(
            `(#100) Param components[${i}]['buttons'][${j}]['type'] must be one of {${VALID_BUTTON_TYPE_LIST.join(', ')}} - got "${bType}".`,
          );
        }
      }
    }
  }
}

export function validateComponentTypes(components: unknown): void {
  validateComponentPreChecks(components, 'UTILITY', 'en');
}

export function validateTemplateComponents(components: unknown, category = 'UTILITY', locale: ErrorLocale = 'en'): WaTemplateComponent[] {
  if (!Array.isArray(components) || components.length === 0) {
    throw waParamError('components must be a non-empty array.');
  }
  validateComponentPreChecks(components, category, locale);
  const normalized: WaTemplateComponent[] = [];
  for (const raw of components) {
    const comp = raw as WaTemplateComponent;
    const type = String(comp.type).toUpperCase();
    if (type === 'HEADER' && String(comp.format ?? 'TEXT').toUpperCase() === 'TEXT') {
      if (typeof comp.text === 'string' && comp.text.length > 60) {
        throw waParamError('Header text exceeds 60 characters.');
      }
    }
    if (type === 'BODY' && typeof comp.text === 'string' && comp.text.length > 1024) {
      throw waParamError('BODY text exceeds 1024 characters.');
    }
    if (type === 'FOOTER' && typeof comp.text === 'string' && comp.text.length > 60) {
      throw waParamError('FOOTER text exceeds 60 characters.');
    }
    if (type === 'BUTTONS' && Array.isArray(comp.buttons)) {
      validateButtonsGrouping(comp.buttons);
    }
    normalized.push({ ...comp, type });
  }
  return normalized;
}

/** Validates required fields, enums, component schema/ratio, name and language in Meta's real order. */
export function validateTemplateCreateParams(
  params: Record<string, unknown>,
  locale: ErrorLocale,
): { name: string; language: string; category: string; libraryName: string } {
  const name = typeof params.name === 'string' ? params.name.trim() : '';
  const rawCategory = typeof params.category === 'string' ? params.category.trim() : '';
  const language = typeof params.language === 'string' ? params.language.trim() : '';
  const category = rawCategory.toUpperCase();
  if (!name) throw waExactError('(#100) The parameter name is required.');
  if (!rawCategory) {
    throw waUserError({
      subcode: 2388412,
      locale,
      // Real API returns English wording here even with Turkish locale (observed December 2026).
      userTitle: { en: 'Category is required', tr: 'Category is required' },
      userMsg: { en: 'The parameter category is required.', tr: 'The parameter category is required.' },
    });
  }
  if (!language) {
    throw waUserError({
      subcode: 2388413,
      locale,
      userTitle: { en: 'Language is required', tr: 'Language is required' },
      userMsg: { en: 'The parameter language is required.', tr: 'The parameter language is required.' },
    });
  }
  if (!VALID_CATEGORIES.has(category)) {
    throw waExactError(`(#100) Param category must be one of {${VALID_CATEGORY_LIST.join(', ')}} - got "${rawCategory}".`);
  }
  if (params.components !== undefined && params.components !== null) {
    validateComponentPreChecks(params.components, category, locale);
  }
  const libraryName = typeof params.library_template_name === 'string' ? params.library_template_name.trim() : '';
  if (!libraryName && (params.components === undefined || params.components === null)) {
    throw waUserError({
      subcode: 2388230,
      locale,
      userTitle: {
        en: 'Missing both components and library template name',
        tr: 'Hem bileşenler hem de kütüphane şablonu adı eksik',
      },
      userMsg: {
        en: 'To create an HSM, you need to provide the message content in components or provide the library template name to clone the content from. Provide one of the two and retry.',
        tr: 'Bir HSM oluşturmak için components içinde mesaj içeriğini veya içeriğin klonlanacağı library_template_name değerini sağlamalısınız. İkisinden birini sağlayıp yeniden deneyin.',
      },
    });
  }
  if (name.length > 512 || !VALID_NAME_RE.test(name)) {
    throw waUserError({
      subcode: 2388046,
      locale,
      blameFieldSpecs: [['name']],
      userTitle: { en: 'Name Format Incorrect', tr: 'Ad Formatı Yanlış' },
      userMsg: {
        en: 'Message template name can only contain lowercase letters and underscores.',
        tr: 'Mesaj şablonu adı yalnızca küçük harfler ve alt çizgiler içerebilir.',
      },
    });
  }
  if (!SUPPORTED_TEMPLATE_LANGUAGES.has(language)) {
    throw waUserError({
      subcode: 2388049,
      locale,
      blameFieldSpecs: [['language']],
      userTitle: {
        en: 'Message template language is not supported',
        tr: 'Mesaj şablonu dili desteklenmiyor',
      },
      userMsg: {
        en: 'Content cannot be added for this language because it is not available for message templates. Please try again with a different language.',
        tr: 'Bu dil mesaj şablonlarında kullanılamadığından, bu dil için içerik eklenemiyor. Lütfen farklı bir dille tekrar deneyin.',
      },
    });
  }
  return { name, language, category, libraryName };
}
