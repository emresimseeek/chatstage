// Templates list view: search, single Filter popover with removable chips, more menu, table + right detail panel.
import { clear, el } from '../../lib/dom.js';
import { t } from '../../i18n/index.js';
import { icon } from '../../components/icons.js';
import { button, emptyState, iconButton, openMenu, panel, searchBox, select, table } from '../../components/kit.js';
import { statusInline } from './helpers.js';
import { formatShortDate, waLabel, waLanguageLabel, waQualityLabel } from './labels.js';
import { attachPopover } from './pickers.js';
import { renderTemplateDetailPanel } from './template-actions.js';

export function renderTemplatesList({
  wabaId, templates, statsMap, autoApprove, selectedId, onSelectDetail,
  onToggleAuto, onNew, onLibrary, onEdit, onAddLang, onSend, onReload,
}) {
  let q = '';
  let statusFilter = '';
  let catFilter = '';
  let langFilter = '';
  let qualFilter = '';
  let curSelectedId = selectedId || '';
  let localAuto = Boolean(autoApprove);

  const root = el('div', { class: `wa-tpl-split${curSelectedId ? ' has-detail' : ''}` });
  const listPanel = panel({ className: 'wa-tpl-list-panel' });
  const detailHost = el('div', { style: { display: curSelectedId ? 'flex' : 'none', minWidth: 0, minHeight: 0 } });
  root.append(listPanel, detailHost);

  const toolbar = el('div', { class: 'wa-toolbar' });
  const chipsBar = el('div', { class: 'wa-filter-chips', hidden: true });
  const tableHost = el('div', { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' } });
  listPanel.append(toolbar, chipsBar, tableHost);

  const allLangs = [...new Set(templates.map((x) => x.language).filter(Boolean))].sort();
  const statuses = ['APPROVED', 'PENDING', 'REJECTED', 'PAUSED', 'DISABLED', 'IN_APPEAL'];
  const cats = ['UTILITY', 'MARKETING', 'AUTHENTICATION'];
  const quals = ['GREEN', 'YELLOW', 'RED', 'UNKNOWN'];

  const activeFilters = () => {
    const out = [];
    if (statusFilter) out.push({ key: 'status', label: waLabel(statusFilter), clear: () => { statusFilter = ''; } });
    if (catFilter) out.push({ key: 'cat', label: waLabel(catFilter), clear: () => { catFilter = ''; } });
    if (langFilter) out.push({ key: 'lang', label: `${waLanguageLabel(langFilter)} (${langFilter})`, clear: () => { langFilter = ''; } });
    if (qualFilter) out.push({ key: 'qual', label: waQualityLabel(qualFilter), clear: () => { qualFilter = ''; } });
    return out;
  };

  const search = searchBox({
    placeholder: t('wa.tpl.search'),
    onInput: (val) => { q = val.trim().toLowerCase(); drawChips(); drawTable(); },
  });

  const filterBtn = button({
    label: t('wa.tpl.filter'),
    variant: 'quiet',
    onClick: (ev) => {
      ev.stopPropagation();
      attachPopover(filterBtn, () => el('div', { class: 'wa-filter-pop' },
        el('div', { class: 'k-field' },
          el('label', { class: 'k-label' }, t('wa.tpl.col.status')),
          select({
            value: statusFilter,
            options: [{ value: '', label: t('wa.tpl.allStatuses') }, ...statuses.map((s) => ({ value: s, label: waLabel(s) }))],
            onChange: (e) => { statusFilter = e.target.value; drawChips(); drawTable(); },
          }),
        ),
        el('div', { class: 'k-field' },
          el('label', { class: 'k-label' }, t('wa.tpl.col.category')),
          select({
            value: catFilter,
            options: [{ value: '', label: t('wa.tpl.allCategories') }, ...cats.map((c) => ({ value: c, label: waLabel(c) }))],
            onChange: (e) => { catFilter = e.target.value; drawChips(); drawTable(); },
          }),
        ),
        el('div', { class: 'k-field' },
          el('label', { class: 'k-label' }, t('wa.tpl.col.langs')),
          select({
            value: langFilter,
            options: [{ value: '', label: t('wa.tpl.allLangs') }, ...allLangs.map((l) => ({ value: l, label: `${waLanguageLabel(l)} (${l})` }))],
            onChange: (e) => { langFilter = e.target.value; drawChips(); drawTable(); },
          }),
        ),
        el('div', { class: 'k-field' },
          el('label', { class: 'k-label' }, t('wa.tpl.col.quality')),
          select({
            value: qualFilter,
            options: [{ value: '', label: t('wa.tpl.allQualities') }, ...quals.map((qVal) => ({ value: qVal, label: waQualityLabel(qVal) }))],
            onChange: (e) => { qualFilter = e.target.value; drawChips(); drawTable(); },
          }),
        ),
      ));
    },
  });

  const moreBtn = iconButton({
    icon: icon.dots(18),
    label: t('wa.tpl.moreActions'),
    onClick: (ev) => {
      ev.stopPropagation();
      openMenu(moreBtn, [
        { label: t('wa.tpl.library'), onSelect: onLibrary },
        { type: 'sep' },
        {
          label: t('wa.tpl.autoApprove'),
          icon: localAuto ? icon.check(15) : null,
          meta: localAuto ? 'On' : 'Off',
          onSelect: () => {
            localAuto = !localAuto;
            void onToggleAuto(localAuto);
          },
        },
      ]);
    },
  });

  toolbar.append(
    search.el,
    filterBtn,
    el('div', { class: 'wa-toolbar-spacer' }),
    el('div', { class: 'wa-toolbar-actions' },
      moreBtn,
      button({ label: t('wa.tpl.new'), variant: 'main', icon: icon.plus(15), onClick: onNew }),
    ),
  );

  function clearAllFilters() {
    statusFilter = ''; catFilter = ''; langFilter = ''; qualFilter = '';
    q = '';
    search.input.value = '';
    drawChips();
    drawTable();
  }

  function drawChips() {
    clear(chipsBar);
    const items = activeFilters();
    chipsBar.hidden = items.length === 0;
    if (items.length === 0) return;
    for (const item of items) {
      chipsBar.appendChild(el('span', { class: 'wa-filter-chip' },
        item.label,
        el('button', {
          type: 'button',
          class: 'wa-filter-chip-x',
          'aria-label': `${t('chat.close')} ${item.label}`,
          onClick: () => { item.clear(); drawChips(); drawTable(); },
        }, icon.close(12)),
      ));
    }
    if (items.length > 1) {
      chipsBar.appendChild(el('button', { type: 'button', class: 'wa-filter-clear', onClick: clearAllFilters }, t('wa.tpl.clearFilters')));
    }
  }

  function groupRows() {
    const filtered = templates.filter((tpl) => {
      if (statusFilter && tpl.status !== statusFilter) return false;
      if (catFilter && tpl.category !== catFilter) return false;
      if (langFilter && tpl.language !== langFilter) return false;
      if (qualFilter && (tpl.quality_score?.score || 'UNKNOWN') !== qualFilter) return false;
      if (q) {
        const body = (tpl.components || []).find((c) => String(c.type).toUpperCase() === 'BODY')?.text || '';
        if (!`${tpl.name} ${body} ${tpl.language}`.toLowerCase().includes(q)) return false;
      }
      return true;
    });
    const byName = new Map();
    for (const tpl of filtered) {
      const arr = byName.get(tpl.name) || [];
      arr.push(tpl);
      byName.set(tpl.name, arr);
    }
    return [...byName.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, list]) => {
      let sent = 0; let read = 0; let lastTs = 0;
      for (const item of list) {
        const st = statsMap.get(item.id);
        if (st) { sent += st.sent; read += st.read; }
        const ts = Number(item.last_updated_time || 0);
        if (ts > lastTs) lastTs = ts;
      }
      const primary = list.find((x) => x.id === curSelectedId) || list[0];
      return { id: primary.id, name, list, primary, sent, read, lastTs };
    });
  }

  function openDetail(tpl) {
    curSelectedId = tpl ? tpl.id : '';
    onSelectDetail?.(tpl || null);
    root.classList.toggle('has-detail', Boolean(curSelectedId));
    detailHost.style.display = curSelectedId ? 'flex' : 'none';
    drawDetail();
    drawTable();
  }

  function drawDetail() {
    clear(detailHost);
    if (!curSelectedId) return;
    const tpl = templates.find((x) => x.id === curSelectedId);
    if (!tpl) {
      curSelectedId = '';
      root.classList.remove('has-detail');
      detailHost.style.display = 'none';
      return;
    }
    const siblings = templates.filter((x) => x.name === tpl.name);
    detailHost.appendChild(renderTemplateDetailPanel({
      wabaId,
      template: tpl,
      siblings,
      stats: statsMap.get(tpl.id),
      onSelectLang: (other) => openDetail(other),
      onClose: () => openDetail(null),
      onSend: () => onSend(tpl),
      onEdit: () => onEdit(tpl),
      onAddLang: () => onAddLang(tpl),
      onChanged: () => onReload(),
      onDeleted: () => { curSelectedId = ''; onSelectDetail?.(null); return onReload(); },
    }));
  }

  function drawTable() {
    clear(tableHost);
    const rows = groupRows();
    if (templates.length === 0) {
      tableHost.appendChild(emptyState({
        message: t('wa.tpl.noTemplates'),
        action: button({ label: t('wa.tpl.new'), variant: 'main', onClick: onNew }),
      }));
      return;
    }
    if (rows.length === 0) {
      tableHost.appendChild(emptyState({
        message: t('wa.tpl.empty'),
        action: button({ label: t('wa.tpl.clearFilters'), variant: 'quiet', onClick: clearAllFilters }),
      }));
      return;
    }

    const columns = [
      {
        label: t('wa.tpl.col.name'),
        render: (r) => el('div', { style: { minWidth: 0 } },
          el('div', { class: 'wa-tpl-cell-name' }, r.name),
          el('div', { class: 'wa-tpl-cell-lang' }, r.list.map((x) => `${waLanguageLabel(x.language)} (${x.language})`).join(' · ')),
        ),
      },
      { label: t('wa.tpl.col.category'), render: (r) => waLabel(r.primary.category) },
      { label: t('wa.tpl.col.status'), render: (r) => statusInline(r.primary.status, waLabel(r.primary.status)) },
      { label: t('wa.tpl.col.sent'), align: 'right', render: (r) => el('span', { class: 'k-num' }, String(r.sent)) },
      { label: t('wa.tpl.col.read'), align: 'right', render: (r) => el('span', { class: 'k-num' }, String(r.read)) },
      { label: t('wa.tpl.col.changed'), align: 'right', render: (r) => el('span', { class: 'k-muted k-num' }, formatShortDate(r.lastTs)) },
    ];

    tableHost.appendChild(table({
      columns,
      rows,
      selectedId: curSelectedId,
      rowId: (r) => r.id,
      onRowClick: (r) => openDetail(r.primary),
    }));
  }

  drawChips();
  drawTable();
  drawDetail();
  return root;
}
