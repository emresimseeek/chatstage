// Pixels / Datasets manager: list (no ID col), dialog for New pixel, side sheet for detail & events.
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { graph } from '../../lib/graph.js';
import { getLang } from '../../i18n/index.js';
import { icon } from '../../components/icons.js';
import { button, dialog, emptyState, head, keyValue, sheet, table } from '../../components/kit.js';
import { bt, enumLabel } from './text.js';
import { confirmDelete, ctrlReq, errorSlot, fieldRow, rowMoreButton, section, statusCell, toastOk } from './ui.js';

function openCreatePixelDialog(ctx) {
  const err = errorSlot();
  const nameIn = el('input', { type: 'text', class: 'k-input', placeholder: 'Storefront Pixel' });
  let dlg;
  const submit = button({
    label: bt('common.create'),
    variant: 'main',
    onClick: async () => {
      err.clear();
      try {
        await ctrlReq('POST', '/_sim/business/assets/pixels', { name: nameIn.value.trim(), business_id: ctx.portfolios?.[0]?.id });
        toastOk(bt('common.created'));
        dlg.close();
        await ctx.reload();
      } catch (e) { err.show(e); }
    },
  });
  dlg = dialog({
    title: bt('px.new'),
    body: el('div', { class: 'bm-form' }, err.el, fieldRow(bt('common.name'), nameIn)),
    footer: [button({ label: bt('common.cancel'), onClick: () => dlg.close() }), submit],
  });
}

function openPixelSheet(ctx, pixel) {
  const pixelId = pixel.id;
  const err = errorSlot();
  const nameIn = el('input', { type: 'text', class: 'k-input', value: pixel.fields?.name || '' });
  const evNameIn = el('input', { type: 'text', class: 'k-input k-mono', value: 'Purchase' });
  const valIn = el('input', { type: 'number', class: 'k-input k-num', value: '49.90' });
  const listHost = el('div', {});

  const loadEvents = async () => {
    try {
      const res = await ctrlReq('GET', `/_sim/conversions/events?pixel_id=${encodeURIComponent(pixelId)}&limit=50`);
      const rows = res?.data || [];
      clear(listHost);
      listHost.appendChild(rows.length > 0 ? table({
        columns: [
          { label: 'Time', render: (e) => el('span', { class: 'k-num k-muted' }, formatDateTime(e.received_at, getLang())) },
          { label: bt('px.eventName'), render: (e) => el('span', { class: 'k-mono' }, e.event_name) },
          { label: bt('px.verdict'), render: (e) => statusCell(e.verdict === 'accepted' ? 'ok' : e.verdict === 'duplicate' ? 'warn' : 'bad', enumLabel('verdict', e.verdict)) },
          { label: bt('px.value'), align: 'right', render: (e) => el('span', { class: 'k-num' }, e.value !== undefined ? `${e.value} ${e.currency || ''}` : '—') },
        ],
        rows,
      }) : el('span', { class: 'k-muted' }, bt('common.empty')));
    } catch (e) { err.show(e); }
  };
  void loadEvents();

  let sh;
  const delBtn = button({
    label: bt('common.delete'),
    variant: 'danger',
    onClick: () => confirmDelete(pixel.fields?.name || pixelId, bt('px.deleteWarn', { name: pixel.fields?.name || pixelId }), async () => {
      await ctrlReq('DELETE', `/_sim/business/assets/pixels/${encodeURIComponent(pixelId)}`);
      toastOk(bt('common.deleted'));
      sh.close();
      await ctx.reload();
    }),
  });
  const saveBtn = button({
    label: bt('common.save'),
    variant: 'main',
    onClick: async () => {
      err.clear();
      try {
        await ctrlReq('POST', `/_sim/business/assets/pixels/${encodeURIComponent(pixelId)}`, { name: nameIn.value.trim() });
        toastOk(bt('common.saved'));
        await ctx.reload();
      } catch (e) { err.show(e); }
    },
  });

  sh = sheet({
    title: pixel.fields?.name || pixelId,
    body: el('div', { class: 'bm-stack' },
      err.el,
      keyValue([{ key: bt('common.id'), value: pixelId, copy: true }]),
      fieldRow(bt('common.name'), nameIn),
      section(bt('px.sendTest'), [
        el('div', { class: 'bm-grid-2' }, fieldRow(bt('px.eventName'), evNameIn), fieldRow(bt('px.value'), valIn)),
        el('div', { class: 'bm-btn-row' }, button({
          label: bt('px.sendTest'),
          onClick: async () => {
            err.clear();
            try {
              await graph.post(`/${pixelId}/events`, {
                data: [{
                  event_name: evNameIn.value.trim() || 'Purchase',
                  event_time: Math.floor(Date.now() / 1000),
                  action_source: 'website',
                  user_data: { external_id: ['sim_user_1'] },
                  custom_data: { value: Number(valIn.value) || 10, currency: 'USD' },
                }],
              });
              toastOk(bt('common.created'));
              void loadEvents();
            } catch (e) { err.show(e); }
          },
        })),
      ]),
      section(bt('px.events'), listHost),
    ),
    footer: [delBtn, saveBtn],
  });
}

export function renderPixelsPage(ctx, pixelId = '') {
  const pixels = (ctx.objects || []).filter((o) => o.type === 'AdsPixel');
  if (pixelId) {
    const found = pixels.find((p) => p.id === pixelId);
    if (found) setTimeout(() => openPixelSheet(ctx, found), 0);
  }
  const newBtn = button({ label: bt('px.new'), variant: 'main', onClick: () => openCreatePixelDialog(ctx) });
  const cols = [
    { label: bt('common.name'), render: (p) => el('span', { class: 'bm-cell-title' }, p.fields?.name || p.id) },
    {
      label: '',
      align: 'right',
      render: (p) => rowMoreButton([
        { icon: icon.edit(15), label: bt('common.open'), onSelect: () => openPixelSheet(ctx, p) },
        { type: 'sep' },
        {
          icon: icon.trash(15),
          label: bt('common.delete'),
          danger: true,
          onSelect: () => confirmDelete(p.fields?.name || p.id, bt('px.deleteWarn', { name: p.fields?.name || p.id }), async () => {
            await ctrlReq('DELETE', `/_sim/business/assets/pixels/${encodeURIComponent(p.id)}`);
            toastOk(bt('common.deleted'));
            await ctx.reload();
          }),
        },
      ]),
    },
  ];
  return [
    head({ title: bt('px.title'), ruled: true, actions: pixels.length > 0 ? [newBtn] : [] }),
    pixels.length > 0
      ? table({ columns: cols, rows: pixels, onRowClick: (p) => openPixelSheet(ctx, p) })
      : emptyState({ message: bt('px.empty'), action: newBtn }),
  ];
}
