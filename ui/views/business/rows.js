// Reusable row editors for Messenger/Instagram profiles, domains, redirects, and filter rules.
// Replaces raw JSON textareas and "a|b per line" inputs with structured inline controls.
import { clear, el } from '../../lib/dom.js';
import { foldableJson } from '../../components/controls.js';
import { bt } from './text.js';

function moveItem(arr, idx, delta) {
  const next = idx + delta;
  if (next < 0 || next >= arr.length) return;
  const [it] = arr.splice(idx, 1);
  arr.splice(next, 0, it);
}

function rowActions(arr, idx, rerender, onChange) {
  return el('div', { class: 'bm-row-btns' },
    el('button', { type: 'button', class: 'btn btn-sm', disabled: idx === 0, 'aria-label': 'Move up', onClick: () => { moveItem(arr, idx, -1); onChange(); rerender(); } }, '↑'),
    el('button', { type: 'button', class: 'btn btn-sm', disabled: idx === arr.length - 1, 'aria-label': 'Move down', onClick: () => { moveItem(arr, idx, 1); onChange(); rerender(); } }, '↓'),
    el('button', { type: 'button', class: 'btn btn-danger btn-sm', 'aria-label': bt('common.remove'), onClick: () => { arr.splice(idx, 1); onChange(); rerender(); } }, '×'),
  );
}

export function createStringListEditor({ items, placeholder, addLabel, onChange, validate }) {
  const list = [...(items || [])];
  const host = el('div', { class: 'bm-rows-host' });

  function render() {
    clear(host);
    list.forEach((val, idx) => {
      const errText = validate ? validate(val) : '';
      const inp = el('input', {
        type: 'text',
        class: `input mono${errText ? ' bm-input-invalid' : ''}`,
        value: val,
        placeholder,
        onInput: () => {
          list[idx] = inp.value;
          onChange(list.map((s) => s.trim()).filter(Boolean));
        },
        onBlur: () => render(),
      });
      host.appendChild(el('div', { class: 'bm-row-item-wrap' },
        el('div', { class: 'bm-row-item bm-row-str' }, inp, rowActions(list, idx, render, () => onChange(list.map((s) => s.trim()).filter(Boolean)))),
        errText ? el('div', { class: 'bm-row-err' }, errText) : null,
      ));
    });
    host.appendChild(el('button', {
      type: 'button',
      class: 'btn btn-sm bm-add-row-btn',
      onClick: () => { list.push(''); render(); },
    }, addLabel || `+ ${bt('common.add')}`));
  }

  render();
  return { el: host, getValues: () => list.map((s) => s.trim()).filter(Boolean), setValues(next) { list.splice(0, list.length, ...(next || [])); render(); } };
}

function localeBar(state, onSelect, onAdd) {
  const bar = el('div', { class: 'bm-locale-bar' });
  const keys = ['default', ...Object.keys(state.byLocale).filter((k) => k !== 'default')];
  for (const loc of keys) {
    bar.appendChild(el('button', {
      type: 'button',
      class: `bm-locale-tab${state.active === loc ? ' active' : ''}`,
      onClick: () => onSelect(loc),
    }, loc));
  }
  const addSel = el('select', {
    class: 'select bm-locale-add',
    onChange: () => {
      const v = addSel.value;
      if (v) { onAdd(v); addSel.value = ''; }
    },
  },
    el('option', { value: '' }, '+ Locale'),
    ...['en_US', 'tr_TR', 'de_DE', 'fr_FR', 'es_ES'].filter((l) => !keys.includes(l)).map((l) => el('option', { value: l }, l)),
  );
  bar.appendChild(addSel);
  return bar;
}

export function createLocalizedMenuEditor({ maxItems = 3, maxTitle = 30, onChange }) {
  const state = { active: 'default', byLocale: { default: [] } };
  const host = el('div', { class: 'bm-rows-host' });

  const emit = () => {
    const out = Object.entries(state.byLocale)
      .filter(([loc, rows]) => loc === 'default' ? rows.length > 0 : rows.length > 0)
      .map(([locale, rows]) => ({
        locale,
        composer_input_disabled: false,
        call_to_actions: rows.map((r) => (r.type === 'web_url'
          ? { type: 'web_url', title: r.title.trim(), url: r.target.trim() }
          : { type: 'postback', title: r.title.trim(), payload: r.target.trim() })),
      }));
    onChange(out);
  };

  function render() {
    clear(host);
    host.appendChild(localeBar(state, (l) => { state.active = l; render(); }, (l) => { state.byLocale[l] = []; state.active = l; render(); }));
    const rows = state.byLocale[state.active] || (state.byLocale[state.active] = []);
    rows.forEach((row, idx) => {
      const titleErr = row.title.length > maxTitle ? `Max ${maxTitle} characters` : '';
      const targetErr = row.type === 'web_url' && row.target && !/^https:\/\//i.test(row.target) ? 'Use HTTPS URL' : '';
      const tpSel = el('select', { class: 'select bm-row-type', onChange: () => { row.type = tpSel.value; emit(); render(); } },
        el('option', { value: 'postback', selected: row.type !== 'web_url' }, 'Postback'),
        el('option', { value: 'web_url', selected: row.type === 'web_url' }, 'Web URL'),
      );
      const tIn = el('input', { type: 'text', class: 'input', value: row.title, placeholder: 'Title', onInput: () => { row.title = tIn.value; counter.textContent = `${row.title.length}/${maxTitle}`; emit(); } });
      const counter = el('span', { class: `bm-counter tabular${row.title.length > maxTitle ? ' bad' : ''}` }, `${row.title.length}/${maxTitle}`);
      const valIn = el('input', { type: 'text', class: 'input mono', value: row.target, placeholder: row.type === 'web_url' ? 'https://example.com' : 'PAYLOAD', onInput: () => { row.target = valIn.value; emit(); } });
      host.appendChild(el('div', { class: 'bm-row-item-wrap' },
        el('div', { class: 'bm-row-item bm-row-menu' }, tpSel, el('div', { class: 'bm-input-count' }, tIn, counter), valIn, rowActions(rows, idx, render, emit)),
        (titleErr || targetErr) ? el('div', { class: 'bm-row-err' }, [titleErr, targetErr].filter(Boolean).join(' · ')) : null,
      ));
    });
    const addRow = el('div', { class: 'bm-row-footer' },
      el('button', { type: 'button', class: 'btn btn-sm', disabled: rows.length >= maxItems, onClick: () => { rows.push({ type: 'postback', title: '', target: '' }); render(); } }, `+ ${bt('common.add')}`),
      el('span', { class: 'bm-counter tabular' }, `${rows.length}/${maxItems}`),
    );
    host.appendChild(addRow);
  }

  render();
  return {
    el: host,
    load(menus) {
      state.byLocale = { default: [] };
      if (Array.isArray(menus)) {
        for (const m of menus) {
          const loc = m.locale || 'default';
          state.byLocale[loc] = (m.call_to_actions || []).map((a) => ({
            type: a.type === 'web_url' ? 'web_url' : 'postback',
            title: String(a.title || ''),
            target: String(a.type === 'web_url' ? (a.url || '') : (a.payload || '')),
          }));
        }
      }
      state.active = 'default';
      render();
      emit();
    },
    getValue() {
      return Object.entries(state.byLocale)
        .filter(([, rows]) => rows.some((r) => r.title.trim() || r.target.trim()))
        .map(([locale, rows]) => ({
          locale,
          composer_input_disabled: false,
          call_to_actions: rows.filter((r) => r.title.trim()).map((r) => (r.type === 'web_url'
            ? { type: 'web_url', title: r.title.trim(), url: r.target.trim() }
            : { type: 'postback', title: r.title.trim(), payload: r.target.trim() })),
        }));
    },
  };
}

export function createLocalizedPairsEditor({ maxItems = 4, leftKey, rightKey, leftPlaceholder, rightPlaceholder, maxLeft = 80, maxRight = 64, noLeadingSlash = false, wrapKey, onChange }) {
  const state = { active: 'default', byLocale: { default: [] } };
  const host = el('div', { class: 'bm-rows-host' });

  const buildOutput = () => Object.entries(state.byLocale)
    .filter(([, rows]) => rows.some((r) => r.left.trim() || r.right.trim()))
    .map(([locale, rows]) => ({
      locale,
      [wrapKey]: rows.filter((r) => r.left.trim()).map((r) => ({ [leftKey]: r.left.trim(), [rightKey]: r.right.trim() })),
    }));
  const emit = () => onChange(buildOutput());

  function render() {
    clear(host);
    host.appendChild(localeBar(state, (l) => { state.active = l; render(); }, (l) => { state.byLocale[l] = []; state.active = l; render(); }));
    const rows = state.byLocale[state.active] || (state.byLocale[state.active] = []);
    rows.forEach((row, idx) => {
      const errLeft = (noLeadingSlash && row.left.startsWith('/')) ? 'No leading "/"' : row.left.length > maxLeft ? `Max ${maxLeft} chars` : '';
      const errRight = row.right.length > maxRight ? `Max ${maxRight} chars` : '';
      const lIn = el('input', { type: 'text', class: 'input', value: row.left, placeholder: leftPlaceholder, onInput: () => { row.left = lIn.value; emit(); } });
      const rIn = el('input', { type: 'text', class: 'input', value: row.right, placeholder: rightPlaceholder, onInput: () => { row.right = rIn.value; emit(); } });
      host.appendChild(el('div', { class: 'bm-row-item-wrap' },
        el('div', { class: 'bm-row-item bm-row-pair' }, lIn, rIn, rowActions(rows, idx, render, emit)),
        (errLeft || errRight) ? el('div', { class: 'bm-row-err' }, [errLeft, errRight].filter(Boolean).join(' · ')) : null,
      ));
    });
    host.appendChild(el('div', { class: 'bm-row-footer' },
      el('button', { type: 'button', class: 'btn btn-sm', disabled: rows.length >= maxItems, onClick: () => { rows.push({ left: '', right: '' }); render(); } }, `+ ${bt('common.add')}`),
      el('span', { class: 'bm-counter tabular' }, `${rows.length}/${maxItems}`),
    ));
  }

  render();
  return {
    el: host,
    load(entries) {
      state.byLocale = { default: [] };
      if (Array.isArray(entries)) {
        for (const e of entries) {
          if (Array.isArray(e[wrapKey])) {
            state.byLocale[e.locale || 'default'] = e[wrapKey].map((item) => ({ left: String(item[leftKey] || ''), right: String(item[rightKey] || '') }));
          } else if (e[leftKey] !== undefined) {
            state.byLocale.default.push({ left: String(e[leftKey] || ''), right: String(e[rightKey] || '') });
          }
        }
      }
      state.active = 'default';
      render();
      emit();
    },
    getValue: buildOutput,
  };
}

export function createFilterRulesEditor({ onChange }) {
  const rules = [{ field: 'availability', op: 'eq', value: 'in stock' }];
  const host = el('div', { class: 'bm-rows-host' });
  const FIELDS = ['availability', 'condition', 'brand', 'title', 'price_amount', 'product_type'];
  const OPS = ['eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte'];
  const buildFilter = () => {
    const valid = rules.filter((r) => r.value.trim());
    if (valid.length === 0) return {};
    if (valid.length === 1) return { [valid[0].field]: { [valid[0].op]: valid[0].value.trim() } };
    return { and: valid.map((r) => ({ [r.field]: { [r.op]: r.value.trim() } })) };
  };
  const emit = () => onChange(buildFilter());

  function render() {
    clear(host);
    rules.forEach((r, idx) => {
      const fSel = el('select', { class: 'select', onChange: () => { r.field = fSel.value; emit(); } }, FIELDS.map((f) => el('option', { value: f, selected: r.field === f }, f)));
      const oSel = el('select', { class: 'select', onChange: () => { r.op = oSel.value; emit(); } }, OPS.map((o) => el('option', { value: o, selected: r.op === o }, o)));
      const vIn = el('input', { type: 'text', class: 'input', value: r.value, placeholder: 'Value', onInput: () => { r.value = vIn.value; emit(); } });
      host.appendChild(el('div', { class: 'bm-row-item bm-row-filter' }, fSel, oSel, vIn, rowActions(rules, idx, render, emit)));
    });
    host.appendChild(el('button', { type: 'button', class: 'btn btn-sm bm-add-row-btn', onClick: () => { rules.push({ field: 'brand', op: 'eq', value: '' }); render(); } }, `+ ${bt('common.add')}`));
  }
  render();
  return { el: host, getFilter: buildFilter };
}

export function showRequestFold(label, getPayload) {
  const host = el('details', { class: 'bm-req-fold' });
  const sum = el('summary', { class: 'bm-req-sum' }, label || 'Show request');
  const body = el('div', {});
  host.append(sum, body);
  host.addEventListener('toggle', () => {
    if (host.open) {
      clear(body);
      body.appendChild(foldableJson('JSON', getPayload(), true));
    }
  });
  return host;
}
