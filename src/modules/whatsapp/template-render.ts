// Built-in WhatsApp template library catalog and send-time parameter rendering.
// docs: business-messaging/whatsapp/templates/template-library.md
// docs: business-messaging/whatsapp/templates/components.md
import type { SimContext } from '../../core/types.ts';
import { waExactError, waGraphError, waParamError } from './errors.ts';
import { isValidMediaUri } from './schema.ts';
import { getMediaMeta, listTemplates } from './state.ts';
import type { WaRenderedTemplate, WaTemplateRecord } from './types.ts';

export interface LinkedHeaderMedia {
  kind: 'image' | 'video' | 'document';
  link: string;
  filename?: string;
}

export interface LibraryTemplateDef {
  id: string;
  name: string;
  language: string;
  category: string;
  topic: string;
  usecase: string;
  industry: string[];
  header?: string;
  body: string;
  body_params: string[];
  body_param_types: string[];
  buttons: Array<Record<string, unknown>>;
}

export const TEMPLATE_LIBRARY: readonly LibraryTemplateDef[] = [
  {
    id: 'lib_order_confirm_01',
    name: 'order_confirmation_update',
    language: 'en_US',
    category: 'UTILITY',
    topic: 'ORDER_MANAGEMENT',
    usecase: 'ORDER_CONFIRMATION',
    industry: ['E_COMMERCE'],
    header: 'Order confirmation',
    body: 'Thank you for your order {{1}}. Your total is {{2}}.',
    body_params: ['#10042', 'USD $49.90'],
    body_param_types: ['TEXT', 'AMOUNT'],
    buttons: [{ type: 'URL', text: 'View order', url: 'https://www.example.com/' }],
  },
  {
    id: 'lib_delivery_fail_01',
    name: 'delivery_failed_2_form',
    language: 'en_US',
    category: 'UTILITY',
    topic: 'ORDER_MANAGEMENT',
    usecase: 'DELIVERY_FAILED',
    industry: ['E_COMMERCE'],
    body: 'We were unable to deliver order {{1}} today. Please {{2}} to schedule another delivery attempt.',
    body_params: ['#12345', 'try a redelivery'],
    body_param_types: ['TEXT', 'TEXT'],
    buttons: [{ type: 'FLOW', text: 'Reschedule' }],
  },
  {
    id: 'lib_verify_otp_01',
    name: 'verify_otp_usecase',
    language: 'en_US',
    category: 'AUTHENTICATION',
    topic: 'ACCOUNT_UPDATES',
    usecase: 'IDENTITY_VERIFICATION',
    industry: ['FINANCE', 'E_COMMERCE'],
    body: '{{1}} is your verification code.',
    body_params: ['123456'],
    body_param_types: ['NUMBER'],
    buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copy code' }],
  },
];

function formatParamValue(param: Record<string, unknown>): string {
  const type = String(param.type ?? '').toLowerCase();
  if (type === 'text') return String(param.text ?? '');
  if (type === 'currency') {
    const cur = param.currency as Record<string, unknown> | undefined;
    if (!cur || typeof cur.fallback_value !== 'string') {
      throw waGraphError(132018, 'currency parameter requires fallback_value.');
    }
    return cur.fallback_value;
  }
  if (type === 'date_time') {
    const dt = param.date_time as Record<string, unknown> | undefined;
    if (!dt || typeof dt.fallback_value !== 'string') {
      throw waGraphError(132018, 'date_time parameter requires fallback_value.');
    }
    return dt.fallback_value;
  }
  if (type === 'payload') return String(param.payload ?? '');
  if (type === 'coupon_code') return String(param.coupon_code ?? '');
  return '';
}

function fillPlaceholders(
  text: string,
  params: Array<Record<string, unknown>>,
  format: 'POSITIONAL' | 'NAMED',
): string {
  if (format === 'NAMED') {
    let out = text;
    for (const p of params) {
      const name = typeof p.parameter_name === 'string' ? p.parameter_name : '';
      if (!name) throw waGraphError(132018, 'Named template parameter requires parameter_name.');
      out = out.replaceAll(`{{${name}}}`, formatParamValue(p));
    }
    return out;
  }
  const matches = text.match(/\{\{\d+\}\}/g) ?? [];
  const uniqueCount = new Set(matches).size;
  if (uniqueCount !== params.length) {
    throw waGraphError(132000, `Expected ${uniqueCount} parameters, got ${params.length}.`);
  }
  return text.replace(/\{\{(\d+)\}\}/g, (_, idxStr: string) => {
    const idx = Number.parseInt(idxStr, 10) - 1;
    const param = params[idx];
    if (!param) throw waGraphError(132012, `Missing parameter at index ${idxStr}.`);
    return formatParamValue(param);
  });
}

function resolveHeaderMediaParam(
  ctx: SimContext,
  fmt: string,
  hParams: Array<Record<string, unknown>>,
): { renderedHeader: Record<string, unknown>; linkedHeader?: LinkedHeaderMedia } {
  const rawKind = fmt.toLowerCase();
  const kind = (rawKind === 'gif' ? 'video' : rawKind) as 'image' | 'video' | 'document';
  const first = hParams[0];
  const raw = first?.[rawKind] ?? first?.[kind];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { renderedHeader: { type: fmt, parameters: hParams } };
  }
  const obj = raw as Record<string, unknown>;
  const hasId = Object.hasOwn(obj, 'id') && obj.id !== undefined && obj.id !== null;
  const hasLink = Object.hasOwn(obj, 'link') && obj.link !== undefined && obj.link !== null;
  if (hasLink && !isValidMediaUri(obj.link)) {
    throw waExactError(`(#100) Param ${rawKind}.link is not a valid URI.`);
  }
  const idStr = typeof obj.id === 'string' ? obj.id.trim() : '';
  const linkStr = typeof obj.link === 'string' ? obj.link.trim() : '';
  if (!hasId && !hasLink) {
    throw waGraphError(132018, 'Either one of media ID or link must be present');
  }
  if (!idStr && !linkStr) {
    throw waGraphError(132018, 'Either one of media ID or link must be present');
  }
  if (idStr) {
    const meta = getMediaMeta(ctx, idStr);
    if (!meta || meta.expires_at <= ctx.clock.nowMs()) {
      throw waGraphError(131052, `Invalid or expired media id '${idStr}'.`);
    }
    return {
      renderedHeader: {
        type: fmt,
        media_id: meta.id,
        url: `/_sim/media/${encodeURIComponent(meta.id)}`,
        mime_type: meta.mime_type,
        parameters: hParams,
      },
    };
  }
  const filename = typeof obj.filename === 'string' ? obj.filename : undefined;
  return {
    renderedHeader: { type: fmt, url: '', mime_type: kind === 'image' ? 'image/jpeg' : kind === 'video' ? 'video/mp4' : 'application/pdf', parameters: hParams },
    linkedHeader: { kind, link: linkStr, ...(filename ? { filename } : {}) },
  };
}

function renderTemplateButtons(
  baseButtons: ReadonlyArray<Record<string, unknown>>,
  sendComps: ReadonlyArray<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const buttons = baseButtons.map((b) => ({ ...b }));
  for (const sc of sendComps) {
    if (String(sc.type ?? '').toLowerCase() !== 'button') continue;
    const idx = Number.parseInt(String(sc.index ?? ''), 10);
    if (!Number.isInteger(idx) || idx < 0 || idx >= buttons.length) continue;
    const btn = buttons[idx]!;
    const subType = String(sc.sub_type ?? btn.type ?? '').toLowerCase();
    const params = Array.isArray(sc.parameters) ? (sc.parameters as Array<Record<string, unknown>>) : [];
    const first = params[0];
    if (!first) continue;
    if (subType === 'copy_code' && typeof first.coupon_code === 'string') {
      if (first.coupon_code.length > 20) throw waGraphError(132018, 'coupon_code exceeds 20 characters.');
      btn.coupon_code = first.coupon_code;
    } else if (subType === 'url' && typeof first.text === 'string' && typeof btn.url === 'string') {
      const placeholderRe = /\{\{[^{}]+\}\}/;
      btn.url = placeholderRe.test(btn.url) ? btn.url.replace(placeholderRe, first.text) : `${btn.url}${first.text}`;
      btn.url_param = first.text;
    } else if (subType === 'quick_reply' && typeof first.payload === 'string') {
      btn.payload = first.payload;
    } else if (subType === 'flow' && first.action && typeof first.action === 'object' && !Array.isArray(first.action)) {
      const act = first.action as Record<string, unknown>;
      if (typeof act.flow_token === 'string') btn.flow_token = act.flow_token;
      if (act.flow_action_data && typeof act.flow_action_data === 'object') btn.flow_action_data = act.flow_action_data;
    } else if (subType === 'otp' && typeof first.text === 'string') {
      btn.otp_code = first.text;
    }
  }
  return buttons;
}

function renderTemplateCards(
  ctx: SimContext,
  carouselDef: Record<string, unknown> | undefined,
  sendComps: ReadonlyArray<Record<string, unknown>>,
  paramFormat: 'POSITIONAL' | 'NAMED',
): Array<{ header?: Record<string, unknown>; body?: string; buttons: Array<Record<string, unknown>> }> | undefined {
  const defCards = Array.isArray(carouselDef?.cards) ? (carouselDef.cards as Array<Record<string, unknown>>) : [];
  if (defCards.length === 0) return undefined;
  const sendCarousel = sendComps.find((c) => String(c.type ?? '').toLowerCase() === 'carousel');
  const sendCards = Array.isArray(sendCarousel?.cards) ? (sendCarousel.cards as Array<Record<string, unknown>>) : [];
  return defCards.map((defCard, cIdx) => {
    const defComps = Array.isArray(defCard.components) ? (defCard.components as Array<Record<string, unknown>>) : [];
    const sc = sendCards.find((s) => Number(s.card_index) === cIdx) ?? sendCards[cIdx];
    const scComps = Array.isArray(sc?.components) ? (sc.components as Array<Record<string, unknown>>) : [];
    const hDef = defComps.find((c) => String(c.type ?? '').toUpperCase() === 'HEADER');
    const bDef = defComps.find((c) => String(c.type ?? '').toUpperCase() === 'BODY');
    const btnsDef = defComps.find((c) => String(c.type ?? '').toUpperCase() === 'BUTTONS');
    let header: Record<string, unknown> | undefined;
    if (hDef) {
      const hSend = scComps.find((c) => String(c.type ?? '').toLowerCase() === 'header');
      const hParams = Array.isArray(hSend?.parameters) ? (hSend.parameters as Array<Record<string, unknown>>) : [];
      const fmt = String(hDef.format ?? 'IMAGE').toUpperCase();
      header = hParams.length > 0 ? resolveHeaderMediaParam(ctx, fmt, hParams).renderedHeader : { type: fmt };
    }
    const bSend = scComps.find((c) => String(c.type ?? '').toLowerCase() === 'body');
    const bParams = Array.isArray(bSend?.parameters) ? (bSend.parameters as Array<Record<string, unknown>>) : [];
    const body = typeof bDef?.text === 'string'
      ? (bParams.length > 0 ? fillPlaceholders(bDef.text, bParams, paramFormat) : bDef.text)
      : undefined;
    const baseButtons = Array.isArray(btnsDef?.buttons) ? (btnsDef.buttons as Array<Record<string, unknown>>) : [];
    return {
      ...(header ? { header } : {}),
      ...(body !== undefined ? { body } : {}),
      buttons: renderTemplateButtons(baseButtons, scComps),
    };
  });
}

export function resolveAndRenderTemplate(
  ctx: SimContext,
  wabaId: string,
  tplReq: Record<string, unknown>,
  sentToBsuid: boolean,
): { template: WaTemplateRecord; rendered: WaRenderedTemplate; linkedHeader?: LinkedHeaderMedia } {
  const name = typeof tplReq.name === 'string'
    ? tplReq.name.trim()
    : (typeof tplReq.name === 'number' && Number.isFinite(tplReq.name) ? String(tplReq.name) : '');
  const langObj = tplReq.language as Record<string, unknown> | undefined;
  const language = typeof langObj?.code === 'string' ? langObj.code.trim() : '';
  if (!name || !language) throw waParamError('template.name and template.language.code are required.');
  const tpl = listTemplates(ctx, wabaId).find((t) => t.name === name && t.language === language);
  if (!tpl) throw waGraphError(132001, `Template '${name}' (${language}) does not exist.`);
  if (tpl.status !== 'APPROVED') throw waGraphError(141002, `Template '${name}' is ${tpl.status}, not APPROVED.`);
  if (sentToBsuid && tpl.category === 'AUTHENTICATION') {
    throw waGraphError(131062);
  }
  const sendComps = Array.isArray(tplReq.components) ? (tplReq.components as Array<Record<string, unknown>>) : [];
  const headerDef = tpl.components.find((c) => c.type.toUpperCase() === 'HEADER');
  const bodyDef = tpl.components.find((c) => c.type.toUpperCase() === 'BODY');
  const footerDef = tpl.components.find((c) => c.type.toUpperCase() === 'FOOTER');
  const buttonsDef = tpl.components.find((c) => c.type.toUpperCase() === 'BUTTONS');
  const ltoDef = tpl.components.find((c) => c.type.toUpperCase() === 'LIMITED_TIME_OFFER');
  const hasCallPermReq = tpl.components.some((c) => c.type.toUpperCase() === 'CALL_PERMISSION_REQUEST');
  const carouselDef = tpl.components.find((c) => c.type.toUpperCase() === 'CAROUSEL');
  const bodySend = sendComps.find((c) => String(c.type ?? '').toLowerCase() === 'body');
  const bodyParams = Array.isArray(bodySend?.parameters) ? (bodySend.parameters as Array<Record<string, unknown>>) : [];
  const bodyText = bodyDef?.text ? fillPlaceholders(bodyDef.text, bodyParams, tpl.parameter_format) : '';
  let renderedHeader: Record<string, unknown> | undefined;
  let linkedHeader: LinkedHeaderMedia | undefined;
  const headerSend = sendComps.find((c) => String(c.type ?? '').toLowerCase() === 'header');
  if (headerDef) {
    const hParams = Array.isArray(headerSend?.parameters) ? (headerSend.parameters as Array<Record<string, unknown>>) : [];
    const fmt = String(headerDef.format ?? 'TEXT').toUpperCase();
    if (fmt === 'TEXT') {
      renderedHeader = { type: 'TEXT', text: headerDef.text ? fillPlaceholders(headerDef.text, hParams, tpl.parameter_format) : '' };
    } else if (fmt === 'IMAGE' || fmt === 'VIDEO' || fmt === 'DOCUMENT' || fmt === 'GIF') {
      const resolved = resolveHeaderMediaParam(ctx, fmt, hParams);
      renderedHeader = resolved.renderedHeader;
      linkedHeader = resolved.linkedHeader;
    } else if (fmt === 'LOCATION') {
      const locObj = hParams[0]?.location as Record<string, unknown> | undefined;
      renderedHeader = { type: 'LOCATION', ...(locObj ? { location: locObj } : {}), parameters: hParams };
    } else {
      renderedHeader = { type: fmt, parameters: hParams };
    }
  }
  const ltoSend = sendComps.find((c) => String(c.type ?? '').toLowerCase() === 'limited_time_offer');
  const ltoParam = (Array.isArray(ltoSend?.parameters) ? ltoSend.parameters[0] : undefined) as Record<string, unknown> | undefined;
  const ltoExp = (ltoParam?.limited_time_offer as Record<string, unknown> | undefined)?.expiration_time_ms;
  const limitedTimeOffer = ltoDef
    ? {
        ...(typeof ltoDef.limited_time_offer?.text === 'string' ? { text: ltoDef.limited_time_offer.text } : {}),
        ...(typeof ltoDef.limited_time_offer?.has_expiration === 'boolean' ? { has_expiration: ltoDef.limited_time_offer.has_expiration } : {}),
        ...(typeof ltoExp === 'number' ? { expiration_time_ms: ltoExp } : {}),
      }
    : undefined;
  const baseButtons = Array.isArray(buttonsDef?.buttons) ? buttonsDef.buttons : [];
  const cards = renderTemplateCards(ctx, carouselDef as Record<string, unknown> | undefined, sendComps, tpl.parameter_format);
  return {
    template: tpl,
    rendered: {
      name: tpl.name,
      language: tpl.language,
      ...(renderedHeader ? { header: renderedHeader } : {}),
      body: bodyText,
      ...(footerDef?.text ? { footer: footerDef.text } : {}),
      buttons: renderTemplateButtons(baseButtons, sendComps),
      ...(limitedTimeOffer ? { limited_time_offer: limitedTimeOffer } : {}),
      ...(hasCallPermReq ? { call_permission_request: true } : {}),
      ...(cards ? { cards } : {}),
    },
    ...(linkedHeader ? { linkedHeader } : {}),
  };
}
