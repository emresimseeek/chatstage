// Interactive phone bottom sheets for WhatsApp Flows, Address Messages, and overflowing button lists.
import { api } from '../lib/api.js';
import { clear, el } from '../lib/dom.js';
import { t } from '../i18n/index.js';
import { icon } from './icons.js';

const ADDRESS_FIELDS = [
  'name', 'phone_number', 'in_pin_code', 'house_number', 'floor_number',
  'tower_number', 'building_name', 'address', 'landmark_area', 'city', 'state',
];

function sheetShell(title, onClose, bodyNode) {
  const backdrop = el('div', {
    class: 'sheet-backdrop',
    onClick: (e) => { if (e.target === backdrop) onClose(); },
  },
    el('div', { class: 'sheet-panel nfm-sheet-panel' },
      el('div', { class: 'modal-header' },
        el('h3', { class: 'modal-title' }, title),
        el('button', { type: 'button', class: 'icon-btn', 'aria-label': t('chat.close'), onClick: onClose }, icon.close(16)),
      ),
      bodyNode,
    ),
  );
  return backdrop;
}

function renderFlowField(ch, formData, onAction, errHost) {
  const type = ch?.type || '';
  if (type === 'TextHeading') return el('div', { class: 'nfm-h1' }, ch.text || '');
  if (type === 'TextSubheading') return el('div', { class: 'nfm-h2' }, ch.text || '');
  if (type === 'TextBody') return el('div', { class: 'nfm-body' }, ch.text || '');
  if (type === 'TextCaption') return el('div', { class: 'muted', style: { fontSize: '12px' } }, ch.text || '');
  if (type === 'RichText') return el('div', { class: 'nfm-body' }, Array.isArray(ch.text) ? ch.text.join('\n') : String(ch.text || ''));
  const name = ch.name || '';
  if (type === 'TextInput' || type === 'DatePicker' || type === 'CalendarPicker') {
    const inputType = type === 'DatePicker' || type === 'CalendarPicker' ? 'date' : (ch['input-type'] === 'email' ? 'email' : ch['input-type'] === 'number' ? 'number' : 'text');
    const inp = el('input', {
      type: inputType, class: 'input', required: Boolean(ch.required),
      value: formData[name] ?? '', placeholder: ch['helper-text'] || '',
      onInput: () => { formData[name] = inp.value; },
    });
    return el('label', { class: 'field-label' }, ch.label || name, inp);
  }
  if (type === 'TextArea') {
    const ta = el('textarea', {
      class: 'input', rows: 3, required: Boolean(ch.required),
      value: formData[name] ?? '', onInput: () => { formData[name] = ta.value; },
    });
    return el('label', { class: 'field-label' }, ch.label || name, ta);
  }
  if (type === 'Dropdown') {
    const items = Array.isArray(ch['data-source']) ? ch['data-source'] : [];
    if (name && formData[name] === undefined && items[0]) formData[name] = items[0].id;
    const sel = el('select', { class: 'select', onChange: () => { formData[name] = sel.value; } },
      items.map((it) => el('option', { value: it.id, selected: String(formData[name]) === String(it.id) }, it.title || it.id)),
    );
    return el('label', { class: 'field-label' }, ch.label || name, sel);
  }
  if (type === 'RadioButtonsGroup') {
    const items = Array.isArray(ch['data-source']) ? ch['data-source'] : [];
    return el('div', { class: 'nfm-group' },
      ch.label ? el('div', { class: 'field-label' }, ch.label) : null,
      items.map((it) => el('label', { class: 'check-row' },
        el('input', {
          type: 'radio', name: `flow_${name}`, value: it.id,
          checked: String(formData[name]) === String(it.id),
          onChange: () => { formData[name] = it.id; },
        }),
        el('span', {}, it.title || it.id),
      )),
    );
  }
  if (type === 'CheckboxGroup' || type === 'ChipsSelector') {
    const items = Array.isArray(ch['data-source']) ? ch['data-source'] : [];
    const cur = new Set(Array.isArray(formData[name]) ? formData[name] : []);
    return el('div', { class: 'nfm-group' },
      ch.label ? el('div', { class: 'field-label' }, ch.label) : null,
      items.map((it) => el('label', { class: 'check-row' },
        el('input', {
          type: 'checkbox', checked: cur.has(it.id),
          onChange: (ev) => {
            if (ev.target.checked) cur.add(it.id);
            else cur.delete(it.id);
            formData[name] = [...cur];
          },
        }),
        el('span', {}, it.title || it.id),
      )),
    );
  }
  if (type === 'OptIn') {
    return el('label', { class: 'check-row' },
      el('input', {
        type: 'checkbox', checked: Boolean(formData[name]),
        onChange: (ev) => { formData[name] = ev.target.checked; },
      }),
      el('span', {}, ch.label || name),
    );
  }
  if (type === 'Footer') {
    return el('button', {
      type: 'button', class: 'btn btn-primary nfm-submit',
      onClick: () => { clear(errHost); errHost.hidden = true; void onAction(ch['on-click-action'] || { name: 'complete' }); },
    }, ch.label || t('chat.flowSubmit'));
  }
  return null;
}

export function buildFlowSheet({ title, flowRef, flowToken = 'unused', initialScreen, initialData, flowAction, onClose, onComplete }) {
  const body = el('div', { class: 'sheet-body nfm-body-pad' }, el('div', { class: 'muted' }, t('chat.flowLoading')));
  const sheet = sheetShell(title || t('chat.openFlow'), onClose, body);
  const errHost = el('div', { class: 'msg-error-bar', hidden: true });
  const formData = { ...(initialData && typeof initialData === 'object' ? initialData : {}) };
  const history = [];
  let flowMeta = null;
  let parsed = null;
  let screenId = initialScreen || '';

  const finishFlow = (extra = {}) => {
    const responsePayload = { flow_token: flowToken, ...formData, ...extra };
    onClose();
    onComplete({
      name: 'flow',
      body: 'Sent',
      response_json: JSON.stringify(responsePayload),
    });
  };

  const handleAction = async (act) => {
    const name = String(act?.name || 'complete').toLowerCase();
    if (name === 'navigate' && act?.next?.name) {
      history.push(screenId);
      screenId = act.next.name;
      if (act.payload && typeof act.payload === 'object') Object.assign(formData, act.payload);
      drawScreen();
      return;
    }
    if (name === 'data_exchange' && flowMeta?.endpoint_uri) {
      try {
        const res = await api.exchangeFlow(flowMeta.id, {
          action: 'data_exchange',
          screen: screenId,
          data: { ...formData, ...(act.payload && typeof act.payload === 'object' ? act.payload : {}) },
          flow_token: flowToken,
        });
        if (!res?.ok) {
          errHost.textContent = t('chat.flowEndpointError', { msg: res?.error || `HTTP ${res?.http_status ?? '?'}` });
          errHost.hidden = false;
          return;
        }
        if (res.data && typeof res.data === 'object') Object.assign(formData, res.data);
        if (res.screen === 'SUCCESS') {
          const params = res.data?.extension_message_response?.params;
          finishFlow(params && typeof params === 'object' ? params : {});
          return;
        }
        if (res.screen) {
          history.push(screenId);
          screenId = res.screen;
        }
        drawScreen();
        return;
      } catch (err) {
        errHost.textContent = t('chat.flowEndpointError', { msg: err instanceof Error ? err.message : String(err) });
        errHost.hidden = false;
        return;
      }
    }
    finishFlow(act?.payload && typeof act.payload === 'object' ? act.payload : {});
  };

  const drawFallback = () => {
    clear(body);
    const rawIn = el('textarea', { class: 'input mono', rows: 5, value: JSON.stringify({ flow_token: flowToken }, null, 2) });
    body.append(
      el('div', { class: 'muted' }, t('chat.flowMissing')),
      errHost,
      el('label', { class: 'field-label' }, t('chat.flowRawJson'), rawIn),
      el('button', {
        type: 'button', class: 'btn btn-primary nfm-submit',
        onClick: () => {
          try {
            const obj = JSON.parse(rawIn.value || '{}');
            onClose();
            onComplete({ name: 'flow', body: 'Sent', response_json: JSON.stringify(obj) });
          } catch (err) {
            errHost.textContent = err instanceof Error ? err.message : String(err);
            errHost.hidden = false;
          }
        },
      }, t('chat.flowSubmit')),
    );
  };

  const drawScreen = () => {
    const screens = Array.isArray(parsed?.screens) ? parsed.screens : [];
    if (screens.length === 0) { drawFallback(); return; }
    const scr = screens.find((s) => s.id === screenId) || screens[0];
    screenId = scr.id;
    const children = Array.isArray(scr.layout?.children) ? scr.layout.children : [];
    clear(body);
    const head = el('div', { class: 'nfm-screen-head' },
      history.length > 0
        ? el('button', { type: 'button', class: 'btn btn-sm', onClick: () => { screenId = history.pop(); drawScreen(); } }, `← ${t('chat.flowBack')}`)
        : el('span', {}),
      el('strong', {}, scr.title || scr.id),
      el('span', { class: 'muted tabular', style: { fontSize: '11px' } }, `${screens.indexOf(scr) + 1}/${screens.length}`),
    );
    body.append(head, errHost);
    for (const ch of children) {
      const node = renderFlowField(ch, formData, handleAction, errHost);
      if (node) body.appendChild(node);
    }
    if (!children.some((c) => c?.type === 'Footer')) {
      body.appendChild(el('button', { type: 'button', class: 'btn btn-primary nfm-submit', onClick: () => finishFlow() }, t('chat.flowSubmit')));
    }
  };

  const load = async () => {
    if (!flowRef) { drawFallback(); return; }
    try {
      flowMeta = await api.getFlow(flowRef);
      if (flowMeta?.flow_json) parsed = JSON.parse(flowMeta.flow_json);
      if (flowAction === 'data_exchange' && flowMeta?.endpoint_uri) {
        const initRes = await api.exchangeFlow(flowMeta.id, { action: 'INIT', data: formData, flow_token: flowToken });
        if (initRes?.ok) {
          if (initRes.data && typeof initRes.data === 'object') Object.assign(formData, initRes.data);
          if (initRes.screen) screenId = initRes.screen;
        }
      }
      drawScreen();
    } catch {
      drawFallback();
    }
  };
  void load();
  return sheet;
}

export function buildAddressSheet({ action, onClose, onSubmit }) {
  const params = action?.parameters || {};
  const savedList = Array.isArray(params.saved_addresses) ? params.saved_addresses : [];
  const valErrors = params.validation_errors && typeof params.validation_errors === 'object' ? params.validation_errors : {};
  const values = { ...(params.values && typeof params.values === 'object' ? params.values : {}) };
  let selectedSavedId = '';
  const body = el('div', { class: 'sheet-body nfm-body-pad' });

  const renderForm = () => {
    clear(body);
    if (savedList.length > 0) {
      const savedSec = el('div', { class: 'nfm-group' }, el('div', { class: 'field-label' }, t('chat.addressSaved')));
      for (const sa of savedList) {
        const v = sa?.value || {};
        savedSec.appendChild(el('button', {
          type: 'button', class: `sheet-row${selectedSavedId === sa.id ? ' selected' : ''}`,
          onClick: () => {
            selectedSavedId = sa.id;
            Object.assign(values, v);
            renderForm();
          },
        },
          el('strong', {}, v.name || sa.id),
          el('span', { class: 'muted' }, [v.address, v.city, v.in_pin_code].filter(Boolean).join(', ')),
        ));
      }
      savedSec.appendChild(el('button', {
        type: 'button', class: `btn btn-sm${!selectedSavedId ? ' btn-primary' : ''}`,
        onClick: () => { selectedSavedId = ''; renderForm(); },
      }, t('chat.addressNew')));
      body.appendChild(savedSec);
    }
    const form = el('form', {
      class: 'nfm-form',
      onSubmit: (ev) => {
        ev.preventDefault();
        const cleaned = {};
        for (const k of ADDRESS_FIELDS) {
          if (values[k] !== undefined && String(values[k]).trim() !== '') cleaned[k] = String(values[k]).trim();
        }
        const summary = [cleaned.name, cleaned.phone_number, [cleaned.in_pin_code, cleaned.landmark_area, cleaned.address, cleaned.city, cleaned.state].filter(Boolean).join(', ')].filter(Boolean).join('\n');
        const payload = { ...(selectedSavedId ? { saved_address_id: selectedSavedId } : {}), values: cleaned };
        onClose();
        onSubmit({ name: 'address_message', body: summary || 'Address submitted', response_json: JSON.stringify(payload) });
      },
    });
    for (const key of ADDRESS_FIELDS) {
      const inp = el('input', {
        type: key === 'phone_number' ? 'tel' : 'text',
        class: 'input',
        maxLength: key === 'in_pin_code' ? 6 : undefined,
        value: values[key] ?? '',
        onInput: () => { values[key] = inp.value; },
      });
      form.appendChild(el('label', { class: 'field-label' }, t(`addr.${key}`), inp));
      if (valErrors[key]) form.appendChild(el('div', { class: 'msg-error-bar' }, String(valErrors[key])));
    }
    form.appendChild(el('button', { type: 'submit', class: 'btn btn-primary nfm-submit' }, t('chat.addressSubmit')));
    body.appendChild(form);
  };

  renderForm();
  return sheetShell(t('chat.addressTitle'), onClose, body);
}

export function buildMoreButtonsSheet({ title, buttons, onPick, onClose }) {
  const body = el('div', { class: 'sheet-body' });
  for (const b of buttons) {
    const label = b.text || b.title || b.type || 'Button';
    body.appendChild(el('button', {
      type: 'button', class: 'sheet-row',
      onClick: () => { onClose(); onPick(b, label); },
    }, el('strong', {}, label)));
  }
  return sheetShell(title || t('chat.seeAllOptions'), onClose, body);
}
