// Pixels / Datasets manager using Graph API + conversions control API.
import { clear, el } from '../../lib/dom.js';
import { formatDateTime } from '../../lib/format.js';
import { graph } from '../../lib/graph.js';
import { getLang } from '../../i18n/index.js';
import { copyableId, statusPill } from '../../components/controls.js';
import { bt, enumLabel } from './text.js';
import { confirmDelete, ctrlReq, errorSlot, makeDataTable, pageHead, section, toastOk } from './ui.js';

function getAdAccount(ctx) {
  const accounts = (ctx.objects || []).filter((o) => o.type === 'AdAccount');
  return accounts.find((a) => a.id === ctx.activeAdAccountId) || accounts[0] || null;
}

export function renderPixelsPage(ctx, pixelId = '') {
  const act = getAdAccount(ctx);
  if (pixelId) return renderPixelDetail(ctx, pixelId);
  const pixels = (ctx.objects || []).filter((o) => o.type === 'AdsPixel');
  const err = errorSlot();
  const nameIn = el('input', { type: 'text', class: 'input', placeholder: 'Storefront Pixel' });

  const cols = [
    { label: bt('common.name'), render: (p) => el('span', { class: 'bm-cell-title' }, p.fields?.name || p.id) },
    { label: bt('common.id'), render: (p) => copyableId(p.id) },
    { label: bt('common.actions'), num: true, render: (p) => el('button', {
      type: 'button',
      class: 'btn btn-danger btn-sm',
      onClick: (ev) => {
        ev.stopPropagation();
        confirmDelete(p.fields?.name || p.id, bt('px.deleteWarn', { name: p.fields?.name || p.id }), async () => {
          await ctrlReq('DELETE', `/_sim/business/assets/pixels/${encodeURIComponent(p.id)}`);
          toastOk(bt('common.deleted'));
          await ctx.reload();
        });
      },
    }, bt('common.delete')) },
  ];

  return el('div', { class: 'bm-page' },
    pageHead(bt('px.title'), act ? copyableId(act.id) : null),
    err.el,
    section(bt('px.new'), el('div', { class: 'bm-inline-row' }, nameIn, el('button', {
      type: 'button',
      class: 'btn btn-primary btn-sm',
      onClick: async () => {
        err.clear();
        try {
          await ctrlReq('POST', '/_sim/business/assets/pixels', { name: nameIn.value.trim(), business_id: ctx.portfolios?.[0]?.id });
          nameIn.value = '';
          toastOk(bt('common.created'));
          await ctx.reload();
        } catch (e) { err.show(e); }
      },
    }, bt('px.new')))),
    pixels.length ? makeDataTable(cols, pixels, (p) => ctx.go(`pixels/${p.id}`)) : el('div', { class: 'empty-state' }, bt('px.empty')),
  );
}

function renderPixelDetail(ctx, pixelId) {
  const err = errorSlot();
  const px = (ctx.objects || []).find((o) => o.type === 'AdsPixel' && o.id === pixelId);
  const nameIn = el('input', { type: 'text', class: 'input', value: px?.fields?.name || '' });
  const evNameIn = el('input', { type: 'text', class: 'input mono', value: 'Purchase' });
  const valIn = el('input', { type: 'number', class: 'input tabular', value: '49.90' });
  const listHost = el('div', {});

  const load = async () => {
    try {
      const res = await ctrlReq('GET', `/_sim/conversions/events?pixel_id=${encodeURIComponent(pixelId)}&limit=50`);
      const rows = res?.data || [];
      clear(listHost);
      listHost.appendChild(rows.length ? makeDataTable([
        { label: 'Time', render: (e) => el('span', { class: 'tabular bm-xs' }, formatDateTime(e.received_at, getLang())) },
        { label: bt('px.eventName'), render: (e) => el('span', { class: 'mono' }, e.event_name) },
        { label: bt('px.source'), render: (e) => el('span', { class: 'muted bm-xs' }, e.action_source) },
        { label: bt('px.verdict'), render: (e) => statusPill(e.verdict === 'accepted' ? 'ACTIVE' : e.verdict === 'duplicate' ? 'PENDING' : 'FAILED', enumLabel('verdict', e.verdict), { hideWhenOk: false }) },
        { label: bt('px.value'), num: true, render: (e) => el('span', { class: 'tabular' }, e.value !== undefined ? `${e.value} ${e.currency || ''}` : '—') },
      ], rows) : el('div', { class: 'inline-hint' }, bt('common.empty')));
    } catch (e) { err.show(e); }
  };
  void load();

  return el('div', { class: 'bm-page' },
    pageHead(px?.fields?.name || pixelId, copyableId(pixelId), [
      el('button', { type: 'button', class: 'btn', onClick: () => ctx.go('pixels') }, bt('common.back')),
    ]),
    err.el,
    el('div', { class: 'bm-stack' },
      section(bt('common.edit'), el('div', { class: 'bm-inline-row' }, nameIn, el('button', {
        type: 'button',
        class: 'btn btn-primary btn-sm',
        onClick: async () => {
          await ctrlReq('POST', `/_sim/business/assets/pixels/${encodeURIComponent(pixelId)}`, { name: nameIn.value.trim() });
          toastOk(bt('common.saved'));
          await ctx.reload();
        },
      }, bt('common.save')))),
      section(bt('px.sendTest'), el('div', { class: 'bm-inline-row' },
        evNameIn, valIn,
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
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
              void load();
            } catch (e) { err.show(e); }
          },
        }, bt('px.sendTest')),
      )),
      section(bt('px.events'), listHost),
    ),
  );
}
