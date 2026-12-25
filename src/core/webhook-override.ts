// Alternate callback addresses of WhatsApp business accounts and phone numbers.
// docs: business-messaging/whatsapp/webhooks/override.md
import type { SimStore } from './store.ts';

/** Only these fields follow an alternate address; all others go to the app's own callback. */
const OVERRIDABLE_FIELDS: ReadonlySet<string> = new Set([
  'messages', 'message_echoes', 'calls', 'consumer_profile', 'messaging_handovers', 'standby',
  'group_lifecycle_update', 'group_participants_update', 'group_settings_update', 'group_status_update',
  'smb_message_echoes', 'smb_app_state_sync', 'history', 'account_settings_update',
]);

export const MAX_OVERRIDE_URL_LENGTH = 200;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** The phone number a WhatsApp webhook payload is about, when it names one. */
export function phoneNumberIdOf(payload: Record<string, unknown>): string | undefined {
  const entry = asRecord(Array.isArray(payload.entry) ? payload.entry[0] : undefined);
  const change = asRecord(Array.isArray(entry?.changes) ? entry.changes[0] : undefined);
  const id = asRecord(asRecord(change?.value)?.metadata)?.phone_number_id;
  return typeof id === 'string' && id !== '' ? id : undefined;
}

/** The alternate address stored on a phone number. */
export function phoneOverrideUrl(store: SimStore, phoneId: string): string | undefined {
  const url = asRecord(store.getObject(phoneId)?.fields.webhook_configuration)?.phone_number;
  return typeof url === 'string' && url !== '' ? url : undefined;
}

/** The alternate address for an event: the phone number's first, then the business account's. */
export function overrideCallbackUrl(
  store: SimStore,
  event: { object: string; field: string; phoneNumberId?: string },
  accountOverride: string | undefined,
): string | undefined {
  if (event.object !== 'whatsapp_business_account') return accountOverride;
  if (!OVERRIDABLE_FIELDS.has(event.field)) return undefined;
  return (event.phoneNumberId ? phoneOverrideUrl(store, event.phoneNumberId) : undefined) ?? accountOverride;
}
