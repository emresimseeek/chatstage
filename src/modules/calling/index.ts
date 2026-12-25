// WhatsApp Business Calling API module entry point.
// docs: business-messaging/whatsapp/calling.md
// docs: business-messaging/whatsapp/calling/reference.md
import { nodeType } from '../../core/route-match.ts';
import type { SimModule } from '../../core/types.ts';
import { clampCallingCallsOnRewind, handleCallsPost } from './calls.ts';
import { callingControlRoutes } from './control.ts';
import { clampCallingPermissionsOnRewind, handleGetCallPermissions, recordPermissionRequest, resolveContactKey } from './permissions.ts';
import { handleGetSettings, handleUpdateSettings } from './settings.ts';
import { getPhoneObject } from './store.ts';

const isPhone = (ctx: Parameters<typeof nodeType>[0], p: Record<string, string>): boolean =>
  nodeType(ctx, p.phoneId ?? '') === 'WhatsAppBusinessPhoneNumber';

const callingModule: SimModule = {
  name: 'calling',
  routes: [
    {
      method: 'POST',
      pattern: '/:phoneId/calls',
      public: true,
      match: isPhone,
      coverage: ['WhatsAppBusinessPhoneNumber/calls'],
      handler: handleCallsPost,
    },
    {
      method: 'GET',
      pattern: '/:phoneId/call_permissions',
      match: isPhone,
      coverage: ['WhatsAppBusinessPhoneNumber/call_permissions'],
      handler: handleGetCallPermissions,
    },
    {
      method: 'GET',
      pattern: '/:phoneId/settings',
      match: isPhone,
      coverage: ['WhatsAppBusinessPhoneNumber/settings'],
      handler: handleGetSettings,
    },
    {
      method: 'POST',
      pattern: '/:phoneId/settings',
      match: isPhone,
      coverage: ['WhatsAppBusinessPhoneNumber/settings'],
      handler: handleUpdateSettings,
    },
  ],
  control: callingControlRoutes,
  init(ctx): void {
    ctx.events.subscribe((event) => {
      if (event.type !== 'whatsapp.call_permission_request') return;
      const business = typeof event.data.business === 'string' ? event.data.business : '';
      const contact = typeof event.data.contact === 'string' ? event.data.contact : '';
      if (!business || !contact) return;
      const phone = getPhoneObject(ctx, business);
      if (!phone) return;
      recordPermissionRequest(ctx, phone, resolveContactKey(ctx, contact));
    });
    ctx.clock.onRewind?.((nowMs) => {
      clampCallingPermissionsOnRewind(ctx, nowMs);
      clampCallingCallsOnRewind(ctx, nowMs);
    });
  },
};

export default callingModule;
