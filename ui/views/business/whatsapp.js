// Business detail renderers for WhatsApp Business Accounts, Phone Numbers (with limited states), and Message Templates.
import { api } from '../../lib/api.js';
import { el } from '../../lib/dom.js';
import { t } from '../../i18n/index.js';
import { copyableId, foldableJson, statusPill } from '../../components/controls.js';
import { showToast } from '../../components/modals.js';

function kv(label, valueNode) {
  return el('div', { class: 'biz-kv' }, el('span', {}, label), valueNode);
}

function section(title, body, extra) {
  return el('div', { class: 'biz-section' },
    el('div', { class: 'biz-section-head' }, el('span', {}, title), extra || null),
    el('div', { class: 'biz-section-body' }, body),
  );
}

function detailHead(title, id, status) {
  return el('div', { class: 'biz-detail-head' },
    el('div', { class: 'biz-detail-title-wrap' },
      el('h3', { class: 'biz-detail-title' }, title),
      el('div', { class: 'biz-detail-subrow' }, copyableId(id), status ? statusPill(status) : null),
    ),
  );
}

function buildSelect(options, selectedVal, labelFn) {
  return el('select', { class: 'select' },
    options.map((v) => el('option', { value: v, selected: String(selectedVal) === String(v) }, labelFn ? labelFn(v) : v)),
  );
}

const HEALTH_STATES = ['ok', 'unverified', 'locked', 'unregistered', 'payment_missing'];

function healthLabel(v) {
  if (v === 'ok') return t('biz.phone.healthOk');
  if (v === 'unverified') return t('biz.phone.healthUnverified');
  if (v === 'locked') return t('biz.phone.healthLocked');
  if (v === 'unregistered') return t('biz.phone.healthUnreg');
  return t('biz.phone.healthPayment');
}

export function renderWabaDetail(item, ctx) {
  const f = item.raw?.fields || {};
  const subApps = Array.isArray(ctx.rawGraph?.subscribed_apps?.data) ? ctx.rawGraph.subscribed_apps.data : [];
  const healthSel = buildSelect(HEALTH_STATES, f.health_state || 'ok', healthLabel);
  const reviewSel = buildSelect(['APPROVED', 'PENDING', 'REJECTED'], f.account_review_status || 'APPROVED');
  const saveWaba = async () => {
    try {
      await api.setWabaState(item.id, { health_state: healthSel.value, account_review_status: reviewSel.value });
      showToast(t('biz.updated'), 'ok');
      await ctx.reload();
    } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
  };
  return el('div', { class: 'biz-detail-inner' },
    detailHead(f.name || item.id, item.id, f.health_state && f.health_state !== 'ok' ? 'LIMITED' : 'ACTIVE'),
    section(t('biz.sec.wabas'), [
      el('div', { class: 'biz-kv-grid' },
        kv('ID', copyableId(item.id)),
        kv('Currency', el('span', { class: 'mono' }, f.currency || 'USD')),
        kv('Namespace', el('span', { class: 'mono' }, f.message_template_namespace || '—')),
        kv('Timezone', el('span', { class: 'mono' }, String(f.timezone_id ?? '0'))),
        kv(t('biz.waba.verification'), statusPill(f.business_verification_status || 'verified')),
        kv(t('biz.waba.reviewStatus'), statusPill(f.account_review_status || 'APPROVED')),
      ),
      el('div', { class: 'form-grid' },
        el('label', { class: 'field-label' }, t('biz.phone.health'), healthSel),
        el('label', { class: 'field-label' }, t('biz.waba.reviewStatus'), reviewSel),
      ),
      el('div', {}, el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void saveWaba() }, t('biz.phone.saveState'))),
    ]),
    section(t('biz.subscribedApps'), subApps.length > 0
      ? el('div', { class: 'biz-note-list' }, subApps.map((a) => el('div', { class: 'biz-note-item' },
        copyableId(a.id, a.name || a.id),
        el('div', { class: 'chip-list' }, (a.subscribed_fields || []).map((sf) => el('span', { class: 'chip mono' }, sf))),
      )))
      : el('div', { class: 'inline-hint' }, t('biz.noSubscribedApps'))),
    foldableJson(t('biz.rawJson'), ctx.rawGraph || item.raw, false),
  );
}

export function renderPhoneDetail(item, ctx) {
  const f = item.raw?.fields || {};
  const health = ctx.rawGraph?.health_status || null;
  const waSettings = ctx.waSettings || {};
  const statusSel = buildSelect(['CONNECTED', 'DISCONNECTED', 'RESTRICTED', 'BANNED', 'FLAGGED'], f.status || 'CONNECTED');
  const qualSel = buildSelect(['GREEN', 'YELLOW', 'RED', 'UNKNOWN'], f.quality_rating || 'GREEN');
  const limitSel = buildSelect(['TIER_250', 'TIER_1K', 'TIER_10K', 'TIER_100K', 'TIER_UNLIMITED'], f.messaging_limit_tier || 'TIER_1K');
  const healthSel = buildSelect(HEALTH_STATES, f.health_state || waSettings.business_health_state || 'ok', healthLabel);

  const callingCfg = f.phone_settings?.calling || {};
  const restrictions = Array.isArray(callingCfg.restrictions?.restrictions_list) ? callingCfg.restrictions.restrictions_list : [];
  const whRow = ctx.webhooks.find((w) => w.object === 'whatsapp_business_account');
  const callTypeSel = buildSelect([
    'RESTRICTED_BUSINESS_INITIATED_CALLING',
    'RESTRICTED_USER_INITIATED_CALLING',
    'RESTRICTED_USER_INITIATED_CALLING_CALL_BUTTON_HIDDEN',
  ], 'RESTRICTED_BUSINESS_INITIATED_CALLING');

  const saveState = async () => {
    try {
      await api.setPhoneState(item.id, {
        status: statusSel.value,
        quality_rating: qualSel.value,
        messaging_limit_tier: limitSel.value,
        health_state: healthSel.value,
      });
      showToast(t('biz.updated'), 'ok');
      await ctx.reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  return el('div', { class: 'biz-detail-inner' },
    detailHead(f.verified_name || f.display_phone_number || item.id, item.id, f.status || 'CONNECTED'),
    section(t('biz.phone.details'), [
      el('div', { class: 'biz-kv-grid' },
        kv('ID', copyableId(item.id)),
        kv('Phone', el('span', { class: 'mono tabular' }, f.display_phone_number || '—')),
        kv(t('biz.phone.verify'), statusPill(f.code_verification_status || 'VERIFIED')),
        kv(t('biz.phone.nameStatus'), statusPill(f.name_status || 'APPROVED')),
        kv(t('biz.phone.calling'), statusPill(callingCfg.status || 'DISABLED')),
        kv(t('biz.phone.webhookUrl'), el('span', { class: 'mono', style: { fontSize: '12px' } }, whRow?.callbackUrl || '—')),
      ),
      el('div', { class: 'form-grid' },
        el('label', { class: 'field-label' }, t('biz.phone.status'), statusSel),
        el('label', { class: 'field-label' }, t('biz.phone.quality'), qualSel),
        el('label', { class: 'field-label' }, t('biz.phone.limit'), limitSel),
        el('label', { class: 'field-label' }, t('biz.phone.health'), healthSel),
      ),
      el('div', {}, el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void saveState() }, t('biz.phone.saveState'))),
    ]),
    health?.entities?.length ? section(t('biz.phone.healthEntities'), el('div', { class: 'biz-note-list' },
      health.entities.map((ent) => el('div', { class: 'biz-note-item' },
        el('span', { class: 'mono' }, `${ent.entity_type} ${ent.id || ''}`.trim()),
        statusPill(ent.can_send_message),
      )),
    )) : null,
    section(t('biz.phone.callingRestrictions'), [
      el('div', { class: 'biz-inline-form' },
        callTypeSel,
        el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: async () => {
          try { await api.setCallingRestriction(item.id, callTypeSel.value); showToast(t('biz.updated'), 'ok'); await ctx.reload(); }
          catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
        } }, t('biz.phone.restrictCall')),
      ),
      restrictions.length > 0 ? el('div', { class: 'biz-note-list' }, restrictions.map((r) =>
        el('div', { class: 'biz-note-item' },
          el('span', { class: 'mono' }, r.type),
          el('button', { type: 'button', class: 'btn btn-sm', onClick: async () => {
            await api.clearCallingRestriction(item.id, r.type); await ctx.reload();
          } }, t('biz.phone.clearRestrict')),
        ),
      )) : el('div', { class: 'inline-hint' }, '—'),
    ]),
    foldableJson(t('biz.rawJson'), ctx.rawGraph || item.raw, false),
  );
}

export function renderTemplateDetail(item, ctx) {
  const f = item.raw?.fields || {};
  const comps = Array.isArray(f.components) ? f.components : [];
  const head = comps.find((c) => String(c.type).toUpperCase() === 'HEADER');
  const body = comps.find((c) => String(c.type).toUpperCase() === 'BODY');
  const foot = comps.find((c) => String(c.type).toUpperCase() === 'FOOTER');
  const btns = comps.find((c) => String(c.type).toUpperCase() === 'BUTTONS');

  const reasonIn = el('input', { type: 'text', class: 'input', value: f.rejected_reason && f.rejected_reason !== 'NONE' ? f.rejected_reason : '', placeholder: t('biz.tpl.reason') });
  const qualSel = buildSelect(['GREEN', 'YELLOW', 'RED', 'UNKNOWN'], f.quality_score?.score || 'UNKNOWN');
  const catSel = buildSelect(['MARKETING', 'UTILITY', 'AUTHENTICATION'], f.category || 'UTILITY');
  let lastQual = qualSel.value;
  let lastCat = catSel.value;

  qualSel.addEventListener('change', async () => {
    const next = qualSel.value;
    qualSel.disabled = true;
    try {
      await api.updateTemplateQuality(item.id, next);
      lastQual = next;
      showToast(t('biz.updated'), 'ok', 1800);
      await ctx.reload();
    } catch (err) {
      qualSel.value = lastQual;
      showToast(err instanceof Error ? err.message : String(err), 'error');
    } finally { qualSel.disabled = false; }
  });

  catSel.addEventListener('change', async () => {
    const next = catSel.value;
    catSel.disabled = true;
    try {
      await api.updateTemplateCategory(item.id, next);
      lastCat = next;
      showToast(t('biz.updated'), 'ok', 1800);
      await ctx.reload();
    } catch (err) {
      catSel.value = lastCat;
      showToast(err instanceof Error ? err.message : String(err), 'error');
    } finally { catSel.disabled = false; }
  });

  const review = async (status) => {
    try {
      await api.reviewTemplate(item.id, status, status === 'REJECTED' ? (reasonIn.value.trim() || 'INVALID_FORMAT') : 'NONE');
      showToast(t('biz.updated'), 'ok');
      await ctx.reload();
    } catch (err) { showToast(err instanceof Error ? err.message : String(err), 'error'); }
  };

  return el('div', { class: 'biz-detail-inner' },
    detailHead(f.name || item.id, item.id, f.status || 'PENDING'),
    section(t('biz.tpl.preview'), el('div', { class: 'tpl-layout' },
      el('div', { class: 'tpl-preview-stage' },
        el('div', { class: 'tpl-preview-bubble' },
          el('div', { class: 'tpl-preview-content' },
            head?.text ? el('div', { class: 'tpl-preview-head' }, head.text) : null,
            body?.text ? el('div', { class: 'tpl-preview-body' }, body.text) : el('div', { class: 'inline-hint' }, '—'),
            foot?.text ? el('div', { class: 'tpl-preview-foot' }, foot.text) : null,
          ),
          Array.isArray(btns?.buttons) && btns.buttons.length > 0
            ? el('div', { class: 'tpl-preview-btns' }, btns.buttons.map((b) => el('div', { class: 'tpl-preview-btn' }, b.text || b.type)))
            : null,
        ),
      ),
      el('div', { class: 'biz-section-body' },
        kv(t('biz.tpl.status'), statusPill(f.status || 'PENDING')),
        kv(t('biz.tpl.language'), el('span', { class: 'mono' }, f.language || 'en_US')),
        el('div', { class: 'form-grid' },
          el('label', { class: 'field-label' }, t('biz.tpl.quality'), qualSel),
          el('label', { class: 'field-label' }, t('biz.tpl.category'), catSel),
        ),
        el('label', { class: 'field-label' }, t('biz.tpl.reason'), reasonIn),
        el('div', { class: 'biz-inline-form' },
          el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void review('APPROVED') }, t('biz.approve')),
          el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: () => void review('REJECTED') }, t('biz.reject')),
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void review('PAUSED') }, t('biz.tpl.pause')),
        ),
      ),
    )),
    foldableJson(t('biz.rawJson'), ctx.rawGraph || item.raw, false),
  );
}
