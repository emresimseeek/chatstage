// WhatsApp Manager view orchestrator: Templates, Numbers, Accounts, Flows.
import { api } from '../lib/api.js';
import { clear, el } from '../lib/dom.js';
import { graph, loadWorld } from '../lib/graph.js';
import { navigate } from '../lib/router.js';
import { t } from '../i18n/index.js';
import { graphErrorBox } from '../components/controls.js';
import { panel, select, skeleton, tabs } from '../components/kit.js';
import { renderAccountsView } from './whatsapp/accounts.js';
import { renderFlowsView } from './whatsapp/flows.js';
import { openUnsavedModal, waCtrl } from './whatsapp/helpers.js';
import { renderNumbersView } from './whatsapp/numbers.js';
import { renderSendTemplatePage, renderTemplateLibrary } from './whatsapp/template-actions.js';
import { createTemplateEditor } from './whatsapp/template-editor.js';
import { renderTemplatesList } from './whatsapp/templates-list.js';

const TABS = ['templates', 'numbers', 'accounts', 'flows'];

export function createWhatsappView() {
  const root = panel({ className: 'wa-mgr' });
  const topPanel = el('header', { class: 'wa-top-panel' });
  const body = el('div', { class: 'wa-body' });
  root.append(topPanel, body);

  let dirty = false;
  let routeParts = [];
  let activeTab = 'templates';
  let wabaId = '';
  let businessId = '';
  let apps = [];
  let wabas = [];
  let phones = [];
  let templates = [];
  let flows = [];
  let contacts = [];
  let statsMap = new Map();
  let autoApprove = false;
  let selectedTemplateId = '';
  let loading = false;
  let error = null;

  const setDirty = (val) => { dirty = Boolean(val); };

  const go = (parts, nextWaba = wabaId) => {
    const doNav = () => {
      dirty = false;
      navigate({ view: 'whatsapp', parts, waba: nextWaba });
    };
    if (dirty) openUnsavedModal(doNav);
    else doNav();
  };

  window.addEventListener('beforeunload', (ev) => {
    if (dirty) { ev.preventDefault(); ev.returnValue = ''; }
  });

  function renderHeader() {
    clear(topPanel);
    const tabBar = tabs({
      items: TABS.map((k) => ({ id: k, label: t(`wa.tab.${k}`) })),
      active: activeTab,
      onChange: (id) => { selectedTemplateId = ''; go([id]); },
    });

    const right = el('div', { class: 'wa-top-right' });
    if (wabas.length > 1) {
      const wabaSel = select({
        options: wabas.map((w) => ({ value: w.id, label: w.fields?.name || w.id })),
        value: wabaId,
        ariaLabel: t('wa.tab.accounts'),
        onChange: () => { wabaId = wabaSel.value; selectedTemplateId = ''; go([activeTab], wabaId); void loadData(); },
      });
      wabaSel.classList.add('wa-waba-pick');
      right.appendChild(wabaSel);
    }

    topPanel.append(
      el('h1', { class: 'wa-top-title' }, t('wa.title')),
      tabBar.el,
    );
    if (right.childElementCount > 0) topPanel.append(right);
  }

  function renderContent() {
    clear(body);
    if (loading) {
      body.appendChild(panel({ className: 'wa-fill' }, el('div', { class: 'wa-scroll' }, skeleton(6))));
      return;
    }
    if (error) {
      body.appendChild(panel({ className: 'wa-fill' }, el('div', { class: 'wa-scroll' }, graphErrorBox(error))));
      return;
    }

    if (activeTab === 'accounts') {
      body.appendChild(renderAccountsView({
        wabas, businessId, apps,
        selectedId: routeParts[1] || wabaId,
        onSelect: (id) => { wabaId = id; navigate({ view: 'whatsapp', parts: ['accounts', id], waba: id }, true); },
        onReload: async (id) => { if (id) wabaId = id; await loadData(); },
      }));
      return;
    }

    if (!wabaId) {
      body.appendChild(panel({ className: 'wa-fill' },
        el('div', { class: 'k-empty' }, el('p', { style: { margin: 0 } }, t('wa.noAccount'))),
      ));
      return;
    }

    const appId = apps[0]?.id || '';
    if (activeTab === 'numbers') {
      body.appendChild(renderNumbersView({
        wabaId, appId, phones,
        selectedId: routeParts[1] || '',
        onSelect: (id) => navigate({ view: 'whatsapp', parts: ['numbers', id], waba: wabaId }, true),
        onReload: async () => loadData(),
      }));
      return;
    }

    if (activeTab === 'flows') {
      body.appendChild(renderFlowsView({
        wabaId, flows,
        selectedId: routeParts[1] || '',
        onSelect: (id) => navigate({ view: 'whatsapp', parts: ['flows', id], waba: wabaId }, true),
        onReload: async () => loadData(),
      }));
      return;
    }

    const sub = routeParts[1] || '';
    const subId = routeParts[2] || '';
    if (sub === 'new') {
      body.appendChild(createTemplateEditor({
        mode: 'create', wabaId, appId, setDirty,
        onBack: () => go(['templates']),
        onSaved: async () => { await loadData(); navigate({ view: 'whatsapp', parts: ['templates'], waba: wabaId }); },
      }));
    } else if (sub === 'library') {
      body.appendChild(renderTemplateLibrary({
        onBack: () => go(['templates']),
        onUse: (preset) => {
          clear(body);
          body.appendChild(createTemplateEditor({
            mode: 'create', template: preset, wabaId, appId, setDirty,
            onBack: () => go(['templates', 'library']),
            onSaved: async () => { await loadData(); navigate({ view: 'whatsapp', parts: ['templates'], waba: wabaId }); },
          }));
        },
      }));
    } else if (sub === 'edit' && subId) {
      const tpl = templates.find((x) => x.id === subId);
      body.appendChild(createTemplateEditor({
        mode: 'edit', template: tpl, wabaId, appId, setDirty,
        onBack: () => go(['templates']),
        onSaved: async () => { await loadData(); navigate({ view: 'whatsapp', parts: ['templates'], waba: wabaId }); },
      }));
    } else if (sub === 'add-lang' && subId) {
      const tpl = templates.find((x) => x.id === subId);
      body.appendChild(createTemplateEditor({
        mode: 'addLang', template: tpl, wabaId, appId, setDirty,
        onBack: () => go(['templates']),
        onSaved: async () => { await loadData(); navigate({ view: 'whatsapp', parts: ['templates'], waba: wabaId }); },
      }));
    } else if (sub === 'send' && subId) {
      const tpl = templates.find((x) => x.id === subId);
      if (tpl) body.appendChild(renderSendTemplatePage({ template: tpl, phones, contacts, onBack: () => go(['templates']) }));
      else go(['templates']);
    } else {
      if (sub === 'review' && subId) selectedTemplateId = subId;
      body.appendChild(renderTemplatesList({
        wabaId, templates, statsMap, autoApprove,
        selectedId: selectedTemplateId,
        onSelectDetail: (tpl) => {
          selectedTemplateId = tpl ? tpl.id : '';
          navigate({ view: 'whatsapp', parts: tpl ? ['templates', 'review', tpl.id] : ['templates'], waba: wabaId }, true);
        },
        onToggleAuto: async (next) => {
          autoApprove = next;
          await waCtrl.saveReviewSettings({ auto_approve_templates: next }).catch(() => {});
        },
        onNew: () => go(['templates', 'new']),
        onLibrary: () => go(['templates', 'library']),
        onEdit: (tpl) => go(['templates', 'edit', tpl.id]),
        onAddLang: (tpl) => go(['templates', 'add-lang', tpl.id]),
        onSend: (tpl) => go(['templates', 'send', tpl.id]),
        onReload: () => loadData(),
      }));
    }
  }

  async function loadData(silent = false) {
    if (!silent) { loading = true; error = null; renderContent(); }
    try {
      const [world, revSet, ctRes] = await Promise.all([
        loadWorld(true),
        waCtrl.getReviewSettings().catch(() => ({ auto_approve_templates: false })),
        api.listContacts('whatsapp', undefined, 100).catch(() => ({ data: [] })),
      ]);
      const objects = Array.isArray(world?.objects) ? world.objects : [];
      apps = Array.isArray(world?.apps) ? world.apps : [];
      businessId = objects.find((o) => o.type === 'Business')?.id || '';
      wabas = objects.filter((o) => o.type === 'WhatsAppBusinessAccount');
      if (!wabaId || !wabas.some((w) => w.id === wabaId)) wabaId = wabas[0]?.id || '';
      autoApprove = Boolean(revSet?.auto_approve_templates);
      contacts = Array.isArray(ctRes?.data) ? ctRes.data : [];

      if (wabaId) {
        const [phRes, tplRes, flRes, stRes] = await Promise.all([
          graph.get(`/${wabaId}/phone_numbers`, {
            fields: 'id,display_phone_number,verified_name,status,quality_rating,code_verification_status,name_status,messaging_limit_tier,webhook_configuration',
            limit: 100,
          }).catch(() => ({ data: [] })),
          graph.get(`/${wabaId}/message_templates`, {
            fields: 'id,name,language,category,parameter_format,components,status,quality_score,rejected_reason,last_updated_time',
            limit: 100,
          }).catch(() => ({ data: [] })),
          graph.get(`/${wabaId}/flows`).catch(() => ({ data: [] })),
          waCtrl.templateStats(wabaId).catch(() => ({ data: [] })),
        ]);
        const phObjMap = new Map(objects.filter((o) => o.type === 'WhatsAppBusinessPhoneNumber').map((o) => [o.id, o]));
        phones = (phRes?.data || []).map((p) => phObjMap.get(p.id) || { id: p.id, fields: p });
        templates = Array.isArray(tplRes?.data) ? tplRes.data : [];
        const flObjMap = new Map(objects.filter((o) => o.type === 'WhatsAppExtension').map((o) => [o.id, o]));
        flows = (flRes?.data || []).map((fl) => ({ ...fl, flow_json: flObjMap.get(fl.id)?.fields?.flow_json }));
        statsMap = new Map((stRes?.data || []).map((s) => [s.id, s]));
      } else {
        phones = []; templates = []; flows = []; statsMap = new Map();
      }
      if (selectedTemplateId && !templates.some((x) => x.id === selectedTemplateId)) {
        selectedTemplateId = '';
      }
      loading = false;
      renderHeader();
      renderContent();
    } catch (err) {
      loading = false; error = err; renderHeader(); renderContent();
    }
  }

  return {
    el: root,
    canLeave(proceed) {
      if (!dirty) return true;
      openUnsavedModal(() => { dirty = false; proceed(); });
      return false;
    },
    mount(route) {
      routeParts = Array.isArray(route?.parts) && route.parts.length > 0 ? route.parts : ['templates'];
      activeTab = TABS.includes(routeParts[0]) ? routeParts[0] : 'templates';
      if (routeParts[0] === 'templates' && routeParts[1] === 'review' && routeParts[2]) {
        selectedTemplateId = routeParts[2];
      } else if (routeParts[0] !== 'templates') {
        selectedTemplateId = '';
      }
      if (route?.waba) wabaId = route.waba;
      renderHeader();
      void loadData();
    },
    handleEvent(ev) {
      if (dirty) return;
      if (ev.type.startsWith('template.') || ev.type === 'business.updated' || ev.type === 'chat.status' || ev.type === '_reconnected') {
        void loadData(true);
      }
    },
    refreshLabels() { renderHeader(); renderContent(); },
  };
}
