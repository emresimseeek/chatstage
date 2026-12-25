// Messenger Profile API, Custom User Settings, Personas, Custom Labels and User Profile hooks.
// docs: business-messaging/messenger-platform/reference/messenger-profile-api.md
// docs: business-messaging/messenger-platform/reference/messenger-profile-api/ice-breakers.md
// docs: business-messaging/messenger-platform/reference/messenger-profile-api/commands.md
// docs: business-messaging/messenger-platform/reference/messenger-profile-api/domain-whitelisting.md
// docs: business-messaging/messenger-platform/send-messages/persistent-menu.md
// docs: business-messaging/messenger-platform/send-messages/personas.md
// docs: business-messaging/messenger-platform/reference/manage-custom-labels-for-a-page.md
// docs: business-messaging/messenger-platform/reference/add-a-label-to-a-thread-for-a-messenger-page.md
// docs: business-messaging/messenger-platform/identity/user-profile.md
import { GraphError, resolveLocale, unknownObject } from '../../core/errors.ts';
import { paginate, parsePagingParams } from '../../core/paging.ts';
import { runParamChecks } from '../../core/param-check.ts';
import type { GraphObject, OutgoingResponse, RequestContext } from '../../core/types.ts';
import { toAbsoluteUrl } from '../../core/url.ts';
import {
  iceBreakerSchemaError,
  messengerInvalidParam,
  messengerPermissionDenied,
  noProfileAvailable,
  personaMissingPictureError,
} from './errors.ts';
import {
  PROFILE_ACCOUNT_LINKING_RULES,
  PROFILE_COMMANDS_RULES,
  PROFILE_GET_STARTED_RULES,
  PROFILE_PERSISTENT_MENU_RULES,
  PROFILE_WHITELIST_RULES,
} from './schemas.ts';
import {
  assertMessagingAccess,
  getMessengerProfile,
  resolvePage,
  saveMessengerProfile,
  userSettingsObjectId,
} from './state.ts';
import { MESSENGER_LIMITS, SUPPORTED_GREETING_LOCALES } from './types.ts';
import { validateButtons } from './validate-message.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function parseStringList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean);
      } catch {
        // Fallback to comma split.
      }
    }
    return trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

const WRITABLE_PROFILE_FIELDS = new Set([
  'get_started',
  'greeting',
  'ice_breakers',
  'persistent_menu',
  'whitelisted_domains',
  'account_linking_url',
  'home_url',
  'description',
  'commands',
]);

// Order matches real API error response (observed December 2026).
const PROFILE_REQUIRED_ONE_OF = [
  'get_started',
  'persistent_menu',
  'whitelisted_domains',
  'account_linking_url',
  'home_url',
  'ice_breakers',
  'platform',
  'description',
  'commands',
] as const;

const READABLE_PROFILE_FIELDS = new Set([
  ...WRITABLE_PROFILE_FIELDS,
  'subject_to_new_eu_privacy_rules',
]);

function validatePersistentMenu(raw: unknown): Array<Record<string, unknown>> {
  runParamChecks({ persistent_menu: raw }, PROFILE_PERSISTENT_MENU_RULES);
  const arr = raw as Array<Record<string, unknown>>;
  let hasDefault = false;
  for (const entry of arr) {
    if (entry.locale === 'default') hasDefault = true;
    const actions = entry.call_to_actions;
    if (entry.composer_input_disabled === true && (!Array.isArray(actions) || actions.length === 0)) {
      throw messengerInvalidParam('call_to_actions is required when composer_input_disabled is true', undefined, 'persistent_menu');
    }
    if (Array.isArray(actions)) {
      validateButtons(actions, new Set(['web_url', 'postback']));
    }
  }
  if (!hasDefault) {
    throw messengerInvalidParam('persistent_menu must include locale "default"', undefined, 'persistent_menu');
  }
  return arr;
}

function validateIceBreakers(raw: unknown, locale: 'en' | 'tr'): unknown[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw iceBreakerSchemaError(locale);
  }
  const isLocalized = raw.every((item) => isRecord(item) && typeof item.locale === 'string' && Array.isArray(item.call_to_actions));
  const isLegacy = raw.every((item) => isRecord(item) && typeof item.question === 'string' && typeof item.payload === 'string');
  if (!isLocalized && !isLegacy) {
    throw iceBreakerSchemaError(locale);
  }
  if (isLegacy) {
    if (raw.length > MESSENGER_LIMITS.maxIceBreakers) {
      throw messengerInvalidParam(`ice_breakers allows at most ${MESSENGER_LIMITS.maxIceBreakers} questions`, undefined, 'ice_breakers');
    }
    return raw;
  }
  let hasDefault = false;
  for (const entry of raw) {
    const rec = entry as Record<string, unknown>;
    if (rec.locale === 'default') hasDefault = true;
    const ctas = rec.call_to_actions as unknown[];
    if (ctas.length > MESSENGER_LIMITS.maxIceBreakers) {
      throw messengerInvalidParam(`ice_breakers allows at most ${MESSENGER_LIMITS.maxIceBreakers} questions per locale`, undefined, 'ice_breakers');
    }
    for (const cta of ctas) {
      if (!isRecord(cta) || typeof cta.question !== 'string' || typeof cta.payload !== 'string') {
        throw iceBreakerSchemaError(locale);
      }
    }
  }
  if (!hasDefault) {
    throw messengerInvalidParam('Localized ice_breakers must include locale "default"', undefined, 'ice_breakers');
  }
  return raw;
}

function validateWhitelistedDomains(raw: unknown): string[] {
  runParamChecks({ whitelisted_domains: raw }, PROFILE_WHITELIST_RULES);
  return raw as string[];
}

function validateCommands(raw: unknown): Array<Record<string, unknown>> {
  runParamChecks({ commands: raw }, PROFILE_COMMANDS_RULES);
  const arr = raw as Array<Record<string, unknown>>;
  let hasDefault = false;
  for (const entry of arr) {
    if (entry.locale === 'default') hasDefault = true;
    for (const cmd of entry.commands as Array<Record<string, unknown>>) {
      if (typeof cmd.name === 'string' && cmd.name.trim().startsWith('/')) {
        throw messengerInvalidParam('command.name must be 1-32 chars and not start with "/"', undefined, 'commands');
      }
    }
  }
  if (!hasDefault) {
    throw messengerInvalidParam('commands must include locale "default"', undefined, 'commands');
  }
  return arr;
}

export function handleMessengerProfile(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const page = resolvePage(ctx, pathParams.id ?? 'me');
  assertMessagingAccess(ctx, page);

  if (ctx.req.method === 'GET') {
    const requested = parseStringList(ctx.req.query.get('fields') ?? ctx.req.params.fields);
    if (requested.length === 0) {
      // Observed on real API (December 2026): missing or unknown fields return empty data list.
      return { status: 200, body: { data: [] } };
    }
    const profLimit = ctx.usage.checkNamedLimit('msgr_profile', `msgr_profile:${page.id}`);
    if (!profLimit.allowed) throw ctx.usage.limits.toGraphError(profLimit);
    const profile = getMessengerProfile(ctx, page.id);
    const result: Record<string, unknown> = {};
    for (const field of requested) {
      if (!READABLE_PROFILE_FIELDS.has(field)) {
        continue;
      }
      const val = (profile as Record<string, unknown>)[field];
      if (val !== undefined) result[field] = val;
    }
    return { status: 200, body: { data: Object.keys(result).length > 0 ? [result] : [] } };
  }

  if (ctx.req.method === 'POST') {
    const patch: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(ctx.req.params)) {
      if (key === 'access_token' || key === 'appsecret_proof' || key === 'platform') continue;
      // Observed on the real API, December 2026: unknown top-level parameters are ignored.
      if (!WRITABLE_PROFILE_FIELDS.has(key)) continue;
      if (key === 'persistent_menu') patch.persistent_menu = validatePersistentMenu(val);
      else if (key === 'ice_breakers') patch.ice_breakers = validateIceBreakers(val, resolveLocale(ctx.req));
      else if (key === 'whitelisted_domains') patch.whitelisted_domains = validateWhitelistedDomains(val);
      else if (key === 'commands') patch.commands = validateCommands(val);
      else if (key === 'greeting') {
        // docs: business-messaging/messenger-platform/reference/messenger-profile-api.md
        // Observed on real API, December 2026: entries without text / unknown locale are dropped;
        // if no valid greeting remains, the request fails with missing required profile param.
        const valid = Array.isArray(val)
          ? val.filter((e): e is { locale: string; text: string } => (
            isRecord(e)
            && typeof e.locale === 'string' && SUPPORTED_GREETING_LOCALES.has(e.locale)
            && typeof e.text === 'string' && e.text.trim().length > 0
          )).map((e) => ({ locale: e.locale, text: e.text }))
          : [];
        if (valid.length > 0) patch.greeting = valid;
      }
      else if (key === 'get_started') {
        runParamChecks({ get_started: val }, PROFILE_GET_STARTED_RULES);
        patch.get_started = val;
      } else if (key === 'account_linking_url') {
        runParamChecks({ account_linking_url: val }, PROFILE_ACCOUNT_LINKING_RULES);
        patch.account_linking_url = asNonEmptyString(val);
      } else {
        patch[key] = val;
      }
    }
    if (Object.keys(patch).length === 0) {
      throw messengerInvalidParam(`Requires one of the params: ${PROFILE_REQUIRED_ONE_OF.join(',')}`);
    }
    const profLimit = ctx.usage.checkNamedLimit('msgr_profile', `msgr_profile:${page.id}`);
    if (!profLimit.allowed) throw ctx.usage.limits.toGraphError(profLimit);
    saveMessengerProfile(ctx, page.id, patch);
    return { status: 200, body: { result: 'success' } };
  }

  if (ctx.req.method === 'DELETE') {
    const fields = parseStringList(ctx.req.params.fields ?? ctx.req.query.get('fields'));
    if (fields.length === 0) {
      throw messengerInvalidParam('fields array is required', undefined, 'fields');
    }
    const profLimit = ctx.usage.checkNamedLimit('msgr_profile', `msgr_profile:${page.id}`);
    if (!profLimit.allowed) throw ctx.usage.limits.toGraphError(profLimit);
    const patch: Record<string, unknown> = {};
    for (const field of fields) {
      if (!WRITABLE_PROFILE_FIELDS.has(field)) {
        throw messengerInvalidParam(`Cannot delete unknown messenger_profile field: ${field}`, undefined, 'fields');
      }
      patch[field] = undefined;
    }
    saveMessengerProfile(ctx, page.id, patch);
    return { status: 200, body: { result: 'success' } };
  }

  throw messengerInvalidParam(`Unsupported method ${ctx.req.method}`);
}

export function handleCustomUserSettings(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const page = resolvePage(ctx, pathParams.id ?? 'me');
  assertMessagingAccess(ctx, page);
  const psid = asNonEmptyString(ctx.req.query.get('psid') ?? ctx.req.params.psid);
  if (!psid) throw messengerInvalidParam('psid is required', undefined, 'psid');
  const usLimit = ctx.usage.checkNamedLimit('msgr_user_settings', `msgr_user_settings:${page.id}:${psid}`);
  if (!usLimit.allowed) throw ctx.usage.limits.toGraphError(usLimit);
  const id = userSettingsObjectId(page.id, psid);

  if (ctx.req.method === 'GET') {
    const obj = ctx.store.getObject(id);
    const pageMenu = getMessengerProfile(ctx, page.id).persistent_menu;
    const menu = obj?.fields.persistent_menu ?? pageMenu;
    return { status: 200, body: { data: menu ? [{ persistent_menu: menu }] : [] } };
  }

  if (ctx.req.method === 'POST') {
    const menu = validatePersistentMenu(ctx.req.params.persistent_menu);
    const now = ctx.clock.nowMs();
    const existing = ctx.store.getObject(id);
    ctx.store.putObject({
      id,
      type: 'CustomUserSettings',
      fields: { id, page_id: page.id, psid, persistent_menu: menu },
      created: existing?.created ?? now,
      updated: now,
      deleted: false,
    });
    return { status: 200, body: { result: 'success' } };
  }

  if (ctx.req.method === 'DELETE') {
    const paramsList = parseStringList(ctx.req.query.get('params') ?? ctx.req.params.params);
    if (paramsList.includes('persistent_menu')) {
      ctx.store.deleteObject(id, ctx.clock.nowMs());
    }
    return { status: 200, body: { result: 'success' } };
  }

  throw messengerInvalidParam(`Unsupported method ${ctx.req.method}`);
}

export function handlePersonas(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const page = resolvePage(ctx, pathParams.id ?? 'me');
  assertMessagingAccess(ctx, page);

  if (ctx.req.method === 'GET') {
    const items = ctx.store.listConnected(page.id, 'personas').map((o) => ({
      id: o.id,
      name: o.fields.name,
      profile_picture_url: o.fields.profile_picture_url,
    }));
    const paging = parsePagingParams(ctx.req.query, ctx.req.params);
    const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
    return { status: 200, body: paginate(items, paging, baseUrl, ctx.req.query) };
  }

  if (ctx.req.method === 'POST') {
    const name = asNonEmptyString(ctx.req.params.name);
    const picUrl = asNonEmptyString(ctx.req.params.profile_picture_url);
    if (!name) {
      // Observed on real API (December 2026): exact message without (#100) prefix.
      throw new GraphError({ status: 400, code: 100, type: 'OAuthException', message: 'name is required' });
    }
    if (name.length > MESSENGER_LIMITS.maxPersonaNameLength) {
      throw messengerInvalidParam(`name is required (max ${MESSENGER_LIMITS.maxPersonaNameLength} chars)`, undefined, 'name');
    }
    if (!picUrl) {
      throw personaMissingPictureError();
    }
    const id = ctx.ids.nextId();
    const now = ctx.clock.nowMs();
    ctx.store.putObject({
      id,
      type: 'Persona',
      fields: { id, page_id: page.id, name, profile_picture_url: picUrl },
      created: now,
      updated: now,
      deleted: false,
    });
    ctx.store.connect(page.id, 'personas', id);
    return { status: 200, body: { id } };
  }

  throw messengerInvalidParam(`Unsupported method ${ctx.req.method}`);
}

export function handleCustomLabels(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const page = resolvePage(ctx, pathParams.id ?? 'me');
  assertMessagingAccess(ctx, page);
  if (page.fields.inbox_label_tos_accepted === false) {
    throw new GraphError({
      status: 400,
      code: 2,
      subcode: 2018344,
      type: 'OAuthException',
      message: 'Service temporarily unavailable',
      userTitle: 'Privacy ToS not accepted',
      userMessage: `To use the inbox label API, you need to accept the privacy ToS. Click the link to accept. https://www.facebook.com/${page.id}/inbox/page_contact_tos/`,
      omitWwwAuthenticate: true,
    });
  }

  if (ctx.req.method === 'GET') {
    const items = ctx.store.listConnected(page.id, 'custom_labels').map((o) => ({
      id: o.id,
      page_label_name: o.fields.page_label_name,
    }));
    const paging = parsePagingParams(ctx.req.query, ctx.req.params);
    const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
    return { status: 200, body: paginate(items, paging, baseUrl, ctx.req.query) };
  }

  if (ctx.req.method === 'POST') {
    const labelName = asNonEmptyString(ctx.req.params.page_label_name ?? ctx.req.query.get('page_label_name') ?? ctx.req.params.name ?? ctx.req.query.get('name'));
    if (!labelName) {
      throw messengerInvalidParam('page_label_name is required', undefined, 'page_label_name');
    }
    const id = ctx.ids.nextId();
    const now = ctx.clock.nowMs();
    ctx.store.putObject({
      id,
      type: 'PageUserMessageThreadLabel',
      fields: { id, page_id: page.id, page_label_name: labelName },
      created: now,
      updated: now,
      deleted: false,
    });
    ctx.store.connect(page.id, 'custom_labels', id);
    return { status: 200, body: { id } };
  }

  throw messengerInvalidParam(`Unsupported method ${ctx.req.method}`);
}

export function handleThreadLabelAssociation(
  ctx: RequestContext,
  pathParams: Record<string, string>,
): OutgoingResponse {
  const labelId = pathParams.id ?? '';
  const label = ctx.store.getObject(labelId);
  if (!label || label.type !== 'PageUserMessageThreadLabel') {
    throw unknownObject(labelId);
  }
  const page = resolvePage(ctx, String(label.fields.page_id ?? ''));
  assertMessagingAccess(ctx, page);
  const psid = asNonEmptyString(ctx.req.params.user ?? ctx.req.query.get('user'));
  if (!psid) {
    throw messengerInvalidParam('user (PSID) is required', undefined, 'user');
  }
  if (ctx.req.method === 'POST') {
    ctx.store.connect(label.id, 'label_users', psid);
    ctx.store.connect(psid, 'custom_labels', label.id);
    return { status: 200, body: { success: true } };
  }
  if (ctx.req.method === 'DELETE') {
    ctx.store.disconnect(label.id, 'label_users', psid);
    ctx.store.disconnect(psid, 'custom_labels', label.id);
    return { status: 200, body: { success: true } };
  }
  throw messengerInvalidParam(`Unsupported method ${ctx.req.method}`);
}

export function readUserProfileField(
  ctx: RequestContext,
  user: GraphObject,
  field: string,
): unknown {
  if (user.fields.phone_account === true) {
    throw noProfileAvailable();
  }
  const scopeByField: Record<string, string> = {
    locale: 'pages_user_locale',
    timezone: 'pages_user_timezone',
    gender: 'pages_user_gender',
  };
  const needed = scopeByField[field];
  if (needed && ctx.token && ctx.token.type !== 'app' && !ctx.token.scopes.includes('*') && !ctx.token.scopes.includes(needed)) {
    throw messengerPermissionDenied(needed);
  }
  if (field === 'first_name' && typeof user.fields.first_name !== 'string' && typeof user.fields.name === 'string') {
    return user.fields.name.split(/\s+/)[0] ?? '';
  }
  if (field === 'last_name' && typeof user.fields.last_name !== 'string' && typeof user.fields.name === 'string') {
    const parts = user.fields.name.split(/\s+/);
    return parts.length > 1 ? parts.slice(1).join(' ') : '';
  }
  if (field === 'profile_pic' && typeof user.fields.profile_pic === 'string' && user.fields.profile_pic.length > 0) {
    return toAbsoluteUrl(ctx, user.fields.profile_pic, { req: ctx.req });
  }
  return user.fields[field];
}
