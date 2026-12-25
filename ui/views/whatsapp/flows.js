// WhatsApp Flows: list left, detail right, empty state with "New flow".
import { clear, el } from '../../lib/dom.js';
import { getUserToken, graph } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { graphErrorBox } from '../../components/controls.js';
import { icon } from '../../components/icons.js';
import {
  button, copyValue, emptyState, head, iconButton, listRow,
  panel, split, statusDot, toast,
} from '../../components/kit.js';
import { buildSelect, FLOW_CATEGORIES, rawJsonFold, statusInline } from './helpers.js';
import { waLabel } from './labels.js';

const DEFAULT_FLOW_JSON = JSON.stringify({
  version: '6.0',
  screens: [
    {
      id: 'WELCOME', title: 'Book appointment',
      layout: {
        type: 'SingleColumnLayout',
        children: [
          { type: 'TextHeading', text: 'Choose a service' },
          { type: 'RadioButtonsGroup', name: 'service', label: 'Service', 'data-source': [{ id: 'consult', title: 'Consultation' }, { id: 'repair', title: 'Repair' }] },
          { type: 'DatePicker', name: 'date', label: 'Preferred date' },
          { type: 'Footer', label: 'Continue', 'on-click-action': { name: 'navigate', next: { type: 'screen', name: 'DETAILS' } } },
        ],
      },
    },
    {
      id: 'DETAILS', title: 'Your details', terminal: true,
      layout: {
        type: 'SingleColumnLayout',
        children: [
          { type: 'TextInput', name: 'full_name', label: 'Full name', required: true },
          { type: 'OptIn', name: 'terms', label: 'I accept the terms' },
          { type: 'Footer', label: 'Submit', 'on-click-action': { name: 'complete', payload: {} } },
        ],
      },
    },
  ],
}, null, 2);

function posToLine(raw, msg) {
  const m = /position\s+(\d+)/i.exec(msg);
  if (m) return raw.slice(0, Number(m[1])).split('\n').length;
  const lm = /line\s+(\d+)/i.exec(msg);
  return lm ? Number(lm[1]) : 1;
}

function checkFlowJson(raw) {
  const errors = [];
  let parsed = null;
  try { parsed = JSON.parse(raw); }
  catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid JSON';
    return { parsed: null, errors: [{ line: posToLine(raw, message), message }] };
  }
  if (!parsed || typeof parsed !== 'object') errors.push({ line: 1, message: 'Root must be a JSON object.' });
  if (!parsed?.version) errors.push({ line: 1, message: 'Missing "version".' });
  if (!Array.isArray(parsed?.screens) || parsed.screens.length === 0) {
    errors.push({ line: 1, message: '"screens" must be a non-empty array.' });
  } else {
    const lines = raw.split('\n');
    parsed.screens.forEach((s, i) => {
      const idx = lines.findIndex((ln) => s?.id && ln.includes(`"${s.id}"`));
      const ln = idx >= 0 ? idx + 1 : 1;
      if (!s?.id) errors.push({ line: ln, message: `screens[${i}] missing "id".` });
      if (!s?.layout?.children) errors.push({ line: ln, message: `screens[${i}] missing "layout.children".` });
    });
  }
  return { parsed, errors };
}

function renderFlowComponent(ch, onNavigate) {
  const type = ch?.type || '';
  if (type === 'TextHeading') return el('div', { class: 'wa-fl-h1' }, ch.text || '');
  if (type === 'TextSubheading') return el('div', { class: 'wa-fl-h2' }, ch.text || '');
  if (type === 'TextBody') return el('div', { class: 'wa-fl-body' }, ch.text || '');
  if (type === 'TextCaption') return el('div', { class: 'k-muted', style: { fontSize: '11.5px' } }, ch.text || '');
  if (type === 'RichText') return el('div', { class: 'wa-fl-body' }, Array.isArray(ch.text) ? ch.text.join('\n') : String(ch.text || ''));
  if (type === 'TextInput' || type === 'DatePicker' || type === 'CalendarPicker') {
    return el('div', { class: 'wa-fl-field' }, el('span', {}, ch.label || ch.name || type), el('div', { class: 'wa-fl-input' }, ch['helper-text'] || (type === 'DatePicker' ? 'YYYY-MM-DD' : '')));
  }
  if (type === 'TextArea') return el('div', { class: 'wa-fl-field' }, el('span', {}, ch.label || 'Notes'), el('div', { class: 'wa-fl-input', style: { height: '48px' } }, ''));
  if (type === 'Dropdown') return el('div', { class: 'wa-fl-field' }, el('span', {}, ch.label || 'Select'), el('div', { class: 'wa-fl-input' }, `${(ch['data-source'] || []).length} options ▾`));
  if (type === 'RadioButtonsGroup' || type === 'CheckboxGroup') {
    const items = Array.isArray(ch['data-source']) ? ch['data-source'] : [{ id: '1', title: 'Option 1' }];
    return el('div', { class: 'wa-fl-field' },
      ch.label ? el('strong', { style: { fontSize: '12px' } }, ch.label) : null,
      items.map((it) => el('div', { class: 'wa-fl-opt' }, `${type === 'RadioButtonsGroup' ? '○' : '☐'} ${it.title || it.id}`)),
    );
  }
  if (type === 'ChipsSelector') {
    const items = Array.isArray(ch['data-source']) ? ch['data-source'] : [];
    return el('div', { class: 'wa-lang-switch' }, items.map((it) => el('span', { class: 'wa-filter-chip', style: { padding: '0 8px' } }, it.title || it.id)));
  }
  if (type === 'OptIn') return el('div', { class: 'wa-fl-opt' }, `☐ ${ch.label || 'Accept terms'}`);
  if (type === 'EmbeddedLink') return el('span', { class: 'wa-link-btn' }, ch.text || 'Learn more');
  if (type === 'Image' || type === 'ImageCarousel') return el('div', { class: 'wa-bubble-media', style: { height: '80px', borderRadius: '8px' } }, type);
  if (type === 'NavigationList') {
    const items = Array.isArray(ch['list-items']) ? ch['list-items'] : [];
    return el('div', { class: 'wa-row-list' }, items.map((it) => el('div', { class: 'wa-note-item' }, it['main-content']?.title || 'Item', '›')));
  }
  if (type === 'If') return el('div', { class: 'wa-stack-md' }, (ch.then || []).map((c) => renderFlowComponent(c, onNavigate)));
  if (type === 'Switch') return el('div', { class: 'wa-fl-opt' }, `Switch (${ch.value || ''})`);
  if (type === 'Footer') {
    const act = ch['on-click-action'];
    const target = act?.name === 'navigate' ? act.next?.name : '';
    return button({
      label: ch.label || 'Continue',
      variant: 'main',
      size: 'sm',
      onClick: () => { if (target) onNavigate(target); else toast('Flow submitted (preview)', 'ok', 1500); },
    });
  }
  return el('div', { class: 'wa-flow-field-mock' }, ch.label || ch.text || type);
}

function createLineNumberedEditor(initial, onChange) {
  const wrap = el('div', { class: 'wa-code-editor' });
  const gutter = el('div', { class: 'wa-code-gutter', 'aria-hidden': 'true' });
  const ta = el('textarea', { class: 'wa-json-input k-mono', rows: 15, spellcheck: 'false', value: initial });
  wrap.append(gutter, ta);

  const syncGutter = (errorLines = new Map()) => {
    clear(gutter);
    const count = ta.value.split('\n').length;
    for (let i = 1; i <= count; i += 1) {
      const hasErr = errorLines.has(i);
      gutter.appendChild(el('div', { class: `wa-code-ln${hasErr ? ' err' : ''}`, title: errorLines.get(i) || '' }, String(i)));
    }
  };
  ta.addEventListener('scroll', () => { gutter.scrollTop = ta.scrollTop; });
  ta.addEventListener('input', () => onChange(ta.value));
  syncGutter();
  return { el: wrap, getValue: () => ta.value, setErrors: (errs) => syncGutter(new Map(errs.map((e) => [e.line, e.message]))) };
}

function flowDot(status) {
  const s = String(status || 'DRAFT').toUpperCase();
  if (s === 'DEPRECATED' || s === 'BLOCKED') return statusDot('bad');
  if (s === 'DRAFT' || s === 'THROTTLED') return statusDot('off');
  return statusDot('ok');
}

export function renderFlowsView({ wabaId, flows, selectedId, onSelect, onReload }) {
  const listPanel = panel({ surface: 'list', className: 'wa-fill' });
  const listScroll = el('div', { class: 'k-list' });
  const detailPanel = panel({ className: 'wa-fill' });
  const root = split(listPanel, detailPanel);

  let adding = false;
  let curId = selectedId || flows[0]?.id || '';

  listPanel.append(
    head({
      title: t('wa.tab.flows'),
      actions: [iconButton({ icon: icon.plus(16), label: t('wa.flow.new'), onClick: () => { adding = true; drawDetail(); } })],
    }),
    listScroll,
  );

  const drawList = () => {
    clear(listScroll);
    if (flows.length === 0) {
      listScroll.appendChild(emptyState({ message: t('wa.flow.empty') }));
      return;
    }
    for (const fl of flows) {
      listScroll.appendChild(listRow({
        lead: flowDot(fl.status),
        title: fl.name || fl.id,
        subtitle: (fl.categories || []).map(waLabel).join(', '),
        active: !adding && fl.id === curId,
        onClick: () => { adding = false; curId = fl.id; onSelect(fl.id); drawList(); drawDetail(); },
      }));
    }
  };

  const drawAdd = () => {
    const nameIn = el('input', { type: 'text', class: 'k-input', placeholder: 'appointment_booking' });
    const catSel = buildSelect(FLOW_CATEGORIES, 'APPOINTMENT_BOOKING', null, waLabel);
    const epIn = el('input', { type: 'url', class: 'k-input k-mono', placeholder: 'https://your-app.example/flows' });
    const editor = createLineNumberedEditor(DEFAULT_FLOW_JSON, () => {});
    const errHost = el('div', { class: 'wa-err-slot', hidden: true });

    detailPanel.append(
      head({ title: t('wa.flow.new'), ruled: true }),
      el('div', { class: 'wa-detail-scroll' },
        el('div', { class: 'wa-detail-inner wa-wide', style: { paddingTop: '16px' } },
          errHost,
          el('div', { class: 'wa-grid-2' },
            el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.flow.name')), nameIn),
            el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.flow.categories')), catSel),
          ),
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.flow.endpoint')), epIn),
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.flow.json')), editor.el),
        ),
      ),
      el('div', { class: 'wa-form-foot' },
        button({ label: t('chat.cancel'), variant: 'quiet', onClick: () => { adding = false; drawDetail(); } }),
        button({
          label: t('chat.create'),
          variant: 'main',
          onClick: async () => {
            clear(errHost); errHost.hidden = true;
            try {
              const res = await graph.post(`/${wabaId}/flows`, {
                name: nameIn.value.trim(), categories: [catSel.value], flow_json: editor.getValue(),
                ...(epIn.value.trim() ? { endpoint_uri: epIn.value.trim() } : {}),
              });
              adding = false; curId = res.id; toast(t('wa.saved.flowCreated'), 'ok'); await onReload(res.id);
            } catch (err) { errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
          },
        }),
      ),
    );
  };

  const drawDetail = () => {
    clear(detailPanel);
    if (adding) { drawAdd(); return; }
    const fl = flows.find((x) => x.id === curId) || flows[0];
    if (!fl) {
      detailPanel.appendChild(emptyState({
        message: t('wa.flow.empty'),
        action: button({ label: t('wa.flow.new'), variant: 'main', icon: icon.plus(15), onClick: () => { adding = true; drawDetail(); } }),
      }));
      return;
    }

    const errHost = el('div', { class: 'wa-err-slot', hidden: true });
    const checkHost = el('div', {});
    const prevHost = el('div', {});
    const historyStack = [];
    let currentScreenId = '';

    const drawPreview = (parsed) => {
      clear(prevHost);
      const screens = Array.isArray(parsed?.screens) ? parsed.screens : [];
      if (screens.length === 0) { prevHost.appendChild(el('div', { class: 'wa-hint' }, '—')); return; }
      const scr = screens.find((s) => s.id === currentScreenId) || screens[0];
      currentScreenId = scr.id;
      const children = Array.isArray(scr.layout?.children) ? scr.layout.children : [];
      prevHost.appendChild(el('div', { class: 'wa-flow-preview' },
        el('div', { class: 'wa-flow-screen-head' },
          historyStack.length > 0 ? el('button', { type: 'button', class: 'wa-link-btn', onClick: () => { currentScreenId = historyStack.pop(); drawPreview(parsed); } }, `← ${t('wa.flow.back')}`) : el('span', {}),
          el('strong', { style: { fontSize: '13.5px' } }, scr.title || scr.id),
          el('span', { class: 'k-muted k-mono', style: { fontSize: '11px' } }, `${screens.indexOf(scr) + 1}/${screens.length}`),
        ),
        ...children.map((c) => renderFlowComponent(c, (targetId) => { historyStack.push(currentScreenId); currentScreenId = targetId; drawPreview(parsed); })),
      ));
    };

    const editor = createLineNumberedEditor(fl.flow_json || DEFAULT_FLOW_JSON, refreshCheck);
    function refreshCheck() {
      const { parsed, errors } = checkFlowJson(editor.getValue());
      editor.setErrors(errors);
      clear(checkHost);
      if (errors.length === 0) checkHost.appendChild(statusInline('CONNECTED', t('wa.flow.noError')));
      else checkHost.appendChild(el('div', { class: 'wa-warn-line', style: { color: 'var(--bad)' } }, errors.map((e) => `L${e.line}: ${e.message}`).join(' · ')));
      drawPreview(parsed);
    }

    const uploadAsset = async () => {
      clear(errHost); errHost.hidden = true;
      try {
        const token = await getUserToken();
        const fd = new FormData();
        fd.append('name', 'flow.json'); fd.append('asset_type', 'FLOW_JSON');
        fd.append('file', new Blob([editor.getValue()], { type: 'application/json' }), 'flow.json');
        const res = await fetch(`/v27.0/${encodeURIComponent(fl.id)}/assets`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, body: fd });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(data?.error?.message || `Upload failed (${res.status})`);
        toast(t('wa.saved.flowJson'), 'ok'); await onReload(fl.id);
      } catch (err) { errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
    };
    const runAction = async (act) => {
      clear(errHost); errHost.hidden = true;
      try { await graph.post(`/${fl.id}/${act}`, {}); toast(t(act === 'publish' ? 'wa.saved.flowPublished' : 'wa.saved.flowDeprecated'), 'ok'); await onReload(fl.id); }
      catch (err) { errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
    };

    detailPanel.append(
      head({
        title: fl.name || fl.id,
        ruled: true,
        actions: [
          statusInline(fl.status || 'DRAFT', waLabel(fl.status || 'DRAFT')),
          fl.status === 'DRAFT' ? button({ label: t('wa.flow.publish'), variant: 'main', size: 'sm', onClick: () => void runAction('publish') }) : null,
          fl.status !== 'DEPRECATED' ? button({ label: t('wa.flow.deprecate'), variant: 'danger', size: 'sm', onClick: () => void runAction('deprecate') }) : null,
        ].filter(Boolean),
      }),
      el('div', { class: 'wa-detail-scroll' },
        el('div', { class: 'wa-detail-inner wa-wide', style: { paddingTop: '16px' } },
          errHost,
          copyValue(fl.id),
          el('div', { class: 'wa-flow-split' },
            el('div', { class: 'wa-stack-md' },
              el('div', { class: 'wa-section-head' },
                el('h3', { class: 'wa-section-title' }, t('wa.flow.json')),
                button({ label: t('wa.flow.checkSave'), variant: 'quiet', size: 'sm', onClick: () => void uploadAsset() }),
              ),
              editor.el,
              checkHost,
            ),
            el('div', { class: 'wa-flow-prev-col' },
              el('div', { class: 'wa-section-head', style: { width: '100%' } }, el('h3', { class: 'wa-section-title' }, t('wa.flow.preview'))),
              prevHost,
            ),
          ),
          rawJsonFold(t('wa.rawJson'), fl, false),
        ),
      ),
    );
    refreshCheck();
  };

  drawList();
  drawDetail();
  return root;
}
