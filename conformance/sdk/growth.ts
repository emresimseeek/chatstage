// SDK conformance checks for Custom Audiences, Conversions API, Lead Forms, and Catalog items_batch.
// Docs: ads-commerce/marketing-api/audiences, conversions-api, lead-ads, catalog/batch-api
import { createHash } from 'node:crypto';
import type { CheckResult, ConformanceEnv } from '../types.ts';
import { loadSdk, runCheck } from './helpers.ts';

function sha256(val: string): string {
  return createHash('sha256').update(val.trim().toLowerCase(), 'utf8').digest('hex');
}

export async function runGrowthSdk(env: ConformanceEnv, results: CheckResult[]): Promise<void> {
  const sdk = loadSdk(env.httpUrl);
  const api = sdk.FacebookAdsApi.init(env.seed.systemToken, 'en_US', false);
  const account = new sdk.AdAccount(env.seed.adAccountId, {}, undefined, api);

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'audiences',
      name: 'Create CustomAudience and upload hashed users via SDK',
      docPage: 'ads-commerce/marketing-api/audiences/guides/custom-audiences',
      request: `POST /${env.seed.adAccountId}/customaudiences -> POST /<id>/users`,
      impact: 'high',
    },
    async () => {
      const aud = await account.createCustomAudience(['id'], {
        name: 'Conformance Audience',
        subtype: 'CUSTOM',
        description: 'SDK conformance test audience',
        customer_file_source: 'USER_PROVIDED_ONLY',
      });
      const audId = String(aud.id || aud._data['id'] || '');
      if (!audId) return { ok: false, expected: 'audience id', actual: JSON.stringify(aud._data) };
      const addRes = await aud.createUser([], {
        payload: {
          schema: ['EMAIL_SHA256'],
          data: [[sha256('alice@example.invalid')], [sha256('bob@example.invalid')]],
        },
      });
      const numReceived = Number(addRes['num_received'] ?? 0);
      return { ok: numReceived === 2, expected: 'num_received: 2', actual: JSON.stringify(addRes) };
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'conversions',
      name: 'Send Conversions API Purchase event via EventRequest SDK',
      docPage: 'ads-commerce/marketing-api/conversions-api/using-the-api',
      request: 'POST /<pixel_id>/events (EventRequest)',
      impact: 'high',
    },
    async () => {
      const pixRes = await api.call('POST', [env.seed.adAccountId, 'adspixels'], { name: 'Conformance Pixel' });
      const pixelId = String(pixRes['id'] ?? '');
      if (!pixelId) return { ok: false, expected: 'pixel id', actual: JSON.stringify(pixRes) };
      const userData = new sdk.UserData();
      userData.setEmails(['buyer@example.invalid']);
      userData.setClientIpAddress('127.0.0.1');
      userData.setClientUserAgent('chatstage-conformance/1.0');
      const content = new sdk.Content();
      content.setId('sku-001');
      content.setQuantity(1);
      const customData = new sdk.CustomData();
      customData.setCurrency('USD');
      customData.setValue(49.99);
      customData.setContents([content]);
      const event = new sdk.ServerEvent();
      event.setEventName('Purchase');
      event.setEventTime(Math.floor(env.baseTimeMs / 1000));
      event.setEventId('evt-conf-001');
      event.setEventSourceUrl('https://example.invalid/checkout');
      event.setActionSource('website');
      event.setUserData(userData);
      event.setCustomData(customData);

      const req = new sdk.EventRequest(env.seed.systemToken, pixelId);
      req.setEvents([event]);
      req.setTestEventCode('TEST1234');
      const resp = await req.execute();
      const eventsReceived = Number(resp['events_received'] ?? 0);
      return { ok: eventsReceived === 1, expected: 'events_received: 1', actual: JSON.stringify(resp) };
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'leads',
      name: 'Create LeadgenForm, submit lead, and read leads via SDK',
      docPage: 'ads-commerce/marketing-api/guides/lead-ads/retrieving',
      request: `POST /${env.seed.pageId}/leadgen_forms -> GET /<form_id>/leads`,
      impact: 'high',
    },
    async () => {
      const pageApi = sdk.FacebookAdsApi.init(env.seed.pageToken, 'en_US', false);
      const page = new sdk.Page(env.seed.pageId, {}, undefined, pageApi);
      const form = await page.createLeadGenForm(['id'], {
        name: 'Conformance Form',
        questions: [{ type: 'EMAIL', key: 'email', label: 'Email' }],
        privacy_policy: { url: 'https://example.invalid/privacy' },
      });
      const formId = String(form.id || form._data['id'] || '');
      if (!formId) return { ok: false, expected: 'form id', actual: JSON.stringify(form._data) };
      await env.control('POST', `/_sim/leads/${formId}/submit`, {
        answers: [{ name: 'email', values: ['lead@example.invalid'] }],
      });
      const leads = await form.getLeads(['id', 'field_data', 'created_time']);
      const ok = leads.length >= 1 && Array.isArray(leads[0]?._data?.['field_data']);
      return { ok, expected: 'at least 1 lead with field_data', actual: JSON.stringify(leads.map((l) => l._data)) };
    },
  );

  await runCheck(
    results,
    {
      suite: 'sdk',
      module: 'catalog',
      name: 'Create ProductCatalog and run items_batch via SDK',
      docPage: 'ads-commerce/commerce-platform/catalog/batch-api',
      request: `POST /${env.seed.businessId}/owned_product_catalogs -> POST /<catalog_id>/items_batch`,
      impact: 'high',
    },
    async () => {
      const biz = new sdk.Business(env.seed.businessId, {}, undefined, api);
      const catalog = await biz.createOwnedProductCatalog(['id'], { name: 'Conformance Catalog', vertical: 'commerce' });
      const catalogId = String(catalog.id || catalog._data['id'] || '');
      if (!catalogId) return { ok: false, expected: 'catalog id', actual: JSON.stringify(catalog._data) };
      const batchRes = await catalog.createItemsBatch([], {
        item_type: 'PRODUCT_ITEM',
        requests: [
          {
            method: 'CREATE',
            data: {
              id: 'sku-conf-1',
              title: 'Example Lamp',
              description: 'A sample lamp item',
              availability: 'in stock',
              condition: 'new',
              price: '19.99 USD',
              link: 'https://example.invalid/lamp',
              image_link: 'https://example.invalid/lamp.jpg',
              brand: 'Example Brand',
            },
          },
        ],
      });
      const handles = batchRes['handles'];
      const ok = Array.isArray(handles) && handles.length > 0;
      return { ok, expected: 'handles non-empty array', actual: JSON.stringify(batchRes) };
    },
  );
}
