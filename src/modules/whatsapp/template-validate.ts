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
const MEDIA_HEADER_FORMATS = new Set(['IMAGE', 'VIDEO', 'DOCUMENT', 'GIF']);
const BUTTON_REQUIRED_FIELDS: Record<string, readonly string[]> = {
  URL: ['text', 'url'],
  PHONE_NUMBER: ['text', 'phone_number'],
  QUICK_REPLY: ['text'],
  COPY_CODE: ['example'],
  FLOW: ['text'],
  CATALOG: ['text'],
  MPM: ['text'],
  VOICE_CALL: ['text'],
  VIDEO_CALL: ['text'],
};

export function templateLanguageLabel(code: string): string {
  try {
    const label = new Intl.DisplayNames(['en'], { type: 'language' }).of(code.replace('_', '-'));
    if (label) return label;
  } catch {
    // Fall back to raw code.
  }
  return code;
}

function charLimitError(label: string, max: number, locale: ErrorLocale): never {
  const fmt = new Intl.NumberFormat(locale === 'tr' ? 'tr-TR' : 'en-US').format(max);
  throw waUserError({
    subcode: 2388040,
    locale,
    userTitle: {
      en: 'Character Limit Exceeded',
      tr: 'Karakter Sınırı Aşıldı',
    },
    userMsg: {
      en: `${label} field can have at most ${fmt} characters.`,
      tr: `${label} alanında en fazla ${fmt} karakter olabilir.`,
    },
  });
}

function missingHeaderExampleError(fmt: string, locale: ErrorLocale): never {
  throw waUserError({
    subcode: 2388273,
    locale,
    userTitle: {
      en: 'Missing Sample Parameter for Header Type',
      tr: 'Başlık Türü için Örnek Parametre Eksik',
    },
    userMsg: {
      en: `Templates with ${fmt} header type require a sample, but none was provided. Please update the header type or provide a valid sample parameter.`,
      tr: `${fmt} başlık türüne sahip şablonlar için bir örnek gerekiyor, ancak sağlanmadı. Lütfen başlık türünü güncelleyin veya geçerli bir örnek parametresi sağlayın.`,
    },
  });
}

function missingButtonFieldsError(index: number, missing: readonly string[], locale: ErrorLocale): never {
  const list = missing.join(', ');
  throw waUserError({
    subcode: 2388050,
    locale,
    userTitle: {
      en: 'Message template is missing some fields',
      tr: 'Mesaj şablonunda bazı alanlar eksik',
    },
    userMsg: {
      en: `Button at index ${index} is missing expected fields (${list})`,
      tr: `${index} dizinindeki düğmede beklenen alanlar (${list}) eksik`,
    },
  });
}

function hasHeaderMediaExample(example: unknown): boolean {
  if (!example || typeof example !== 'object' || Array.isArray(example)) return false;
  const handles = (example as Record<string, unknown>).header_handle;
  return Array.isArray(handles) && handles.some((h) => typeof h === 'string' && h.trim().length > 0);
}

function hasPositionalGap(text: string): boolean {
  const nums = [...text.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number.parseInt(m[1]!, 10));
  if (nums.length === 0) return false;
  const unique = [...new Set(nums)].sort((a, b) => a - b);
  for (let i = 0; i < unique.length; i += 1) {
    if (unique[i] !== i + 1) return true;
  }
  return false;
}

function checkBodyVariables(text: string, category: string, locale: ErrorLocale): void {
  if (category === 'AUTHENTICATION') return;
  const trimmed = text.trim();
  if (/^\{\{[^{}]+\}\}/.test(trimmed) || /\{\{[^{}]+\}\}$/.test(trimmed)) {
    throw waUserError({
      subcode: 2388299,
      locale,
      userTitle: {
        en: 'Parameters Cannot Be at the Start or End',
        tr: 'Parametreler Başta veya Sonda Kullanılamaz',
      },
      userMsg: {
        en: 'Variables cannot be at the start or end of the template.',
        tr: 'Değişkenler şablonun başında veya sonunda olamaz.',
      },
    });
  }
  if (hasPositionalGap(text)) {
    missingComponentFieldsError('BODY', ['example'], locale);
  }
  checkVariableWordRatio(text, category, locale);
}

function checkBodyFormatting(text: string, locale: ErrorLocale): void {
  if (text.includes('{{}}') || /\n{3,}/.test(text)) {
    throw waUserError({
      subcode: 2388072,
      locale,
      userTitle: {
        en: 'Message Body Format Incorrect',
        tr: 'Mesaj Gövdesi Formatı Yanlış',
      },
      userMsg: {
        en: 'The body text contains invalid formatting or empty variable brackets.',
        tr: 'Gövde metni geçersiz biçimlendirme veya boş değişken parantezleri içeriyor.',
      },
    });
  }
}

function validateHeaderComponent(comp: WaTemplateComponent, i: number, locale: ErrorLocale): void {
  if (comp.format === undefined || comp.format === null || String(comp.format) === '') {
    missingComponentFieldsError('HEADER', ['format'], locale);
  }
  const fmt = String(comp.format);
  if (!VALID_HEADER_FORMATS.has(fmt)) {
    throw waExactError(
      `(#100) Param components[${i}]['format'] must be one of {${VALID_HEADER_FORMAT_LIST.join(', ')}} - got "${fmt}".`,
    );
  }
  if (fmt === 'TEXT') {
    if (typeof comp.text !== 'string' || comp.text.length === 0) {
      missingComponentFieldsError('HEADER', ['text'], locale);
    }
    if (comp.text.length > 60) charLimitError('Header', 60, locale);
  } else if (MEDIA_HEADER_FORMATS.has(fmt) && !hasHeaderMediaExample(comp.example)) {
    missingHeaderExampleError(fmt, locale);
  }
}

function validateButtonsComponent(comp: WaTemplateComponent, i: number, locale: ErrorLocale): void {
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
    const required = BUTTON_REQUIRED_FIELDS[bType];
    if (required) {
      const missing = required.filter((k) => {
        const val = btn[k];
        return val === undefined || val === null || (typeof val === 'string' && val.trim().length === 0);
      });
      if (missing.length > 0) missingButtonFieldsError(j, missing, locale);
    }
  }
}

function unsupportedLanguageError(locale: ErrorLocale): never {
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
  const seenTypes = new Set<string>();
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
    if (seenTypes.has(rawType)) {
      throw waUserError({
        subcode: 2388044,
        locale,
        userTitle: {
          en: "Message template 'components' parameter contains duplicate components",
          tr: "Mesaj şablonunun 'components' parametresi yinelenen bileşenler içeriyor",
        },
        userMsg: {
          en: 'The components field contains multiple sub-objects of the same type',
          tr: 'bileşen alanı aynı türde birden çok alt nesne içeriyor',
        },
      });
    }
    seenTypes.add(rawType);
    if (rawType === 'HEADER') {
      validateHeaderComponent(comp, i, locale);
    } else if (rawType === 'BODY') {
      if (typeof comp.text !== 'string' || comp.text.length === 0) {
        missingComponentFieldsError('BODY', ['text'], locale);
      }
      if (comp.text.length > 1024) charLimitError('Body (or Content)', 1024, locale);
      checkBodyFormatting(comp.text, locale);
      checkBodyVariables(comp.text, category, locale);
    } else if (rawType === 'FOOTER') {
      if (typeof comp.text !== 'string' || comp.text.length === 0) {
        missingComponentFieldsError('FOOTER', ['text'], locale);
      }
      if (comp.text.length > 60) charLimitError('Footer', 60, locale);
    } else if (rawType === 'BUTTONS') {
      validateButtonsComponent(comp, i, locale);
    }
  }
  if (components.length > 0 && category !== 'AUTHENTICATION' && !seenTypes.has('BODY')) {
    throw waUserError({
      subcode: 2388045,
      locale,
      userTitle: {
        en: "Message template 'components' parameter is missing expected component",
        tr: "Mesaj şablonu 'bileşenleri' parametresinde beklenen bileşen eksik",
      },
      userMsg: {
        en: 'Component of type BODY is required',
        tr: 'BODY türünde bileşen gerekli',
      },
    });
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
  const rawLanguage = params.language;
  const languageIsBlank = rawLanguage === undefined || rawLanguage === null
    || (typeof rawLanguage === 'string' && rawLanguage.trim() === '');
  const language = typeof rawLanguage === 'string' ? rawLanguage.trim() : '';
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
  if (languageIsBlank) {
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
  if (!language || !SUPPORTED_TEMPLATE_LANGUAGES.has(language)) {
    unsupportedLanguageError(locale);
  }
  return { name, language, category, libraryName };
}
