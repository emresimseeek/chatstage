// Plain modal form for creating and editing Campaign, AdSet, and Ad using Meta's Graph API fields.
import { clear, el } from '../../lib/dom.js';
import { t } from '../../i18n/index.js';
import { graphErrorBox } from '../../components/controls.js';
import { closeModal, showToast } from '../../components/modals.js';

const OBJECTIVES = ['OUTCOME_SALES', 'OUTCOME_LEADS', 'OUTCOME_TRAFFIC', 'OUTCOME_ENGAGEMENT', 'OUTCOME_AWARENESS', 'OUTCOME_APP_PROMOTION'];
const BID_STRATEGIES = ['LOWEST_COST_WITHOUT_CAP', 'LOWEST_COST_WITH_BID_CAP', 'COST_CAP', 'LOWEST_COST_WITH_MIN_ROAS'];
const BILLING_EVENTS = ['IMPRESSIONS', 'LINK_CLICKS', 'POST_ENGAGEMENT', 'PAGE_LIKES', 'THRUPLAY', 'APP_INSTALLS'];
const OPT_GOALS = ['OFFSITE_CONVERSIONS', 'VALUE', 'LINK_CLICKS', 'LANDING_PAGE_VIEWS', 'IMPRESSIONS', 'REACH', 'LEAD_GENERATION', 'CONVERSATIONS', 'POST_ENGAGEMENT', 'APP_INSTALLS'];
const SAC_OPTIONS = ['NONE', 'HOUSING', 'EMPLOYMENT', 'FINANCIAL_PRODUCTS_SERVICES', 'CREDIT', 'ISSUES_ELECTIONS_POLITICS'];

function buildSelect(options, selectedVal) {
  return el('select', { class: 'select' },
    options.map((o) => el('option', { value: o, selected: String(selectedVal) === String(o) }, o)),
  );
}

export function openAdsEntityModal({ mode, level, existing, parentId, state, onSubmit }) {
  const root = document.getElementById('modal-root');
  if (!root) return;
  clear(root);

  const errHost = el('div');
  const nameIn = el('input', { type: 'text', class: 'input', value: existing?.name || '', placeholder: `My ${level}` });
  const statusSel = buildSelect(['ACTIVE', 'PAUSED', 'ARCHIVED'], existing?.configured_status || existing?.status || 'PAUSED');
  const validateChk = el('input', { type: 'checkbox' });

  const fields = { nameIn, statusSel };
  const body = el('div', { class: 'modal-body' },
    el('div', { class: 'form-grid' },
      el('label', { class: 'field-label' }, t('ads.form.name'), nameIn),
      el('label', { class: 'field-label' }, t('ads.form.status'), statusSel),
    ),
  );

  if (level === 'campaign') {
    fields.objSel = buildSelect(OBJECTIVES, existing?.objective || 'OUTCOME_SALES');
    const curSac = Array.isArray(existing?.special_ad_categories) && existing.special_ad_categories[0] ? existing.special_ad_categories[0] : 'NONE';
    fields.sacSel = buildSelect(SAC_OPTIONS, curSac);
    fields.dailyIn = el('input', { type: 'number', class: 'input tabular', value: existing?.daily_budget ? String(existing.daily_budget) : '' });
    fields.lifeIn = el('input', { type: 'number', class: 'input tabular', value: existing?.lifetime_budget ? String(existing.lifetime_budget) : '' });
    body.append(
      el('div', { class: 'form-grid' },
        el('label', { class: 'field-label' }, t('ads.form.objective'), fields.objSel),
        el('label', { class: 'field-label' }, t('ads.form.sac'), fields.sacSel),
        el('label', { class: 'field-label' }, t('ads.form.dailyBudget'), fields.dailyIn),
        el('label', { class: 'field-label' }, t('ads.form.lifetimeBudget'), fields.lifeIn),
      ),
      el('div', { class: 'inline-hint' }, t('ads.form.budgetHint')),
    );
  } else if (level === 'adset') {
    const campOpts = state.campaigns.map((c) => el('option', { value: c.id, selected: (existing?.campaign_id || parentId || state.campaigns[0]?.id) === c.id }, c.name || c.id));
    fields.campSel = el('select', { class: 'select', disabled: mode === 'edit' }, campOpts);
    fields.optSel = buildSelect(OPT_GOALS, existing?.optimization_goal || 'OFFSITE_CONVERSIONS');
    fields.billSel = buildSelect(BILLING_EVENTS, existing?.billing_event || 'IMPRESSIONS');
    fields.bidSel = buildSelect(BID_STRATEGIES, existing?.bid_strategy || 'LOWEST_COST_WITHOUT_CAP');
    fields.bidAmtIn = el('input', { type: 'number', class: 'input tabular', value: existing?.bid_amount ? String(existing.bid_amount) : '' });
    fields.dailyIn = el('input', { type: 'number', class: 'input tabular', value: existing?.daily_budget ? String(existing.daily_budget) : '' });
    fields.lifeIn = el('input', { type: 'number', class: 'input tabular', value: existing?.lifetime_budget ? String(existing.lifetime_budget) : '' });
    const countries = existing?.targeting?.geo_locations?.countries?.join(', ') || 'US';
    fields.countriesIn = el('input', { type: 'text', class: 'input', value: countries });
    fields.ageMinIn = el('input', { type: 'number', class: 'input tabular', value: String(existing?.targeting?.age_min ?? 18) });
    fields.ageMaxIn = el('input', { type: 'number', class: 'input tabular', value: String(existing?.targeting?.age_max ?? 65) });
    fields.dsaBenIn = el('input', { type: 'text', class: 'input', value: existing?.dsa_beneficiary || '' });
    fields.dsaPayIn = el('input', { type: 'text', class: 'input', value: existing?.dsa_payor || '' });
    fields.promotedPageIn = el('input', { type: 'text', class: 'input', value: existing?.promoted_object?.page_id || state.pageId || '' });

    body.append(
      el('label', { class: 'field-label' }, t('ads.form.campaign'), fields.campSel),
      el('div', { class: 'form-grid' },
        el('label', { class: 'field-label' }, t('ads.form.optGoal'), fields.optSel),
        el('label', { class: 'field-label' }, t('ads.form.billingEvent'), fields.billSel),
        el('label', { class: 'field-label' }, t('ads.form.bidStrategy'), fields.bidSel),
        el('label', { class: 'field-label' }, t('ads.form.bidAmount'), fields.bidAmtIn),
        el('label', { class: 'field-label' }, t('ads.form.dailyBudget'), fields.dailyIn),
        el('label', { class: 'field-label' }, t('ads.form.lifetimeBudget'), fields.lifeIn),
      ),
      el('div', { class: 'inline-hint' }, t('ads.form.budgetHint')),
      el('div', { class: 'form-grid' },
        el('label', { class: 'field-label' }, t('ads.form.countries'), fields.countriesIn),
        el('label', { class: 'field-label' }, t('ads.form.promotedPage'), fields.promotedPageIn),
        el('label', { class: 'field-label' }, t('ads.form.ageMin'), fields.ageMinIn),
        el('label', { class: 'field-label' }, t('ads.form.ageMax'), fields.ageMaxIn),
        el('label', { class: 'field-label' }, t('ads.form.dsaBeneficiary'), fields.dsaBenIn),
        el('label', { class: 'field-label' }, t('ads.form.dsaPayor'), fields.dsaPayIn),
      ),
    );
  } else {
    const adsetOpts = state.adsets.map((a) => el('option', { value: a.id, selected: (existing?.adset_id || parentId || state.adsets[0]?.id) === a.id }, a.name || a.id));
    fields.adsetSel = el('select', { class: 'select', disabled: mode === 'edit' }, adsetOpts);
    const crOpts = [
      el('option', { value: '__new__' }, t('ads.form.creativeNew')),
      ...state.creatives.map((c) => el('option', { value: c.id, selected: (existing?.creative?.id || '') === c.id }, c.name || c.id)),
    ];
    fields.crSel = el('select', { class: 'select' }, crOpts);
    fields.crTitleIn = el('input', { type: 'text', class: 'input', value: '' });
    fields.crBodyIn = el('textarea', { class: 'textarea', rows: '2' });
    fields.crLinkIn = el('input', { type: 'text', class: 'input', value: 'https://example.invalid/shop' });
    const inlineWrap = el('div', { class: 'form-grid', hidden: Boolean(existing?.creative?.id) },
      el('label', { class: 'field-label' }, t('ads.form.creativeTitle'), fields.crTitleIn),
      el('label', { class: 'field-label' }, t('ads.form.creativeLink'), fields.crLinkIn),
      el('label', { class: 'field-label', style: { gridColumn: '1 / -1' } }, t('ads.form.creativeBody'), fields.crBodyIn),
    );
    fields.crSel.addEventListener('change', () => { inlineWrap.hidden = fields.crSel.value !== '__new__'; });
    body.append(
      el('label', { class: 'field-label' }, t('ads.form.adset'), fields.adsetSel),
      el('label', { class: 'field-label' }, t('ads.form.creative'), fields.crSel),
      inlineWrap,
    );
  }

  body.append(
    el('label', { class: 'check-row' }, validateChk, el('span', {}, t('ads.form.validateOnly'))),
    errHost,
  );

  function buildPayload() {
    const p = { name: fields.nameIn.value.trim(), status: fields.statusSel.value };
    if (validateChk.checked) p.execution_options = ['validate_only'];
    if (level === 'campaign') {
      p.objective = fields.objSel.value;
      p.special_ad_categories = fields.sacSel.value === 'NONE' ? [] : [fields.sacSel.value];
      if (fields.dailyIn.value) p.daily_budget = Number(fields.dailyIn.value);
      if (fields.lifeIn.value) p.lifetime_budget = Number(fields.lifeIn.value);
    } else if (level === 'adset') {
      if (mode === 'create') p.campaign_id = fields.campSel.value;
      p.optimization_goal = fields.optSel.value;
      p.billing_event = fields.billSel.value;
      p.bid_strategy = fields.bidSel.value;
      if (fields.bidAmtIn.value) p.bid_amount = Number(fields.bidAmtIn.value);
      if (fields.dailyIn.value) p.daily_budget = Number(fields.dailyIn.value);
      if (fields.lifeIn.value) p.lifetime_budget = Number(fields.lifeIn.value);
      const countries = fields.countriesIn.value.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
      p.targeting = {
        geo_locations: { countries },
        age_min: Number(fields.ageMinIn.value) || 18,
        age_max: Number(fields.ageMaxIn.value) || 65,
      };
      if (fields.dsaBenIn.value.trim()) p.dsa_beneficiary = fields.dsaBenIn.value.trim();
      if (fields.dsaPayIn.value.trim()) p.dsa_payor = fields.dsaPayIn.value.trim();
      if (fields.promotedPageIn.value.trim()) p.promoted_object = { page_id: fields.promotedPageIn.value.trim() };
    } else {
      if (mode === 'create') p.adset_id = fields.adsetSel.value;
      if (fields.crSel.value === '__new__') {
        p.creative = {
          object_story_spec: {
            page_id: state.pageId || '100000000040',
            link_data: {
              name: fields.crTitleIn.value.trim() || p.name,
              message: fields.crBodyIn.value.trim(),
              link: fields.crLinkIn.value.trim() || 'https://example.invalid',
            },
          },
        };
      } else if (mode === 'create' || fields.crSel.value !== existing?.creative?.id) {
        p.creative = { creative_id: fields.crSel.value };
      }
    }
    return p;
  }

  const submitBtn = el('button', { type: 'submit', class: 'btn btn-primary' }, t(mode === 'edit' ? 'ads.form.save' : 'ads.form.create'));
  const titleKey = mode === 'edit' ? 'ads.form.editTitle' : 'ads.form.createTitle';
  const form = el('form', {
    class: 'modal-panel ads-form-modal',
    onSubmit: async (ev) => {
      ev.preventDefault();
      clear(errHost);
      submitBtn.disabled = true;
      try {
        const res = await onSubmit(buildPayload(), validateChk.checked);
        if (validateChk.checked) {
          showToast(t('ads.form.validatedOk'), 'ok');
        } else {
          showToast(t('ads.saved'), 'ok');
          closeModal();
        }
        void res;
      } catch (err) {
        errHost.appendChild(graphErrorBox(err));
      } finally {
        submitBtn.disabled = false;
      }
    },
  },
    el('div', { class: 'modal-header' },
      el('h3', { class: 'modal-title' }, t(titleKey, { level: t(`ads.level.${level}`) })),
      el('button', { type: 'button', class: 'icon-btn', 'aria-label': t('chat.close'), onClick: closeModal }, '×'),
    ),
    body,
    el('div', { class: 'modal-footer' },
      el('button', { type: 'button', class: 'btn', onClick: closeModal }, t('chat.cancel')),
      submitBtn,
    ),
  );

  const backdrop = el('div', { class: 'modal-backdrop', onClick: (e) => { if (e.target === backdrop) closeModal(); } }, form);
  root.appendChild(backdrop);
  nameIn.focus();
}
