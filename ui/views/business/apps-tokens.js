// Application Token tool: grouped permissions catalog + GET /debug_token inspector with folded raw answer.
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { graph } from '../../lib/graph.js';
import { getLang } from '../../i18n/index.js';
import { button, emptyState, keyValue, searchBox, table } from '../../components/kit.js';
import { bt, enumLabel } from './text.js';
import { ctrlReq, errorSlot, fieldRow, findAppToken, foldedJson, section, statusCell, toastOk } from './ui.js';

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
  const groups = ctx.permissionsCatalog?.groups || [];

  const typeSel = el('select', { class: 'k-select' }, ['user', 'page', 'system_user', 'app'].map((tp) => el('option', { value: tp }, enumLabel('tokenType', tp))));
  const userSel = el('select', { class: 'k-select' }, users.map((u) => el('option', { value: u.id }, u.fields?.name || u.id)));
  const pageSel = el('select', { class: 'k-select' }, pages.map((p) => el('option', { value: p.id }, p.fields?.name || p.id)));
  const lifeSel = el('select', { class: 'k-select' }, LIFETIMES.map((l) => el('option', { value: String(l.s), selected: l.s === 86400 }, l.label)));

  const selectedScopes = new Set(['public_profile', 'pages_show_list', 'pages_messaging', 'whatsapp_business_management', 'whatsapp_business_messaging']);
  const scopeCountEl = el('span', { class: 'k-muted k-num' });
  const scopeHost = el('div', { class: 'bm-perm-groups' });
  let scopeQuery = '';

  function renderScopes() {
    clear(scopeHost);
    const q = scopeQuery.trim().toLowerCase();
    scopeCountEl.textContent = `${selectedScopes.size} selected`;
    for (const grp of groups) {
      const shown = grp.permissions.filter((p) => !q || p.toLowerCase().includes(q));
      if (shown.length === 0) continue;
      const allChecked = shown.every((p) => selectedScopes.has(p));
      const head = el('div', { class: 'bm-perm-group-head' },
        el('span', {}, `${enumLabel('permGroup', grp.group)} (${shown.length})`),
        button({
          label: allChecked ? 'Clear group' : 'Select all',
          size: 'sm',
          onClick: () => {
            if (allChecked) shown.forEach((p) => selectedScopes.delete(p));
            else shown.forEach((p) => selectedScopes.add(p));
            renderScopes();
          },
        }),
      );
      const grid = el('div', { class: 'bm-scope-grid' }, ...shown.map((sc) => {
        const chk = el('input', {
          type: 'checkbox',
          checked: selectedScopes.has(sc),
          onChange: () => {
            if (chk.checked) selectedScopes.add(sc);
            else selectedScopes.delete(sc);
            scopeCountEl.textContent = `${selectedScopes.size} selected`;
          },
        });
        return el('label', { class: 'bm-check-row' }, chk, el('span', { class: 'k-mono' }, sc));
      }));
      scopeHost.appendChild(el('div', { class: 'bm-perm-group' }, head, grid));
    }
  }
  const scopeSearch = searchBox({ placeholder: bt('common.search'), onInput: (v) => { scopeQuery = v; renderScopes(); } });
  renderScopes();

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
    resultHost.appendChild(keyValue([{ key: bt('apps.tokens.result'), value: ctx.lastMintedToken.token, secret: true }]));
  }

  const mintBtn = button({
    label: bt('apps.tokens.mint'),
    variant: 'main',
    onClick: async () => {
      err.clear();
      try {
        const res = await ctrlReq('POST', '/_sim/business/tokens/mint', {
          app_id: app.id,
          type: typeSel.value,
          user_id: userSel.value || undefined,
          page_id: typeSel.value === 'page' ? pageSel.value : undefined,
          scopes: [...selectedScopes],
          expires_in_s: Number(lifeSel.value) || 0,
        });
        ctx.lastMintedToken = { appId: app.id, token: res.token };
        clear(resultHost);
        resultHost.appendChild(keyValue([{ key: bt('apps.tokens.result'), value: res.token, secret: true }]));
        toastOk(bt('common.created'));
        await ctx.reload();
      } catch (e) { err.show(e); }
    },
  });

  const inspectIn = el('input', { type: 'text', class: 'k-input k-mono', placeholder: bt('apps.tokens.inspectPlaceholder') });
  const inspectOut = el('div', {});
  const inspectBtn = button({
    label: bt('apps.tokens.inspectBtn'),
    onClick: async () => {
      inspectErr.clear();
      clear(inspectOut);
      const tok = inspectIn.value.trim();
      if (!tok) return;
      try {
        const data = await graph.get('/debug_token', { input_token: tok }, appTok);
        inspectOut.appendChild(foldedJson(bt('common.rawJson'), data));
      } catch (e) { inspectErr.show(e); }
    },
  });

  const appTokens = (ctx.tokens || []).filter((t) => t.appId === app.id);
  const cols = [
    { label: bt('apps.tokens.type'), render: (t) => el('span', { class: 'bm-cell-title' }, enumLabel('tokenType', t.type)) },
    { label: bt('common.status'), render: (t) => statusCell(t.isValid === false ? 'bad' : 'ok', t.isValid === false ? 'Revoked' : 'Active') },
    { label: bt('apps.tokens.lifetime'), render: (t) => el('span', { class: 'k-num k-muted' }, t.expiresAt ? formatDateTime(t.expiresAt * 1000, getLang()) : 'Never') },
    { label: '', align: 'right', render: (t) => button({ label: bt('apps.tokens.inspectBtn'), size: 'sm', onClick: () => { inspectIn.value = t.token; inspectBtn.click(); } }) },
  ];

  return el('div', { class: 'bm-stack' },
    section(bt('apps.tokens.mint'), [
      err.el,
      el('div', { class: 'bm-grid-3' }, fieldRow(bt('apps.tokens.type'), typeSel), userWrap, pageWrap, fieldRow(bt('apps.tokens.lifetime'), lifeSel)),
      el('div', { class: 'bm-toolbar' }, scopeSearch.el, scopeCountEl),
      scopeHost,
      el('div', { class: 'bm-btn-row' }, mintBtn),
      resultHost,
    ]),
    section(bt('apps.tokens.inspect'), [
      inspectErr.el,
      el('div', { class: 'bm-inline-row' }, inspectIn, inspectBtn),
      inspectOut,
    ]),
    section(bt('apps.tokens.existing'), appTokens.length > 0 ? table({ columns: cols, rows: appTokens, rowId: (t) => t.token }) : emptyState({ message: bt('common.empty') })),
  );
}
