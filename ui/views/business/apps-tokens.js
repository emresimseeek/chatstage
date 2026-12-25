// Application Token tool: mint user/page/system_user/app tokens and inspect via GET /debug_token.
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { graph } from '../../lib/graph.js';
import { getLang } from '../../i18n/index.js';
import { foldableJson, secretField, statusPill } from '../../components/controls.js';
import { bt } from './text.js';
import { ctrlReq, errorSlot, fieldRow, findAppToken, makeDataTable, section, toastOk } from './ui.js';

const ALL_SCOPES = [
  'public_profile', 'pages_show_list', 'pages_messaging', 'pages_manage_metadata', 'pages_read_engagement',
  'pages_manage_posts', 'pages_manage_engagement', 'pages_manage_ads', 'leads_retrieval', 'catalog_management',
  'instagram_basic', 'instagram_manage_messages', 'instagram_manage_comments', 'instagram_content_publish',
  'whatsapp_business_management', 'whatsapp_business_messaging', 'business_management', 'ads_read', 'ads_management',
];

const LIFETIMES = [
  { label: '1 hour', s: 3600 },
  { label: '24 hours', s: 86400 },
  { label: '60 days', s: 60 * 86400 },
  { label: 'Never expires', s: 0 },
];

export function renderAppTokens(ctx, app) {
  const err = errorSlot();
  const inspectErr = errorSlot();
  const appTok = findAppToken(app);
  const pages = (ctx.objects || []).filter((o) => o.type === 'Page');
  const users = (ctx.objects || []).filter((o) => o.type === 'User' || o.type === 'SystemUser');

  const typeSel = el('select', { class: 'select' },
    ['user', 'page', 'system_user', 'app'].map((tp) => el('option', { value: tp }, tp)),
  );
  const userSel = el('select', { class: 'select' },
    users.map((u) => el('option', { value: u.id }, `${u.fields?.name || u.id} (${u.type})`)),
  );
  const pageSel = el('select', { class: 'select' },
    pages.map((p) => el('option', { value: p.id }, `${p.fields?.name || p.id} (${p.id})`)),
  );
  const lifeSel = el('select', { class: 'select' },
    LIFETIMES.map((l) => el('option', { value: String(l.s), selected: l.s === 86400 }, l.label)),
  );
  const scopeChecks = new Map();
  const scopeGrid = el('div', { class: 'bm-scope-grid' }, ALL_SCOPES.map((sc) => {
    const chk = el('input', { type: 'checkbox', checked: sc === 'public_profile' || sc.startsWith('pages_') || sc.startsWith('whatsapp_') });
    scopeChecks.set(sc, chk);
    return el('label', { class: 'check-row bm-xs' }, chk, el('span', { class: 'mono' }, sc));
  }));

  const pageWrap = fieldRow(bt('apps.tokens.page'), pageSel);
  const userWrap = fieldRow('User', userSel);
  const syncType = () => {
    pageWrap.hidden = typeSel.value !== 'page';
    userWrap.hidden = typeSel.value === 'app';
  };
  typeSel.addEventListener('change', syncType);
  syncType();

  const resultHost = el('div', {});
  if (ctx.lastMintedToken?.appId === app.id) {
    resultHost.appendChild(secretField(bt('apps.tokens.result'), ctx.lastMintedToken.token));
  }
  const mintBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary btn-sm',
    onClick: async () => {
      err.clear();
      const scopes = [...scopeChecks.entries()].filter(([, chk]) => chk.checked).map(([sc]) => sc);
      try {
        const res = await ctrlReq('POST', '/_sim/business/tokens/mint', {
          app_id: app.id,
          type: typeSel.value,
          user_id: userSel.value || undefined,
          page_id: typeSel.value === 'page' ? pageSel.value : undefined,
          scopes,
          expires_in_s: Number(lifeSel.value) || 0,
        });
        ctx.lastMintedToken = { appId: app.id, token: res.token };
        clear(resultHost);
        resultHost.appendChild(secretField(bt('apps.tokens.result'), res.token));
        toastOk(bt('common.created'));
        await ctx.reload();
      } catch (e) { err.show(e); }
    },
  }, bt('apps.tokens.mint'));

  const inspectIn = el('input', { type: 'text', class: 'input mono', placeholder: bt('apps.tokens.inspectPlaceholder') });
  const inspectOut = el('div', {});
  const inspectBtn = el('button', {
    type: 'button',
    class: 'btn btn-sm',
    onClick: async () => {
      inspectErr.clear();
      clear(inspectOut);
      const tok = inspectIn.value.trim();
      if (!tok) return;
      try {
        const data = await graph.get('/debug_token', { input_token: tok }, appTok);
        inspectOut.appendChild(foldableJson('debug_token response', data, true));
      } catch (e) { inspectErr.show(e); }
    },
  }, bt('apps.tokens.inspectBtn'));

  const appTokens = (ctx.tokens || []).filter((t) => t.appId === app.id);
  const cols = [
    { label: bt('apps.tokens.type'), render: (t) => el('span', { class: 'mono' }, t.type) },
    { label: bt('common.status'), render: (t) => statusPill(t.isValid === false ? 'REVOKED' : 'ACTIVE') },
    { label: bt('apps.tokens.lifetime'), render: (t) => el('span', { class: 'tabular bm-xs' }, t.expiresAt ? formatDateTime(t.expiresAt * 1000, getLang()) : 'Never') },
    { label: bt('common.actions'), num: true, render: (t) => el('button', {
      type: 'button',
      class: 'btn btn-sm',
      onClick: () => { inspectIn.value = t.token; inspectBtn.click(); },
    }, bt('apps.tokens.inspectBtn')) },
  ];

  return el('div', { class: 'bm-stack' },
    section(bt('apps.tokens.mint'), [
      err.el,
      el('div', { class: 'bm-grid-3' }, fieldRow(bt('apps.tokens.type'), typeSel), userWrap, pageWrap, fieldRow(bt('apps.tokens.lifetime'), lifeSel)),
      el('div', {}, el('div', { class: 'bm-field-label', style: { marginBottom: '6px' } }, bt('apps.tokens.scopes')), scopeGrid),
      el('div', { class: 'bm-btn-row' }, mintBtn),
      resultHost,
    ]),
    section(bt('apps.tokens.inspect'), [
      inspectErr.el,
      el('div', { class: 'bm-inline-row' }, inspectIn, inspectBtn),
      inspectOut,
    ]),
    section(bt('apps.tokens.existing'), appTokens.length ? makeDataTable(cols, appTokens) : el('div', { class: 'inline-hint' }, bt('common.empty'))),
  );
}
