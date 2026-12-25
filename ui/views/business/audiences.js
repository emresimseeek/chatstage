// Custom Audiences manager using Graph API + module control endpoints.
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { copyableId } from '../../components/controls.js';
import { bt } from './text.js';
import {
  confirmDelete,
  ctrlReq,
  editorSplit,
  errorSlot,
  fieldRow,
  kv,
  makeDataTable,
  pageHead,
  section,
  toastOk,
} from './ui.js';

function getAdAccount(ctx) {
  const accounts = (ctx.objects || []).filter((o) => o.type === 'AdAccount');
  return accounts.find((a) => a.id === ctx.activeAdAccountId) || accounts[0] || null;
}

export function renderAudiencesPage(ctx, sub = '', audId = '') {
  const act = getAdAccount(ctx);
  if (sub === 'new') return renderAudienceEditor(ctx, act, null);
  if (sub && sub !== 'new' && audId === 'edit') {
    const existing = (ctx.objects || []).find((o) => o.type === 'CustomAudience' && o.id === sub);
    return renderAudienceEditor(ctx, act, existing || null);
  }
  if (sub && sub !== 'new') return renderAudienceDetail(ctx, sub);

  const err = errorSlot();
  const host = el('div', {});
  const load = async () => {
    if (!act) { host.appendChild(el('div', { class: 'empty-state' }, bt('aud.empty'))); return; }
    try {
      const res = await graph.get(`/${act.id}/customaudiences`, { fields: 'id,name,subtype,retention_days,approximate_count_lower_bound,approximate_count_upper_bound,operation_status,delivery_status' });
      const rows = res?.data || [];
      clear(host);
      host.appendChild(rows.length ? makeDataTable([
        { label: bt('common.name'), render: (a) => el('span', { class: 'bm-cell-title' }, a.name || a.id) },
        { label: bt('common.id'), render: (a) => copyableId(a.id) },
        { label: bt('aud.subtype'), render: (a) => el('span', { class: 'mono bm-xs' }, a.subtype || 'CUSTOM') },
        { label: bt('aud.size'), num: true, render: (a) => el('span', { class: 'tabular' }, `${a.approximate_count_lower_bound ?? 0}–${a.approximate_count_upper_bound ?? 0}`) },
        { label: bt('common.status'), render: (a) => el('span', { class: 'status-quiet' }, a.operation_status?.description || 'Normal') },
      ], rows, (a) => ctx.go(`audiences/${a.id}`)) : el('div', { class: 'empty-state' }, bt('aud.empty')));
    } catch (e) { err.show(e); }
  };
  void load();

  return el('div', { class: 'bm-page' },
    pageHead(bt('aud.title'), act ? copyableId(act.id) : null, [
      el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => ctx.go('audiences/new') }, bt('aud.new')),
    ]),
    err.el,
    host,
  );
}

function renderAudienceEditor(ctx, act, existing) {
  const isNew = !existing;
  const draft = {
    name: String(existing?.fields?.name || ''),
    description: String(existing?.fields?.description || ''),
    subtype: String(existing?.fields?.subtype || 'CUSTOM'),
    retention_days: String(existing?.fields?.retention_days ?? 30),
  };
  const err = errorSlot();
  const previewHost = el('div', {});
  const sync = () => {
    clear(previewHost);
    previewHost.appendChild(el('div', { class: 'bm-preview-card' },
      el('div', { class: 'bm-app-preview-name' }, draft.name || bt('aud.new')),
      el('div', { class: 'bm-app-preview-sub mono' }, `${draft.subtype} · ${draft.retention_days}d`),
    ));
  };
  const touch = (k, v) => { draft[k] = v; ctx.setDirty(true); sync(); };

  const nameIn = el('input', { type: 'text', class: 'input', value: draft.name, onInput: () => touch('name', nameIn.value) });
  const descIn = el('textarea', { class: 'textarea', rows: 2, value: draft.description, onInput: () => touch('description', descIn.value) });
  const subSel = el('select', { class: 'select', disabled: !isNew, onChange: () => touch('subtype', subSel.value) },
    ['CUSTOM', 'WEBSITE', 'ENGAGEMENT'].map((s) => el('option', { value: s, selected: draft.subtype === s }, s)),
  );
  const retIn = el('input', { type: 'number', class: 'input tabular', value: draft.retention_days, onInput: () => touch('retention_days', retIn.value) });

  const saveBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary',
    onClick: async () => {
      err.clear();
      try {
        if (isNew) {
          const created = await graph.post(`/${act.id}/customaudiences`, {
            name: draft.name.trim(), description: draft.description.trim(), subtype: draft.subtype,
            customer_file_source: 'USER_PROVIDED_ONLY', retention_days: Number(draft.retention_days) || 30,
          });
          ctx.setDirty(false);
          toastOk(bt('common.created'));
          await ctx.reload();
          ctx.go(`audiences/${created.id}`);
        } else {
          await graph.post(`/${existing.id}`, { name: draft.name.trim(), description: draft.description.trim() });
          ctx.setDirty(false);
          toastOk(bt('common.saved'));
          await ctx.reload();
          ctx.go(`audiences/${existing.id}`);
        }
      } catch (e) { err.show(e); }
    },
  }, isNew ? bt('common.create') : bt('common.save'));

  sync();
  return el('div', { class: 'bm-page' },
    pageHead(isNew ? bt('aud.new') : (existing.fields?.name || existing.id), isNew ? null : copyableId(existing.id), [
      el('button', { type: 'button', class: 'btn btn-sm', onClick: () => ctx.go(isNew ? 'audiences' : `audiences/${existing.id}`) }, bt('common.cancel')),
      saveBtn,
    ]),
    editorSplit([err.el, section(bt('aud.title'), [
      fieldRow(bt('common.name'), nameIn),
      fieldRow(bt('cat.description'), descIn),
      el('div', { class: 'bm-grid-2' }, fieldRow(bt('aud.subtype'), subSel), fieldRow(bt('aud.retention'), retIn)),
    ])], bt('common.preview'), previewHost),
  );
}

function renderAudienceDetail(ctx, audId) {
  const err = errorSlot();
  const host = el('div', { class: 'bm-stack' });
  const load = async () => {
    try {
      const [aud, mem] = await Promise.all([
        graph.get(`/${audId}`, { fields: 'id,name,description,subtype,approximate_count_lower_bound,approximate_count_upper_bound,operation_status' }),
        ctrlReq('GET', `/_sim/audiences/${encodeURIComponent(audId)}/members`).catch(() => ({ exact_count: 0 })),
      ]);
      clear(host);
      host.append(
        section(aud.name || aud.id, [
          el('div', { class: 'bm-grid-2' },
            kv(bt('common.id'), copyableId(aud.id)),
            kv(bt('aud.subtype'), el('span', { class: 'mono' }, aud.subtype || 'CUSTOM')),
            kv(bt('aud.size'), el('span', { class: 'tabular' }, `${aud.approximate_count_lower_bound ?? 0}–${aud.approximate_count_upper_bound ?? 0}`)),
            kv(bt('aud.exact'), el('span', { class: 'tabular' }, String(mem.exact_count ?? 0))),
          ),
          el('div', { class: 'bm-btn-row' },
            el('button', {
              type: 'button',
              class: 'btn btn-primary btn-sm',
              onClick: async () => {
                err.clear();
                const hash = `${Date.now().toString(16).padStart(64, 'a').slice(0, 64)}`;
                try {
                  await graph.post(`/${aud.id}/users`, { payload: { schema: ['EMAIL'], data: [[hash]] } });
                  toastOk(bt('common.updated'));
                  void load();
                } catch (e) { err.show(e); }
              },
            }, bt('aud.uploadBtn')),
            el('button', {
              type: 'button',
              class: 'btn btn-sm',
              onClick: async () => {
                await ctrlReq('POST', `/_sim/audiences/${encodeURIComponent(aud.id)}/flag`, { flagged: true });
                toastOk(bt('common.updated'));
                void load();
              },
            }, bt('aud.flag')),
            el('button', {
              type: 'button',
              class: 'btn btn-sm',
              onClick: async () => {
                await ctrlReq('POST', `/_sim/audiences/${encodeURIComponent(aud.id)}/flag`, { flagged: false });
                toastOk(bt('common.updated'));
                void load();
              },
            }, bt('aud.unflag')),
            el('button', {
              type: 'button',
              class: 'btn btn-danger btn-sm',
              onClick: () => confirmDelete(aud.name || aud.id, bt('aud.deleteWarn', { name: aud.name || aud.id }), async () => {
                await graph.del(`/${aud.id}`);
                toastOk(bt('common.deleted'));
                await ctx.reload();
                ctx.go('audiences');
              }),
            }, bt('common.delete')),
          ),
        ]),
      );
    } catch (e) { err.show(e); }
  };
  void load();

  return el('div', { class: 'bm-page' },
    pageHead(bt('aud.title'), copyableId(audId), [
      el('button', { type: 'button', class: 'btn btn-sm', onClick: () => ctx.go('audiences') }, bt('common.back')),
      el('button', { type: 'button', class: 'btn btn-sm', onClick: () => ctx.go(`audiences/${audId}/edit`) }, bt('common.edit')),
    ]),
    err.el, host,
  );
}
