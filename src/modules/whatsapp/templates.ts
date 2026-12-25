// WhatsApp Message Templates API (CRUD, library, validation, rendering, review).
// docs: business-messaging/whatsapp/templates/template-management.md
// docs: business-messaging/whatsapp/templates/components.md
// docs: business-messaging/whatsapp/templates/template-library.md
// docs: business-messaging/whatsapp/reference/whatsapp-business-account/message-template-api.md
import { internalError, invalidParameter, missingParameter, missingPermission, resolveLocale, unknownObject } from '../../core/errors.ts';
import { parseFields } from '../../core/fields.ts';
import { decodeCursor, paginate, parsePagingParams } from '../../core/paging.ts';
import type { OutgoingResponse, RequestContext, SimContext } from '../../core/types.ts';
import { waExactError, waParamError, waUserError } from './errors.ts';
import { VALID_QUALITY_SCORE_LIST, VALID_QUALITY_SCORES } from './schema-tables.ts';
import {
  templateLanguageLabel,
  VALID_CATEGORIES,
  VALID_CATEGORY_LIST,
  VALID_FILTER_CATEGORIES,
  VALID_FILTER_CATEGORY_LIST,
  validateTemplateComponents,
  validateTemplateCreateParams,
} from './template-validate.ts';
import {
  getSettings,
  getTemplate,
  listTemplates,
  saveTemplate,
  TYPE_TEMPLATE,
  TYPE_WABA,
} from './state.ts';
import type { WaTemplateComponent, WaTemplateRecord } from './types.ts';
import { resolveAndRenderTemplate, TEMPLATE_LIBRARY } from './template-render.ts';
import {
  dispatchTemplateCategoryWebhook,
  dispatchTemplateComponentsWebhook,
  dispatchTemplateQualityWebhook,
  dispatchTemplateStatusWebhook,
} from './webhooks.ts';

const VALID_STATUS_LIST = [
  'APPROVED',
  'IN_APPEAL',
  'PENDING',
  'REJECTED',
  'PENDING_DELETION',
  'DELETED',
  'DISABLED',
  'PAUSED',
  'LIMIT_EXCEEDED',
  'ARCHIVED',
] as const;
const VALID_STATUSES = new Set<string>(VALID_STATUS_LIST);
export const DEFAULT_TEMPLATE_FIELDS = [
  'id',
  'name',
  'language',
  'category',
  'parameter_format',
  'components',
  'status',
  'disable_ios_autofill',
  'is_primary_device_delivery_only',
] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

function assertWaba(ctx: RequestContext, wabaId: string): void {
  const obj = ctx.store.getObject(wabaId);
  if (!obj || obj.type !== TYPE_WABA) {
    throw unknownObject(wabaId);
  }
}

function parseFilterArray(raw: string | null): string[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) return parsed.map((v) => String(v).toUpperCase());
    } catch {
      throw invalidParameter(`Invalid array filter value: ${raw}`);
    }
  }
  return trimmed.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
}

function projectListComponents(components: readonly WaTemplateComponent[]): WaTemplateComponent[] {
  return components.map((comp) => {
    if (String(comp.type ?? '').toUpperCase() === 'HEADER' && String(comp.format ?? '').toUpperCase() === 'TEXT' && Object.hasOwn(comp, 'text')) {
      const copy: WaTemplateComponent = { ...comp };
      delete copy.text;
      return copy;
    }
    return comp;
  });
}

export function serializeTemplate(tpl: WaTemplateRecord, fieldsParam?: string | null, forList = false): Record<string, unknown> {
  const full: Record<string, unknown> = {
    id: tpl.id,
    name: tpl.name,
    language: tpl.language,
    category: tpl.category,
    parameter_format: tpl.parameter_format,
    components: forList ? projectListComponents(tpl.components) : tpl.components,
    status: tpl.status,
    disable_ios_autofill: tpl.disable_ios_autofill ?? false,
    is_primary_device_delivery_only: tpl.is_primary_device_delivery_only ?? false,
    quality_score: tpl.quality_score,
    rejected_reason: tpl.rejected_reason,
    last_updated_time: Math.floor(tpl.last_updated_time / 1000),
    ...(tpl.sub_category ? { sub_category: tpl.sub_category } : {}),
    ...(tpl.library_template_name ? { library_template_name: tpl.library_template_name } : {}),
    ...(tpl.message_send_ttl_seconds !== undefined ? { message_send_ttl_seconds: tpl.message_send_ttl_seconds } : {}),
    ...(tpl.correct_category ? { correct_category: tpl.correct_category } : {}),
    ...(tpl.previous_category ? { previous_category: tpl.previous_category } : {}),
  };
  const selections = parseFields(fieldsParam ?? undefined);
  const requested = selections.length === 0 ? DEFAULT_TEMPLATE_FIELDS : selections.map((s) => s.name);
  const out: Record<string, unknown> = { id: tpl.id };
  for (const name of requested) {
    if (Object.hasOwn(full, name)) {
      out[name] = full[name];
    }
  }
  return out;
}

export function handleListTemplates(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const wabaId = pathParams.wabaId ?? '';
  assertWaba(ctx, wabaId);
  let items = listTemplates(ctx, wabaId);
  const nameFilter = ctx.req.query.get('name');
  const langFilter = ctx.req.query.get('language');
  const statusFilters = parseFilterArray(ctx.req.query.get('status'));
  const categoryFilters = parseFilterArray(ctx.req.query.get('category'));
  const qualityFilters = parseFilterArray(ctx.req.query.get('quality_score'));
  const contentFilter = ctx.req.query.get('content')?.toLowerCase();
  const search = ctx.req.query.get('name_or_content')?.toLowerCase();

  for (let i = 0; i < statusFilters.length; i += 1) {
    const st = statusFilters[i]!;
    if (!VALID_STATUSES.has(st)) {
      throw waExactError(`(#100) Param status[${i}] must be one of {${VALID_STATUS_LIST.join(', ')}} - got "${st}".`);
    }
  }
  for (let i = 0; i < categoryFilters.length; i += 1) {
    const cat = categoryFilters[i]!;
    if (!VALID_FILTER_CATEGORIES.has(cat)) {
      throw waExactError(`(#100) Param category[${i}] must be one of {${VALID_FILTER_CATEGORY_LIST.join(', ')}} - got "${cat}".`);
    }
  }
  for (let i = 0; i < qualityFilters.length; i += 1) {
    const qs = qualityFilters[i]!;
    if (!VALID_QUALITY_SCORES.has(qs)) {
      throw waExactError(`(#100) Param quality_score[${i}] must be one of {${VALID_QUALITY_SCORE_LIST.join(', ')}} - got "${qs}".`);
    }
  }

  if (nameFilter) items = items.filter((t) => t.name === nameFilter);
  if (langFilter) items = items.filter((t) => t.language === langFilter);
  if (statusFilters.length > 0) items = items.filter((t) => statusFilters.includes(t.status.toUpperCase()));
  if (categoryFilters.length > 0) items = items.filter((t) => categoryFilters.includes(t.category.toUpperCase()));
  if (qualityFilters.length > 0) items = items.filter((t) => qualityFilters.includes(t.quality_score.score.toUpperCase()));
  if (contentFilter) {
    items = items.filter((t) =>
      t.components.some((c) => {
        if ((c.text ?? '').toLowerCase().includes(contentFilter)) return true;
        return Array.isArray(c.buttons) && c.buttons.some((b) => String(b.text ?? '').toLowerCase().includes(contentFilter));
      }),
    );
  }
  if (search) {
    items = items.filter((t) => {
      if (t.name.toLowerCase().includes(search)) return true;
      return t.components.some((c) => (c.text ?? '').toLowerCase().includes(search));
    });
  }
  const fieldsParam = ctx.req.query.get('fields');
  const paging = parsePagingParams(ctx.req.query, ctx.req.params);
  // Real API returns 500 code 1 on invalid `before` cursor (observed December 2026); `after` falls back to start.
  if (paging.before && decodeCursor(paging.before) === null) {
    throw internalError();
  }
  const serialized = items.map((t) => serializeTemplate(t, fieldsParam, true));
  const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
  return {
    status: 200,
    body: paginate(serialized, paging, baseUrl, ctx.req.query, { message_template_count: items.length }),
  };
}

export async function handleCreateTemplate(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): Promise<OutgoingResponse> {
  const wabaId = pathParams.wabaId ?? '';
  assertWaba(ctx, wabaId);
  const locale = resolveLocale(ctx.req);
  const { name, language, category, libraryName } = validateTemplateCreateParams(ctx.req.params, locale);
  const existing = listTemplates(ctx, wabaId).find((t) => t.name === name && t.language === language);
  if (existing) {
    const langName = templateLanguageLabel(language);
    throw waUserError({
      subcode: 2388024,
      locale,
      userTitle: {
        en: 'Content in This Language Already Exists',
        tr: 'Bu Dilde İçerik Zaten Var',
      },
      userMsg: {
        en: `There is already ${langName} content for this template. You can create a new template and try again.`,
        tr: `Bu şablon için zaten ${langName} içerik var. Yeni bir şablon oluşturup tekrar deneyebilirsiniz.`,
      },
    });
  }
  let components: WaTemplateComponent[];
  if (libraryName) {
    const lib = TEMPLATE_LIBRARY.find((l) => l.name === libraryName);
    if (!lib) throw waParamError(`Unknown library_template_name '${libraryName}'.`);
    components = [{ type: 'BODY', text: lib.body }];
    if (lib.buttons.length > 0) components.push({ type: 'BUTTONS', buttons: lib.buttons });
  } else {
    components = validateTemplateComponents(ctx.req.params.components, category, locale);
  }

  const settings = getSettings(ctx);
  const paramFormat = ctx.req.params.parameter_format === 'NAMED' ? 'NAMED' : 'POSITIONAL';
  const status = libraryName || settings.auto_approve_templates ? 'APPROVED' : 'PENDING';
  const now = ctx.clock.nowMs();
  const tpl: WaTemplateRecord = {
    id: ctx.ids.nextId(),
    waba_id: wabaId,
    name,
    language,
    category,
    parameter_format: paramFormat,
    status,
    disable_ios_autofill: ctx.req.params.disable_ios_autofill === true,
    is_primary_device_delivery_only: ctx.req.params.is_primary_device_delivery_only === true,
    quality_score: { score: 'UNKNOWN', date: Math.floor(now / 1000) },
    rejected_reason: 'NONE',
    components,
    ...(libraryName ? { library_template_name: libraryName } : {}),
    ...(typeof ctx.req.params.sub_category === 'string' ? { sub_category: ctx.req.params.sub_category } : {}),
    ...(typeof ctx.req.params.message_send_ttl_seconds === 'number'
      ? { message_send_ttl_seconds: ctx.req.params.message_send_ttl_seconds }
      : {}),
    edit_timestamps: [],
    last_updated_time: now,
  };
  saveTemplate(ctx, tpl);
  if (status === 'APPROVED') {
    await dispatchTemplateStatusWebhook(ctx, tpl, 'APPROVED');
  }
  ctx.events.emit('template.created', { id: tpl.id, wabaId, name, language, status, category });
  return { status: 200, body: { id: tpl.id, status: tpl.status, category: tpl.category } };
}

export async function handleDeleteTemplates(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): Promise<OutgoingResponse> {
  const wabaId = pathParams.wabaId ?? '';
  assertWaba(ctx, wabaId);
  if (ctx.token && ctx.token.type !== 'app' && !ctx.token.scopes.includes('whatsapp_business_management') && !ctx.token.scopes.includes('*')) {
    throw missingPermission('whatsapp_business_management');
  }
  const name = ctx.req.query.get('name');
  const hsmId = ctx.req.query.get('hsm_id');
  const hsmIdsRaw = ctx.req.query.get('hsm_ids');
  const all = listTemplates(ctx, wabaId);
  let targets: WaTemplateRecord[] = [];

  if (hsmIdsRaw) {
    if (name || hsmId) throw waParamError('hsm_ids cannot be combined with name or hsm_id.');
    let parsed: unknown;
    try { parsed = JSON.parse(hsmIdsRaw); } catch { throw waParamError('hsm_ids must be a valid JSON array.'); }
    if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 100) {
      throw waParamError('hsm_ids must be a non-empty array of at most 100 template IDs.');
    }
    for (const id of parsed.map(String)) {
      const found = all.find((t) => t.id === id);
      if (!found) throw waParamError(`Template ID '${id}' not found.`);
      targets.push(found);
    }
  } else if (name) {
    targets = hsmId
      ? all.filter((t) => t.name === name && t.id === hsmId)
      : all.filter((t) => t.name === name);
  } else {
    throw missingParameter('name');
  }

  if (targets.length === 0) {
    throw waParamError('Message template not found.');
  }
  for (const tpl of targets) {
    if (tpl.status === 'DISABLED') {
      throw waParamError(`Disabled template '${tpl.name}' cannot be deleted.`);
    }
  }
  const now = ctx.clock.nowMs();
  for (const tpl of targets) {
    ctx.store.disconnect(wabaId, 'message_templates', tpl.id);
    ctx.store.deleteObject(tpl.id, now);
    await dispatchTemplateStatusWebhook(ctx, tpl, 'DELETED');
  }
  return { status: 200, body: { success: true } };
}

export async function handleEditTemplate(ctx: RequestContext, templateId: string): Promise<OutgoingResponse> {
  const tpl = getTemplate(ctx, templateId);
  if (!tpl) throw unknownObject(templateId);
  const locale = resolveLocale(ctx.req);
  const hasComponents = ctx.req.params.components !== undefined && ctx.req.params.components !== null;
  const hasCategory = ctx.req.params.category !== undefined && ctx.req.params.category !== null && ctx.req.params.category !== '';
  const hasTtl = ctx.req.params.message_send_ttl_seconds !== undefined && ctx.req.params.message_send_ttl_seconds !== null;
  // Parameter checks run before the 24-hour edit limit (observed on real API, December 2026).
  if (!hasComponents && !hasCategory && !hasTtl) {
    throw waUserError({
      subcode: 3835015,
      locale,
      userTitle: {
        en: 'Missing components, category or time-to-live field in message edit',
        tr: 'Mesaj düzenlemesinde eksik bileşenler, kategori veya yaşam süresi alanı',
      },
      userMsg: {
        en: 'When editing a message template, components, category, or time-to-live cannot all be empty. Please provide a new value for one of them when editing the message template.',
        tr: 'Bir mesaj şablonu, bileşen, kategori veya yaşam süresi alanı düzenlenirken tümü boş bırakılamaz. Mesaj şablonunu düzenlerken lütfen bunlardan biri için yeni bir değer sağlayın.',
      },
    });
  }
  const next = { ...tpl };
  if (hasCategory) {
    const rawCat = String(ctx.req.params.category);
    const newCat = rawCat.toUpperCase();
    if (!VALID_CATEGORIES.has(newCat)) {
      throw waExactError(`(#100) Param category must be one of {${VALID_CATEGORY_LIST.join(', ')}} - got "${rawCat}".`);
    }
    next.category = newCat;
  }
  if (hasComponents) {
    next.components = validateTemplateComponents(ctx.req.params.components, next.category, locale);
  }
  if (!['APPROVED', 'REJECTED', 'PAUSED'].includes(tpl.status)) {
    throw waParamError(`Template in status '${tpl.status}' cannot be edited.`);
  }
  if (hasCategory && tpl.status === 'APPROVED' && next.category !== tpl.category) {
    throw waParamError('Cannot edit the category of an approved template.');
  }
  const now = ctx.clock.nowMs();
  if (tpl.status === 'APPROVED') {
    const last24h = tpl.edit_timestamps.filter((t) => now - t < DAY_MS);
    const last30d = tpl.edit_timestamps.filter((t) => now - t < 30 * DAY_MS);
    if (last24h.length >= 1) throw waParamError('Approved template can only be edited once per 24 hours.');
    if (last30d.length >= 10) throw waParamError('Approved template can only be edited 10 times per 30 days.');
    next.edit_timestamps = [...last30d, now];
  }
  if (typeof ctx.req.params.message_send_ttl_seconds === 'number') {
    next.message_send_ttl_seconds = ctx.req.params.message_send_ttl_seconds;
  }
  next.last_updated_time = now;
  saveTemplate(ctx, next);
  await dispatchTemplateComponentsWebhook(ctx, next);
  return { status: 200, body: { success: true } };
}

export function handleGetTemplateLibrary(ctx: RequestContext): OutgoingResponse {
  const search = ctx.req.query.get('search')?.toLowerCase();
  const topic = ctx.req.query.get('topic')?.toUpperCase();
  const usecase = ctx.req.query.get('usecase')?.toUpperCase();
  const industry = ctx.req.query.get('industry')?.toUpperCase();
  const language = ctx.req.query.get('language');
  const name = ctx.req.query.get('name');
  let items = [...TEMPLATE_LIBRARY];
  if (name) items = items.filter((t) => t.name === name);
  if (language) items = items.filter((t) => t.language === language);
  if (topic) items = items.filter((t) => t.topic === topic);
  if (usecase) items = items.filter((t) => t.usecase === usecase);
  if (industry) items = items.filter((t) => t.industry.includes(industry));
  if (search) {
    items = items.filter((t) => t.name.toLowerCase().includes(search) || t.body.toLowerCase().includes(search));
  }
  const paging = parsePagingParams(ctx.req.query, ctx.req.params);
  const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
  return { status: 200, body: paginate(items, paging, baseUrl, ctx.req.query) };
}

export async function reviewTemplate(
  ctx: SimContext,
  tpl: WaTemplateRecord,
  status: string,
  reason = 'NONE',
  rejectionInfo?: { reason: string; recommendation: string },
): Promise<WaTemplateRecord> {
  const next: WaTemplateRecord = {
    ...tpl,
    status: status === 'UNARCHIVED' ? 'APPROVED' : status,
    rejected_reason: status === 'REJECTED' ? reason : 'NONE',
    last_updated_time: ctx.clock.nowMs(),
  };
  saveTemplate(ctx, next);
  await dispatchTemplateStatusWebhook(ctx, next, status, reason, rejectionInfo ? { rejection_info: rejectionInfo } : undefined);
  return next;
}

export async function updateTemplateQuality(
  ctx: SimContext,
  tpl: WaTemplateRecord,
  score: string,
): Promise<WaTemplateRecord> {
  const prev = tpl.quality_score.score;
  const next: WaTemplateRecord = {
    ...tpl,
    quality_score: { score, date: ctx.clock.nowSeconds() },
    last_updated_time: ctx.clock.nowMs(),
  };
  saveTemplate(ctx, next);
  await dispatchTemplateQualityWebhook(ctx, next, prev, score);
  return next;
}

export async function updateTemplateCategory(
  ctx: SimContext,
  tpl: WaTemplateRecord,
  category: string,
  impending = false,
): Promise<WaTemplateRecord> {
  if (impending) {
    const next = { ...tpl, correct_category: category, last_updated_time: ctx.clock.nowMs() };
    saveTemplate(ctx, next);
    await dispatchTemplateCategoryWebhook(ctx, next, {
      new_category: tpl.category,
      correct_category: category,
      category_update_timestamp: ctx.clock.nowSeconds() + 86400,
    });
    return next;
  }
  const prev = tpl.category;
  const next = { ...tpl, previous_category: prev, category, last_updated_time: ctx.clock.nowMs() };
  saveTemplate(ctx, next);
  await dispatchTemplateCategoryWebhook(ctx, next, { previous_category: prev, new_category: category });
  return next;
}

export { resolveAndRenderTemplate, TEMPLATE_LIBRARY, TYPE_TEMPLATE };
