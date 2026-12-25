// Templates list page: search, filters (status, category, language, quality), one row per name with languages & stats.
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { graphErrorBox, statusPill, toggleSwitch } from '../../components/controls.js';
import { showToast } from '../../components/modals.js';
import { openConfirmModal, waCtrl } from './helpers.js';

export function renderTemplatesList({
  wabaId,
  templates,
  statsMap,
  autoApprove,
  onToggleAuto,
  onNew,
  onLibrary,
  onEdit,
  onAddLang,
  onSend,
  onReview,
  onReload,
}) {
  const root = el('div', { style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 } });
  const filterBar = el('div', { class: 'wa-filter-bar' });
  const tableWrap = el('div', { class: 'wa-table-wrap' });
  const errHost = el('div', { style: { padding: '0 16px' } });
  root.append(filterBar, errHost, tableWrap);

  let q = '';
  let statusFilter = '';
  let catFilter = '';
  let langFilter = '';
  let qualFilter = '';

  const allLangs = [...new Set(templates.map((x) => x.language).filter(Boolean))].sort();
  const statuses = ['APPROVED', 'PENDING', 'REJECTED', 'PAUSED', 'DISABLED', 'IN_APPEAL'];
  const cats = ['UTILITY', 'MARKETING', 'AUTHENTICATION'];
  const quals = ['GREEN', 'YELLOW', 'RED', 'UNKNOWN'];

  const makeFilterSel = (allLabel, opts, onSet) => {
    const sel = el('select', { class: 'select', onChange: () => { onSet(sel.value); draw(); } },
      el('option', { value: '' }, allLabel),
      ...opts.map((o) => el('option', { value: o }, o)),
    );
    return sel;
  };

  const searchIn = el('input', {
    type: 'search', class: 'input', placeholder: t('wa.tpl.search'),
    onInput: () => { q = searchIn.value.trim().toLowerCase(); draw(); },
  });

  filterBar.append(
    searchIn,
    makeFilterSel(t('wa.tpl.allStatuses'), statuses, (v) => { statusFilter = v; }),
    makeFilterSel(t('wa.tpl.allCategories'), cats, (v) => { catFilter = v; }),
    makeFilterSel(t('wa.tpl.allLangs'), allLangs, (v) => { langFilter = v; }),
    makeFilterSel(t('wa.tpl.allQualities'), quals, (v) => { qualFilter = v; }),
    el('div', { class: 'wa-filter-spacer' }),
    el('label', { class: 'check-row', style: { fontSize: '12px', color: 'var(--text-secondary)' } },
      toggleSwitch(Boolean(autoApprove), onToggleAuto, t('wa.tpl.autoApprove')),
      el('span', {}, t('wa.tpl.autoApprove')),
    ),
    el('button', { type: 'button', class: 'btn btn-sm', onClick: onLibrary }, t('wa.tpl.library')),
    el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: onNew }, t('wa.tpl.new')),
  );

  function showErr(err) {
    clear(errHost);
    if (err) errHost.appendChild(graphErrorBox(err));
  }

  function groupByName() {
    const filtered = templates.filter((tpl) => {
      if (statusFilter && tpl.status !== statusFilter) return false;
      if (catFilter && tpl.category !== catFilter) return false;
      if (langFilter && tpl.language !== langFilter) return false;
      if (qualFilter && (tpl.quality_score?.score || 'UNKNOWN') !== qualFilter) return false;
      if (q) {
        const body = (tpl.components || []).find((c) => String(c.type).toUpperCase() === 'BODY')?.text || '';
        if (!`${tpl.name} ${body}`.toLowerCase().includes(q)) return false;
      }
      return true;
    });
    const byName = new Map();
    for (const tpl of filtered) {
      const arr = byName.get(tpl.name) || [];
      arr.push(tpl);
      byName.set(tpl.name, arr);
    }
    return [...byName.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }

  function draw() {
    clear(tableWrap);
    const groups = groupByName();
    if (groups.length === 0) {
      tableWrap.appendChild(el('div', { class: 'empty-state' }, t('wa.tpl.empty')));
      return;
    }
    const tbody = el('tbody', {});
    for (const [name, list] of groups) {
      const primary = list[0];
      let sent = 0; let delivered = 0; let read = 0; let clicked = 0;
      for (const item of list) {
        const st = statsMap.get(item.id);
        if (st) { sent += st.sent; delivered += st.delivered; read += st.read; clicked += st.clicked; }
      }
      const langChips = list.map((tpl) => {
        const cls = tpl.status === 'REJECTED' || tpl.status === 'DISABLED'
          ? 'wa-lang-chip danger'
          : tpl.status === 'PENDING' || tpl.status === 'PAUSED'
            ? 'wa-lang-chip warn'
            : 'wa-lang-chip';
        return el('button', {
          type: 'button', class: cls, title: `${tpl.language}: ${tpl.status}`,
          onClick: (ev) => { ev.stopPropagation(); onReview(tpl); },
        }, tpl.language, tpl.status !== 'APPROVED' ? ` · ${tpl.status}` : '');
      });

      const tr = el('tr', { class: 'clickable', onClick: () => onReview(primary) },
        el('td', {},
          el('div', { class: 'wa-tpl-name' }, name),
          el('div', { class: 'muted', style: { fontSize: '11.5px' } }, primary.parameter_format || 'POSITIONAL'),
        ),
        el('td', {}, statusPill(primary.category === 'AUTHENTICATION' ? 'PENDING' : 'ACTIVE', primary.category)),
        el('td', {}, el('div', { class: 'wa-tpl-langs' }, langChips)),
        el('td', { class: 'num mono', style: { fontSize: '12px' } }, `${sent} / ${delivered} / ${read} / ${clicked}`),
        el('td', {}, el('div', { class: 'wa-row-actions', onClick: (ev) => ev.stopPropagation() },
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => onSend(primary) }, t('wa.tpl.send')),
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => onEdit(primary) }, t('ads.edit')),
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => onAddLang(primary) }, t('wa.tpl.addLang')),
          el('button', { type: 'button', class: 'btn btn-sm', onClick: async () => {
            showErr(null);
            try {
              await waCtrl.duplicateTemplate(primary.id, { name: `${primary.name}_copy` });
              showToast(t('wa.saved'), 'ok');
              await onReload();
            } catch (err) { showErr(err); }
          } }, t('wa.tpl.duplicate')),
          list.length > 1
            ? el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: () => openConfirmModal({
              title: t('wa.tpl.deleteAll'),
              body: t('wa.tpl.deleteAllWarn', { name, count: list.length }),
              danger: true,
              onConfirm: async () => {
                try {
                  await graph.del(`/${wabaId}/message_templates`, { name });
                  showToast(t('wa.deleted'), 'ok');
                  await onReload();
                } catch (err) { showErr(err); }
              },
            }) }, t('wa.tpl.deleteAll'))
            : el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: () => openConfirmModal({
              title: t('wa.tpl.deleteOne'),
              body: t('wa.tpl.deleteOneWarn', { name, lang: primary.language }),
              danger: true,
              onConfirm: async () => {
                try {
                  await graph.del(`/${wabaId}/message_templates`, { name, hsm_id: primary.id });
                  showToast(t('wa.deleted'), 'ok');
                  await onReload();
                } catch (err) { showErr(err); }
              },
            }) }, t('chat.delete')),
        )),
      );
      tbody.appendChild(tr);
    }
    tableWrap.appendChild(el('table', { class: 'wa-table' },
      el('thead', {}, el('tr', {},
        el('th', {}, t('wa.tpl.col.name')),
        el('th', {}, t('wa.tpl.col.category')),
        el('th', {}, t('wa.tpl.col.langs')),
        el('th', { class: 'num' }, t('wa.tpl.col.stats')),
        el('th', { style: { textAlign: 'right' } }, t('wa.tpl.col.actions')),
      )),
      tbody,
    ));
  }

  draw();
  return root;
}
