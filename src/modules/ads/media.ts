// Media (adimages, advideos), copies, ad labels, users and activities handlers.
// docs: ads-commerce/marketing-api/reference/ad-account/adimages.md
// docs: ads-commerce/marketing-api/reference/ad-campaign-group/copies.md
import { createHash } from 'node:crypto';
import { unknownObject, unsupportedRequest } from '../../core/errors.ts';
import { parseFields } from '../../core/fields.ts';
import { paginate, parsePagingParams } from '../../core/paging.ts';
import type { GraphObject, OutgoingResponse, RequestContext } from '../../core/types.ts';
import { toAbsoluteUrl } from '../../core/url.ts';
import { ACCOUNT_STATUS, adsError } from './constants.ts';
import {
  applyAdsHeadersAndThrottle,
  asString,
  emitAdsChanged,
  formatIsoTime,
  getAdAccountById,
  parseRecord,
  requireAdAccount,
  stripActPrefix,
} from './helpers.ts';
import { syncEffectiveStatusCascade } from './status.ts';

function pickResponseFields(ctx: RequestContext, obj: GraphObject, rawFields: string | null): Record<string, unknown> {
  const selections = parseFields(rawFields);
  // Default response for Marketing API ad objects is `id` only.
  if (selections.length === 0) {
    return { id: obj.id };
  }
  const out: Record<string, unknown> = { id: obj.id };
  for (const sel of selections) {
    if (Object.hasOwn(obj.fields, sel.name)) {
      const val = obj.fields[sel.name];
      if ((sel.name === 'url' || sel.name === 'url_128' || sel.name === 'permalink_url' || sel.name === 'source' || sel.name === 'picture') && typeof val === 'string' && val.length > 0) {
        out[sel.name] = toAbsoluteUrl(ctx, val, { req: ctx.req });
      } else {
        out[sel.name] = val;
      }
    } else if (sel.name === 'created_time') {
      out[sel.name] = formatIsoTime(obj.created);
    } else if (sel.name === 'updated_time') {
      out[sel.name] = formatIsoTime(obj.updated);
    }
  }
  return out;
}

function readUploadedImage(ctx: RequestContext): { data: Buffer; filename: string; contentType: string } {
  const uploaded = ctx.req.files[0];
  if (uploaded) {
    return {
      data: uploaded.data,
      filename: uploaded.filename || asString(ctx.req.params.name) || 'image.png',
      contentType: uploaded.contentType || 'image/png',
    };
  }
  const bytesBase64 = asString(ctx.req.params.bytes);
  if (bytesBase64) {
    return {
      data: Buffer.from(bytesBase64, 'base64'),
      filename: asString(ctx.req.params.name) ?? 'image.png',
      contentType: 'image/png',
    };
  }
  throw adsError({
    code: 100,
    message: '(#100) Upload an image file or provide base64 bytes.',
    userTitle: 'Missing image data',
    userMessage: 'Attach a file or send bytes when uploading to adimages.',
    blame: [['bytes']],
  });
}

export function handleAccountAdImages(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const account = requireAdAccount(ctx, pathParams.id ?? '');
  applyAdsHeadersAndThrottle(ctx, account.id, 'management');

  if (ctx.req.method === 'GET') {
    const hashes = ctx.req.query.get('hashes');
    const wanted = hashes ? new Set(JSON.parse(hashes) as string[]) : null;
    const items = ctx.store.listConnected(account.id, 'adimages')
      .filter((img) => !wanted || wanted.has(String(img.fields.hash)))
      .map((img) => {
        const rawUrl = typeof img.fields.url === 'string' ? toAbsoluteUrl(ctx, img.fields.url, { req: ctx.req }) : img.fields.url;
        const rawUrl128 = typeof img.fields.url_128 === 'string' ? toAbsoluteUrl(ctx, img.fields.url_128, { req: ctx.req }) : img.fields.url_128;
        return {
          id: img.id,
          hash: img.fields.hash,
          name: img.fields.name,
          url: rawUrl,
          url_128: rawUrl128,
          width: img.fields.width,
          height: img.fields.height,
          status: img.fields.status,
        };
      });
    const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
    return { status: 200, body: paginate(items, parsePagingParams(ctx.req.query, ctx.req.params), baseUrl, ctx.req.query) };
  }

  if (ctx.req.method === 'DELETE') {
    const hash = asString(ctx.req.query.get('hash') ?? ctx.req.params.hash);
    if (!hash) {
      throw adsError({ code: 100, message: '(#100) hash parameter is required.', userTitle: 'Missing hash', userMessage: 'Provide image hash to delete.', blame: [['hash']] });
    }
    const existing = ctx.store.listConnected(account.id, 'adimages').find((i) => i.fields.hash === hash);
    if (existing) ctx.store.deleteObject(existing.id, ctx.clock.nowMs());
    return { status: 200, body: { success: true } };
  }

  const { data, filename, contentType } = readUploadedImage(ctx);
  const hash = createHash('sha256').update(data).digest('hex').slice(0, 32);
  const mediaId = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  ctx.store.putMedia({ id: mediaId, ownerId: account.id, mimeType: contentType, sha256: hash, fileSize: data.length, data, createdAt: now });
  const relUrl = `/_sim/media/${mediaId}`;
  const outUrl = toAbsoluteUrl(ctx, relUrl, { req: ctx.req });
  const id = `${stripActPrefix(account.id)}:${hash}`;
  const imgObj: GraphObject = {
    id,
    type: 'AdImage',
    fields: {
      id, account_id: stripActPrefix(account.id), hash, name: filename, url: relUrl, url_128: relUrl, permalink_url: relUrl,
      width: 1200, height: 628, original_width: 1200, original_height: 628, status: 'ACTIVE',
    },
    created: now,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(imgObj);
  ctx.store.connect(account.id, 'adimages', id);
  emitAdsChanged(ctx, 'AdImage', id);
  return {
    status: 200,
    body: { images: { [filename]: { hash, url: outUrl, url_128: outUrl, name: filename, width: 1200, height: 628, status: 1 } } },
  };
}

export function handleAccountAdVideos(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const account = requireAdAccount(ctx, pathParams.id ?? '');
  applyAdsHeadersAndThrottle(ctx, account.id, 'management');

  if (ctx.req.method === 'GET') {
    const rawFields = ctx.req.query.get('fields') ?? asString(ctx.req.params.fields) ?? null;
    const list = ctx.store.listConnected(account.id, 'advideos').map((v) => pickResponseFields(ctx, v, rawFields));
    const baseUrl = `${ctx.req.isHttps ? ctx.config.publicUrl : ctx.config.httpPublicUrl}${ctx.req.path}`;
    return { status: 200, body: paginate(list, parsePagingParams(ctx.req.query, ctx.req.params), baseUrl, ctx.req.query) };
  }

  const id = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const title = asString(ctx.req.params.title) ?? asString(ctx.req.params.name) ?? `Video ${id}`;
  const uploaded = ctx.req.files[0];
  let url = asString(ctx.req.params.file_url) ?? `/_sim/media/${id}`;
  if (uploaded) {
    ctx.store.putMedia({
      id,
      ownerId: account.id,
      mimeType: uploaded.contentType || 'video/mp4',
      sha256: createHash('sha256').update(uploaded.data).digest('hex'),
      fileSize: uploaded.data.length,
      data: uploaded.data,
      createdAt: now,
    });
    url = `/_sim/media/${id}`;
  }
  const obj: GraphObject = {
    id,
    type: 'AdVideo',
    fields: {
      id, title, description: asString(ctx.req.params.description) ?? '', source: url, picture: url, length: 15,
      status: { video_status: 'ready', processing_progress: 100 },
    },
    created: now,
    updated: now,
    deleted: false,
  };
  ctx.store.putObject(obj);
  ctx.store.connect(account.id, 'advideos', id);
  emitAdsChanged(ctx, 'AdVideo', id);
  return { status: 200, body: { id } };
}

function cloneEntity(
  ctx: RequestContext,
  source: GraphObject,
  status: string,
  prefix: string,
  suffix: string,
  deepCopy: boolean,
  overrides: { campaignId?: string; adsetId?: string; startTime?: unknown; endTime?: unknown },
): GraphObject {
  const newId = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const fields: Record<string, unknown> = {
    ...source.fields,
    id: newId,
    name: `${prefix}${String(source.fields.name ?? source.type)}${suffix}`,
    status,
    configured_status: status,
    amount_spent: 0,
  };
  if (overrides.campaignId && source.type === 'AdSet') fields.campaign_id = overrides.campaignId;
  if (overrides.adsetId && source.type === 'Ad') fields.adset_id = overrides.adsetId;
  if (overrides.startTime !== undefined) fields.start_time = overrides.startTime;
  if (overrides.endTime !== undefined) fields.end_time = overrides.endTime;

  const clone: GraphObject = { id: newId, type: source.type, fields, created: now, updated: now, deleted: false };
  ctx.store.putObject(clone);
  const actId = source.fields.account_id ? `act_${stripActPrefix(String(source.fields.account_id))}` : undefined;
  const edge = source.type === 'Campaign' ? 'campaigns' : source.type === 'AdSet' ? 'adsets' : 'ads';
  if (actId) ctx.store.connect(actId, edge, newId);
  if (source.type === 'AdSet' && typeof fields.campaign_id === 'string') ctx.store.connect(fields.campaign_id, 'adsets', newId);
  if (source.type === 'Ad' && typeof fields.adset_id === 'string') ctx.store.connect(fields.adset_id, 'ads', newId);
  syncEffectiveStatusCascade(ctx, clone, false);

  if (deepCopy && source.type === 'Campaign') {
    for (const child of ctx.store.listConnected(source.id, 'adsets')) {
      cloneEntity(ctx, child, status, prefix, suffix, true, { campaignId: newId });
    }
  } else if (deepCopy && source.type === 'AdSet') {
    for (const child of ctx.store.listConnected(source.id, 'ads')) {
      cloneEntity(ctx, child, status, prefix, suffix, false, { adsetId: newId });
    }
  }
  return clone;
}

export function handleCopies(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const sourceId = pathParams.id ?? '';
  const source = ctx.store.getObject(sourceId);
  if (!source || (source.type !== 'Campaign' && source.type !== 'AdSet' && source.type !== 'Ad')) {
    throw unsupportedRequest(ctx.req.method, `${sourceId}/copies`);
  }
  const account = getAdAccountById(ctx, String(source.fields.account_id ?? ''));
  applyAdsHeadersAndThrottle(ctx, account?.id, 'management');

  const statusOption = asString(ctx.req.params.status_option) ?? 'PAUSED';
  const nextStatus = statusOption === 'ACTIVE' ? 'ACTIVE' : statusOption === 'INHERITED_FROM_SOURCE'
    ? String(source.fields.configured_status ?? 'PAUSED')
    : 'PAUSED';
  const rename = parseRecord(ctx.req.params.rename_options);
  const deepCopy = ctx.req.params.deep_copy === true || ctx.req.params.deep_copy === 'true';

  const cloned = cloneEntity(ctx, source, nextStatus, asString(rename?.rename_prefix) ?? '', asString(rename?.rename_suffix) ?? ' - Copy', deepCopy, {
    campaignId: asString(ctx.req.params.campaign_id),
    adsetId: asString(ctx.req.params.adset_id),
    startTime: ctx.req.params.start_time,
    endTime: ctx.req.params.end_time,
  });
  emitAdsChanged(ctx, cloned.type, cloned.id);
  return {
    status: 200,
    body: {
      ...(cloned.type === 'Campaign' ? { copied_campaign_id: cloned.id } : {}),
      ...(cloned.type === 'AdSet' ? { copied_adset_id: cloned.id } : {}),
      ...(cloned.type === 'Ad' ? { copied_ad_id: cloned.id } : {}),
      id: cloned.id,
    },
  };
}

export function handleAccountUsers(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const account = requireAdAccount(ctx, pathParams.id ?? '');
  const users = ctx.store.listObjects('User', 50).slice(0, 2).map((u, idx) => ({
    id: u.id,
    name: u.fields.name,
    role: idx === 0 ? 1001 : 1002,
    tasks: idx === 0 ? ['MANAGE', 'ADVERTISE', 'ANALYZE'] : ['ANALYZE'],
    account_status: account.fields.account_status ?? ACCOUNT_STATUS.ACTIVE,
  }));
  return { status: 200, body: { data: users } };
}

export function handleAccountActivities(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const account = requireAdAccount(ctx, pathParams.id ?? '');
  const events = ctx.store.listConnected(account.id, 'campaigns').slice(0, 20).map((c) => ({
    event_type: 'create_campaign_group',
    event_time: formatIsoTime(c.created),
    object_id: c.id,
    object_name: c.fields.name,
    actor_name: 'Example Admin',
    translated_event_type: 'Campaign created',
  }));
  return { status: 200, body: { data: events } };
}

export function handleAdLabels(ctx: RequestContext, pathParams: Record<string, string>): OutgoingResponse {
  const target = ctx.store.getObject(pathParams.id ?? '');
  if (!target) throw unknownObject(pathParams.id ?? '');
  if (ctx.req.method === 'GET') {
    const items = ctx.store.listConnected(target.id, 'adlabels').map((l) => ({
      id: l.id,
      name: l.fields.name,
      created_time: formatIsoTime(l.created),
    }));
    return { status: 200, body: { data: items } };
  }
  const name = asString(ctx.req.params.name);
  if (!name) {
    throw adsError({ code: 100, message: '(#100) The parameter name is required.', userTitle: 'Missing name', userMessage: 'Provide a label name.', blame: [['name']] });
  }
  const id = ctx.ids.nextId();
  const now = ctx.clock.nowMs();
  const label: GraphObject = { id, type: 'AdLabel', fields: { id, name, account: target.id }, created: now, updated: now, deleted: false };
  ctx.store.putObject(label);
  ctx.store.connect(target.id, 'adlabels', id);
  return { status: 200, body: { id } };
}
