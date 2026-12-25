// Messenger profile settings with structured row editors (no raw JSON or pipe syntax)
// and a palette-accurate live customer preview on the right.
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { bt } from './text.js';
import { createLocalizedMenuEditor, createLocalizedPairsEditor, createStringListEditor, showRequestFold } from './rows.js';
import { editorSplit, errorSlot, fieldRow, section, toastOk } from './ui.js';

function renderMessengerPreview(pageName, state) {
  const defIb = state.iceBreakers.find((x) => x.locale === 'default') || state.iceBreakers[0];
  const ibItems = (defIb?.call_to_actions || []).filter((q) => q.question).slice(0, 4);
  const defMenu = state.persistentMenu.find((m) => m.locale === 'default') || state.persistentMenu[0];
  const menuItems = (defMenu?.call_to_actions || []).filter((m) => m.title).slice(0, 3);
  const greeting = state.greeting.trim();
  const getStarted = state.getStarted.trim();

  return el('div', { class: 'bm-msg-preview' },
    el('div', { class: 'bm-msg-preview-head' },
      el('div', { class: 'bm-msg-avatar' }, (pageName || 'P').slice(0, 1).toUpperCase()),
      el('div', {},
        el('div', { class: 'bm-msg-name' }, pageName || 'Page'),
        el('div', { class: 'bm-msg-sub' }, 'Messenger'),
      ),
    ),
    el('div', { class: 'bm-msg-body' },
      greeting ? el('div', { class: 'bm-msg-greeting' }, greeting) : null,
      ibItems.length > 0
        ? el('div', { class: 'bm-msg-ibs' }, ibItems.map((q) => el('div', { class: 'bm-msg-ib' }, q.question)))
        : null,
    ),
    (getStarted || menuItems.length > 0) ? el('div', { class: 'bm-msg-foot' },
      getStarted ? el('div', { class: 'bm-msg-cta' }, 'Get started') : null,
      menuItems.length > 0 ? el('div', { class: 'bm-msg-menu' }, menuItems.map((m) => el('div', { class: 'bm-msg-menu-item' }, m.title))) : null,
    ) : null,
  );
}

export function renderMessengerSettings(ctx, page, pageTok) {
  const err = errorSlot();
  const state = { greeting: '', getStarted: '', domains: [], iceBreakers: [], persistentMenu: [], commands: [] };
  const previewHost = el('div', {});
  const sync = () => {
    clear(previewHost);
    previewHost.appendChild(renderMessengerPreview(page.fields?.name || page.id, state));
  };

  const greetIn = el('input', { type: 'text', class: 'input', placeholder: 'Hi, how can we help today?', onInput: () => { state.greeting = greetIn.value; ctx.setDirty(true); sync(); } });
  const startIn = el('input', { type: 'text', class: 'input mono', placeholder: 'GET_STARTED', onInput: () => { state.getStarted = startIn.value; ctx.setDirty(true); sync(); } });

  const ibEd = createLocalizedPairsEditor({
    maxItems: 4, leftKey: 'question', rightKey: 'payload', wrapKey: 'call_to_actions',
    leftPlaceholder: 'Question', rightPlaceholder: 'PAYLOAD', maxLeft: 80, maxRight: 1000,
    onChange: (val) => { state.iceBreakers = val; ctx.setDirty(true); sync(); },
  });
  const menuEd = createLocalizedMenuEditor({
    maxItems: 3, maxTitle: 30,
    onChange: (val) => { state.persistentMenu = val; ctx.setDirty(true); sync(); },
  });
  const cmdEd = createLocalizedPairsEditor({
    maxItems: 100, leftKey: 'name', rightKey: 'description', wrapKey: 'commands',
    leftPlaceholder: 'command', rightPlaceholder: 'Description', maxLeft: 32, maxRight: 64, noLeadingSlash: true,
    onChange: (val) => { state.commands = val; ctx.setDirty(true); },
  });
  const domEd = createStringListEditor({
    items: [], placeholder: 'https://example.com', addLabel: '+ Add domain',
    onChange: (vals) => { state.domains = vals; ctx.setDirty(true); },
    validate: (v) => (v && !/^https:\/\//i.test(v) ? 'Must use https://' : ''),
  });

  const buildPayload = () => {
    const payload = {};
    if (state.greeting.trim()) payload.greeting = [{ locale: 'default', text: state.greeting.trim() }];
    if (state.getStarted.trim()) payload.get_started = { payload: state.getStarted.trim() };
    if (state.domains.length > 0) payload.whitelisted_domains = state.domains;
    if (state.iceBreakers.length > 0) payload.ice_breakers = state.iceBreakers;
    if (state.persistentMenu.length > 0) payload.persistent_menu = state.persistentMenu;
    if (state.commands.length > 0) payload.commands = state.commands;
    return payload;
  };

  const load = async () => {
    try {
      const res = await graph.get(`/${page.id}/messenger_profile`, {
        fields: 'greeting,get_started,whitelisted_domains,ice_breakers,persistent_menu,commands',
      }, pageTok);
      const d = res?.data?.[0] || {};
      state.greeting = d.greeting?.[0]?.text || '';
      state.getStarted = d.get_started?.payload || '';
      greetIn.value = state.greeting;
      startIn.value = state.getStarted;
      domEd.setValues(Array.isArray(d.whitelisted_domains) ? d.whitelisted_domains : []);
      state.domains = domEd.getValues();
      ibEd.load(d.ice_breakers || []);
      menuEd.load(d.persistent_menu || []);
      cmdEd.load(d.commands || []);
      ctx.setDirty(false);
      sync();
    } catch (e) { err.show(e); }
  };
  void load();
  sync();

  const save = async () => {
    err.clear();
    try {
      await graph.post(`/${page.id}/messenger_profile`, buildPayload(), pageTok);
      ctx.setDirty(false);
      toastOk('Messenger profile saved');
    } catch (e) { err.show(e); }
  };

  return editorSplit([
    err.el,
    el('div', { class: 'bm-grid-2' }, fieldRow(bt('pg.greeting'), greetIn), fieldRow(bt('pg.getStarted'), startIn)),
    section('Ice breakers', ibEd.el),
    section('Persistent menu', menuEd.el),
    section('Commands', cmdEd.el),
    section('Whitelisted domains', domEd.el),
    el('div', { class: 'bm-btn-row' },
      el('button', { type: 'button', class: 'btn btn-primary', onClick: () => void save() }, bt('pg.saveProfile')),
      showRequestFold('Show request', buildPayload),
    ),
  ], bt('common.preview'), previewHost);
}
