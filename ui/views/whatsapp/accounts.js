// WhatsApp Manager Accounts: no list when <= 1 account, figures in one calm line, save button appears only when changed.
import { api } from '../../lib/api.js';
import { clear, el } from '../../lib/dom.js';
import { graph } from '../../lib/graph.js';
import { t } from '../../i18n/index.js';
import { graphErrorBox } from '../../components/controls.js';
import { icon } from '../../components/icons.js';
import {
  button, copyValue, emptyState, head, iconButton, listRow,
  panel, split, statusDot, toast,
} from '../../components/kit.js';
import { buildSelect, CURRENCIES, HEALTH_STATES, healthLabel, rawJsonFold, statusInline, waCtrl } from './helpers.js';
import { waLabel } from './labels.js';
import { createTimezonePicker } from './pickers.js';

export function renderAccountsView({ wabas, businessId, apps, selectedId, onSelect, onReload }) {
  let adding = false;
  let curId = selectedId || wabas[0]?.id || '';
  let rangeDays = 7;

  const showList = wabas.length > 1;
  const listPanel = showList ? panel({ surface: 'list', className: 'wa-fill' }) : null;
  const listScroll = showList ? el('div', { class: 'k-list' }) : null;
  const detailPanel = panel({ className: 'wa-fill' });
  const root = showList ? split(listPanel, detailPanel) : detailPanel;

  if (showList) {
    listPanel.append(
      head({
        title: t('wa.tab.accounts'),
        actions: [iconButton({ icon: icon.plus(16), label: t('wa.acc.new'), onClick: () => { adding = true; drawDetail(); } })],
      }),
      listScroll,
    );
  }

  const drawList = () => {
    if (!showList || !listScroll) return;
    clear(listScroll);
    for (const w of wabas) {
      const hs = w.fields?.health_state && w.fields.health_state !== 'ok';
      listScroll.appendChild(listRow({
        lead: statusDot(hs ? 'warn' : 'ok'),
        title: w.fields?.name || w.id,
        subtitle: waLabel(w.fields?.currency || 'USD'),
        active: !adding && w.id === curId,
        onClick: () => { adding = false; curId = w.id; onSelect(w.id); drawList(); drawDetail(); },
      }));
    }
  };

  const drawAdd = () => {
    const nameIn = el('input', { type: 'text', class: 'k-input', placeholder: 'Example Store WABA' });
    const curSel = buildSelect(CURRENCIES, 'USD', null, (c) => `${waLabel(c)} (${c})`);
    let tzVal = '0';
    const tzPicker = createTimezonePicker({ value: tzVal, onSelect: (v) => { tzVal = v; } });
    const errHost = el('div', { class: 'wa-err-slot', hidden: true });

    detailPanel.append(
      head({ title: t('wa.acc.new'), ruled: true }),
      el('div', { class: 'wa-detail-scroll' },
        el('div', { class: 'wa-detail-inner', style: { paddingTop: '16px' } },
          errHost,
          el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.acc.name')), nameIn),
          el('div', { class: 'wa-grid-2' },
            el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.acc.currency')), curSel),
            el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.acc.timezone')), tzPicker),
          ),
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
              const w = await waCtrl.createAccount({ name: nameIn.value.trim(), currency: curSel.value, timezone_id: tzVal, business_id: businessId });
              adding = false; curId = w.id; toast(t('wa.saved.accCreated'), 'ok'); await onReload(w.id);
            } catch (err) { errHost.hidden = false; errHost.appendChild(graphErrorBox(err)); }
          },
        }),
      ),
    );
  };

  const drawDetail = () => {
    clear(detailPanel);
    if (adding) { drawAdd(); return; }
    const waba = wabas.find((w) => w.id === curId) || wabas[0];
    if (!waba) {
      detailPanel.appendChild(emptyState({
        message: t('wa.acc.empty'),
        action: button({ label: t('wa.acc.new'), variant: 'main', onClick: () => { adding = true; drawDetail(); } }),
      }));
      return;
    }

    const f = waba.fields || {};
    const initial = {
      name: f.name || '',
      currency: f.currency || 'USD',
      timezone_id: String(f.timezone_id ?? '0'),
      health_state: f.health_state || 'ok',
      account_review_status: f.account_review_status || 'APPROVED',
    };
    let tzVal = initial.timezone_id;

    const errHost = el('div', { class: 'wa-err-slot', hidden: true });
    const nameIn = el('input', { type: 'text', class: 'k-input', value: initial.name });
    const curSel = buildSelect(CURRENCIES, initial.currency, null, (c) => `${waLabel(c)} (${c})`);
    const tzPicker = createTimezonePicker({ value: tzVal, onSelect: (v) => { tzVal = v; syncDirty(); } });
    const healthSel = buildSelect(HEALTH_STATES, initial.health_state, null, healthLabel);
    const reviewSel = buildSelect(['APPROVED', 'PENDING', 'REJECTED'], initial.account_review_status, null, waLabel);

    const saveFoot = el('div', { class: 'wa-form-foot', hidden: true });
    const isDirty = () => (
      nameIn.value !== initial.name
      || curSel.value !== initial.currency
      || tzVal !== initial.timezone_id
      || healthSel.value !== initial.health_state
      || reviewSel.value !== initial.account_review_status
    );
    const syncDirty = () => { saveFoot.hidden = !isDirty(); };
    nameIn.addEventListener('input', syncDirty);
    curSel.addEventListener('change', syncDirty);
    healthSel.addEventListener('change', syncDirty);
    reviewSel.addEventListener('change', syncDirty);

    const showErr = (err) => { clear(errHost); errHost.hidden = !err; if (err) errHost.appendChild(graphErrorBox(err)); };

    saveFoot.append(
      button({ label: t('wa.acc.discardChanges'), variant: 'quiet', onClick: () => drawDetail() }),
      button({
        label: t('wa.acc.saveChanges'),
        variant: 'main',
        onClick: async () => {
          showErr(null);
          try {
            await waCtrl.updateAccountMeta(waba.id, { name: nameIn.value.trim(), currency: curSel.value, timezone_id: tzVal });
            await api.setWabaState(waba.id, { health_state: healthSel.value, account_review_status: reviewSel.value });
            toast(t('wa.saved.accUpdated'), 'ok');
            await onReload(waba.id);
          } catch (err) { showErr(err); }
        },
      }),
    );

    const figuresLine = el('div', { class: 'wa-figures-line' });
    const subAppsHost = el('div', { class: 'wa-row-list' });
    const usersHost = el('div', { class: 'wa-row-list' });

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

      const sentTotal = (anaRes?.analytics?.data_points || []).reduce((acc, dp) => acc + (Number(dp.sent) || 0), 0);
      const convTotal = (convRes?.data?.[0]?.data_points || []).reduce((acc, dp) => acc + (Number(dp.conversation) || 0), 0);
      const costTotal = (priceRes?.data?.[0]?.data_points || []).reduce((acc, dp) => acc + (Number(dp.cost) || 0), 0);
      const callTotal = (callsRes?.data || []).length;

      clear(figuresLine);
      figuresLine.append(
        el('span', { class: 'wa-figure-item' }, el('span', { class: 'wa-figure-val' }, String(sentTotal)), t('wa.acc.messagesSent').toLowerCase()),
        el('span', { class: 'wa-figure-item' }, el('span', { class: 'wa-figure-val' }, String(convTotal)), t('wa.acc.conversations').toLowerCase()),
        el('span', { class: 'wa-figure-item' }, el('span', { class: 'wa-figure-val' }, `$${costTotal.toFixed(2)}`), t('wa.acc.cost').toLowerCase()),
        el('span', { class: 'wa-figure-item' }, el('span', { class: 'wa-figure-val' }, String(callTotal)), t('wa.acc.calls').toLowerCase()),
      );

      clear(subAppsHost);
      const subs = Array.isArray(subsRes?.data) ? subsRes.data : [];
      if (subs.length === 0) subAppsHost.appendChild(el('div', { class: 'wa-hint' }, t('biz.noSubscribedApps')));
      for (const s of subs) {
        const info = s.whatsapp_business_api_data || s;
        subAppsHost.appendChild(el('div', { class: 'wa-note-item' },
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 } },
            el('span', { style: { fontWeight: 500 } }, info.name || info.id),
            copyValue(info.id),
          ),
          button({
            label: t('wa.acc.unsubscribe'),
            variant: 'danger',
            size: 'sm',
            onClick: async () => {
              try { await graph.del(`/${waba.id}/subscribed_apps`); toast(t('wa.saved.accAppUnsubscribed'), 'ok'); await loadExtras(); }
              catch (err) { showErr(err); }
            },
          }),
        ));
      }

      clear(usersHost);
      const users = Array.isArray(usersRes?.data) ? usersRes.data : [];
      if (users.length === 0) usersHost.appendChild(el('div', { class: 'wa-hint' }, t('wa.acc.noUsers')));
      for (const u of users) {
        usersHost.appendChild(el('div', { class: 'wa-note-item' },
          el('div', {}, el('strong', {}, u.name || u.id), el('span', { class: 'k-muted k-mono', style: { marginLeft: '8px', fontSize: '12px' } }, u.id)),
          el('span', { class: 'wa-hint' }, (u.tasks || []).join(', ')),
        ));
      }
    };

    const rangeSel = buildSelect(['1', '7', '30', '90'], String(rangeDays), (v) => { rangeDays = Number(v); void loadExtras(); }, (d) => t('wa.acc.days', { d }));
    const appSel = buildSelect(apps.map((a) => a.id), apps[0]?.id || '', null, (id) => apps.find((a) => a.id === id)?.name || id);
    const hasHealthIssue = f.health_state && f.health_state !== 'ok';

    detailPanel.append(
      head({
        title: f.name || waba.id,
        ruled: true,
        actions: [
          statusInline(hasHealthIssue ? 'LIMITED' : 'APPROVED', hasHealthIssue ? healthLabel(f.health_state) : waLabel('APPROVED')),
          !showList ? button({ label: t('wa.acc.new'), variant: 'quiet', size: 'sm', onClick: () => { adding = true; drawDetail(); } }) : null,
        ].filter(Boolean),
      }),
      el('div', { class: 'wa-detail-scroll' },
        el('div', { class: 'wa-detail-inner', style: { paddingTop: '16px' } },
          errHost,
          el('div', { class: 'wa-inline', style: { justifyContent: 'space-between' } },
            copyValue(waba.id),
            el('div', { class: 'wa-hint' }, `${t('wa.acc.namespace')}: ${f.message_template_namespace || '—'} · ${waLabel(String(f.business_verification_status || 'verified').toUpperCase())}`),
          ),
          el('div', { class: 'wa-section' },
            el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.acc.figures')), rangeSel),
            figuresLine,
          ),
          el('div', { class: 'wa-section' },
            el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.acc.states'))),
            el('div', { class: 'wa-grid-2' },
              el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.acc.name')), nameIn),
              el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.acc.currency')), curSel),
              el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('wa.acc.timezone')), tzPicker),
              el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('biz.phone.health')), healthSel),
              el('div', { class: 'k-field' }, el('label', { class: 'k-label' }, t('biz.waba.reviewStatus')), reviewSel),
            ),
          ),
          el('div', { class: 'wa-section' },
            el('div', { class: 'wa-section-head' },
              el('h3', { class: 'wa-section-title' }, t('wa.acc.subApps')),
              apps.length > 0 ? el('div', { class: 'wa-inline', style: { flexWrap: 'nowrap', flexShrink: 0 } }, appSel, button({
                label: t('wa.acc.subscribe'),
                variant: 'quiet',
                size: 'sm',
                onClick: async () => {
                  try { await graph.post(`/${waba.id}/subscribed_apps`, {}); toast(t('wa.saved.accAppSubscribed'), 'ok'); await loadExtras(); }
                  catch (err) { showErr(err); }
                },
              })) : null,
            ),
            subAppsHost,
          ),
          el('div', { class: 'wa-section' },
            el('div', { class: 'wa-section-head' }, el('h3', { class: 'wa-section-title' }, t('wa.acc.users'))),
            usersHost,
          ),
          rawJsonFold(t('wa.rawJson'), f, false),
        ),
      ),
      saveFoot,
    );
    void loadExtras();
  };

  drawList();
  drawDetail();
  return root;
}
