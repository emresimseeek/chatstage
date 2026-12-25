// Validation helpers and supported language list for WhatsApp message templates.
// docs: business-messaging/whatsapp/templates/template-management.md
// docs: business-messaging/whatsapp/templates/supported-languages.md
import type { ErrorLocale } from '../../core/errors.ts';
import { waExactError, waParamError, waUserError } from './errors.ts';
import {
  AUTH_COMPONENT_ALLOWED_KEYS,
  TEMPLATE_COMPONENT_LIMITS,
  VALID_PARAMETER_FORMAT_LIST,
  VALID_PARAMETER_FORMATS,
} from './schema-tables.ts';
import {
  MEDIA_HEADER_FORMATS,
  SUPPORTED_TEMPLATE_LANGUAGES,
  templateLanguageLabel,
  VALID_CATEGORIES,
  VALID_CATEGORY_LIST,
  VALID_COMPONENT_TYPE_LIST,
  VALID_COMPONENT_TYPES,
  VALID_FILTER_CATEGORIES,
  VALID_FILTER_CATEGORY_LIST,
  VALID_HEADER_FORMAT_LIST,
  VALID_HEADER_FORMATS,
} from './template-constants.ts';
import {
  allowedButtonTypesForCategory,
  validateButtonCounts,
  validateCallPermissionComponent,
  validateCarouselComponent,
  validateLimitedTimeOfferComponent,
  validateSingleButton,
} from './template-rules.ts';
import type { WaTemplateComponent } from './types.ts';

export {
  SUPPORTED_TEMPLATE_LANGUAGES,
  templateLanguageLabel,
  VALID_CATEGORIES,
  VALID_CATEGORY_LIST,
  VALID_FILTER_CATEGORIES,
  VALID_FILTER_CATEGORY_LIST,
};

const VALID_NAME_RE = /^[a-z0-9_]+$/;
const VAR_RE = /\{\{[^{}]+\}\}/g;

function charLimitError(label: string, max: number, locale: ErrorLocale): never {
  const fmt = new Intl.NumberFormat(locale === 'tr' ? 'tr-TR' : 'en-US').format(max);
  throw waUserError({
    subcode: 2388040, locale,
    userTitle: { en: 'Character Limit Exceeded', tr: 'Karakter Sınırı Aşıldı' },
    userMsg: { en: `${label} field can have at most ${fmt} characters.`, tr: `${label} alanında en fazla ${fmt} karakter olabilir.` },
  });
}

function missingHeaderExampleError(fmt: string, locale: ErrorLocale): never {
  throw waUserError({
    subcode: 2388273, locale,
    userTitle: { en: 'Missing Sample Parameter for Header Type', tr: 'Başlık Türü için Örnek Parametre Eksik' },
    userMsg: {
      en: `Templates with ${fmt} header type require a sample, but none was provided. Please update the header type or provide a valid sample parameter.`,
      tr: `${fmt} başlık türüne sahip şablonlar için bir örnek gerekiyor, ancak sağlanmadı. Lütfen başlık türünü güncelleyin veya geçerli bir örnek parametresi sağlayın.`,
    },
  });
}

function missingButtonFieldsError(index: number, missing: readonly string[], locale: ErrorLocale): never {
  const list = missing.join(', ');
  throw waUserError({
    subcode: 2388050, locale,
    userTitle: { en: 'Message template is missing some fields', tr: 'Mesaj şablonunda bazı alanlar eksik' },
    userMsg: { en: `Button at index ${index} is missing expected fields (${list})`, tr: `${index} dizinindeki düğmede beklenen alanlar (${list}) eksik` },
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
  // Real API accepts consecutive newlines at creation (observed December 2026); reject empty {{}} only.
  if (text.includes('{{}}')) {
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

function checkComponentVarLimit(type: string, text: string, locale: ErrorLocale): void {
  const limit = TEMPLATE_COMPONENT_LIMITS[type];
  if (!limit || limit.maxVars === undefined) return;
  const count = (text.match(VAR_RE) ?? []).length;
  if (count <= limit.maxVars) return;
  throw waUserError({
    subcode: 2388029,
    locale,
    userTitle: {
      en: 'Variable Limit Exceeded',
      tr: 'Çeşit Sayısı Aşıldı',
    },
    userMsg: {
      en: `${limit.label} field can contain at most ${limit.maxVars} variable(s).`,
      tr: `${limit.label} alanı en fazla ${limit.maxVars} değişken içerebilir.`,
    },
  });
}

function checkAuthComponentKeys(comp: WaTemplateComponent, type: string, locale: ErrorLocale): void {
  const allowed = AUTH_COMPONENT_ALLOWED_KEYS[type];
  if (!allowed) return;
  const unexpected = Object.keys(comp).filter((k) => !allowed.has(k));
  if (unexpected.length === 0) return;
  const list = unexpected.join(', ');
  throw waUserError({
    subcode: 2388042,
    locale,
    userTitle: {
      en: "Message template 'components' parameter contains unexpected fields",
      tr: "Mesaj şablonu 'components' parametresi beklenmeyen alanlar içeriyor",
    },
    userMsg: {
      en: `Component type ${type} has unexpected field(s) (${list})`,
      tr: `${type} bileşen türünde beklenmeyen alan veya alanlar (${list}) var`,
    },
  });
}

function checkAuthOtpButtons(components: readonly WaTemplateComponent[], locale: ErrorLocale): void {
  const btnsComp = components.find((c) => String(c.type ?? '').toUpperCase() === 'BUTTONS');
  const buttons = Array.isArray(btnsComp?.buttons) ? btnsComp.buttons : [];
  const valid = buttons.length === 1 && String(buttons[0]?.type ?? '').toUpperCase() === 'OTP';
  if (valid) return;
  throw waUserError({
    subcode: 2388148,
    locale,
    userTitle: {
      en: 'Unsupported message template button configuration',
      tr: 'Desteklenmeyen mesaj şablonu düğmesi yapılandırması',
    },
    userMsg: {
      en: 'Message templates in the AUTHENTICATION category must have one button, which must be of type OTP. Other button types, creating a template without a button, or creating a template with multiple buttons are not supported in this category.',
      tr: 'AUTHENTICATION kategorisindeki mesaj şablonlarında, OTP türünde olması gereken bir düğme bulunmalıdır. Diğer düğme türleri, düğmesiz bir şablon oluşturma veya birden fazla düğmeli şablon oluşturma bu kategoride desteklenmez.',
    },
  });
}

function validateHeaderComponent(comp: WaTemplateComponent, i: number, category: string, locale: ErrorLocale): void {
  if (comp.format === undefined || comp.format === null || String(comp.format) === '') {
    missingComponentFieldsError('HEADER', ['format'], locale);
  }
  const rawFmt = String(comp.format);
  const fmt = rawFmt.toUpperCase();
  if (!VALID_HEADER_FORMATS.has(fmt)) {
    throw waExactError(
      `(#100) Param components[${i}]['format'] must be one of {${VALID_HEADER_FORMAT_LIST.join(', ')}} - got "${rawFmt}".`,
    );
  }
  if (fmt === 'LOCATION' && category === 'AUTHENTICATION') {
    throw waParamError('LOCATION headers are only supported for UTILITY or MARKETING templates.');
  }
  if (fmt === 'TEXT') {
    if (typeof comp.text !== 'string' || comp.text.length === 0) {
      missingComponentFieldsError('HEADER', ['text'], locale);
    }
    if (comp.text.length > (TEMPLATE_COMPONENT_LIMITS.HEADER!.maxChars ?? 60)) charLimitError('Header', 60, locale);
    checkComponentVarLimit('HEADER', comp.text, locale);
  } else if (MEDIA_HEADER_FORMATS.has(fmt) && !hasHeaderMediaExample(comp.example)) {
    missingHeaderExampleError(fmt, locale);
  }
}

function validateButtonsComponent(
  comp: WaTemplateComponent,
  i: number,
  category: string,
  isLto: boolean,
  locale: ErrorLocale,
): void {
  if (!Array.isArray(comp.buttons) || comp.buttons.length === 0) {
    missingComponentFieldsError('BUTTONS', ['buttons'], locale);
  }
  const allowedSet = allowedButtonTypesForCategory(category);
  const seenTypes: string[] = [];
  for (let j = 0; j < comp.buttons.length; j += 1) {
    const btn = comp.buttons[j];
    if (!btn || typeof btn !== 'object' || Array.isArray(btn)) {
      throw waExactError(`(#100) Param components[${i}]['buttons'][${j}] must be a JSON object.`);
    }
    const bType = validateSingleButton(
      btn,
      i,
      j,
      category,
      allowedSet,
      (idx, missing) => missingButtonFieldsError(idx, missing, locale),
      () => missingComponentFieldsError('BUTTONS', ['type'], locale),
      { isLto },
    );
    seenTypes.push(bType);
  }
  validateButtonCounts(seenTypes);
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

function validateSingleComponent(
  comp: WaTemplateComponent,
  i: number,
  category: string,
  allTypes: ReadonlySet<string>,
  isLto: boolean,
  locale: ErrorLocale,
): void {
  const upperType = String(comp.type).toUpperCase();
  if (category === 'AUTHENTICATION') checkAuthComponentKeys(comp, upperType, locale);
  if (upperType === 'HEADER') {
    validateHeaderComponent(comp, i, category, locale);
  } else if (upperType === 'BODY' && category !== 'AUTHENTICATION') {
    if (typeof comp.text !== 'string' || comp.text.length === 0) missingComponentFieldsError('BODY', ['text'], locale);
    const maxBody = isLto ? 600 : (TEMPLATE_COMPONENT_LIMITS.BODY!.maxChars ?? 1024);
    if (comp.text.length > maxBody) charLimitError('Body (or Content)', maxBody, locale);
    checkBodyFormatting(comp.text, locale);
    checkBodyVariables(comp.text, category, locale);
  } else if (upperType === 'FOOTER' && category !== 'AUTHENTICATION') {
    if (typeof comp.text !== 'string' || comp.text.length === 0) missingComponentFieldsError('FOOTER', ['text'], locale);
    if (comp.text.length > (TEMPLATE_COMPONENT_LIMITS.FOOTER!.maxChars ?? 60)) charLimitError('Footer', 60, locale);
    checkComponentVarLimit('FOOTER', comp.text, locale);
  } else if (upperType === 'BUTTONS') {
    validateButtonsComponent(comp, i, category, isLto, locale);
  } else if (upperType === 'LIMITED_TIME_OFFER') {
    validateLimitedTimeOfferComponent(comp, category, allTypes);
  } else if (upperType === 'CALL_PERMISSION_REQUEST') {
    validateCallPermissionComponent(category, allTypes);
  } else if (upperType === 'CAROUSEL') {
    validateCarouselComponent(comp, i, category, (idx, m) => missingButtonFieldsError(idx, m, locale), () => missingComponentFieldsError('BUTTONS', ['type'], locale));
  }
}

function validateComponentPreChecks(components: unknown, category: string, locale: ErrorLocale): void {
  if (!Array.isArray(components)) throw waExactError('(#100) Param components[0] must be a JSON object.');
  const allTypes = new Set<string>(
    components
      .filter((r): r is WaTemplateComponent => Boolean(r && typeof r === 'object' && !Array.isArray(r)))
      .map((r) => (r.type !== undefined && r.type !== null ? String(r.type).toUpperCase() : ''))
      .filter(Boolean),
  );
  const isLto = allTypes.has('LIMITED_TIME_OFFER');
  const seenTypes = new Set<string>();
  for (let i = 0; i < components.length; i += 1) {
    const raw = components[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw waExactError(`(#100) Param components[${i}] must be a JSON object.`);
    }
    const comp = raw as WaTemplateComponent;
    const rawType = comp.type === undefined || comp.type === null ? '' : String(comp.type);
    if (!rawType) missingComponentFieldsError('UNKNOWN', ['type'], locale);
    const upperType = rawType.toUpperCase();
    if (!VALID_COMPONENT_TYPES.has(upperType)) {
      throw waExactError(`(#100) Param components[${i}]['type'] must be one of {${VALID_COMPONENT_TYPE_LIST.join(', ')}} - got "${rawType}".`);
    }
    if (seenTypes.has(upperType)) {
      throw waUserError({
        subcode: 2388044, locale,
        userTitle: { en: "Message template 'components' parameter contains duplicate components", tr: "Mesaj şablonunun 'components' parametresi yinelenen bileşenler içeriyor" },
        userMsg: { en: 'The components field contains multiple sub-objects of the same type', tr: 'bileşen alanı aynı türde birden çok alt nesne içeriyor' },
      });
    }
    seenTypes.add(upperType);
    validateSingleComponent(comp, i, category, allTypes, isLto, locale);
  }
  if (components.length > 0 && category === 'AUTHENTICATION') {
    checkAuthOtpButtons(components as WaTemplateComponent[], locale);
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
  if (params.parameter_format !== undefined && params.parameter_format !== null && params.parameter_format !== '') {
    const rawFormat = String(params.parameter_format);
    if (!VALID_PARAMETER_FORMATS.has(rawFormat)) {
      throw waExactError(
        `(#100) Param parameter_format must be one of {${VALID_PARAMETER_FORMAT_LIST.join(', ')}} - got "${rawFormat}".`,
      );
    }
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
