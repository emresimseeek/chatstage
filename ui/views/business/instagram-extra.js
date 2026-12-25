// Instagram Comments moderation, Mentions simulator/history, and structured Ice breakers & Persistent menu.
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { graph } from '../../lib/graph.js';
import { getLang } from '../../i18n/index.js';
import { button, copyValue, emptyState, table } from '../../components/kit.js';
import { createLocalizedMenuEditor, createLocalizedPairsEditor, showRequestFold } from './rows.js';
import { bt } from './text.js';
import { ctrlReq, editorSplit, errorSlot, section, statusCell, toastOk } from './ui.js';

export function renderIgComments(_ctx, ig) {
  const err = errorSlot();
  const listHost = el('div', { class: 'bm-stack' });

  const load = async () => {
    try {
      const mRes = await graph.get(`/${ig.id}/media`, { fields: 'id,caption,media_type' });
      const items = mRes?.data || [];
      clear(listHost);
      if (items.length === 0) { listHost.appendChild(emptyState({ message: bt('common.empty') })); return; }
      for (const m of items) {
        const cHost = el('div', { class: 'bm-comment-list' });
        const input = el('input', { type: 'text', class: 'k-input', placeholder: bt('ig.reply') });
        const loadComments = async () => {
          try {
            const cr = await graph.get(`/${m.id}/comments`, { fields: 'id,text,username,hidden' });
            clear(cHost);
            for (const c of cr?.data || []) {
              cHost.appendChild(el('div', { class: 'bm-comment-row bm-comment-between' },
                el('div', {}, el('strong', {}, `@${c.username || 'user'}: `), el('span', {}, c.text || ''), c.hidden ? el('span', { class: 'k-muted' }, ' (hidden)') : null),
                button({
                  label: c.hidden ? bt('ig.unhide') : bt('ig.hide'),
                  size: 'sm',
                  onClick: async () => {
                    try {
                      await graph.post(`/${c.id}`, { hide: !c.hidden });
                      toastOk(c.hidden ? 'Comment visible' : 'Comment hidden');
                      void loadComments();
                    } catch (e) { err.show(e); }
                  },
                }),
              ));
            }
          } catch { /* ignore */ }
        };
        void loadComments();
        listHost.appendChild(el('div', { class: 'bm-post-card' },
          el('div', { class: 'bm-post-head' }, copyValue(m.id), el('span', { class: 'k-muted' }, m.caption || m.media_type)),
          cHost,
          el('div', { class: 'bm-inline-row' },
            input,
            button({
              label: bt('ig.reply'),
              size: 'sm',
              onClick: async () => {
                if (!input.value.trim()) return;
                try {
                  await graph.post(`/${m.id}/comments`, { message: input.value.trim() });
                  input.value = '';
                  void loadComments();
                } catch (e) { err.show(e); }
              },
            }),
            button({
              label: bt('ig.customerComment'),
              size: 'sm',
              onClick: async () => {
                try {
                  await ctrlReq('POST', `/_sim/instagram/media/${encodeURIComponent(m.id)}/comments`, { text: input.value.trim() || 'Love this!' });
                  input.value = '';
                  void loadComments();
                } catch (e) { err.show(e); }
              },
            }),
          ),
        ));
      }
    } catch (e) { err.show(e); }
  };
  void load();

  return el('div', { class: 'bm-stack' }, err.el, listHost);
}

export function renderIgMentions(ctx, ig) {
  const err = errorSlot();
  const textIn = el('input', { type: 'text', class: 'k-input', value: `@${ig.fields?.username || 'account'} great service!` });
  const mentionEvents = (ctx.webhooks || []).filter((w) => w.object === 'instagram' && w.field === 'mentions');

  return el('div', { class: 'bm-stack' },
    err.el,
    section(bt('ig.sendMention'), el('div', { class: 'bm-inline-row' },
      textIn,
      button({
        label: bt('ig.sendMention'),
        variant: 'main',
        onClick: async () => {
          err.clear();
          try {
            await ctrlReq('POST', '/_sim/instagram/mentions', { business: ig.id, text: textIn.value.trim() });
            toastOk(bt('common.created'));
            await ctx.reload();
          } catch (e) { err.show(e); }
        },
      }),
    )),
    section(bt('ig.mentionHistory'), mentionEvents.length > 0 ? table({
      columns: [
        { label: 'Time', render: (w) => el('span', { class: 'k-num k-muted' }, formatDateTime(w.createdAt, getLang())) },
        { label: bt('common.status'), render: (w) => statusCell(w.status === 'delivered' || w.status === 'ok' ? 'ok' : w.status === 'failed' ? 'bad' : 'warn', w.status || 'pending') },
        { label: 'Payload', align: 'right', render: (w) => el('span', { class: 'k-mono k-muted' }, String(w.payload || '').slice(0, 90)) },
      ],
      rows: mentionEvents,
    }) : emptyState({ message: bt('common.empty') })),
  );
}

export function renderIgMessenger(ctx, ig) {
  const err = errorSlot();
  const state = { iceBreakers: [], persistentMenu: [] };
  const previewHost = el('div', {});

  const sync = () => {
    const defIb = state.iceBreakers.find((x) => x.locale === 'default') || state.iceBreakers[0];
    const ibItems = (defIb?.call_to_actions || []).filter((q) => q.question).slice(0, 4);
    const defMenu = state.persistentMenu.find((m) => m.locale === 'default') || state.persistentMenu[0];
    const menuItems = (defMenu?.call_to_actions || []).filter((m) => m.title).slice(0, 3);
    clear(previewHost);
    previewHost.appendChild(el('div', { class: 'bm-msg-preview' },
      el('div', { class: 'bm-msg-preview-head' },
        el('div', { class: 'bm-msg-avatar' }, (ig.fields?.username || 'I').slice(0, 1).toUpperCase()),
        el('div', {}, el('div', { class: 'bm-msg-name' }, `@${ig.fields?.username || ig.id}`), el('div', { class: 'bm-msg-sub' }, 'Instagram DM')),
      ),
      el('div', { class: 'bm-msg-body' },
        ibItems.length > 0 ? el('div', { class: 'bm-msg-ibs' }, ibItems.map((q) => el('div', { class: 'bm-msg-ib' }, q.question))) : null,
      ),
      menuItems.length > 0 ? el('div', { class: 'bm-msg-foot' },
        el('div', { class: 'bm-msg-menu' }, menuItems.map((m) => el('div', { class: 'bm-msg-menu-item' }, m.title))),
      ) : null,
    ));
  };

  const ibEd = createLocalizedPairsEditor({
    maxItems: 4, leftKey: 'question', rightKey: 'payload', wrapKey: 'call_to_actions',
    leftPlaceholder: 'Question', rightPlaceholder: 'PAYLOAD', maxLeft: 80, maxRight: 1000,
    onChange: (val) => { state.iceBreakers = val; ctx.setDirty(true); sync(); },
  });
  const menuEd = createLocalizedMenuEditor({
    maxItems: 3, maxTitle: 30,
    onChange: (val) => { state.persistentMenu = val; ctx.setDirty(true); sync(); },
  });

  const buildPayload = () => {
    const body = {};
    if (state.iceBreakers.length > 0) body.ice_breakers = state.iceBreakers;
    if (state.persistentMenu.length > 0) body.persistent_menu = state.persistentMenu;
    return body;
  };

  const load = async () => {
    try {
      const res = await graph.get(`/${ig.id}/messenger_profile`, { fields: 'ice_breakers,persistent_menu' });
      const data = res?.data || [];
      ibEd.load(data.filter((d) => Array.isArray(d.call_to_actions)));
      const menuEntry = data.find((d) => Array.isArray(d.persistent_menu));
      menuEd.load(menuEntry?.persistent_menu || []);
      ctx.setDirty(false);
      sync();
    } catch (e) { err.show(e); }
  };
  void load();
  sync();

  return editorSplit([
    err.el,
    section('Ice breakers', ibEd.el),
    section('Persistent menu', menuEd.el),
    el('div', { class: 'bm-btn-row' },
      button({
        label: bt('common.save'),
        variant: 'main',
        onClick: async () => {
          err.clear();
          try {
            await graph.post(`/${ig.id}/messenger_profile`, buildPayload());
            ctx.setDirty(false);
            toastOk(bt('common.saved'));
          } catch (e) { err.show(e); }
        },
      }),
    ),
    showRequestFold(bt('common.rawJson'), buildPayload),
  ], bt('common.preview'), previewHost);
}
