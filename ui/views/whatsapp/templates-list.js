// Templates list page: status & quality columns, last changed, separate stat columns, row menu.
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { graphErrorBox, toggleSwitch } from '../../components/controls.js';
import { showToast } from '../../components/modals.js';
import { openConfirmModal, waCtrl } from './helpers.js';
import {
  formatShortDate,
  waLabel,
  waLanguageLabel,
  waQualityLabel,
  waQualityTone,
  waStatusTone,
} from './labels.js';
import { openRowMenu } from './pickers.js';

function statusBadge(value) {
  const tone = waStatusTone(value);
  const label = waLabel(value);
  if (!tone) return el('span', { class: 'status-quiet' }, label);
  return el('span', { class: `pill ${tone}` }, label);
}

function qualityBadge(score, status) {
  const s = score || 'UNKNOWN';
  if (s === 'UNKNOWN' && status && status !== 'APPROVED') {
    return el('span', { class: 'muted' }, '—');
  }
  const tone = waQualityTone(s);
  const label = waQualityLabel(s);
  if (!tone) return el('span', { class: 'status-quiet' }, label);
  return el('span', { class: `pill ${tone}` }, label);
}

export function renderTemplatesList({
  wabaId, templates, statsMap, autoApprove, onToggleAuto,
  onNew, onLibrary, onEdit, onAddLang, onSend, onReview, onReload,
}) {
  const root = el('div', { class: 'wa-list-view' });
  const filterBar = el('div', { class: 'wa-filter-bar' });
  const errHost = el('div', { class: 'wa-err-slot', hidden: true });
  const tableWrap = el('div', { class: 'wa-table-wrap' });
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

  const makeFilterSel = (allLabel, opts, labelFn, onSet) => {
    const sel = el('select', { class: 'select', onChange: () => { onSet(sel.value); draw(); } },
      el('option', { value: '' }, allLabel),
      ...opts.map((o) => el('option', { value: o }, labelFn ? labelFn(o) : o)),
    );
    return sel;
  };

  const searchIn = el('input', {
    type: 'search', class: 'input', placeholder: t('wa.tpl.search'),
    onInput: () => { q = searchIn.value.trim().toLowerCase(); draw(); },
  });

  filterBar.append(
    searchIn,
    makeFilterSel(t('wa.tpl.allStatuses'), statuses, waLabel, (v) => { statusFilter = v; }),
    makeFilterSel(t('wa.tpl.allCategories'), cats, waLabel, (v) => { catFilter = v; }),
    makeFilterSel(t('wa.tpl.allLangs'), allLangs, (c) => `${waLanguageLabel(c)} (${c})`, (v) => { langFilter = v; }),
    makeFilterSel(t('wa.tpl.allQualities'), quals, waQualityLabel, (v) => { qualFilter = v; }),
    el('div', { class: 'wa-filter-spacer' }),
    el('label', { class: 'check-row wa-auto-toggle' },
      toggleSwitch(Boolean(autoApprove), onToggleAuto, t('wa.tpl.autoApprove')),
      el('span', {}, t('wa.tpl.autoApprove')),
    ),
    el('button', { type: 'button', class: 'btn btn-sm', onClick: onLibrary }, t('wa.tpl.library')),
    el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: onNew }, t('wa.tpl.new')),
  );

  function showErr(err) {
    clear(errHost);
    errHost.hidden = !err;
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

  function renderStatusCell(list) {
    const uniq = [...new Set(list.map((x) => x.status))];
    if (uniq.length === 1) return statusBadge(uniq[0]);
    return el('div', { class: 'wa-cell-stack' }, list.map((tpl) =>
      el('div', { class: 'wa-cell-line' },
        el('span', { class: 'muted mono', style: { fontSize: '11px' } }, tpl.language),
        statusBadge(tpl.status),
      ),
    ));
  }

  function renderQualityCell(list) {
    const keyOf = (x) => {
      const s = x.quality_score?.score || 'UNKNOWN';
      return s === 'UNKNOWN' && x.status !== 'APPROVED' ? 'NONE' : s;
    };
    const uniq = [...new Set(list.map(keyOf))];
    if (uniq.length === 1) return qualityBadge(list[0].quality_score?.score || 'UNKNOWN', list[0].status);
    return el('div', { class: 'wa-cell-stack' }, list.map((tpl) =>
      el('div', { class: 'wa-cell-line' },
        el('span', { class: 'muted mono', style: { fontSize: '11px' } }, tpl.language),
        qualityBadge(tpl.quality_score?.score || 'UNKNOWN', tpl.status),
      ),
    ));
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
      let sent = 0; let delivered = 0; let read = 0; let clicked = 0; let lastTs = 0;
      for (const item of list) {
        const st = statsMap.get(item.id);
        if (st) { sent += st.sent; delivered += st.delivered; read += st.read; clicked += st.clicked; }
        const ts = Number(item.last_updated_time || 0);
        if (ts > lastTs) lastTs = ts;
      }

      const langChips = list.map((tpl) => el('button', {
        type: 'button',
        class: `wa-lang-chip${waStatusTone(tpl.status) ? ` ${waStatusTone(tpl.status)}` : ''}`,
        title: `${waLanguageLabel(tpl.language)} (${tpl.language}): ${waLabel(tpl.status)}`,
        onClick: (ev) => { ev.stopPropagation(); onReview(tpl); },
      }, tpl.language));

      const reviewTarget = list.find((x) => x.status === 'PENDING' || x.status === 'IN_APPEAL') || null;
      const needsReview = Boolean(reviewTarget);
      const moreBtn = el('button', {
        type: 'button', class: 'btn btn-sm wa-more-btn', 'aria-label': t('wa.tpl.moreActions'),
        title: t('wa.tpl.moreActions'),
        onClick: (ev) => {
          ev.stopPropagation();
          openRowMenu(moreBtn, [
            ...(needsReview ? [{ label: t('wa.tpl.review'), onClick: () => onReview(reviewTarget) }] : []),
            { label: t('ads.edit'), onClick: () => onEdit(primary) },
            { label: t('wa.tpl.addLang'), onClick: () => onAddLang(primary) },
            {
              label: t('wa.tpl.duplicate'),
              onClick: async () => {
                showErr(null);
                try {
                  await waCtrl.duplicateTemplate(primary.id, { name: `${primary.name}_copy` });
                  showToast(t('wa.saved.tplDuplicated'), 'ok');
                  await onReload();
                } catch (err) { showErr(err); }
              },
            },
            {
              label: list.length > 1 ? t('wa.tpl.deleteAll') : t('chat.delete'),
              danger: true,
              onClick: () => openConfirmModal({
                title: list.length > 1 ? t('wa.tpl.deleteAll') : t('wa.tpl.deleteOne'),
                body: list.length > 1
                  ? t('wa.tpl.deleteAllWarn', { name, count: list.length })
                  : t('wa.tpl.deleteOneWarn', { name, lang: primary.language }),
                danger: true,
                onConfirm: async () => {
                  try {
                    const q = list.length > 1 ? { name } : { name, hsm_id: primary.id };
                    await graph.del(`/${wabaId}/message_templates`, q);
                    showToast(t('wa.deleted.tpl'), 'ok');
                    await onReload();
                  } catch (err) { showErr(err); }
                },
              }),
            },
          ]);
        },
      }, '⋯');

      const tr = el('tr', { class: 'clickable', onClick: () => onReview(primary) },
        el('td', {}, el('span', { class: 'wa-tpl-name' }, name)),
        el('td', {}, el('span', { class: 'status-quiet' }, waLabel(primary.category))),
        el('td', {}, renderStatusCell(list)),
        el('td', {}, renderQualityCell(list)),
        el('td', {}, el('div', { class: 'wa-tpl-langs' }, langChips)),
        el('td', { class: 'muted tabular wa-nowrap' }, formatShortDate(lastTs)),
        el('td', { class: 'num tabular' }, String(sent)),
        el('td', { class: 'num tabular' }, String(delivered)),
        el('td', { class: 'num tabular' }, String(read)),
        el('td', { class: 'num tabular' }, String(clicked)),
        el('td', {}, el('div', { class: 'wa-row-actions', onClick: (ev) => ev.stopPropagation() },
          needsReview
            ? el('button', { type: 'button', class: 'btn btn-sm', onClick: () => onReview(reviewTarget) }, t('wa.tpl.review'))
            : el('button', { type: 'button', class: 'btn btn-sm', onClick: () => onSend(primary) }, t('wa.tpl.send')),
          moreBtn,
        )),
      );
      tbody.appendChild(tr);
    }
    tableWrap.appendChild(el('table', { class: 'wa-table' },
      el('thead', {}, el('tr', {},
        el('th', {}, t('wa.tpl.col.name')),
        el('th', {}, t('wa.tpl.col.category')),
        el('th', {}, t('wa.tpl.col.status')),
        el('th', {}, t('wa.tpl.col.quality')),
        el('th', {}, t('wa.tpl.col.langs')),
        el('th', {}, t('wa.tpl.col.changed')),
        el('th', { class: 'num' }, t('wa.tpl.col.sent')),
        el('th', { class: 'num' }, t('wa.tpl.col.delivered')),
        el('th', { class: 'num' }, t('wa.tpl.col.read')),
        el('th', { class: 'num' }, t('wa.tpl.col.clicked')),
        el('th', { style: { textAlign: 'right' } }, t('wa.tpl.col.actions')),
      )),
      tbody,
    ));
  }

  draw();
  return root;
}
