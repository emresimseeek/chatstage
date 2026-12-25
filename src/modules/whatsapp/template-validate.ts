// Validation helpers and supported language list for WhatsApp message templates.
// docs: business-messaging/whatsapp/templates/template-management.md
// docs: business-messaging/whatsapp/templates/supported-languages.md
import type { ErrorLocale } from '../../core/errors.ts';
import { waExactError, waParamError, waUserError } from './errors.ts';
import type { WaTemplateComponent } from './types.ts';

export const VALID_CATEGORY_LIST = ['UTILITY', 'MARKETING', 'AUTHENTICATION'] as const;
export const VALID_CATEGORIES = new Set<string>(VALID_CATEGORY_LIST);

// Exact order observed on the real API (December 2026).
const VALID_COMPONENT_TYPE_LIST = [
  'GREETING',
  'HEADER',
  'BODY',
  'FOOTER',
  'BUTTONS',
  'CAROUSEL',
  'ALBUM',
  'LIMITED_TIME_OFFER',
  'CALL_PERMISSION_REQUEST',
  'TAP_TARGET_CONFIGURATION',
  'ATTACHMENT',
] as const;
const VALID_COMPONENT_TYPES = new Set<string>(VALID_COMPONENT_TYPE_LIST);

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

function validateButtonsGrouping(buttons: Array<Record<string, unknown>>): void {
  if (buttons.length > 10) {
    throw waParamError('Templates can have at most 10 buttons.');
  }
  let transitions = 0;
  let prevIsQuick: boolean | null = null;
  for (const btn of buttons) {
    const isQuick = String(btn.type ?? '').toUpperCase() === 'QUICK_REPLY';
    if (prevIsQuick !== null && isQuick !== prevIsQuick) {
      transitions += 1;
    }
    prevIsQuick = isQuick;
  }
  if (transitions > 1) {
    throw waParamError('Invalid button grouping: QUICK_REPLY buttons must be grouped together.');
  }
}

export function validateComponentTypes(components: unknown): void {
  if (!Array.isArray(components)) return;
  for (let i = 0; i < components.length; i += 1) {
    const raw = components[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw waParamError('Each template component must be an object.');
    }
    const comp = raw as WaTemplateComponent;
    const rawType = comp.type === undefined || comp.type === null ? '' : String(comp.type);
    if (!rawType) throw waParamError('Template component is missing type.');
    if (!VALID_COMPONENT_TYPES.has(rawType)) {
      throw waExactError(
        `(#100) Param components[${i}]['type'] must be one of {${VALID_COMPONENT_TYPE_LIST.join(', ')}} - got "${rawType}".`,
      );
    }
  }
}

export function validateTemplateComponents(components: unknown): WaTemplateComponent[] {
  if (!Array.isArray(components) || components.length === 0) {
    throw waParamError('components must be a non-empty array.');
  }
  validateComponentTypes(components);
  const normalized: WaTemplateComponent[] = [];
  for (const raw of components) {
    const comp = raw as WaTemplateComponent;
    const type = String(comp.type).toUpperCase();
    if (type === 'HEADER' && String(comp.format ?? 'TEXT').toUpperCase() === 'TEXT') {
      if (typeof comp.text === 'string' && comp.text.length > 60) {
        throw waParamError('Header text exceeds 60 characters.');
      }
    }
    if (type === 'BODY') {
      if (typeof comp.text !== 'string' || comp.text.length === 0) {
        throw waParamError('BODY component requires text.');
      }
      if (comp.text.length > 1024) {
        throw waParamError('BODY text exceeds 1024 characters.');
      }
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

/** Validates required fields, enums, component types, content presence, name and language in Meta's real order. */
export function validateTemplateCreateParams(
  params: Record<string, unknown>,
  locale: ErrorLocale,
): { name: string; language: string; category: string; libraryName: string } {
  const name = typeof params.name === 'string' ? params.name.trim() : '';
  const language = typeof params.language === 'string' ? params.language.trim() : '';
  const rawCategory = typeof params.category === 'string' ? params.category.trim() : '';
  const category = rawCategory.toUpperCase();
  if (!name) throw waExactError('(#100) The parameter name is required.');
  if (!language) throw waExactError('(#100) The parameter language is required.');
  if (!rawCategory) throw waExactError('(#100) The parameter category is required.');
  if (!VALID_CATEGORIES.has(category)) {
    throw waExactError(`(#100) Param category must be one of {${VALID_CATEGORY_LIST.join(', ')}} - got "${rawCategory}".`);
  }
  // Check components[i]['type'] enum before state/duplicate checks (observed on real API, Dec 2026).
  if (params.components !== undefined && params.components !== null) {
    validateComponentTypes(params.components);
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
      userTitle: {
        en: 'Name Format Incorrect',
        tr: 'Ad Formatı Yanlış',
      },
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
