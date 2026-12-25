// WhatsApp Cloud API module entry point (messages, media, templates, phone numbers, flows, control).
// docs: business-messaging/whatsapp/about-the-platform.md
import { GraphError, unknownObject } from '../../core/errors.ts';
import { nodeType } from '../../core/route-match.ts';
import type { SimModule } from '../../core/types.ts';
import { waParamError } from './errors.ts';
import {
  computeConversationAnalytics,
  computePricingAnalytics,
  computeTemplateAnalytics,
  computeWabaAnalytics,
  handleWabaAnalyticsEdge,
} from './analytics.ts';
import { buildWhatsappControlRoutes } from './control.ts';
import { buildWhatsappManageControlRoutes } from './manage-control.ts';
import { seedWhatsapp, upgradeWhatsappSeedMedia } from './seed.ts';
import {
  buildMediaInfoPayload,
  handleDeleteMediaById,
  handleDownloadMedia,
  handleGetMediaById,
  handleResumableUploadTransfer,
  handleStartResumableUpload,
  handleUploadMedia,
} from './media.ts';
import { handleSendMessage } from './messages.ts';
import { checkedPhoneCallback } from './phone-callback.ts';
import { getPortfolioMessagingTier } from './limits.ts';
import {
  PHONE_DEFAULT_FIELDS,
  WABA_DEFAULT_FIELDS,
  computeHealthStatus,
  computePhoneThroughput,
  computePhoneWebhookConfig,
  computeWabaOwnershipType,
  computeWabaReviewStatus,
  computeWabaVerificationStatus,
  handleBlockUsers,
  handleBusinessProfile,
  handleCommerceSettings,
  handleConversationalAutomation,
  handleCreatePhoneNumber,
  handleDeregisterPhone,
  handleFlowAction,
  handleListPhoneNumbers,
  handleQrCodes,
  handleRegisterPhone,
  handleRequestCode,
  handleVerifyCode,
  handleWabaFlows,
} from './phone.ts';
import {
  clampWhatsappClockRewind,
  deleteMediaMeta,
  findBusinessForWaba,
  getMediaMeta,
  getTemplate,
  TYPE_FLOW,
  TYPE_MEDIA,
  TYPE_PHONE,
  TYPE_TEMPLATE,
  TYPE_WABA,
} from './state.ts';
import { dispatchTemplateComponentsWebhook } from './webhooks.ts';
import {
  DEFAULT_TEMPLATE_FIELDS,
  handleCreateTemplate,
  handleDeleteTemplates,
  handleEditTemplate,
  handleGetTemplateLibrary,
  handleListTemplates,
} from './templates.ts';

const BSP_ONLY_WABA_FIELDS = new Set(['on_behalf_of_business_info', 'primary_funding_id', 'purchase_order_number']);

const isPhone = (ctx: Parameters<typeof nodeType>[0], p: Record<string, string>): boolean =>
  nodeType(ctx, p.phoneId ?? '') === TYPE_PHONE;
const isWaba = (ctx: Parameters<typeof nodeType>[0], p: Record<string, string>): boolean =>
  nodeType(ctx, p.wabaId ?? '') === TYPE_WABA;
const isFlow = (ctx: Parameters<typeof nodeType>[0], p: Record<string, string>): boolean =>
  nodeType(ctx, p.flowId ?? '') === TYPE_FLOW;

const whatsappModule: SimModule = {
  name: 'whatsapp',
  routes: [
    // Messages
    { method: 'POST', pattern: '/:phoneId/messages', public: true, match: isPhone, coverage: ['WhatsAppBusinessPhoneNumber/messages'], handler: handleSendMessage },
    // Media upload, download and resumable uploads
    { method: 'POST', pattern: '/:phoneId/media', public: true, match: isPhone, coverage: ['WhatsAppBusinessPhoneNumber/media'], handler: handleUploadMedia },
    { method: 'GET', pattern: '/whatsapp_media/download', handler: handleDownloadMedia },
    { method: 'GET', pattern: '/whatsapp_business/attachments', handler: handleDownloadMedia },
    { method: 'POST', pattern: '/:appId/uploads', match: (ctx, p) => p.appId === 'app' || nodeType(ctx, p.appId ?? '') === 'Application', handler: handleStartResumableUpload },
    { method: 'GET', pattern: '/:session', match: (_ctx, p) => (p.session ?? '').startsWith('upload:'), handler: handleResumableUploadTransfer },
    { method: 'POST', pattern: '/:session', match: (_ctx, p) => (p.session ?? '').startsWith('upload:'), handler: handleResumableUploadTransfer },
    { method: 'GET', pattern: '/:id', match: (ctx, p) => nodeType(ctx, p.id ?? '') === TYPE_MEDIA && !ctx.req.query.has('fields') && typeof ctx.req.params.fields !== 'string', handler: (ctx, p) => handleGetMediaById(ctx, p.id ?? '') },
    { method: 'DELETE', pattern: '/:id', match: (ctx, p) => nodeType(ctx, p.id ?? '') === TYPE_MEDIA, handler: (ctx, p) => handleDeleteMediaById(ctx, p.id ?? '') },
    { method: 'POST', pattern: '/:id', match: (ctx, p) => nodeType(ctx, p.id ?? '') === TYPE_TEMPLATE, handler: (ctx, p) => handleEditTemplate(ctx, p.id ?? '') },
    // Templates
    { method: 'GET', pattern: '/message_template_library', handler: handleGetTemplateLibrary },
    { method: 'GET', pattern: '/:wabaId/message_templates', match: isWaba, coverage: ['WhatsAppBusinessAccount/message_templates'], handler: handleListTemplates },
    { method: 'POST', pattern: '/:wabaId/message_templates', match: isWaba, coverage: ['WhatsAppBusinessAccount/message_templates'], handler: handleCreateTemplate },
    { method: 'DELETE', pattern: '/:wabaId/message_templates', match: isWaba, coverage: ['WhatsAppBusinessAccount/message_templates'], handler: handleDeleteTemplates },
    // Phone numbers & account
    { method: 'GET', pattern: '/:wabaId/phone_numbers', match: isWaba, coverage: ['WhatsAppBusinessAccount/phone_numbers'], handler: handleListPhoneNumbers },
    { method: 'POST', pattern: '/:wabaId/phone_numbers', match: isWaba, coverage: ['WhatsAppBusinessAccount/phone_numbers'], handler: handleCreatePhoneNumber },
    { method: 'GET', pattern: '/:wabaId/conversation_analytics', match: isWaba, handler: (ctx, p) => handleWabaAnalyticsEdge(ctx, p, 'conversation_analytics') },
    { method: 'GET', pattern: '/:wabaId/pricing_analytics', match: isWaba, handler: (ctx, p) => handleWabaAnalyticsEdge(ctx, p, 'pricing_analytics') },
    { method: 'GET', pattern: '/:wabaId/template_analytics', match: isWaba, handler: (ctx, p) => handleWabaAnalyticsEdge(ctx, p, 'template_analytics') },
    { method: 'POST', pattern: '/:phoneId/register', match: isPhone, coverage: ['WhatsAppBusinessPhoneNumber/register'], handler: handleRegisterPhone },
    { method: 'POST', pattern: '/:phoneId/deregister', match: isPhone, coverage: ['WhatsAppBusinessPhoneNumber/deregister'], handler: handleDeregisterPhone },
    { method: 'POST', pattern: '/:phoneId/request_code', match: isPhone, coverage: ['WhatsAppBusinessPhoneNumber/request_code'], handler: handleRequestCode },
    { method: 'POST', pattern: '/:phoneId/verify_code', match: isPhone, coverage: ['WhatsAppBusinessPhoneNumber/verify_code'], handler: handleVerifyCode },
    { method: 'GET', pattern: '/:phoneId/whatsapp_business_profile', match: isPhone, coverage: ['WhatsAppBusinessPhoneNumber/whatsapp_business_profile'], handler: handleBusinessProfile },
    { method: 'POST', pattern: '/:phoneId/whatsapp_business_profile', match: isPhone, coverage: ['WhatsAppBusinessPhoneNumber/whatsapp_business_profile'], handler: handleBusinessProfile },
    { method: 'GET', pattern: '/:phoneId/whatsapp_commerce_settings', match: isPhone, coverage: ['WhatsAppBusinessPhoneNumber/whatsapp_commerce_settings'], handler: handleCommerceSettings },
    { method: 'POST', pattern: '/:phoneId/whatsapp_commerce_settings', match: isPhone, coverage: ['WhatsAppBusinessPhoneNumber/whatsapp_commerce_settings'], handler: handleCommerceSettings },
    { method: 'POST', pattern: '/:phoneId/conversational_automation', match: isPhone, handler: handleConversationalAutomation },
    { method: 'GET', pattern: '/:phoneId/block_users', match: isPhone, coverage: ['WhatsAppBusinessPhoneNumber/block_users'], handler: handleBlockUsers },
    { method: 'POST', pattern: '/:phoneId/block_users', match: isPhone, coverage: ['WhatsAppBusinessPhoneNumber/block_users'], handler: handleBlockUsers },
    { method: 'DELETE', pattern: '/:phoneId/block_users', match: isPhone, coverage: ['WhatsAppBusinessPhoneNumber/block_users'], handler: handleBlockUsers },
    { method: 'GET', pattern: '/:phoneId/message_qrdls', match: isPhone, handler: handleQrCodes },
    { method: 'POST', pattern: '/:phoneId/message_qrdls', match: isPhone, handler: handleQrCodes },
    { method: 'GET', pattern: '/:phoneId/message_qrdls/:code', match: isPhone, handler: handleQrCodes },
    { method: 'DELETE', pattern: '/:phoneId/message_qrdls/:code', match: isPhone, handler: handleQrCodes },
    // Flows
    { method: 'GET', pattern: '/:wabaId/flows', match: isWaba, coverage: ['WhatsAppBusinessAccount/flows'], handler: handleWabaFlows },
    { method: 'POST', pattern: '/:wabaId/flows', match: isWaba, coverage: ['WhatsAppBusinessAccount/flows'], handler: handleWabaFlows },
    { method: 'GET', pattern: '/:flowId/assets', match: isFlow, handler: (ctx, p) => handleFlowAction(ctx, p, 'assets') },
    { method: 'POST', pattern: '/:flowId/assets', match: isFlow, handler: (ctx, p) => handleFlowAction(ctx, p, 'assets') },
    { method: 'POST', pattern: '/:flowId/publish', match: isFlow, handler: (ctx, p) => handleFlowAction(ctx, p, 'publish') },
    { method: 'POST', pattern: '/:flowId/deprecate', match: isFlow, handler: (ctx, p) => handleFlowAction(ctx, p, 'deprecate') },
  ],
  hooks: {
    [TYPE_PHONE]: {
      defaultFields: PHONE_DEFAULT_FIELDS,
      beforeUpdate: async (ctx, _obj, params) => {
        if (params.webhook_configuration !== undefined) {
          params = { ...params, webhook_configuration: await checkedPhoneCallback(ctx, params.webhook_configuration) };
        }
        if (params.pin !== undefined && /^\d{6}$/.test(String(params.pin).trim())) {
          return { ...params, pin: String(params.pin).trim(), is_pin_enabled: true };
        }
        return params;
      },
      read: {
        health_status: (ctx, obj) => computeHealthStatus(ctx, obj, 'PHONE_NUMBER'),
        throughput: (_ctx, obj) => computePhoneThroughput(obj),
        quality_score: (_ctx, obj) => {
          if (obj.fields.quality_score && typeof obj.fields.quality_score === 'object' && !Array.isArray(obj.fields.quality_score)) {
            return obj.fields.quality_score;
          }
          const score = typeof obj.fields.quality_rating === 'string' ? obj.fields.quality_rating : 'UNKNOWN';
          return { score };
        },
        webhook_configuration: (ctx, obj) => computePhoneWebhookConfig(ctx, obj),
        is_pin_enabled: (_ctx, obj) => Boolean(obj.fields.is_pin_enabled),
        new_name_status: (_ctx, obj) => (typeof obj.fields.new_name_status === 'string' ? obj.fields.new_name_status : 'NONE'),
        search_visibility: (_ctx, obj) => (typeof obj.fields.search_visibility === 'string' ? obj.fields.search_visibility : 'VISIBLE'),
        certificate: (_ctx, obj) => (typeof obj.fields.certificate === 'string' ? obj.fields.certificate : undefined),
        conversational_automation: (_ctx, obj) => obj.fields.conversational_automation,
        whatsapp_business_manager_messaging_limit: (ctx, obj) => getPortfolioMessagingTier(ctx, obj),
        messaging_limit_tier: (ctx, obj) => getPortfolioMessagingTier(ctx, obj),
      },
    },
    [TYPE_WABA]: {
      defaultFields: WABA_DEFAULT_FIELDS,
      beforeRead: (ctx, obj, fieldNames) => {
        if (!fieldNames.some((f) => BSP_ONLY_WABA_FIELDS.has(f))) return;
        const biz = findBusinessForWaba(ctx, obj.id);
        if (biz?.fields.is_bsp === true) return;
        throw new GraphError({
          status: 400,
          code: 10,
          type: 'OAuthException',
          message: 'You do not have permission to perform this action. This action requires that the Business that owns this App is a Business Solution Provider for WhatsApp.',
        });
      },
      read: {
        health_status: (ctx, obj) => computeHealthStatus(ctx, obj, 'WABA'),
        status: (_ctx, obj) => (typeof obj.fields.status === 'string' ? obj.fields.status : 'ACTIVE'),
        account_review_status: (_ctx, obj) => computeWabaReviewStatus(obj),
        business_verification_status: (ctx, obj) => computeWabaVerificationStatus(ctx, obj),
        ownership_type: (_ctx, obj) => computeWabaOwnershipType(obj),
        analytics: (ctx, obj) => computeWabaAnalytics(ctx, obj),
        conversation_analytics: (ctx, obj) => computeConversationAnalytics(ctx, obj),
        pricing_analytics: (ctx, obj) => computePricingAnalytics(ctx, obj),
        template_analytics: (ctx, obj) => computeTemplateAnalytics(ctx, obj),
        whatsapp_business_manager_messaging_limit: (ctx, obj) => getPortfolioMessagingTier(ctx, obj),
      },
    },
    [TYPE_TEMPLATE]: {
      defaultFields: DEFAULT_TEMPLATE_FIELDS,
      beforeUpdate: (ctx, obj, params) => {
        const status = String(obj.fields.status ?? '');
        if (!['APPROVED', 'REJECTED', 'PAUSED'].includes(status)) {
          throw waParamError(`Template in status '${status}' cannot be edited.`);
        }
        if (typeof params.category === 'string' && status === 'APPROVED' && params.category.toUpperCase() !== String(obj.fields.category)) {
          throw waParamError('Cannot edit the category of an approved template.');
        }
        return { ...params, last_updated_time: ctx.clock.nowMs() };
      },
      afterUpdate: (ctx, obj) => {
        const tpl = getTemplate(ctx, obj.id);
        if (tpl) void dispatchTemplateComponentsWebhook(ctx, tpl);
      },
      read: {
        health_status: (ctx, obj) => computeHealthStatus(ctx, obj, 'MESSAGE_TEMPLATE'),
        disable_ios_autofill: (_ctx, obj) => Boolean(obj.fields.disable_ios_autofill),
        is_primary_device_delivery_only: (_ctx, obj) => Boolean(obj.fields.is_primary_device_delivery_only),
      },
    },
    [TYPE_MEDIA]: {
      read: {
        messaging_product: () => 'whatsapp',
        url: (ctx, obj) => {
          const meta = getMediaMeta(ctx, obj.id);
          return meta ? buildMediaInfoPayload(ctx, meta).url : undefined;
        },
        mime_type: (ctx, obj) => getMediaMeta(ctx, obj.id)?.mime_type,
        sha256: (ctx, obj) => getMediaMeta(ctx, obj.id)?.sha256,
        file_size: (ctx, obj) => getMediaMeta(ctx, obj.id)?.file_size,
      },
      beforeDelete: (ctx, obj) => {
        const meta = getMediaMeta(ctx, obj.id);
        const filter = ctx.req.query.get('phone_number_id');
        if (meta && filter && meta.owner_id !== filter) {
          throw unknownObject(obj.id);
        }
        deleteMediaMeta(ctx, obj.id);
      },
    },
  },
  control: [...buildWhatsappControlRoutes(), ...buildWhatsappManageControlRoutes()],
  init(ctx): void {
    upgradeWhatsappSeedMedia(ctx);
    ctx.clock.onRewind?.((nowMs) => clampWhatsappClockRewind(ctx, nowMs));
  },
  seed: seedWhatsapp,
};

export { handleDeleteMediaById, handleEditTemplate, handleResumableUploadTransfer, getTemplate };
export default whatsappModule;
