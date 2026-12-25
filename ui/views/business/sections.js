// Business detail renderers for Portfolio, Application, Page, and Instagram Account.
import { api } from '../../lib/api.js';
import { el } from '../../lib/dom.js';
import { t } from '../../i18n/index.js';
import { copyableId, foldableJson, secretField, statusPill } from '../../components/controls.js';
import { showToast } from '../../components/modals.js';

const VERIFY_STATES = ['verified', 'not_verified', 'pending', 'pending_need_more_info', 'pending_submission', 'rejected', 'failed', 'expired', 'revoked', 'ineligible'];

function kv(label, valueNode) {
  return el('div', { class: 'biz-kv' }, el('span', {}, label), valueNode);
}

function section(title, body, headExtra) {
  return el('div', { class: 'biz-section' },
    el('div', { class: 'biz-section-head' }, el('span', {}, title), headExtra || null),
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

function buildRestrictionCard(objId, existing, onReload) {
  const isRestricted = Boolean(existing?.restricted);
  const blockChk = el('input', { type: 'checkbox', checked: Boolean(existing?.block_api) });
  const reasonIn = el('input', { type: 'text', class: 'input', value: existing?.reason || '', placeholder: t('biz.restrictionReason') });

  async function apply(restricted) {
    try {
      await api.setRestriction({
        object_id: objId,
        restricted,
        restriction_types: restricted ? ['POLICY_VIOLATION'] : [],
        reason: reasonIn.value.trim() || undefined,
        block_api: restricted && blockChk.checked,
      });
      showToast(t('biz.updated'), 'ok');
      await onReload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  return section(t('biz.restriction'), [
    el('div', { class: 'biz-inline-form' },
      statusPill(isRestricted ? 'RESTRICTED' : 'ACTIVE', t(isRestricted ? 'biz.restricted' : 'biz.notRestricted')),
      reasonIn,
      el('label', { class: 'check-row' }, blockChk, el('span', {}, t('biz.blockApi'))),
    ),
    el('div', { class: 'biz-inline-form' },
      el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: () => void apply(true) }, t('biz.apply')),
      isRestricted ? el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void apply(false) }, t('biz.clear')) : null,
    ),
  ]);
}

export function renderPortfolioDetail(item, ctx) {
  const p = item.portfolio || {};
  const verSel = el('select', { class: 'select' },
    VERIFY_STATES.map((s) => el('option', { value: s, selected: (p.verification_status || 'not_verified') === s }, s)),
  );
  const saveVer = async () => {
    try {
      await api.setPortfolioVerification(item.id, verSel.value);
      showToast(t('biz.updated'), 'ok');
      await ctx.reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const ownedRows = [
    ['Pages', p.owned_pages || []],
    ['Instagram', p.owned_instagram_accounts || []],
    ['WhatsApp accounts', p.owned_whatsapp_business_accounts || []],
    ['Ad accounts', p.owned_ad_accounts || []],
    ['Apps', p.owned_apps || []],
  ].filter(([, ids]) => ids.length > 0);

  const agencyReqs = (ctx.agencyRequests || []).filter((r) => r.from_business_id === item.id || r.target_business_id === item.id);

  return el('div', { class: 'biz-detail-inner' },
    detailHead(p.name || item.id, item.id, p.verification_status || 'not_verified'),
    section(t('biz.verification'), [
      el('div', { class: 'biz-inline-form' },
        verSel,
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void saveVer() }, t('biz.apply')),
      ),
    ]),
    buildRestrictionCard(item.id, ctx.restrictions.get(item.id), ctx.reload),
    section(t('biz.ownedAssets'), ownedRows.length > 0
      ? ownedRows.map(([label, ids]) => el('div', { class: 'biz-kv' },
        el('span', {}, label),
        el('div', { class: 'chip-list', style: { justifyContent: 'flex-end' } }, ids.map((id) => copyableId(id))),
      ))
      : el('div', { class: 'inline-hint' }, '—')),
    agencyReqs.length > 0 ? section(t('biz.agencyRequests'), el('div', { class: 'biz-note-list' }, agencyReqs.map((req) =>
      el('div', { class: 'biz-note-item' },
        el('span', { class: 'mono' }, `${req.edge}: ${req.asset_id} (${req.status})`),
        req.status === 'pending' ? el('div', { class: 'biz-row-actions' },
          el('button', { type: 'button', class: 'btn btn-sm btn-primary', onClick: async () => { await api.resolveAgencyRequest(req.id, 'approve'); await ctx.reload(); } }, t('biz.approve')),
          el('button', { type: 'button', class: 'btn btn-sm btn-danger', onClick: async () => { await api.resolveAgencyRequest(req.id, 'reject'); await ctx.reload(); } }, t('biz.reject')),
        ) : null,
      ),
    ))) : null,
    foldableJson(t('biz.rawJson'), ctx.rawGraph || item.raw, false),
  );
}

export function renderAppDetail(item, ctx) {
  const appRec = item.appRec || {};
  const meta = ctx.appDetails.get(item.id) || {};
  const roles = Array.isArray(meta.roles) ? meta.roles : [];
  const perms = Array.isArray(meta.permissions) ? meta.permissions : [];
  const whList = ctx.webhooks.filter((w) => !w.appId || w.appId === item.id);
  const uniqueSubs = new Map();
  for (const w of whList) {
    const key = `${w.object}:${w.callbackUrl}`;
    if (!uniqueSubs.has(key)) uniqueSubs.set(key, w);
  }

  return el('div', { class: 'biz-detail-inner' },
    detailHead(appRec.name || item.name, item.id, meta.app_mode || 'live'),
    section(t('biz.appMode'), [
      el('div', { class: 'biz-kv-grid' },
        kv('ID', copyableId(item.id)),
        kv(t('biz.appMode'), statusPill(meta.app_mode || 'live')),
      ),
      secretField(t('biz.secret'), appRec.secret || ''),
    ]),
    section(t('biz.webhooks'), uniqueSubs.size > 0
      ? el('table', { class: 'biz-table' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Object'), el('th', {}, t('biz.callbackUrl')), el('th', {}, 'Last status'))),
        el('tbody', {}, [...uniqueSubs.values()].map((w) => el('tr', {},
          el('td', { class: 'mono' }, w.object || '—'),
          el('td', { class: 'mono', style: { fontSize: '12px' } }, w.callbackUrl || '—'),
          el('td', {}, statusPill(w.status || 'pending')),
        ))),
      )
      : el('div', { class: 'inline-hint' }, t('biz.noWebhooks'))),
    perms.length > 0 ? section(t('biz.appPermissions'), el('div', { class: 'chip-list' },
      perms.map((p) => el('span', { class: 'chip mono' }, `${p.permission} (${p.access_level})`)),
    )) : null,
    roles.length > 0 ? section(t('biz.appRoles'), el('div', { class: 'biz-note-list' },
      roles.map((r) => el('div', { class: 'biz-note-item' }, copyableId(r.user), statusPill(r.role))),
    )) : null,
    foldableJson(t('biz.rawJson'), ctx.rawGraph || meta || item.raw, false),
  );
}

export function renderPageDetail(item, ctx) {
  const f = item.raw?.fields || {};
  const tasks = Array.isArray(f.tasks) ? f.tasks : [];
  const subApps = Array.isArray(ctx.rawGraph?.subscribed_apps?.data) ? ctx.rawGraph.subscribed_apps.data : [];

  return el('div', { class: 'biz-detail-inner' },
    detailHead(f.name || item.id, item.id, ctx.restrictions.get(item.id)?.restricted ? 'RESTRICTED' : 'ACTIVE'),
    section(t('biz.sec.pages'), [
      el('div', { class: 'biz-kv-grid' },
        kv('ID', copyableId(item.id)),
        kv('Category', el('span', {}, f.category || '—')),
        f.instagram_business_account ? kv(t('biz.linkedIg'), copyableId(f.instagram_business_account)) : null,
      ),
      f.access_token ? secretField(t('biz.token'), f.access_token) : null,
      tasks.length > 0 ? el('div', {},
        el('div', { class: 'inline-hint', style: { marginBottom: '6px' } }, t('biz.tasks')),
        el('div', { class: 'chip-list' }, tasks.map((tk) => el('span', { class: 'chip mono' }, tk))),
      ) : null,
    ]),
    buildRestrictionCard(item.id, ctx.restrictions.get(item.id), ctx.reload),
    section(t('biz.subscribedApps'), subApps.length > 0
      ? el('div', { class: 'biz-note-list' }, subApps.map((a) => el('div', { class: 'biz-note-item' },
        copyableId(a.id, a.name || a.id),
        el('div', { class: 'chip-list' }, (a.subscribed_fields || []).map((sf) => el('span', { class: 'chip mono' }, sf))),
      )))
      : el('div', { class: 'inline-hint' }, t('biz.noSubscribedApps'))),
    foldableJson(t('biz.rawJson'), ctx.rawGraph || item.raw, false),
  );
}

export function renderIgDetail(item, ctx) {
  const f = item.raw?.fields || {};
  const subApps = Array.isArray(ctx.rawGraph?.subscribed_apps?.data) ? ctx.rawGraph.subscribed_apps.data : [];
  return el('div', { class: 'biz-detail-inner' },
    detailHead(f.name || f.username || item.id, item.id, 'CONNECTED'),
    section(t('biz.sec.instagram'), [
      el('div', { class: 'biz-kv-grid' },
        kv('ID', copyableId(item.id)),
        kv('Username', el('span', { class: 'mono' }, f.username ? `@${f.username}` : '—')),
      ),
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
