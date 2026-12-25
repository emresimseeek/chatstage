// Template editor state hydration, button grouping checks, and Graph API JSON payload builder.
import { extractTemplateVars } from './helpers.js';

export const BUTTON_TYPES = [
  'QUICK_REPLY', 'URL', 'PHONE_NUMBER', 'COPY_CODE', 'FLOW', 'CATALOG', 'MPM', 'VOICE_CALL',
];
export const CAROUSEL_BUTTON_TYPES = ['QUICK_REPLY', 'URL', 'PHONE_NUMBER'];

export function createEmptyState(preset) {
  const base = {
    kind: 'standard',
    category: 'UTILITY',
    name: '',
    languages: ['en_US'],
    paramFormat: 'POSITIONAL',
    headerFormat: 'NONE',
    headerText: '',
    headerHandle: '',
    headerPreviewUrl: '',
    headerExamples: {},
    body: '',
    bodyExamples: {},
    footer: '',
    buttons: [],
    authSecurity: true,
    authExpire: 10,
    otpType: 'COPY_CODE',
    pkgName: '',
    sigHash: '',
    ltoText: 'Expiring offer!',
    ltoHasExp: true,
    cards: [
      { headerFormat: 'IMAGE', headerHandle: '', previewUrl: '', body: '', bodyExamples: {}, buttons: [{ type: 'QUICK_REPLY', text: '' }] },
      { headerFormat: 'IMAGE', headerHandle: '', previewUrl: '', body: '', bodyExamples: {}, buttons: [{ type: 'QUICK_REPLY', text: '' }] },
    ],
  };
  if (!preset) return base;
  const next = { ...base };
  next.name = preset.name || '';
  next.category = (preset.category || 'UTILITY').toUpperCase();
  next.languages = preset.language ? [preset.language] : ['en_US'];
  next.paramFormat = preset.parameter_format === 'NAMED' ? 'NAMED' : 'POSITIONAL';
  if (next.category === 'AUTHENTICATION') next.kind = 'auth';
  const comps = Array.isArray(preset.components) ? preset.components : [];
  for (const c of comps) {
    const type = String(c.type || '').toUpperCase();
    if (type === 'HEADER') {
      next.headerFormat = String(c.format || 'TEXT').toUpperCase();
      next.headerText = c.text || '';
      const h = c.example?.header_handle;
      if (Array.isArray(h) && h[0]) next.headerHandle = String(h[0]);
      if (Array.isArray(c.example?.header_text) && c.example.header_text[0]) next.headerExamples['1'] = String(c.example.header_text[0]);
      if (Array.isArray(c.example?.header_text_named_params)) {
        for (const p of c.example.header_text_named_params) next.headerExamples[p.param_name] = p.example;
      }
    } else if (type === 'BODY') {
      next.body = c.text || '';
      if (typeof c.add_security_recommendation === 'boolean') next.authSecurity = c.add_security_recommendation;
      const bt = c.example?.body_text;
      if (Array.isArray(bt) && Array.isArray(bt[0])) {
        bt[0].forEach((v, i) => { next.bodyExamples[String(i + 1)] = String(v); });
      }
      if (Array.isArray(c.example?.body_text_named_params)) {
        for (const p of c.example.body_text_named_params) next.bodyExamples[p.param_name] = p.example;
      }
    } else if (type === 'FOOTER') {
      next.footer = c.text || '';
      if (typeof c.code_expiration_minutes === 'number') next.authExpire = c.code_expiration_minutes;
    } else if (type === 'LIMITED_TIME_OFFER') {
      next.kind = 'lto';
      next.ltoText = c.limited_time_offer?.text || '';
      next.ltoHasExp = c.limited_time_offer?.has_expiration !== false;
    } else if (type === 'CAROUSEL') {
      next.kind = 'carousel';
      next.cards = (c.cards || []).map((card) => {
        const ch = (card.components || []).find((x) => String(x.type).toUpperCase() === 'HEADER');
        const cb = (card.components || []).find((x) => String(x.type).toUpperCase() === 'BODY');
        const cbt = (card.components || []).find((x) => String(x.type).toUpperCase() === 'BUTTONS');
        const cbExamples = {};
        const cbtArr = cb?.example?.body_text;
        if (Array.isArray(cbtArr) && Array.isArray(cbtArr[0])) cbtArr[0].forEach((v, i) => { cbExamples[String(i + 1)] = String(v); });
        if (Array.isArray(cb?.example?.body_text_named_params)) {
          for (const p of cb.example.body_text_named_params) cbExamples[p.param_name] = p.example;
        }
        return {
          headerFormat: String(ch?.format || 'IMAGE').toUpperCase(),
          headerHandle: ch?.example?.header_handle?.[0] || '',
          previewUrl: '',
          body: cb?.text || '',
          bodyExamples: cbExamples,
          buttons: (cbt?.buttons || []).map((b) => ({
            ...b,
            urlEx: Array.isArray(b.example) ? String(b.example[0] || '') : '',
          })),
        };
      });
    } else if (type === 'BUTTONS') {
      next.buttons = (c.buttons || []).map((b) => ({
        ...b,
        urlEx: Array.isArray(b.example) ? String(b.example[0] || '') : '',
        codeEx: typeof b.example === 'string' ? b.example : '',
      }));
      const otpBtn = next.buttons.find((b) => b.type === 'OTP');
      if (otpBtn) {
        next.otpType = otpBtn.otp_type || 'COPY_CODE';
        if (otpBtn.supported_apps?.[0]) {
          next.pkgName = otpBtn.supported_apps[0].package_name || '';
          next.sigHash = otpBtn.supported_apps[0].signature_hash || '';
        }
      }
    }
  }
  return next;
}

export function checkButtonLimits(buttons) {
  const warnings = [];
  if (!Array.isArray(buttons) || buttons.length === 0) return warnings;
  if (buttons.length > 10) warnings.push('limit');
  const counts = { URL: 0, PHONE_NUMBER: 0, COPY_CODE: 0, VOICE_CALL: 0 };
  for (const b of buttons) if (counts[b.type] !== undefined) counts[b.type] += 1;
  if (counts.URL > 2 || counts.PHONE_NUMBER > 1 || counts.COPY_CODE > 1 || counts.VOICE_CALL > 1) warnings.push('limit');
  let transitions = 0;
  for (let i = 1; i < buttons.length; i += 1) {
    const prevQr = buttons[i - 1].type === 'QUICK_REPLY';
    const curQr = buttons[i].type === 'QUICK_REPLY';
    if (prevQr !== curQr) transitions += 1;
  }
  if (transitions > 1) warnings.push('grouping');
  return warnings;
}

function serializeButton(b) {
  const type = b.type;
  if (type === 'QUICK_REPLY') return { type, text: b.text || '' };
  if (type === 'URL') {
    const out = { type, text: b.text || '', url: b.url || '' };
    if (b.urlEx) out.example = [b.urlEx];
    return out;
  }
  if (type === 'PHONE_NUMBER') return { type, text: b.text || '', phone_number: b.phone_number || '' };
  if (type === 'COPY_CODE') return { type, example: b.codeEx || b.example || '' };
  if (type === 'FLOW') {
    const out = { type, text: b.text || 'Open form' };
    if (b.flow_id) out.flow_id = b.flow_id;
    return out;
  }
  return { type, text: b.text || type };
}

export function buildTemplateComponents(state) {
  if (state.kind === 'auth') {
    const comps = [{ type: 'BODY', add_security_recommendation: Boolean(state.authSecurity) }];
    if (state.authExpire >= 1 && state.authExpire <= 90) {
      comps.push({ type: 'FOOTER', code_expiration_minutes: Number(state.authExpire) });
    }
    const otpBtn = { type: 'OTP', otp_type: state.otpType || 'COPY_CODE' };
    if ((state.otpType === 'ONE_TAP' || state.otpType === 'ZERO_TAP') && state.pkgName && state.sigHash) {
      otpBtn.supported_apps = [{ package_name: state.pkgName, signature_hash: state.sigHash }];
    }
    comps.push({ type: 'BUTTONS', buttons: [otpBtn] });
    return comps;
  }

  const comps = [];
  if (state.kind !== 'carousel' && state.headerFormat !== 'NONE') {
    if (state.headerFormat === 'TEXT') {
      const h = { type: 'HEADER', format: 'TEXT', text: state.headerText || '' };
      const vars = extractTemplateVars(h.text, state.paramFormat);
      if (vars.length > 0) {
        h.example = state.paramFormat === 'NAMED'
          ? { header_text_named_params: vars.map((v) => ({ param_name: v, example: state.headerExamples[v] || 'sample' })) }
          : { header_text: vars.map((v) => state.headerExamples[v] || 'sample') };
      }
      comps.push(h);
    } else if (state.headerFormat === 'LOCATION') {
      comps.push({ type: 'HEADER', format: 'LOCATION' });
    } else {
      comps.push({
        type: 'HEADER',
        format: state.headerFormat,
        example: { header_handle: [state.headerHandle || ''] },
      });
    }
  }

  if (state.kind === 'lto') {
    comps.push({
      type: 'LIMITED_TIME_OFFER',
      limited_time_offer: { text: state.ltoText || '', has_expiration: Boolean(state.ltoHasExp) },
    });
  }

  const body = { type: 'BODY', text: state.body || '' };
  const bVars = extractTemplateVars(body.text, state.paramFormat);
  if (bVars.length > 0) {
    body.example = state.paramFormat === 'NAMED'
      ? { body_text_named_params: bVars.map((v) => ({ param_name: v, example: state.bodyExamples[v] || 'sample' })) }
      : { body_text: [bVars.map((v) => state.bodyExamples[v] || 'sample')] };
  }
  comps.push(body);

  if (state.kind === 'carousel') {
    comps.push({
      type: 'CAROUSEL',
      cards: (state.cards || []).map((c) => {
        const cardComps = [
          { type: 'HEADER', format: c.headerFormat || 'IMAGE', example: { header_handle: [c.headerHandle || ''] } },
        ];
        if (c.body) {
          const cardBody = { type: 'BODY', text: c.body };
          const cVars = extractTemplateVars(c.body, state.paramFormat);
          if (cVars.length > 0) {
            cardBody.example = state.paramFormat === 'NAMED'
              ? { body_text_named_params: cVars.map((v) => ({ param_name: v, example: c.bodyExamples?.[v] || 'sample' })) }
              : { body_text: [cVars.map((v) => c.bodyExamples?.[v] || 'sample')] };
          }
          cardComps.push(cardBody);
        }
        if (Array.isArray(c.buttons) && c.buttons.length > 0) {
          cardComps.push({ type: 'BUTTONS', buttons: c.buttons.map(serializeButton) });
        }
        return { components: cardComps };
      }),
    });
    return comps;
  }

  if (state.kind !== 'lto' && state.footer) {
    comps.push({ type: 'FOOTER', text: state.footer });
  }
  if (Array.isArray(state.buttons) && state.buttons.length > 0) {
    comps.push({ type: 'BUTTONS', buttons: state.buttons.map(serializeButton) });
  }
  return comps;
}

export function mapApiErrorField(err) {
  const sub = Number(err?.subcode || 0);
  const blame = err?.errorData?.blame_field_specs;
  const spec = Array.isArray(blame) && Array.isArray(blame[0]) ? String(blame[0][0] || '').toLowerCase() : '';
  const msg = `${err?.userTitle || ''} ${err?.userMessage || ''} ${err?.message || ''}`.toLowerCase();
  if (spec === 'name' || sub === 2388046 || sub === 2388024 || msg.includes('template name')) return 'name';
  if (spec === 'language' || sub === 2388049 || msg.includes('language')) return 'languages';
  if (sub === 2388273 || msg.includes('header')) return 'header';
  if (sub === 2388050 || msg.includes('button')) return 'buttons';
  if (sub === 2388299 || sub === 2388072 || sub === 2388040 || msg.includes('body') || msg.includes('variable')) return 'body';
  if (msg.includes('footer')) return 'footer';
  return 'general';
}

export function buildRequestPayload(state, mode, langOverride) {
  const components = buildTemplateComponents(state);
  if (mode === 'edit') {
    return { components };
  }
  const out = {
    name: state.name.trim(),
    language: langOverride || state.languages[0] || 'en_US',
    category: state.kind === 'auth' ? 'AUTHENTICATION' : state.category,
    components,
  };
  if (state.kind !== 'auth' && state.paramFormat === 'NAMED') {
    out.parameter_format = 'NAMED';
  }
  return out;
}
