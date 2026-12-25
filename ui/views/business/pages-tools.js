// Facebook Page Personas, Custom Labels, and Hand-over Protocol controls.
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { copyableId } from '../../components/controls.js';
import { bt } from './text.js';
import { errorSlot, fieldRow, makeDataTable, section, toastOk } from './ui.js';

export function renderPagePersonasLabels(ctx, page, pageTok) {
  const err = errorSlot();
  const personasHost = el('div', {});
  const labelsHost = el('div', {});
  const pNameIn = el('input', { type: 'text', class: 'input', placeholder: 'Support Agent' });
  const pPicIn = el('input', { type: 'url', class: 'input', placeholder: 'https://example.invalid/avatar.png' });
  const lNameIn = el('input', { type: 'text', class: 'input', placeholder: 'VIP' });

  const load = async () => {
    try {
      const [pers, lbls] = await Promise.all([
        graph.get(`/${page.id}/personas`, undefined, pageTok),
        graph.get(`/${page.id}/custom_labels`, undefined, pageTok),
      ]);
      clear(personasHost);
      const pRows = pers?.data || [];
      personasHost.appendChild(pRows.length ? makeDataTable([
        { label: bt('common.name'), render: (r) => el('span', {}, r.name || '—') },
        { label: bt('common.id'), render: (r) => copyableId(r.id) },
      ], pRows) : el('div', { class: 'inline-hint' }, bt('common.empty')));

      clear(labelsHost);
      const lRows = lbls?.data || [];
      labelsHost.appendChild(lRows.length ? makeDataTable([
        { label: bt('common.name'), render: (r) => el('span', {}, r.page_label_name || '—') },
        { label: bt('common.id'), render: (r) => copyableId(r.id) },
      ], lRows) : el('div', { class: 'inline-hint' }, bt('common.empty')));
    } catch (e) { err.show(e); }
  };
  void load();

  return el('div', { class: 'bm-stack' },
    err.el,
    section('Personas', [
      personasHost,
      el('div', { class: 'bm-inline-row' },
        pNameIn, pPicIn,
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          onClick: async () => {
            err.clear();
            try {
              await graph.post(`/${page.id}/personas`, { name: pNameIn.value.trim(), profile_picture_url: pPicIn.value.trim() }, pageTok);
              pNameIn.value = ''; pPicIn.value = '';
              toastOk(bt('common.created'));
              void load();
            } catch (e) { err.show(e); }
          },
        }, bt('pg.addPersona')),
      ),
    ]),
    section('Labels', [
      labelsHost,
      el('div', { class: 'bm-inline-row' },
        lNameIn,
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          onClick: async () => {
            err.clear();
            try {
              await graph.post(`/${page.id}/custom_labels`, { page_label_name: lNameIn.value.trim() }, pageTok);
              lNameIn.value = '';
              toastOk(bt('common.created'));
              void load();
            } catch (e) { err.show(e); }
          },
        }, bt('pg.addLabel')),
      ),
    ]),
  );
  void ctx;
}

export function renderPageHandover(ctx, page, pageTok) {
  const err = errorSlot();
  const customers = (ctx.objects || []).filter((o) => o.type === 'User');
  const apps = ctx.apps || [];
  const recSel = el('select', { class: 'select bm-inline-select' },
    customers.map((u) => el('option', { value: u.id }, `${u.fields?.name || u.id} (${u.id})`)),
  );
  const appSel = el('select', { class: 'select bm-inline-select' },
    apps.map((a) => el('option', { value: a.id }, `${a.name} (${a.id})`)),
  );
  const ownerBox = el('span', { class: 'mono' }, '—');
  const convHost = el('div', {});

  const refreshOwner = async () => {
    if (!recSel.value) return;
    err.clear();
    try {
      const res = await graph.get(`/${page.id}/thread_owner`, { recipient: recSel.value }, pageTok);
      const owner = res?.data?.[0]?.thread_owner;
      ownerBox.textContent = owner?.app_id ? `${owner.app_id}` : bt('common.none');
    } catch (e) { err.show(e); }
  };
  recSel.addEventListener('change', () => void refreshOwner());

  const loadConvs = async () => {
    try {
      const res = await graph.get(`/${page.id}/conversations`, { fields: 'id,updated_time,is_owner,participants' }, pageTok);
      const rows = res?.data || [];
      clear(convHost);
      convHost.appendChild(rows.length ? makeDataTable([
        { label: bt('common.id'), render: (r) => copyableId(r.id) },
        { label: bt('pg.owner'), render: (r) => el('span', {}, r.is_owner ? 'This app' : 'Other app') },
        { label: 'Participants', render: (r) => el('span', { class: 'mono bm-xs' }, (r.participants?.data || []).map((p) => p.id).join(', ')) },
      ], rows) : el('div', { class: 'inline-hint' }, bt('common.empty')));
    } catch (e) { err.show(e); }
  };
  void loadConvs();
  void refreshOwner();

  const act = async (endpoint, body) => {
    err.clear();
    try {
      await graph.post(`/${page.id}/${endpoint}`, body, pageTok);
      toastOk(bt('common.updated'));
      void refreshOwner();
      void loadConvs();
    } catch (e) { err.show(e); }
  };

  return el('div', { class: 'bm-stack' },
    err.el,
    section(bt('pg.tab.handover'), [
      el('div', { class: 'bm-grid-2' }, fieldRow(bt('pg.recipient'), recSel), fieldRow(bt('pg.targetApp'), appSel)),
      el('div', { class: 'bm-kv' }, el('span', { class: 'bm-kv-label' }, bt('pg.owner')), ownerBox),
      el('div', { class: 'bm-btn-row' },
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void act('pass_thread_control', { recipient: { id: recSel.value }, target_app_id: appSel.value }) }, bt('pg.pass')),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void act('take_thread_control', { recipient: { id: recSel.value } }) }, bt('pg.take')),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => void act('release_thread_control', { recipient: { id: recSel.value } }) }, bt('pg.release')),
      ),
    ]),
    section(bt('pg.conversations'), convHost),
  );
}
