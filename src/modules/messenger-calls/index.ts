// Messenger Calling API module entry point.
// docs: business-messaging/messenger-platform/calling.md
import { nodeType } from '../../core/route-match.ts';
import type { SimModule } from '../../core/types.ts';
import { clampCallsOnRewind, handleCallMetricsPost, handleCallsPost } from './calls.ts';
import { messengerCallsControlRoutes } from './control.ts';
import { clampPermissionsOnRewind, handleGetCallPermissions, recordPermissionRequest } from './permissions.ts';
import { handleFeatureStatusPost, handleGetCallSettings, handlePostCallSettings } from './settings.ts';

const isPage = (ctx: Parameters<typeof nodeType>[0], p: Record<string, string>): boolean =>
  nodeType(ctx, p.pageId ?? 'me') === 'Page';

const messengerCallsModule: SimModule = {
  name: 'messenger-calls',
  routes: [
    {
      method: 'POST',
      pattern: '/:pageId/calls',
      match: isPage,
      coverage: ['Page/calls'],
      handler: handleCallsPost,
    },
    {
      method: 'GET',
      pattern: '/:pageId/messenger_call_permissions',
      match: isPage,
      coverage: ['Page/messenger_call_permissions'],
      handler: handleGetCallPermissions,
    },
    {
      method: 'GET',
      pattern: '/:pageId/messenger_call_settings',
      match: isPage,
      coverage: ['Page/messenger_call_settings'],
      handler: handleGetCallSettings,
    },
    {
      method: 'POST',
      pattern: '/:pageId/messenger_call_settings',
      match: isPage,
      coverage: ['Page/messenger_call_settings'],
      handler: handlePostCallSettings,
    },
    {
      method: 'POST',
      pattern: '/:pageId/business_messaging_feature_status',
      match: isPage,
      coverage: ['Page/business_messaging_feature_status'],
      handler: handleFeatureStatusPost,
    },
    {
      method: 'POST',
      pattern: '/:pageId/call_metrics',
      match: isPage,
      coverage: ['Page/call_metrics'],
      handler: handleCallMetricsPost,
    },
  ],
  control: messengerCallsControlRoutes,
  init(ctx): void {
    ctx.events.subscribe((event) => {
      if (event.type !== 'messenger.call_permission_request') return;
      const business = typeof event.data.business === 'string' ? event.data.business : '';
      const contact = typeof event.data.contact === 'string' ? event.data.contact : '';
      if (!business || !contact) return;
      recordPermissionRequest(ctx, business, contact);
    });
    ctx.clock.onRewind?.((nowMs) => {
      clampPermissionsOnRewind(ctx, nowMs);
      clampCallsOnRewind(ctx, nowMs);
    });
  },
};

export default messengerCallsModule;
