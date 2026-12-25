// POST /{phone-number-id} with webhook_configuration: the number's alternate callback address.
// docs: business-messaging/whatsapp/webhooks/override.md
import { invalidParameter } from '../../core/errors.ts';
import type { RequestContext } from '../../core/types.ts';
import { MAX_OVERRIDE_URL_LENGTH } from '../../core/webhook-override.ts';

/** Checks and verifies the requested address; returns what is stored on the number (nothing when it is taken away). */
export async function checkedPhoneCallback(ctx: RequestContext, raw: unknown): Promise<Record<string, unknown>> {
  const config = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const url = config.override_callback_uri;
  if (typeof url !== 'string') {
    throw invalidParameter('webhook_configuration must contain override_callback_uri', 'webhook_configuration');
  }
  if (url === '') return {};
  if (url.length > MAX_OVERRIDE_URL_LENGTH) {
    throw invalidParameter(`override_callback_uri must be at most ${MAX_OVERRIDE_URL_LENGTH} characters long`, 'webhook_configuration');
  }
  const token = typeof config.verify_token === 'string' ? config.verify_token : '';
  const check = await ctx.webhooks.verifyEndpoint(url, token);
  if (!check.ok) {
    throw invalidParameter(`The URL couldn't be validated. Callback verification failed: ${check.error ?? 'unknown'}`, 'webhook_configuration');
  }
  return { phone_number: url };
}
