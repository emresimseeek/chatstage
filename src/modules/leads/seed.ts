// Seed data for Lead Ads: preserves LeadgenForm 100000000301 (minimal & full)
// and adds two sample lead submissions in full mode without dispatching webhooks.
import { isMinimalSeed } from '../../../seed/mode.ts';
import type { SimContext } from '../../core/types.ts';
import { toIsoTimestamp } from './logic.ts';

const HOUR = 60 * 60 * 1000;

export function seedLeads(ctx: SimContext): void {
  const page = ctx.store.listObjects('Page', 1)[0];
  if (!page) return;
  const now = ctx.clock.nowMs();
  const formId = '100000000301';

  if (!ctx.store.getObject(formId)) {
    ctx.store.putObject({
      id: formId,
      type: 'LeadgenForm',
      fields: {
        id: formId,
        name: 'Example Retail Inquiry Form',
        page_id: page.id,
        status: 'ACTIVE',
        locale: 'en_US',
        privacy_policy_url: 'https://example.invalid/privacy',
        questions: [
          { type: 'FULL_NAME', key: 'full_name' },
          { type: 'EMAIL', key: 'email' },
          { type: 'PHONE', key: 'phone_number' },
          { type: 'CUSTOM', key: 'preferred_product', label: 'Which product are you interested in?' },
        ],
        created_time: toIsoTimestamp(now - 48 * HOUR),
      },
      created: now - 48 * HOUR,
      updated: now,
      deleted: false,
    });
    ctx.store.connect(page.id, 'leadgen_forms', formId);
  }

  if (isMinimalSeed(ctx)) return;

  const sampleLeads = [
    {
      id: '100000000311',
      createdAt: now - 16 * HOUR,
      isOrganic: false,
      fieldData: [
        { name: 'full_name', values: ['Ayşe Yılmaz'] },
        { name: 'email', values: ['ayse.yilmaz@example.invalid'] },
        { name: 'phone_number', values: ['+15550100311'] },
        { name: 'preferred_product', values: ['Keten Mutfak Önlüğü'] },
      ],
    },
    {
      id: '100000000312',
      createdAt: now - 29 * HOUR,
      isOrganic: true,
      fieldData: [
        { name: 'full_name', values: ['Oliver Grant'] },
        { name: 'email', values: ['oliver.grant@example.invalid'] },
        { name: 'phone_number', values: ['+15550100312'] },
        { name: 'preferred_product', values: ['Ceramic Pour-Over Mug'] },
      ],
    },
  ];

  for (const lead of sampleLeads) {
    if (ctx.store.getObject(lead.id)) continue;
    ctx.store.putObject({
      id: lead.id,
      type: 'Lead',
      fields: {
        id: lead.id,
        form_id: formId,
        page_id: page.id,
        field_data: lead.fieldData,
        custom_disclaimer_responses: [],
        is_organic: lead.isOrganic,
        is_test: false,
        created_time: toIsoTimestamp(lead.createdAt),
      },
      created: lead.createdAt,
      updated: lead.createdAt,
      deleted: false,
    });
    ctx.store.connect(formId, 'leads', lead.id);
  }
}
