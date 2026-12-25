// Facebook Page Personas, Custom Labels (add via dialogs), and Hand-over Protocol controls.
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { button, copyValue, dialog, emptyState, keyValue, sheet, table } from '../../components/kit.js';
import { bt } from './text.js';
import { errorSlot, fieldRow, section, toastOk } from './ui.js';

export function renderPagePersonasLabels(_ctx, page, pageTok) {
  const err = errorSlot();
  const personasHost = el('div', {});
  const labelsHost = el('div', {});

  const openPersonaDialog = () => {
    const dErr = errorSlot();
    const pNameIn = el('input', { type: 'text', class: 'k-input', placeholder: 'Support Agent' });
    const pPicIn = el('input', { type: 'url', class: 'k-input', placeholder: 'https://example.invalid/avatar.png' });
    let dlg;
    const submit = button({
      label: bt('pg.addPersona'),
      variant: 'main',
      onClick: async () => {
        dErr.clear();
        try {
          await graph.post(`/${page.id}/personas`, { name: pNameIn.value.trim(), profile_picture_url: pPicIn.value.trim() }, pageTok);
          toastOk(bt('common.created'));
          dlg.close();
          void load();
        } catch (e) { dErr.show(e); }
      },
    });
    dlg = dialog({
      title: bt('pg.addPersona'),
      body: el('div', { class: 'bm-form' }, dErr.el, fieldRow(bt('pg.personaName'), pNameIn), fieldRow(bt('pg.personaPic'), pPicIn)),
      footer: [button({ label: bt('common.cancel'), onClick: () => dlg.close() }), submit],
    });
  };

  const openLabelDialog = () => {
    const dErr = errorSlot();
    const lNameIn = el('input', { type: 'text', class: 'k-input', placeholder: 'VIP' });
    let dlg;
    const submit = button({
      label: bt('pg.addLabel'),
      variant: 'main',
      onClick: async () => {
        dErr.clear();
        try {
          await graph.post(`/${page.id}/custom_labels`, { page_label_name: lNameIn.value.trim() }, pageTok);
          toastOk(bt('common.created'));
          dlg.close();
          void load();
        } catch (e) { dErr.show(e); }
      },
    });
    dlg = dialog({
      title: bt('pg.addLabel'),
      body: el('div', { class: 'bm-form' }, dErr.el, fieldRow(bt('pg.labelName'), lNameIn)),
      footer: [button({ label: bt('common.cancel'), onClick: () => dlg.close() }), submit],
    });
  };

  const load = async () => {
    try {
      const [pers, lbls] = await Promise.all([
        graph.get(`/${page.id}/personas`, undefined, pageTok),
        graph.get(`/${page.id}/custom_labels`, undefined, pageTok),
      ]);
      clear(personasHost);
      const pRows = pers?.data || [];
      personasHost.appendChild(pRows.length > 0 ? table({
        columns: [{ label: bt('common.name'), render: (r) => el('span', { class: 'bm-cell-title' }, r.name || '—') }],
        rows: pRows,
        onRowClick: (r) => sheet({ title: r.name || 'Persona', body: keyValue([{ key: bt('common.id'), value: r.id, copy: true }]) }),
      }) : emptyState({ message: bt('common.empty') }));

      clear(labelsHost);
      const lRows = lbls?.data || [];
      labelsHost.appendChild(lRows.length > 0 ? table({
        columns: [{ label: bt('common.name'), render: (r) => el('span', { class: 'bm-cell-title' }, r.page_label_name || '—') }],
        rows: lRows,
        onRowClick: (r) => sheet({ title: r.page_label_name || 'Label', body: keyValue([{ key: bt('common.id'), value: r.id, copy: true }]) }),
      }) : emptyState({ message: bt('common.empty') }));
    } catch (e) { err.show(e); }
  };
  void load();

  return el('div', { class: 'bm-stack' },
    err.el,
    section('Personas', personasHost, button({ label: bt('pg.addPersona'), size: 'sm', onClick: openPersonaDialog })),
    section('Labels', labelsHost, button({ label: bt('pg.addLabel'), size: 'sm', onClick: openLabelDialog })),
  );
}

export function renderPageHandover(ctx, page, pageTok) {
  const err = errorSlot();
  const customers = (ctx.objects || []).filter((o) => o.type === 'User');
  const apps = ctx.apps || [];
  const recSel = el('select', { class: 'k-select' },
    customers.map((u) => el('option', { value: u.id }, u.fields?.name || u.id)),
  );
  const appSel = el('select', { class: 'k-select' },
    apps.map((a) => el('option', { value: a.id }, a.name)),
  );
  const ownerVal = el('span', { class: 'k-mono' }, '—');
  const convHost = el('div', {});

  const refreshOwner = async () => {
    if (!recSel.value) return;
    err.clear();
    try {
      const res = await graph.get(`/${page.id}/thread_owner`, { recipient: recSel.value }, pageTok);
      const owner = res?.data?.[0]?.thread_owner;
      clear(ownerVal);
      ownerVal.appendChild(owner?.app_id ? copyValue(owner.app_id) : document.createTextNode(bt('common.none')));
    } catch (e) { err.show(e); }
  };
  recSel.addEventListener('change', () => void refreshOwner());

  const loadConvs = async () => {
    try {
      const res = await graph.get(`/${page.id}/conversations`, { fields: 'id,updated_time,is_owner,participants' }, pageTok);
      const rows = res?.data || [];
      clear(convHost);
      convHost.appendChild(rows.length > 0 ? table({
        columns: [
          { label: bt('pg.owner'), render: (r) => el('span', {}, r.is_owner ? 'This app' : 'Other app') },
          { label: 'Participants', align: 'right', render: (r) => el('span', { class: 'k-muted' }, (r.participants?.data || []).map((p) => p.name || p.id).join(', ')) },
        ],
        rows,
        onRowClick: (r) => sheet({
          title: bt('pg.conversations'),
          body: keyValue([
            { key: bt('common.id'), value: r.id, copy: true },
            { key: bt('pg.owner'), value: r.is_owner ? 'This app' : 'Other app' },
          ]),
        }),
      }) : emptyState({ message: bt('common.empty') }));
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
      keyValue([{ key: bt('pg.owner'), value: ownerVal }]),
      el('div', { class: 'bm-btn-row' },
        button({ label: bt('pg.pass'), variant: 'main', onClick: () => void act('pass_thread_control', { recipient: { id: recSel.value }, target_app_id: appSel.value }) }),
        button({ label: bt('pg.take'), onClick: () => void act('take_thread_control', { recipient: { id: recSel.value } }) }),
        button({ label: bt('pg.release'), onClick: () => void act('release_thread_control', { recipient: { id: recSel.value } }) }),
      ),
    ]),
    section(bt('pg.conversations'), convHost),
  );
}
