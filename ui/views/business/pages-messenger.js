// Messenger profile settings editor with live Messenger welcome preview on the right.
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { bt } from './text.js';
import { editorSplit, errorSlot, fieldRow, parseLines, parsePairLines, section, toastOk } from './ui.js';

function parseIceBreakersText(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) return JSON.parse(trimmed);
  return parsePairLines(trimmed, 'question', 'payload');
}

function parseCommandsText(raw) {
  const lines = parseLines(raw);
  if (lines.length === 0) return [];
  return [{ locale: 'default', commands: parsePairLines(raw, 'name', 'description') }];
}

function renderMessengerPreview(pageName, draft) {
  let ibList = [];
  try { ibList = parseIceBreakersText(draft.iceBreakers); } catch { ibList = []; }
  const ibItems = ibList.flatMap((x) => Array.isArray(x.call_to_actions) ? x.call_to_actions : [x]).slice(0, 4);

  let menuItems = [];
  try {
    const parsed = draft.menu.trim() ? JSON.parse(draft.menu) : [];
    menuItems = Array.isArray(parsed) ? parsed : [];
  } catch { menuItems = []; }

  return el('div', { class: 'bm-msg-preview' },
    el('div', { class: 'bm-msg-preview-head' },
      el('div', { class: 'bm-msg-avatar' }, (pageName || 'P').slice(0, 1).toUpperCase()),
      el('div', {},
        el('div', { class: 'bm-msg-name' }, pageName || 'Page'),
        el('div', { class: 'bm-msg-sub' }, 'Messenger'),
      ),
    ),
    el('div', { class: 'bm-msg-body' },
      draft.greeting ? el('div', { class: 'bm-msg-greeting' }, draft.greeting) : el('div', { class: 'bm-msg-greeting muted' }, bt('pg.greeting')),
      ibItems.length > 0 ? el('div', { class: 'bm-msg-ibs' }, ibItems.map((q) => el('div', { class: 'bm-msg-ib' }, q.question || q.title || ''))) : null,
    ),
    el('div', { class: 'bm-msg-foot' },
      draft.getStarted ? el('div', { class: 'bm-msg-cta' }, `Get started · ${draft.getStarted}`) : null,
      menuItems.length > 0 ? el('div', { class: 'bm-msg-menu' }, menuItems.slice(0, 3).map((m) => el('div', { class: 'bm-msg-menu-item' }, m.title || m.type || 'Item'))) : null,
    ),
  );
}

export function renderMessengerSettings(ctx, page, pageTok) {
  const err = errorSlot();
  const draft = { greeting: '', getStarted: '', domains: '', iceBreakers: '', menu: '', commands: '' };
  const previewHost = el('div', {});
  const sync = () => {
    clear(previewHost);
    previewHost.appendChild(renderMessengerPreview(page.fields?.name || page.id, draft));
  };
  const touch = (k, v) => { draft[k] = v; ctx.setDirty(true); sync(); };

  const greetIn = el('input', { type: 'text', class: 'input', onInput: () => touch('greeting', greetIn.value) });
  const startIn = el('input', { type: 'text', class: 'input mono', placeholder: 'GET_STARTED', onInput: () => touch('getStarted', startIn.value) });
  const domIn = el('textarea', { class: 'textarea mono', rows: 2, placeholder: 'https://example.com', onInput: () => touch('domains', domIn.value) });
  const ibIn = el('textarea', { class: 'textarea mono', rows: 3, placeholder: 'Track my order|TRACK_ORDER', onInput: () => touch('iceBreakers', ibIn.value) });
  const menuIn = el('textarea', { class: 'textarea mono', rows: 4, placeholder: '[{"type":"postback","title":"Help","payload":"HELP"}]', onInput: () => touch('menu', menuIn.value) });
  const cmdIn = el('textarea', { class: 'textarea mono', rows: 3, placeholder: 'help|Show help menu', onInput: () => touch('commands', cmdIn.value) });

  const load = async () => {
    try {
      const res = await graph.get(`/${page.id}/messenger_profile`, {
        fields: 'greeting,get_started,whitelisted_domains,ice_breakers,persistent_menu,commands',
      }, pageTok);
      const d = res?.data?.[0] || {};
      draft.greeting = d.greeting?.[0]?.text || '';
      draft.getStarted = d.get_started?.payload || '';
      draft.domains = Array.isArray(d.whitelisted_domains) ? d.whitelisted_domains.join('\n') : '';
      draft.iceBreakers = Array.isArray(d.ice_breakers)
        ? d.ice_breakers.map((x) => (x.question ? `${x.question}|${x.payload || ''}` : JSON.stringify(x))).join('\n')
        : '';
      const defMenu = Array.isArray(d.persistent_menu) ? d.persistent_menu.find((m) => m.locale === 'default') : null;
      draft.menu = defMenu?.call_to_actions ? JSON.stringify(defMenu.call_to_actions, null, 2) : '';
      const defCmd = Array.isArray(d.commands) ? d.commands.find((c) => c.locale === 'default') : null;
      draft.commands = Array.isArray(defCmd?.commands) ? defCmd.commands.map((c) => `${c.name}|${c.description}`).join('\n') : '';
      greetIn.value = draft.greeting;
      startIn.value = draft.getStarted;
      domIn.value = draft.domains;
      ibIn.value = draft.iceBreakers;
      menuIn.value = draft.menu;
      cmdIn.value = draft.commands;
      sync();
    } catch (e) { err.show(e); }
  };
  void load();
  sync();

  const save = async () => {
    err.clear();
    const payload = {};
    if (draft.greeting.trim()) payload.greeting = [{ locale: 'default', text: draft.greeting.trim() }];
    if (draft.getStarted.trim()) payload.get_started = { payload: draft.getStarted.trim() };
    const doms = parseLines(draft.domains);
    if (doms.length > 0) payload.whitelisted_domains = doms;
    try {
      const ib = parseIceBreakersText(draft.iceBreakers);
      if (ib.length > 0) payload.ice_breakers = ib;
      if (draft.menu.trim()) {
        const actions = JSON.parse(draft.menu);
        payload.persistent_menu = [{ locale: 'default', composer_input_disabled: false, call_to_actions: actions }];
      }
      const cmds = parseCommandsText(draft.commands);
      if (cmds.length > 0) payload.commands = cmds;
      await graph.post(`/${page.id}/messenger_profile`, payload, pageTok);
      ctx.setDirty(false);
      toastOk(bt('common.saved'));
    } catch (e) { err.show(e); }
  };

  return editorSplit([
    err.el,
    section(bt('pg.tab.messenger'), [
      fieldRow(bt('pg.greeting'), greetIn),
      fieldRow(bt('pg.getStarted'), startIn),
      fieldRow(bt('pg.iceBreakers'), ibIn),
      fieldRow(bt('pg.menu'), menuIn),
      fieldRow(bt('pg.commands'), cmdIn),
      fieldRow(bt('pg.domains'), domIn),
      el('div', { class: 'bm-btn-row' },
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void save() }, bt('pg.saveProfile')),
      ),
    ]),
  ], bt('common.preview'), previewHost);
}
