// WhatsApp Manager Accounts page: new WABA, states, currency/timezone, subscribed apps, assigned users, figures.
import { api } from '../../lib/api.js';
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { copyableId, foldableJson, graphErrorBox, statusPill } from '../../components/controls.js';
import { showToast } from '../../components/modals.js';
import { buildSelect, CURRENCIES, HEALTH_STATES, healthLabel, kvRow, TIMEZONE_IDS, waCtrl } from './helpers.js';

export function renderAccountsView({ wabas, businessId, apps, selectedId, onSelect, onReload }) {
  const root = el('div', { class: 'wa-split' });
  const listPane = el('div', { class: 'wa-list-pane' });
  const listScroll = el('div', { class: 'wa-list-scroll' });
  const detailPane = el('div', { class: 'wa-detail-pane' });
  listPane.append(
    el('div', { class: 'wa-list-head' },
      el('strong', { style: { flex: 1 } }, t('wa.tab.accounts')),
      el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => { adding = true; drawDetail(); } }, t('wa.acc.new')),
    ),
    listScroll,
  );
  root.append(listPane, detailPane);

  let adding = false;
  let curId = selectedId || wabas[0]?.id || '';
  let rangeDays = 7;

  const drawList = () => {
    clear(listScroll);
    if (wabas.length === 0) {
      listScroll.appendChild(el('div', { class: 'empty-state' }, t('wa.noAccount')));
      return;
    }
    for (const w of wabas) {
      listScroll.appendChild(el('button', {
        type: 'button',
        class: `wa-list-item${!adding && w.id === curId ? ' active' : ''}`,
        onClick: () => { adding = false; curId = w.id; onSelect(w.id); drawList(); drawDetail(); },
      },
        el('div', { class: 'wa-list-text' },
          el('span', { class: 'wa-list-name' }, w.fields?.name || w.id),
          el('span', { class: 'wa-list-sub' }, `${w.fields?.currency || 'USD'} · ${w.id}`),
        ),
        statusPill(w.fields?.health_state && w.fields.health_state !== 'ok' ? 'LIMITED' : 'ACTIVE', undefined, { hideWhenOk: true }),
      ));
    }
  };

  const drawAdd = () => {
    const nameIn = el('input', { type: 'text', class: 'input', placeholder: 'Example Store WABA' });
    const curSel = buildSelect(CURRENCIES, 'USD');
    const tzSel = buildSelect(TIMEZONE_IDS, '0');
    const errHost = el('div', {});
    detailPane.appendChild(el('div', { class: 'wa-detail-inner' },
      el('div', { class: 'wa-page-head' }, el('h3', { class: 'wa-page-title' }, t('wa.acc.new'))),
      errHost,
      el('label', { class: 'field-label' }, t('wa.acc.name'), nameIn),
      el('div', { class: 'wa-grid-2' },
        el('label', { class: 'field-label' }, t('wa.acc.currency'), curSel),
        el('label', { class: 'field-label' }, t('wa.acc.timezone'), tzSel),
      ),
      el('div', { class: 'wa-inline' },
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: async () => {
          clear(errHost);
          try {
            const w = await waCtrl.createAccount({ name: nameIn.value.trim(), currency: curSel.value, timezone_id: tzSel.value, business_id: businessId });
            adding = false; curId = w.id;
            showToast(t('wa.saved'), 'ok');
            await onReload(w.id);
          } catch (err) { errHost.appendChild(graphErrorBox(err)); }
        } }, t('chat.create')),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => { adding = false; drawDetail(); } }, t('chat.cancel')),
      ),
    ));
  };

  const drawDetail = () => {
    clear(detailPane);
    if (adding) { drawAdd(); return; }
    const waba = wabas.find((w) => w.id === curId) || wabas[0];
    if (!waba) { detailPane.appendChild(el('div', { class: 'empty-state' }, t('wa.noAccount'))); return; }
    const f = waba.fields || {};
    const errHost = el('div', {});
    const nameIn = el('input', { type: 'text', class: 'input', value: f.name || '' });
    const curSel = buildSelect(CURRENCIES, f.currency || 'USD');
    const tzSel = buildSelect(TIMEZONE_IDS, String(f.timezone_id ?? '0'));
    const healthSel = buildSelect(HEALTH_STATES, f.health_state || 'ok', null, healthLabel);
    const reviewSel = buildSelect(['APPROVED', 'PENDING', 'REJECTED'], f.account_review_status || 'APPROVED');

    const subAppsHost = el('div', { class: 'wa-note-list' });
    const usersHost = el('div', { class: 'wa-note-list' });
    const kpiHost = el('div', { class: 'wa-kpi-row' });

    const loadExtras = async () => {
      const end = Math.floor(Date.now() / 1000);
      const start = end - rangeDays * 86400;
      const [subsRes, usersRes, anaRes, convRes, priceRes, callsRes] = await Promise.all([
        graph.get(`/${waba.id}/subscribed_apps`).catch(() => ({ data: [] })),
        businessId ? graph.get(`/${waba.id}/assigned_users`, { business: businessId }).catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
        graph.get(`/${waba.id}`, { fields: `analytics.start(${start}).end(${end}).granularity(DAY)` }).catch(() => null),
        graph.get(`/${waba.id}/conversation_analytics`, { start, end, granularity: 'DAILY' }).catch(() => null),
        graph.get(`/${waba.id}/pricing_analytics`, { start, end, granularity: 'DAILY' }).catch(() => null),
        api.listCalls(100).catch(() => ({ data: [] })),
      ]);

      clear(subAppsHost);
      const subs = Array.isArray(subsRes?.data) ? subsRes.data : [];
      if (subs.length === 0) subAppsHost.appendChild(el('div', { class: 'inline-hint' }, t('biz.noSubscribedApps')));
      for (const s of subs) {
        const info = s.whatsapp_business_api_data || s;
        subAppsHost.appendChild(el('div', { class: 'wa-note-item' },
          copyableId(info.id, info.name || info.id),
          el('button', { type: 'button', class: 'btn btn-danger btn-sm', onClick: async () => {
            try { await graph.del(`/${waba.id}/subscribed_apps`); showToast(t('wa.saved'), 'ok'); await loadExtras(); }
            catch (err) { clear(errHost); errHost.appendChild(graphErrorBox(err)); }
          } }, t('wa.acc.unsubscribe')),
        ));
      }

      clear(usersHost);
      const users = Array.isArray(usersRes?.data) ? usersRes.data : [];
      if (users.length === 0) usersHost.appendChild(el('div', { class: 'inline-hint' }, t('wa.acc.noUsers')));
      for (const u of users) {
        usersHost.appendChild(el('div', { class: 'wa-note-item' },
          el('div', {}, el('strong', {}, u.name || u.id), el('span', { class: 'muted mono', style: { marginLeft: '8px' } }, u.id)),
          el('div', { class: 'chip-list' }, (u.tasks || []).map((tk) => el('span', { class: 'chip mono' }, tk))),
        ));
      }

      const sentTotal = (anaRes?.analytics?.data_points || []).reduce((acc, dp) => acc + (Number(dp.sent) || 0), 0);
      const convTotal = (convRes?.data?.[0]?.data_points || []).reduce((acc, dp) => acc + (Number(dp.conversation) || 0), 0);
      const costTotal = (priceRes?.data?.[0]?.data_points || []).reduce((acc, dp) => acc + (Number(dp.cost) || 0), 0);
      const callTotal = (callsRes?.data || []).length;
      clear(kpiHost);
      kpiHost.append(
        el('div', { class: 'wa-kpi' }, el('span', { class: 'wa-kpi-label' }, t('wa.acc.messagesSent')), el('span', { class: 'wa-kpi-val' }, String(sentTotal))),
        el('div', { class: 'wa-kpi' }, el('span', { class: 'wa-kpi-label' }, t('wa.acc.conversations')), el('span', { class: 'wa-kpi-val' }, String(convTotal))),
        el('div', { class: 'wa-kpi' }, el('span', { class: 'wa-kpi-label' }, t('wa.acc.cost')), el('span', { class: 'wa-kpi-val' }, `$${costTotal.toFixed(2)}`)),
        el('div', { class: 'wa-kpi' }, el('span', { class: 'wa-kpi-label' }, t('wa.acc.calls')), el('span', { class: 'wa-kpi-val' }, String(callTotal))),
      );
    };

    const rangeSel = buildSelect(['1', '7', '30', '90'], String(rangeDays), (v) => { rangeDays = Number(v); void loadExtras(); }, (d) => t('wa.acc.days', { d }));
    const appSel = buildSelect(apps.map((a) => a.id), apps[0]?.id || '', null, (id) => apps.find((a) => a.id === id)?.name || id);

    detailPane.appendChild(el('div', { class: 'wa-detail-inner' },
      el('div', { class: 'wa-page-head' },
        el('div', { class: 'wa-page-title-wrap' }, el('h3', { class: 'wa-page-title' }, f.name || waba.id), copyableId(waba.id)),
        statusPill(f.health_state && f.health_state !== 'ok' ? 'LIMITED' : 'ACTIVE'),
      ),
      errHost,
      el('div', { class: 'wa-section' },
        el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.acc.figures')), rangeSel),
        kpiHost,
      ),
      el('div', { class: 'wa-section' },
        el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.acc.states'))),
        el('div', { class: 'wa-kv-grid' },
          kvRow(t('wa.acc.namespace'), el('span', { class: 'mono' }, f.message_template_namespace || '—')),
          kvRow(t('biz.waba.verification'), statusPill(f.business_verification_status || 'verified')),
        ),
        el('div', { class: 'wa-grid-2' },
          el('label', { class: 'field-label' }, t('wa.acc.name'), nameIn),
          el('label', { class: 'field-label' }, t('wa.acc.currency'), curSel),
          el('label', { class: 'field-label' }, t('wa.acc.timezone'), tzSel),
          el('label', { class: 'field-label' }, t('biz.phone.health'), healthSel),
          el('label', { class: 'field-label' }, t('biz.waba.reviewStatus'), reviewSel),
        ),
        el('div', {}, el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: async () => {
          clear(errHost);
          try {
            await waCtrl.updateAccountMeta(waba.id, { name: nameIn.value.trim(), currency: curSel.value, timezone_id: tzSel.value });
            await api.setWabaState(waba.id, { health_state: healthSel.value, account_review_status: reviewSel.value });
            showToast(t('wa.saved'), 'ok');
            await onReload(waba.id);
          } catch (err) { errHost.appendChild(graphErrorBox(err)); }
        } }, t('chat.save'))),
      ),
      el('div', { class: 'wa-section' },
        el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.acc.subApps')),
          apps.length > 0 ? el('div', { class: 'wa-inline' }, appSel, el('button', { type: 'button', class: 'btn btn-sm', onClick: async () => {
            try { await graph.post(`/${waba.id}/subscribed_apps`, {}); showToast(t('wa.saved'), 'ok'); await loadExtras(); }
            catch (err) { clear(errHost); errHost.appendChild(graphErrorBox(err)); }
          } }, t('wa.acc.subscribe'))) : null,
        ),
        subAppsHost,
      ),
      el('div', { class: 'wa-section' },
        el('div', { class: 'wa-section-head' }, el('span', {}, t('wa.acc.users'))),
        usersHost,
      ),
      foldableJson(t('wa.rawJson'), f, false),
    ));
    void loadExtras();
  };

  drawList();
  drawDetail();
  return root;
}
