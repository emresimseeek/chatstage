// Built-in WhatsApp template library catalog and send-time parameter rendering.
// docs: business-messaging/whatsapp/templates/template-library.md
// docs: business-messaging/whatsapp/templates/components.md
import type { SimContext } from '../../core/types.ts';
import { waGraphError, waParamError } from './errors.ts';
import { listTemplates } from './state.ts';
import type { WaRenderedTemplate, WaTemplateRecord } from './types.ts';

export interface LibraryTemplateDef {
  id: string;
  name: string;
  language: string;
  category: string;
  topic: string;
  usecase: string;
  industry: string[];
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
    body: 'Thank you for your order {{1}}. Your total is {{2}}.',
    body_params: ['#10042', 'USD $49.90'],
    body_param_types: ['TEXT', 'AMOUNT'],
    buttons: [],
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

export function resolveAndRenderTemplate(
  ctx: SimContext,
  wabaId: string,
  tplReq: Record<string, unknown>,
  sentToBsuid: boolean,
): { template: WaTemplateRecord; rendered: WaRenderedTemplate } {
  const name = typeof tplReq.name === 'string' ? tplReq.name.trim() : '';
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
  const bodySend = sendComps.find((c) => String(c.type ?? '').toLowerCase() === 'body');
  const bodyParams = Array.isArray(bodySend?.parameters) ? (bodySend.parameters as Array<Record<string, unknown>>) : [];
  const bodyText = bodyDef?.text ? fillPlaceholders(bodyDef.text, bodyParams, tpl.parameter_format) : '';
  let renderedHeader: Record<string, unknown> | undefined;
  const headerSend = sendComps.find((c) => String(c.type ?? '').toLowerCase() === 'header');
  if (headerDef) {
    const hParams = Array.isArray(headerSend?.parameters) ? (headerSend.parameters as Array<Record<string, unknown>>) : [];
    const fmt = String(headerDef.format ?? 'TEXT').toUpperCase();
    renderedHeader = fmt === 'TEXT'
      ? { type: 'TEXT', text: headerDef.text ? fillPlaceholders(headerDef.text, hParams, tpl.parameter_format) : '' }
      : { type: fmt, parameters: hParams };
  }
  return {
    template: tpl,
    rendered: {
      name: tpl.name,
      language: tpl.language,
      ...(renderedHeader ? { header: renderedHeader } : {}),
      body: bodyText,
      ...(footerDef?.text ? { footer: footerDef.text } : {}),
      buttons: Array.isArray(buttonsDef?.buttons) ? buttonsDef.buttons : [],
    },
  };
}
