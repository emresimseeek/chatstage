// Instagram Comments moderation, Mentions simulator/history, and Ice breakers & Persistent menu.
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { graph } from '../../lib/graph.js';
import { getLang } from '../../i18n/index.js';
import { copyableId, statusPill } from '../../components/controls.js';
import { bt } from './text.js';
import { ctrlReq, editorSplit, errorSlot, fieldRow, makeDataTable, parsePairLines, section, toastOk } from './ui.js';

export function renderIgComments(ctx, ig) {
  const err = errorSlot();
  const listHost = el('div', { class: 'bm-stack' });

  const load = async () => {
    try {
      const mRes = await graph.get(`/${ig.id}/media`, { fields: 'id,caption,media_type' });
      const items = mRes?.data || [];
      clear(listHost);
      if (items.length === 0) { listHost.appendChild(el('div', { class: 'empty-state' }, bt('common.empty'))); return; }
      for (const m of items) {
        const cHost = el('div', { class: 'bm-comment-list' });
        const input = el('input', { type: 'text', class: 'input', placeholder: bt('ig.reply') });
        const loadComments = async () => {
          try {
            const cr = await graph.get(`/${m.id}/comments`, { fields: 'id,text,username,hidden' });
            clear(cHost);
            for (const c of cr?.data || []) {
              cHost.appendChild(el('div', { class: 'bm-comment-row bm-comment-between' },
                el('div', {}, el('strong', {}, `@${c.username || 'user'}: `), el('span', {}, c.text || ''), c.hidden ? el('span', { class: 'muted bm-xs' }, ' (hidden)') : null),
                el('button', {
                  type: 'button',
                  class: 'btn btn-sm',
                  onClick: async () => {
                    try {
                      await graph.post(`/${c.id}`, { hide: !c.hidden });
                      void loadComments();
                    } catch (e) { err.show(e); }
                  },
                }, c.hidden ? bt('ig.unhide') : bt('ig.hide')),
              ));
            }
          } catch { /* ignore */ }
        };
        void loadComments();
        listHost.appendChild(el('div', { class: 'bm-post-card' },
          el('div', { class: 'bm-post-head' }, copyableId(m.id), el('span', { class: 'muted bm-xs' }, m.caption || m.media_type)),
          cHost,
          el('div', { class: 'bm-inline-row' },
            input,
            el('button', {
              type: 'button',
              class: 'btn btn-sm',
              onClick: async () => {
                if (!input.value.trim()) return;
                try {
                  await graph.post(`/${m.id}/comments`, { message: input.value.trim() });
                  input.value = '';
                  void loadComments();
                } catch (e) { err.show(e); }
              },
            }, bt('ig.reply')),
            el('button', {
              type: 'button',
              class: 'btn btn-sm',
              onClick: async () => {
                try {
                  await ctrlReq('POST', `/_sim/instagram/media/${encodeURIComponent(m.id)}/comments`, { text: input.value.trim() || 'Love this!' });
                  input.value = '';
                  void loadComments();
                } catch (e) { err.show(e); }
              },
            }, bt('ig.customerComment')),
          ),
        ));
      }
    } catch (e) { err.show(e); }
  };
  void load();

  return el('div', { class: 'bm-stack' }, err.el, listHost);
  void ctx;
}

export function renderIgMentions(ctx, ig) {
  const err = errorSlot();
  const textIn = el('input', { type: 'text', class: 'input', value: `@${ig.fields?.username || 'account'} great service!` });
  const mentionEvents = (ctx.webhooks || []).filter((w) => w.object === 'instagram' && w.field === 'mentions');

  return el('div', { class: 'bm-stack' },
    err.el,
    section(bt('ig.sendMention'), el('div', { class: 'bm-inline-row' },
      textIn,
      el('button', {
        type: 'button',
        class: 'btn btn-primary btn-sm',
        onClick: async () => {
          err.clear();
          try {
            await ctrlReq('POST', '/_sim/instagram/mentions', { business: ig.id, text: textIn.value.trim() });
            toastOk(bt('common.created'));
            await ctx.reload();
          } catch (e) { err.show(e); }
        },
      }, bt('ig.sendMention')),
    )),
    section(bt('ig.mentionHistory'), mentionEvents.length ? makeDataTable([
      { label: 'Time', render: (w) => el('span', { class: 'tabular bm-xs' }, formatDateTime(w.createdAt, getLang())) },
      { label: bt('common.status'), render: (w) => statusPill(w.status || 'pending') },
      { label: 'Payload', render: (w) => el('span', { class: 'mono bm-xs' }, String(w.payload || '').slice(0, 90)) },
    ], mentionEvents) : el('div', { class: 'inline-hint' }, bt('common.empty'))),
  );
}

export function renderIgMessenger(ctx, ig) {
  const err = errorSlot();
  const ibIn = el('textarea', { class: 'textarea mono', rows: 4, placeholder: 'Store hours?|HOURS' });
  const menuIn = el('textarea', { class: 'textarea mono', rows: 4, placeholder: '[{"type":"postback","title":"Help","payload":"HELP"}]' });
  const previewHost = el('div', {});

  const sync = () => {
    const items = parsePairLines(ibIn.value, 'question', 'payload').slice(0, 4);
    clear(previewHost);
    previewHost.appendChild(el('div', { class: 'bm-msg-preview' },
      el('div', { class: 'bm-msg-preview-head' },
        el('div', { class: 'bm-msg-avatar' }, (ig.fields?.username || 'I').slice(0, 1).toUpperCase()),
        el('div', {}, el('div', { class: 'bm-msg-name' }, `@${ig.fields?.username || ig.id}`), el('div', { class: 'bm-msg-sub' }, 'Instagram DM')),
      ),
      el('div', { class: 'bm-msg-body' },
        items.length > 0 ? el('div', { class: 'bm-msg-ibs' }, items.map((q) => el('div', { class: 'bm-msg-ib' }, q.question))) : el('div', { class: 'inline-hint' }, bt('pg.iceBreakers')),
      ),
    ));
  };
  ibIn.addEventListener('input', () => { ctx.setDirty(true); sync(); });
  menuIn.addEventListener('input', () => { ctx.setDirty(true); });

  const load = async () => {
    try {
      const res = await graph.get(`/${ig.id}/messenger_profile`, { fields: 'ice_breakers,persistent_menu' });
      const data = res?.data || [];
      const ibEntry = data.find((d) => Array.isArray(d.call_to_actions));
      if (ibEntry) ibIn.value = ibEntry.call_to_actions.map((x) => `${x.question || ''}|${x.payload || ''}`).join('\n');
      const menuEntry = data.find((d) => Array.isArray(d.persistent_menu));
      if (menuEntry) {
        const def = menuEntry.persistent_menu.find((m) => m.locale === 'default');
        if (def?.call_to_actions) menuIn.value = JSON.stringify(def.call_to_actions, null, 2);
      }
      sync();
    } catch (e) { err.show(e); }
  };
  void load();
  sync();

  return editorSplit([
    err.el,
    section(bt('ig.tab.messenger'), [
      fieldRow(bt('pg.iceBreakers'), ibIn),
      fieldRow(bt('pg.menu'), menuIn),
      el('div', { class: 'bm-btn-row' }, el('button', {
        type: 'button',
        class: 'btn btn-primary btn-sm',
        onClick: async () => {
          err.clear();
          const body = {};
          const pairs = parsePairLines(ibIn.value, 'question', 'payload');
          if (pairs.length > 0) body.ice_breakers = [{ locale: 'default', call_to_actions: pairs }];
          try {
            if (menuIn.value.trim()) body.persistent_menu = [{ locale: 'default', call_to_actions: JSON.parse(menuIn.value) }];
            await graph.post(`/${ig.id}/messenger_profile`, body);
            ctx.setDirty(false);
            toastOk(bt('common.saved'));
          } catch (e) { err.show(e); }
        },
      }, bt('common.save'))),
    ]),
  ], bt('common.preview'), previewHost);
}
