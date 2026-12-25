// Content validation for WhatsApp interactive message payloads (runs after schema & 131030 checks).
// docs: business-messaging/whatsapp/messages/interactive-reply-buttons-messages.md
// docs: business-messaging/whatsapp/messages/interactive-list-messages.md
// docs: business-messaging/whatsapp/messages/interactive-cta-url-messages.md
// docs: business-messaging/whatsapp/messages/interactive-media-carousel-messages.md
// docs: business-messaging/whatsapp/messages/location-request-messages.md
// docs: business-messaging/whatsapp/messages/address-messages.md
import { waGraphError, waParamError } from './errors.ts';

function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

export function validateInteractive(raw: Record<string, unknown>): void {
  const itype = String(raw.type ?? '');
  const body = asRecord(raw.body);
  const action = asRecord(raw.action);
  const footer = asRecord(raw.footer);
  if (footer && typeof footer.text === 'string' && footer.text.length > 60) {
    throw waParamError('interactive.footer.text exceeds 60 characters.');
  }
  if (itype === 'button') {
    if (!body || typeof body.text !== 'string' || body.text.length > 1024) throw waParamError('interactive.body.text required (max 1024).');
    const buttons = Array.isArray(action?.buttons) ? (action.buttons as Array<Record<string, unknown>>) : [];
    if (buttons.length < 1 || buttons.length > 3) throw waParamError('interactive button message requires 1 to 3 buttons.');
    const seenTitles = new Set<string>();
    const seenIds = new Set<string>();
    for (const b of buttons) {
      const reply = asRecord(b.reply);
      const id = String(reply?.id ?? '');
      const title = String(reply?.title ?? '');
      if (!id || id.length > 256) throw waParamError('button reply.id required (max 256).');
      if (!title || title.length > 20) throw waParamError('button reply.title required (max 20).');
      if (seenIds.has(id) || seenTitles.has(title)) throw waParamError('button reply ids and titles must be unique.');
      seenIds.add(id); seenTitles.add(title);
    }
    return;
  }
  if (itype === 'list') {
    if (!body || typeof body.text !== 'string' || body.text.length > 4096) throw waParamError('interactive.body.text required (max 4096).');
    const btnText = typeof action?.button === 'string' ? action.button : '';
    if (!btnText || btnText.length > 20) throw waParamError('interactive.action.button required (max 20).');
    const sections = Array.isArray(action?.sections) ? (action.sections as Array<Record<string, unknown>>) : [];
    if (sections.length < 1 || sections.length > 10) throw waParamError('interactive list requires 1 to 10 sections.');
    let rowCount = 0;
    for (const sec of sections) {
      if (typeof sec.title === 'string' && sec.title.length > 24) throw waParamError('section title max 24 chars.');
      const rows = Array.isArray(sec.rows) ? (sec.rows as Array<Record<string, unknown>>) : [];
      rowCount += rows.length;
      for (const r of rows) {
        if (!String(r.id ?? '') || String(r.id).length > 200) throw waParamError('row id required (max 200).');
        if (!String(r.title ?? '') || String(r.title).length > 24) throw waParamError('row title required (max 24).');
        if (typeof r.description === 'string' && r.description.length > 72) throw waParamError('row description max 72 chars.');
      }
    }
    if (rowCount < 1 || rowCount > 10) throw waParamError('interactive list requires 1 to 10 total rows.');
    return;
  }
  if (itype === 'cta_url') {
    const params = asRecord(action?.parameters);
    if (!params?.display_text || !params?.url) throw waParamError('cta_url requires display_text and url.');
    if (String(params.display_text).length > 20) throw waParamError('cta_url display_text max 20 chars.');
    return;
  }
  if (itype === 'location_request_message') {
    if (!body?.text || String(body.text).length > 1024) throw waParamError('location_request_message body.text required.');
    if (action?.name !== 'send_location') throw waParamError("location_request_message action.name must be 'send_location'.");
    return;
  }
  if (itype === 'carousel') {
    const cards = Array.isArray(action?.cards) ? (action.cards as Array<Record<string, unknown>>) : [];
    if (cards.length < 2 || cards.length > 10) throw waParamError('carousel requires 2 to 10 cards.');
    return;
  }
  if (itype === 'address_message') {
    const params = asRecord(action?.parameters);
    if (!params || typeof params.country !== 'string' || !params.country) throw waParamError('address_message requires action.parameters.country.');
    return;
  }
  if (itype === 'call_permission_request') {
    if (action?.name !== 'call_permission_request') {
      throw waParamError("call_permission_request action.name must be 'call_permission_request'.");
    }
    if (body?.text !== undefined && (typeof body.text !== 'string' || body.text.length > 1024)) {
      throw waParamError('call_permission_request body.text must be a string (max 1024).');
    }
    return;
  }
  if (['flow', 'request_contact_info', 'product', 'product_list', 'voice_call'].includes(itype)) return;
  throw waGraphError(131009, `Unsupported interactive message type '${itype}'.`);
}
