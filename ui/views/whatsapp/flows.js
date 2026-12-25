// WhatsApp Flows page: list, create, JSON editor with live checks, interactive preview, publish & deprecate.
import { clear, el } from '../../lib/dom.js';
import { getUserToken, graph } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { copyableId, foldableJson, graphErrorBox, statusPill } from '../../components/controls.js';
import { showToast } from '../../components/modals.js';
import { buildSelect, FLOW_CATEGORIES } from './helpers.js';

const DEFAULT_FLOW_JSON = JSON.stringify({
  version: '6.0',
  screens: [
    {
      id: 'WELCOME',
      title: 'Quick inquiry',
      layout: {
        type: 'SingleColumnLayout',
        children: [
          { type: 'TextHeading', text: 'How can we help?' },
          { type: 'TextInput', name: 'customer_name', label: 'Your name', required: true },
          { type: 'Footer', label: 'Submit', 'on-click-action': { name: 'complete', payload: {} } },
        ],
      },
    },
  ],
}, null, 2);

function checkFlowJson(raw) {
  const errors = [];
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : 'Invalid JSON');
    return { parsed: null, errors };
  }
  if (!parsed || typeof parsed !== 'object') errors.push('Root must be a JSON object.');
  if (!parsed?.version) errors.push('Missing "version".');
  if (!Array.isArray(parsed?.screens) || parsed.screens.length === 0) {
    errors.push('"screens" must be a non-empty array.');
  } else {
    parsed.screens.forEach((s, i) => {
      if (!s?.id) errors.push(`screens[${i}] missing "id".`);
      if (!s?.layout?.children) errors.push(`screens[${i}] missing "layout.children".`);
    });
  }
  return { parsed, errors };
}

function renderFlowPreview(parsed) {
  if (!parsed || !Array.isArray(parsed.screens) || parsed.screens.length === 0) {
    return el('div', { class: 'empty-state' }, '—');
  }
  const scr = parsed.screens[0];
  const children = Array.isArray(scr.layout?.children) ? scr.layout.children : [];
  return el('div', { class: 'wa-flow-preview' },
    el('div', { class: 'wa-flow-screen-title' }, scr.title || scr.id || 'Screen 1'),
    ...children.map((ch) => {
      if (ch.type === 'TextHeading' || ch.type === 'TextSubheading') {
        return el('strong', { style: { fontSize: ch.type === 'TextHeading' ? '15px' : '13px' } }, ch.text || '');
      }
      if (ch.type === 'TextBody' || ch.type === 'TextCaption') {
        return el('div', { class: ch.type === 'TextCaption' ? 'muted' : '', style: { fontSize: '12.5px' } }, ch.text || '');
      }
      if (ch.type === 'Footer') {
        return el('button', { type: 'button', class: 'btn btn-primary btn-sm', disabled: true, style: { width: '100%', marginTop: '6px' } }, ch.label || 'Continue');
      }
      return el('div', { class: 'wa-flow-field-mock' }, ch.label || ch.name || ch.type || 'Field');
    }),
  );
}

export function renderFlowsView({ wabaId, flows, selectedId, onSelect, onReload }) {
  const root = el('div', { class: 'wa-split' });
  const listPane = el('div', { class: 'wa-list-pane' });
  const listScroll = el('div', { class: 'wa-list-scroll' });
  const detailPane = el('div', { class: 'wa-detail-pane' });
  listPane.append(
    el('div', { class: 'wa-list-head' },
      el('strong', { style: { flex: 1 } }, t('wa.tab.flows')),
      el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => { adding = true; drawDetail(); } }, t('wa.flow.new')),
    ),
    listScroll,
  );
  root.append(listPane, detailPane);

  let adding = false;
  let curId = selectedId || flows[0]?.id || '';

  const drawList = () => {
    clear(listScroll);
    if (flows.length === 0) {
      listScroll.appendChild(el('div', { class: 'empty-state' }, t('wa.flow.empty')));
      return;
    }
    for (const fl of flows) {
      listScroll.appendChild(el('button', {
        type: 'button',
        class: `wa-list-item${!adding && fl.id === curId ? ' active' : ''}`,
        onClick: () => { adding = false; curId = fl.id; onSelect(fl.id); drawList(); drawDetail(); },
      },
        el('div', { class: 'wa-list-text' },
          el('span', { class: 'wa-list-name' }, fl.name || fl.id),
          el('span', { class: 'wa-list-sub' }, `${(fl.categories || []).join(', ')} · ${fl.id}`),
        ),
        statusPill(fl.status || 'DRAFT', undefined, { hideWhenOk: false }),
      ));
    }
  };

  const drawAdd = () => {
    const nameIn = el('input', { type: 'text', class: 'input', placeholder: 'appointment_booking' });
    const catSel = buildSelect(FLOW_CATEGORIES, 'APPOINTMENT_BOOKING');
    const epIn = el('input', { type: 'url', class: 'input mono', placeholder: 'https://your-app.example/flows' });
    const jsonIn = el('textarea', { class: 'textarea mono', rows: 10, value: DEFAULT_FLOW_JSON });
    const errHost = el('div', {});
    detailPane.appendChild(el('div', { class: 'wa-detail-inner' },
      el('div', { class: 'wa-page-head' }, el('h3', { class: 'wa-page-title' }, t('wa.flow.new'))),
      errHost,
      el('div', { class: 'wa-grid-2' },
        el('label', { class: 'field-label' }, t('wa.flow.name'), nameIn),
        el('label', { class: 'field-label' }, t('wa.flow.categories'), catSel),
      ),
      el('label', { class: 'field-label' }, t('wa.flow.endpoint'), epIn),
      el('label', { class: 'field-label' }, t('wa.flow.json'), jsonIn),
      el('div', { class: 'wa-inline' },
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: async () => {
          clear(errHost);
          try {
            const res = await graph.post(`/${wabaId}/flows`, {
              name: nameIn.value.trim(),
              categories: [catSel.value],
              flow_json: jsonIn.value,
              ...(epIn.value.trim() ? { endpoint_uri: epIn.value.trim() } : {}),
            });
            adding = false; curId = res.id;
            showToast(t('wa.saved'), 'ok');
            await onReload(res.id);
          } catch (err) { errHost.appendChild(graphErrorBox(err)); }
        } }, t('chat.create')),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => { adding = false; drawDetail(); } }, t('chat.cancel')),
      ),
    ));
  };

  const drawDetail = () => {
    clear(detailPane);
    if (adding) { drawAdd(); return; }
    const fl = flows.find((x) => x.id === curId) || flows[0];
    if (!fl) { detailPane.appendChild(el('div', { class: 'empty-state' }, t('wa.flow.empty'))); return; }
    const errHost = el('div', {});
    const checkHost = el('div', {});
    const prevHost = el('div', {});
    const jsonIn = el('textarea', { class: 'textarea mono', rows: 14, value: fl.flow_json || DEFAULT_FLOW_JSON });

    const refreshCheck = () => {
      const { parsed, errors } = checkFlowJson(jsonIn.value);
      clear(checkHost);
      clear(prevHost);
      if (errors.length === 0) {
        checkHost.appendChild(el('div', { class: 'status-quiet', style: { color: 'var(--ok)' } }, t('wa.flow.validOk')));
      } else {
        checkHost.appendChild(el('div', { class: 'wa-warn-line' }, `${t('wa.flow.errors')}: ${errors.join(' · ')}`));
      }
      prevHost.appendChild(renderFlowPreview(parsed));
    };
    jsonIn.addEventListener('input', refreshCheck);

    const uploadAsset = async () => {
      clear(errHost);
      try {
        const token = await getUserToken();
        const fd = new FormData();
        fd.append('name', 'flow.json');
        fd.append('asset_type', 'FLOW_JSON');
        fd.append('file', new Blob([jsonIn.value], { type: 'application/json' }), 'flow.json');
        const res = await fetch(`/v27.0/${encodeURIComponent(fl.id)}/assets`, {
          method: 'POST', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, body: fd,
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(data?.error?.message || `Upload failed (${res.status})`);
        showToast(t('wa.saved'), 'ok');
        await onReload(fl.id);
      } catch (err) { errHost.appendChild(graphErrorBox(err)); }
    };

    const runAction = async (act) => {
      clear(errHost);
      try {
        await graph.post(`/${fl.id}/${act}`, {});
        showToast(t('wa.saved'), 'ok');
        await onReload(fl.id);
      } catch (err) { errHost.appendChild(graphErrorBox(err)); }
    };

    detailPane.appendChild(el('div', { class: 'wa-detail-inner' },
      el('div', { class: 'wa-page-head' },
        el('div', { class: 'wa-page-title-wrap' }, el('h3', { class: 'wa-page-title' }, fl.name || fl.id), copyableId(fl.id)),
        el('div', { class: 'wa-inline' },
          statusPill(fl.status || 'DRAFT'),
          fl.status === 'DRAFT' ? el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void runAction('publish') }, t('wa.flow.publish')) : null,
          fl.status !== 'DEPRECATED' ? el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: () => void runAction('deprecate') }, t('wa.flow.deprecate')) : null,
        ),
      ),
      errHost,
      el('div', { class: 'wa-editor-split', style: { flex: 'none', overflow: 'visible', border: '1px solid var(--border)', borderRadius: 'var(--r-md)' } },
        el('div', { style: { padding: '14px', borderRight: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: '10px' } },
          el('div', { class: 'wa-section-head' },
            el('span', {}, t('wa.flow.json')),
            el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => void uploadAsset() }, t('wa.flow.checkSave')),
          ),
          jsonIn,
          checkHost,
        ),
        el('div', { style: { padding: '14px', background: 'var(--bg-subtle)', display: 'flex', flexDirection: 'column', gap: '10px', alignItems: 'center' } },
          el('div', { class: 'wa-section-head', style: { width: '100%' } }, el('span', {}, t('wa.flow.preview'))),
          prevHost,
        ),
      ),
      foldableJson(t('wa.rawJson'), fl, false),
    ));
    refreshCheck();
  };

  drawList();
  drawDetail();
  return root;
}
