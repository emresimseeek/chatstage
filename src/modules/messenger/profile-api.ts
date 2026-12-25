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
import { GraphError, unknownObject } from '../../core/errors.ts';
import { paginate, parsePagingParams } from '../../core/paging.ts';
import type { GraphObject, OutgoingResponse, RequestContext } from '../../core/types.ts';
import { messengerInvalidParam, messengerPermissionDenied, noProfileAvailable } from './errors.ts';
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
  if (!Array.isArray(raw) || raw.length === 0) {
    throw messengerInvalidParam('persistent_menu must be a non-empty array', undefined, 'persistent_menu');
  }
  let hasDefault = false;
  const out: Array<Record<string, unknown>> = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!isRecord(entry) || !asNonEmptyString(entry.locale)) {
      throw messengerInvalidParam(`The parameter persistent_menu[${i}][locale] is required`);
    }
    if (entry.locale === 'default') hasDefault = true;
    const actions = entry.call_to_actions;
    if (entry.composer_input_disabled === true && (!Array.isArray(actions) || actions.length === 0)) {
      throw messengerInvalidParam('call_to_actions is required when composer_input_disabled is true', undefined, 'persistent_menu');
    }
    if (actions !== undefined) {
      if (!Array.isArray(actions) || actions.length > MESSENGER_LIMITS.maxPersistentMenuItems) {
        throw messengerInvalidParam(`persistent_menu allows at most ${MESSENGER_LIMITS.maxPersistentMenuItems} items`, undefined, 'persistent_menu');
      }
      const validated = validateButtons(actions, new Set(['web_url', 'postback']));
      for (const btn of validated) {
        if (typeof btn.title === 'string' && btn.title.length > MESSENGER_LIMITS.maxPersistentMenuTitleLength) {
          throw messengerInvalidParam(`persistent_menu item title exceeds ${MESSENGER_LIMITS.maxPersistentMenuTitleLength} chars`, undefined, 'persistent_menu');
        }
      }
    }
    out.push(entry);
  }
  if (!hasDefault) {
    throw messengerInvalidParam('persistent_menu must include locale "default"', undefined, 'persistent_menu');
  }
  return out;
}

function validateIceBreakers(raw: unknown): unknown[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw messengerInvalidParam('ice_breakers must be a non-empty array', undefined, 'ice_breakers');
  }
  const isLocalized = raw.every((item) => isRecord(item) && Array.isArray(item.call_to_actions));
  const isLegacy = raw.every((item) => isRecord(item) && typeof item.question === 'string');
  if (!isLocalized && !isLegacy) {
    throw messengerInvalidParam('ice_breakers must use either localized format or legacy format, not mixed', undefined, 'ice_breakers');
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
  }
  if (!hasDefault) {
    throw messengerInvalidParam('Localized ice_breakers must include locale "default"', undefined, 'ice_breakers');
  }
  return raw;
}

function validateWhitelistedDomains(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > MESSENGER_LIMITS.maxWhitelistedDomains) {
    throw messengerInvalidParam(`whitelisted_domains must be an array (max ${MESSENGER_LIMITS.maxWhitelistedDomains})`, undefined, 'whitelisted_domains');
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') throw messengerInvalidParam('whitelisted_domains entries must be strings', undefined, 'whitelisted_domains');
    let parsed: URL;
    try {
      parsed = new URL(item);
    } catch {
      throw messengerInvalidParam(`Invalid domain URL: ${item}`, undefined, 'whitelisted_domains');
    }
    if (parsed.protocol !== 'https:' || parsed.hostname === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(parsed.hostname)) {
      throw messengerInvalidParam('whitelisted_domains must use HTTPS and a fully qualified domain name', undefined, 'whitelisted_domains');
    }
    out.push(item);
  }
  return out;
}

function validateCommands(raw: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw messengerInvalidParam('commands must be a non-empty array', undefined, 'commands');
  }
  let hasDefault = false;
  for (const entry of raw) {
    if (!isRecord(entry) || !asNonEmptyString(entry.locale) || !Array.isArray(entry.commands)) {
      throw messengerInvalidParam('Each commands entry requires locale and commands array', undefined, 'commands');
    }
    if (entry.locale === 'default') hasDefault = true;
    if (entry.commands.length === 0 || entry.commands.length > MESSENGER_LIMITS.maxCommandsPerLocale) {
      throw messengerInvalidParam('commands array must have 1 to 100 entries', undefined, 'commands');
    }
    for (const cmd of entry.commands) {
      if (!isRecord(cmd)) throw messengerInvalidParam('Each command must be an object', undefined, 'commands');
      const name = asNonEmptyString(cmd.name);
      const desc = asNonEmptyString(cmd.description);
      if (!name || name.startsWith('/') || name.length > MESSENGER_LIMITS.maxCommandNameLength) {
        throw messengerInvalidParam('command.name must be 1-32 chars and not start with "/"', undefined, 'commands');
      }
      if (!desc || desc.length > MESSENGER_LIMITS.maxCommandDescriptionLength) {
        throw messengerInvalidParam('command.description must be 1-64 chars', undefined, 'commands');
      }
    }
  }
  if (!hasDefault) {
    throw messengerInvalidParam('commands must include locale "default"', undefined, 'commands');
  }
  return raw as Array<Record<string, unknown>>;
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
      else if (key === 'ice_breakers') patch.ice_breakers = validateIceBreakers(val);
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
        if (!isRecord(val) || !asNonEmptyString(val.payload)) {
          throw messengerInvalidParam('The parameter get_started[payload] is required');
        }
        patch.get_started = val;
      } else if (key === 'account_linking_url') {
        const url = asNonEmptyString(val);
        if (!url || !url.startsWith('https://')) {
          throw messengerInvalidParam('account_linking_url must use https protocol', undefined, 'account_linking_url');
        }
        patch.account_linking_url = url;
      } else {
        patch[key] = val;
      }
    }
    if (Object.keys(patch).length === 0) {
      throw messengerInvalidParam(`Requires one of the params: ${PROFILE_REQUIRED_ONE_OF.join(',')}`);
    }
    saveMessengerProfile(ctx, page.id, patch);
    return { status: 200, body: { result: 'success' } };
  }

  if (ctx.req.method === 'DELETE') {
    const fields = parseStringList(ctx.req.params.fields ?? ctx.req.query.get('fields'));
    if (fields.length === 0) {
      throw messengerInvalidParam('fields array is required', undefined, 'fields');
    }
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
      throw messengerInvalidParam('profile_picture_url is required', undefined, 'profile_picture_url');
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
  return user.fields[field];
}
