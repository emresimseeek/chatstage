// WhatsApp Business Calling API module entry point.
// docs: business-messaging/whatsapp/calling.md
// docs: business-messaging/whatsapp/calling/reference.md
import { nodeType } from '../../core/route-match.ts';
import type { SimModule } from '../../core/types.ts';
import { handleCallsPost } from './calls.ts';
import { callingControlRoutes } from './control.ts';
import { handleGetCallPermissions } from './permissions.ts';
import { handleGetSettings, handleUpdateSettings } from './settings.ts';

const callingModule: SimModule = {
  name: 'calling',
  routes: [
    {
      method: 'POST',
      pattern: '/:phoneId/calls',
      coverage: ['WhatsAppBusinessPhoneNumber/calls'],
      handler: handleCallsPost,
    },
    {
      method: 'GET',
      pattern: '/:phoneId/call_permissions',
      coverage: ['WhatsAppBusinessPhoneNumber/call_permissions'],
      handler: handleGetCallPermissions,
    },
    {
      method: 'GET',
      pattern: '/:phoneId/settings',
      match: (ctx, p) => nodeType(ctx, p.phoneId ?? '') === 'WhatsAppBusinessPhoneNumber',
      coverage: ['WhatsAppBusinessPhoneNumber/settings'],
      handler: handleGetSettings,
    },
    {
      method: 'POST',
      pattern: '/:phoneId/settings',
      match: (ctx, p) => nodeType(ctx, p.phoneId ?? '') === 'WhatsAppBusinessPhoneNumber',
      coverage: ['WhatsAppBusinessPhoneNumber/settings'],
      handler: handleUpdateSettings,
    },
  ],
  control: callingControlRoutes,
};

export default callingModule;
