// Application Token tool: uses the engine's grouped permissions catalog (searchable + select all in group)
// and inspects any token via Graph GET /debug_token.
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { graph } from '../../lib/graph.js';
import { getLang } from '../../i18n/index.js';
import { foldableJson, secretField, statusPill } from '../../components/controls.js';
import { bt, enumLabel } from './text.js';
import { ctrlReq, errorSlot, fieldRow, findAppToken, makeDataTable, section, toastOk } from './ui.js';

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

  const typeSel = el('select', { class: 'select' },
    ['user', 'page', 'system_user', 'app'].map((tp) => el('option', { value: tp }, enumLabel('tokenType', tp))),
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

  const selectedScopes = new Set(['public_profile', 'pages_show_list', 'pages_messaging', 'whatsapp_business_management', 'whatsapp_business_messaging']);
  const scopeSearchIn = el('input', { type: 'search', class: 'input', placeholder: 'Filter permissions…' });
  const scopeCountEl = el('span', { class: 'muted bm-xs tabular' });
  const scopeHost = el('div', { class: 'bm-perm-groups' });

  function renderScopes() {
    clear(scopeHost);
    const q = scopeSearchIn.value.trim().toLowerCase();
    scopeCountEl.textContent = `${selectedScopes.size} selected`;
    for (const grp of groups) {
      const shown = grp.permissions.filter((p) => !q || p.toLowerCase().includes(q));
      if (shown.length === 0) continue;
      const allChecked = shown.every((p) => selectedScopes.has(p));
      const head = el('div', { class: 'bm-perm-group-head' },
        el('span', {}, `${enumLabel('permGroup', grp.group)} (${shown.length})`),
        el('button', {
          type: 'button',
          class: 'btn btn-sm',
          onClick: () => {
            if (allChecked) shown.forEach((p) => selectedScopes.delete(p));
            else shown.forEach((p) => selectedScopes.add(p));
            renderScopes();
          },
        }, allChecked ? 'Clear group' : 'Select all in group'),
      );
      const grid = el('div', { class: 'bm-scope-grid' }, shown.map((sc) => {
        const chk = el('input', {
          type: 'checkbox',
          checked: selectedScopes.has(sc),
          onChange: () => {
            if (chk.checked) selectedScopes.add(sc);
            else selectedScopes.delete(sc);
            scopeCountEl.textContent = `${selectedScopes.size} selected`;
          },
        });
        return el('label', { class: 'check-row bm-xs' }, chk, el('span', { class: 'mono' }, sc));
      }));
      scopeHost.appendChild(el('div', { class: 'bm-perm-group' }, head, grid));
    }
  }
  scopeSearchIn.addEventListener('input', renderScopes);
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
    resultHost.appendChild(secretField(bt('apps.tokens.result'), ctx.lastMintedToken.token));
  }

  const mintBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary btn-sm',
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
        resultHost.appendChild(secretField(bt('apps.tokens.result'), res.token));
        toastOk(`${enumLabel('tokenType', typeSel.value)} token created`);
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
    { label: bt('apps.tokens.type'), render: (t) => el('span', {}, enumLabel('tokenType', t.type)) },
    { label: bt('common.status'), render: (t) => statusPill(t.isValid === false ? 'REVOKED' : 'ACTIVE') },
    { label: bt('apps.tokens.lifetime'), render: (t) => el('span', { class: 'tabular bm-xs' }, t.expiresAt ? formatDateTime(t.expiresAt * 1000, getLang()) : 'Never') },
    { label: bt('common.actions'), num: true, render: (t) => el('button', {
      type: 'button', class: 'btn btn-sm', onClick: () => { inspectIn.value = t.token; inspectBtn.click(); },
    }, bt('apps.tokens.inspectBtn')) },
  ];

  return el('div', { class: 'bm-stack' },
    section(bt('apps.tokens.mint'), [
      err.el,
      el('div', { class: 'bm-grid-3' }, fieldRow(bt('apps.tokens.type'), typeSel), userWrap, pageWrap, fieldRow(bt('apps.tokens.lifetime'), lifeSel)),
      el('div', { class: 'bm-toolbar-line' }, scopeSearchIn, scopeCountEl),
      scopeHost,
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
