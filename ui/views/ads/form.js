// Slide-over sheet form for creating and editing Campaign, AdSet, and Ad.
import { clear, el } from '../../lib/dom.js';
import { t } from '../../i18n/index.js';
import { graphErrorBox } from '../../components/controls.js';
import { button, field, input, select, sheet, toast } from '../../components/kit.js';

const OBJECTIVES = ['OUTCOME_SALES', 'OUTCOME_LEADS', 'OUTCOME_TRAFFIC', 'OUTCOME_ENGAGEMENT', 'OUTCOME_AWARENESS', 'OUTCOME_APP_PROMOTION'];
const BID_STRATEGIES = ['LOWEST_COST_WITHOUT_CAP', 'LOWEST_COST_WITH_BID_CAP', 'COST_CAP', 'LOWEST_COST_WITH_MIN_ROAS'];
const BILLING_EVENTS = ['IMPRESSIONS', 'LINK_CLICKS', 'POST_ENGAGEMENT', 'PAGE_LIKES', 'THRUPLAY', 'APP_INSTALLS'];
const OPT_GOALS = ['OFFSITE_CONVERSIONS', 'VALUE', 'LINK_CLICKS', 'LANDING_PAGE_VIEWS', 'IMPRESSIONS', 'REACH', 'LEAD_GENERATION', 'CONVERSATIONS', 'POST_ENGAGEMENT', 'APP_INSTALLS'];
const SAC_OPTIONS = ['NONE', 'HOUSING', 'EMPLOYMENT', 'FINANCIAL_PRODUCTS_SERVICES', 'CREDIT', 'ISSUES_ELECTIONS_POLITICS'];

export function openAdsEntityModal({ mode, level, existing, parentId, state, onSubmit }) {
  const errHost = el('div');
  const nameIn = input({ value: existing?.name || '', placeholder: `My ${level}`, required: true });
  const statusSel = select({ options: ['ACTIVE', 'PAUSED', 'ARCHIVED'], value: existing?.configured_status || existing?.status || 'PAUSED' });
  const validateChk = el('input', { type: 'checkbox' });

  const fields = { nameIn, statusSel };
  const body = el('form', { class: 'ads-sheet-form' },
    el('div', { class: 'ads-form-grid' },
      field({ label: t('ads.form.name'), control: nameIn }),
      field({ label: t('ads.form.status'), control: statusSel }),
    ),
  );

  if (level === 'campaign') {
    fields.objSel = select({ options: OBJECTIVES, value: existing?.objective || 'OUTCOME_SALES' });
    const curSac = Array.isArray(existing?.special_ad_categories) && existing.special_ad_categories[0] ? existing.special_ad_categories[0] : 'NONE';
    fields.sacSel = select({ options: SAC_OPTIONS, value: curSac });
    fields.dailyIn = input({ type: 'number', value: existing?.daily_budget ? String(existing.daily_budget) : '' });
    fields.lifeIn = input({ type: 'number', value: existing?.lifetime_budget ? String(existing.lifetime_budget) : '' });
    body.append(
      el('div', { class: 'ads-form-grid' },
        field({ label: t('ads.form.objective'), control: fields.objSel }),
        field({ label: t('ads.form.sac'), control: fields.sacSel }),
        field({ label: t('ads.form.dailyBudget'), control: fields.dailyIn }),
        field({ label: t('ads.form.lifetimeBudget'), control: fields.lifeIn }),
      ),
      el('div', { class: 'ads-note k-muted' }, t('ads.form.budgetHint')),
    );
  } else if (level === 'adset') {
    const campOpts = state.campaigns.map((c) => ({ value: c.id, label: c.name || c.id }));
    fields.campSel = select({ options: campOpts, value: existing?.campaign_id || parentId || state.campaigns[0]?.id || '', disabled: mode === 'edit' });
    fields.optSel = select({ options: OPT_GOALS, value: existing?.optimization_goal || 'OFFSITE_CONVERSIONS' });
    fields.billSel = select({ options: BILLING_EVENTS, value: existing?.billing_event || 'IMPRESSIONS' });
    fields.bidSel = select({ options: BID_STRATEGIES, value: existing?.bid_strategy || 'LOWEST_COST_WITHOUT_CAP' });
    fields.bidAmtIn = input({ type: 'number', value: existing?.bid_amount ? String(existing.bid_amount) : '' });
    fields.dailyIn = input({ type: 'number', value: existing?.daily_budget ? String(existing.daily_budget) : '' });
    fields.lifeIn = input({ type: 'number', value: existing?.lifetime_budget ? String(existing.lifetime_budget) : '' });
    const countries = existing?.targeting?.geo_locations?.countries?.join(', ') || 'US';
    fields.countriesIn = input({ value: countries });
    fields.ageMinIn = input({ type: 'number', value: String(existing?.targeting?.age_min ?? 18) });
    fields.ageMaxIn = input({ type: 'number', value: String(existing?.targeting?.age_max ?? 65) });
    fields.dsaBenIn = input({ value: existing?.dsa_beneficiary || '' });
    fields.dsaPayIn = input({ value: existing?.dsa_payor || '' });
    fields.promotedPageIn = input({ value: existing?.promoted_object?.page_id || state.pageId || '' });

    body.append(
      field({ label: t('ads.form.campaign'), control: fields.campSel }),
      el('div', { class: 'ads-form-grid' },
        field({ label: t('ads.form.optGoal'), control: fields.optSel }),
        field({ label: t('ads.form.billingEvent'), control: fields.billSel }),
        field({ label: t('ads.form.bidStrategy'), control: fields.bidSel }),
        field({ label: t('ads.form.bidAmount'), control: fields.bidAmtIn }),
        field({ label: t('ads.form.dailyBudget'), control: fields.dailyIn }),
        field({ label: t('ads.form.lifetimeBudget'), control: fields.lifeIn }),
      ),
      el('div', { class: 'ads-note k-muted' }, t('ads.form.budgetHint')),
      el('div', { class: 'ads-form-grid' },
        field({ label: t('ads.form.countries'), control: fields.countriesIn }),
        field({ label: t('ads.form.promotedPage'), control: fields.promotedPageIn }),
        field({ label: t('ads.form.ageMin'), control: fields.ageMinIn }),
        field({ label: t('ads.form.ageMax'), control: fields.ageMaxIn }),
        field({ label: t('ads.form.dsaBeneficiary'), control: fields.dsaBenIn }),
        field({ label: t('ads.form.dsaPayor'), control: fields.dsaPayIn }),
      ),
    );
  } else {
    const adsetOpts = state.adsets.map((a) => ({ value: a.id, label: a.name || a.id }));
    fields.adsetSel = select({ options: adsetOpts, value: existing?.adset_id || parentId || state.adsets[0]?.id || '', disabled: mode === 'edit' });
    const crOpts = [
      { value: '__new__', label: t('ads.form.creativeNew') },
      ...state.creatives.map((c) => ({ value: c.id, label: c.name || c.id })),
    ];
    fields.crSel = select({ options: crOpts, value: existing?.creative?.id || '__new__' });
    fields.crTitleIn = input({ value: '' });
    fields.crBodyIn = el('textarea', { class: 'k-textarea', rows: '2' });
    fields.crLinkIn = input({ value: 'https://example.invalid/shop' });
    const inlineWrap = el('div', { class: 'ads-form-grid', hidden: Boolean(existing?.creative?.id) },
      field({ label: t('ads.form.creativeTitle'), control: fields.crTitleIn }),
      field({ label: t('ads.form.creativeLink'), control: fields.crLinkIn }),
      el('div', { class: 'ads-form-span' }, field({ label: t('ads.form.creativeBody'), control: fields.crBodyIn })),
    );
    fields.crSel.addEventListener('change', () => { inlineWrap.hidden = fields.crSel.value !== '__new__'; });
    body.append(
      field({ label: t('ads.form.adset'), control: fields.adsetSel }),
      field({ label: t('ads.form.creative'), control: fields.crSel }),
      inlineWrap,
    );
  }

  body.append(
    el('label', { class: 'ads-check' }, validateChk, el('span', {}, t('ads.form.validateOnly'))),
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

  let sh = { close: () => {} };
  const submitBtn = button({
    label: t(mode === 'edit' ? 'ads.form.save' : 'ads.form.create'),
    variant: 'main',
    onClick: () => void handleSubmit(),
  });

  async function handleSubmit() {
    clear(errHost);
    submitBtn.disabled = true;
    try {
      await onSubmit(buildPayload(), validateChk.checked);
      if (validateChk.checked) {
        toast(t('ads.form.validatedOk'), 'ok');
      } else {
        toast(t('ads.saved'), 'ok');
        sh.close();
      }
    } catch (err) {
      errHost.appendChild(graphErrorBox(err));
    } finally {
      submitBtn.disabled = false;
    }
  }

  body.addEventListener('submit', (ev) => {
    ev.preventDefault();
    void handleSubmit();
  });

  const titleKey = mode === 'edit' ? 'ads.form.editTitle' : 'ads.form.createTitle';
  sh = sheet({
    title: t(titleKey, { level: t(`ads.level.${level}`) }),
    body,
    footer: [
      button({ label: t('chat.cancel'), variant: 'quiet', onClick: () => sh.close() }),
      submitBtn,
    ],
  });
  nameIn.focus();
}
