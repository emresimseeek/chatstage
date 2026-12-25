// Extended validation rules for documented WhatsApp template components and buttons.
// docs: business-messaging/whatsapp/templates/components.md
// docs: business-messaging/whatsapp/templates/marketing-templates/coupon-templates.md
// docs: business-messaging/whatsapp/templates/marketing-templates/limited-time-offer-templates.md
// docs: business-messaging/whatsapp/templates/marketing-templates/media-card-carousel-templates.md
// docs: business-messaging/whatsapp/templates/marketing-templates/call-permission-request-message-template.md
// docs: business-messaging/whatsapp/templates/utility-templates/utility-call-permission-request-templates.md
import { waExactError, waParamError } from './errors.ts';
import { isValidHttpUri } from './schema-tables.ts';
import {
  BUTTON_MAX_COUNTS,
  BUTTON_REQUIRED_FIELDS,
  BUTTON_TEXT_MAX_LEN,
  CAROUSEL_BUTTON_TYPES,
  CAROUSEL_HEADER_FORMATS,
  MARKETING_BUTTON_TYPES,
  VALID_BUTTON_TYPE_LIST,
  VALID_BUTTON_TYPES,
} from './template-constants.ts';
import type { WaTemplateComponent } from './types.ts';

function hasMediaExampleHandle(example: unknown): boolean {
  if (!example || typeof example !== 'object' || Array.isArray(example)) return false;
  const handles = (example as Record<string, unknown>).header_handle;
  return Array.isArray(handles) && handles.some((h) => typeof h === 'string' && h.trim().length > 0);
}

export function validateSingleButton(
  btn: Record<string, unknown>,
  compIdx: number,
  btnIdx: number,
  category: string,
  allowedSet: ReadonlySet<string>,
  onMissingFields: (btnIdx: number, missing: readonly string[]) => never,
  onMissingType: () => never,
  opts?: { isLto?: boolean; isCarousel?: boolean },
): string {
  const rawType = btn.type === undefined || btn.type === null ? '' : String(btn.type);
  if (!rawType) onMissingType();
  const bType = rawType.toUpperCase();
  if (!allowedSet.has(bType)) {
    throw waExactError(
      `(#100) Param components[${compIdx}]['buttons'][${btnIdx}]['type'] must be one of {${VALID_BUTTON_TYPE_LIST.join(', ')}} - got "${rawType}".`,
    );
  }
  const required = BUTTON_REQUIRED_FIELDS[bType];
  if (required) {
    const missing = required.filter((k) => {
      const val = btn[k];
      return val === undefined || val === null || (typeof val === 'string' && val.trim().length === 0);
    });
    if (missing.length > 0) onMissingFields(btnIdx, missing);
  }
  if (bType === 'URL') {
    if (!isValidHttpUri(btn.url)) {
      throw waExactError(`(#100) Param components[${compIdx}]['buttons'][${btnIdx}]['url'] is not a valid URI.`);
    }
    if (String(btn.url).length > 2000) {
      throw waParamError('URL button url exceeds 2000 characters.');
    }
  }
  if (bType === 'COPY_CODE') {
    if (category !== 'MARKETING') {
      throw waExactError(
        `(#100) Param components[${compIdx}]['buttons'][${btnIdx}]['type'] must be one of {${VALID_BUTTON_TYPE_LIST.join(', ')}} - got "${rawType}".`,
      );
    }
    const maxLen = opts?.isLto ? 15 : 20;
    if (typeof btn.example !== 'string' || btn.example.length > maxLen) {
      throw waParamError(`COPY_CODE button example must be a string of at most ${maxLen} characters.`);
    }
  }
  if (bType === 'FLOW' && btn.flow_action !== undefined) {
    const act = String(btn.flow_action).toLowerCase();
    if (act !== 'navigate' && act !== 'data_exchange') {
      throw waParamError("FLOW button flow_action must be 'navigate' or 'data_exchange'.");
    }
  }
  if (typeof btn.text === 'string') {
    const maxLen = opts?.isCarousel ? 25 : BUTTON_TEXT_MAX_LEN[bType];
    if (maxLen !== undefined && btn.text.length > maxLen) {
      throw waParamError(`Button text for type ${bType} exceeds ${maxLen} characters.`);
    }
  }
  return bType;
}

export function validateButtonCounts(bTypes: readonly string[]): void {
  const counts = new Map<string, number>();
  for (const t of bTypes) {
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  for (const [bType, max] of Object.entries(BUTTON_MAX_COUNTS)) {
    const count = counts.get(bType) ?? 0;
    if (count > max) {
      throw waParamError(`Templates can have at most ${max} ${bType} button(s).`);
    }
  }
}

export function allowedButtonTypesForCategory(category: string): ReadonlySet<string> {
  return category === 'MARKETING' ? MARKETING_BUTTON_TYPES : VALID_BUTTON_TYPES;
}

export function validateLimitedTimeOfferComponent(
  comp: WaTemplateComponent,
  category: string,
  allTypes: ReadonlySet<string>,
): void {
  if (category !== 'MARKETING') {
    throw waParamError('LIMITED_TIME_OFFER is only supported for MARKETING templates.');
  }
  if (allTypes.has('FOOTER')) {
    throw waParamError('LIMITED_TIME_OFFER templates cannot include a FOOTER component.');
  }
  const lto = comp.limited_time_offer;
  if (!lto || typeof lto !== 'object' || Array.isArray(lto)) {
    throw waParamError('LIMITED_TIME_OFFER component requires a limited_time_offer object.');
  }
  if (typeof lto.text !== 'string' || lto.text.trim().length === 0) {
    throw waParamError('limited_time_offer.text is required.');
  }
  if (lto.text.length > 16) {
    throw waParamError('limited_time_offer.text exceeds 16 characters.');
  }
  if (lto.has_expiration !== undefined && typeof lto.has_expiration !== 'boolean') {
    throw waParamError('limited_time_offer.has_expiration must be a boolean.');
  }
}

export function validateCallPermissionComponent(category: string, allTypes: ReadonlySet<string>): void {
  if (category !== 'MARKETING' && category !== 'UTILITY') {
    throw waParamError('CALL_PERMISSION_REQUEST is only supported for MARKETING or UTILITY templates.');
  }
  if (allTypes.has('BUTTONS')) {
    throw waParamError('CALL_PERMISSION_REQUEST cannot be combined with BUTTONS.');
  }
}

export function validateCarouselComponent(
  comp: WaTemplateComponent,
  compIdx: number,
  category: string,
  onMissingButtonFields: (btnIdx: number, missing: readonly string[]) => never,
  onMissingType: () => never,
): void {
  if (category !== 'MARKETING') {
    throw waParamError('CAROUSEL templates are only supported for MARKETING category.');
  }
  const cards = comp.cards;
  if (!Array.isArray(cards) || cards.length < 2 || cards.length > 10) {
    throw waParamError('CAROUSEL component requires 2 to 10 cards.');
  }
  let bodyPresence: boolean | null = null;
  let btnSignature: string | null = null;
  for (let cIdx = 0; cIdx < cards.length; cIdx += 1) {
    const card = cards[cIdx];
    if (!card || typeof card !== 'object' || Array.isArray(card)) {
      throw waExactError(`(#100) Param components[${compIdx}]['cards'][${cIdx}] must be a JSON object.`);
    }
    const cardComps = (card as Record<string, unknown>).components;
    if (!Array.isArray(cardComps) || cardComps.length === 0) {
      throw waParamError(`CAROUSEL card ${cIdx} requires a non-empty components array.`);
    }
    const header = cardComps.find((c) => String((c as Record<string, unknown>)?.type ?? '').toUpperCase() === 'HEADER') as Record<string, unknown> | undefined;
    if (!header) throw waParamError(`CAROUSEL card ${cIdx} requires a HEADER component.`);
    const fmt = String(header.format ?? '').toUpperCase();
    if (!CAROUSEL_HEADER_FORMATS.has(fmt)) {
      throw waParamError(`CAROUSEL card ${cIdx} header format must be IMAGE or VIDEO.`);
    }
    if (!hasMediaExampleHandle(header.example)) {
      throw waParamError(`CAROUSEL card ${cIdx} ${fmt} header requires example.header_handle.`);
    }
    const body = cardComps.find((c) => String((c as Record<string, unknown>)?.type ?? '').toUpperCase() === 'BODY') as Record<string, unknown> | undefined;
    const hasBody = Boolean(body);
    if (bodyPresence === null) bodyPresence = hasBody;
    else if (bodyPresence !== hasBody) throw waParamError('All CAROUSEL cards must either include or omit BODY.');
    if (body && typeof body.text === 'string' && body.text.length > 160) {
      throw waParamError(`CAROUSEL card ${cIdx} body text exceeds 160 characters.`);
    }
    const btnsComp = cardComps.find((c) => String((c as Record<string, unknown>)?.type ?? '').toUpperCase() === 'BUTTONS') as Record<string, unknown> | undefined;
    const btns = Array.isArray(btnsComp?.buttons) ? (btnsComp.buttons as Array<Record<string, unknown>>) : [];
    if (btns.length > 2) throw waParamError(`CAROUSEL card ${cIdx} supports at most 2 buttons.`);
    const types = btns.map((b, bIdx) =>
      validateSingleButton(b, compIdx, bIdx, category, CAROUSEL_BUTTON_TYPES, onMissingButtonFields, onMissingType, { isCarousel: true }),
    );
    const sig = types.join(',');
    if (btnSignature === null) btnSignature = sig;
    else if (btnSignature !== sig) throw waParamError('All CAROUSEL cards must share the same button types.');
  }
}
