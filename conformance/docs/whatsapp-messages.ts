// Documented WhatsApp Cloud API message request/response conformance checks.
// Every expected shape is derived from reference/docs/business-messaging/whatsapp/messages/*.md.
import { checkShape, compactJson, S } from '../shape.ts';
import type { CheckResult, ConformanceEnv } from '../types.ts';

const WA_SEND_RESPONSE = S.obj({
  messaging_product: S.lit('whatsapp'),
  contacts: S.arr(
    S.obj({
      input: S.str,
      wa_id: S.opt(S.str),
      user_id: S.opt(S.str),
    }),
    1,
  ),
  messages: S.arr(
    S.obj({
      id: S.str,
      message_status: S.opt(S.lit('accepted', 'held_for_quality_assessment')),
    }),
    1,
  ),
});

const SUCCESS_RESPONSE = S.obj({ success: S.lit(true) });

async function checkWaSend(
  env: ConformanceEnv,
  results: CheckResult[],
  name: string,
  docPage: string,
  body: Record<string, unknown>,
  expectedShape = WA_SEND_RESPONSE,
): Promise<string | null> {
  const res = await env.graph('POST', `/${env.seed.phoneId}/messages`, { body });
  const shapeErrs = res.status === 200 ? checkShape(res.json, expectedShape) : [`HTTP ${res.status}`];
  const ok = res.status === 200 && shapeErrs.length === 0;
  results.push({
    suite: 'docs',
    module: 'whatsapp',
    name,
    docPage,
    passed: ok,
    request: `POST /${env.seed.phoneId}/messages (type=${String(body['type'] ?? body['status'] ?? 'unknown')})`,
    expected: 'HTTP 200 matching documented response shape',
    actual: ok ? undefined : `HTTP ${res.status} ${shapeErrs.join('; ')} body=${compactJson(res.json)}`,
    impact: 'high',
  });
  if (res.status === 200 && res.json && typeof res.json === 'object') {
    const msgs = (res.json as Record<string, unknown>)['messages'];
    if (Array.isArray(msgs) && msgs[0] && typeof msgs[0] === 'object') {
      const id = (msgs[0] as Record<string, unknown>)['id'];
      if (typeof id === 'string') return id;
    }
  }
  return null;
}

export async function runWhatsAppMessagesDocs(env: ConformanceEnv, results: CheckResult[]): Promise<void> {
  const to = '+15550100091';

  // Open the 24-hour customer service window by sending an incoming customer message first.
  const incomingRes = await env.control('POST', `/_sim/whatsapp/chats/${env.seed.phoneId}/15550100091/messages`, {
    type: 'text',
    text: 'Hello from customer',
  });
  const incomingId =
    incomingRes.json && typeof incomingRes.json === 'object'
      ? String((incomingRes.json as Record<string, unknown>)['id'] ?? '')
      : '';

  // Upload a tiny invented PNG for by-ID media messages.
  const form = new FormData();
  form.set('messaging_product', 'whatsapp');
  form.set('type', 'image/png');
  form.set('file', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'sample.png');
  const upload = await env.graph('POST', `/${env.seed.phoneId}/media`, { form });
  const mediaId =
    upload.json && typeof upload.json === 'object' ? String((upload.json as Record<string, unknown>)['id'] ?? '') : '';

  const textId = await checkWaSend(env, results, 'WA send text message', 'business-messaging/whatsapp/messages/text-messages.md', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: { preview_url: false, body: 'Plain text conformance message' },
  });

  await checkWaSend(env, results, 'WA send text message with preview_url', 'business-messaging/whatsapp/messages/text-messages.md', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: { preview_url: true, body: 'Visit https://example.invalid/info' },
  });

  if (textId || incomingId) {
    await checkWaSend(env, results, 'WA send contextual reply', 'business-messaging/whatsapp/messages/contextual-replies.md', {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      context: { message_id: incomingId || textId },
      type: 'text',
      text: { body: 'Replying in context' },
    });
  }

  await checkWaSend(env, results, 'WA send image message by link', 'business-messaging/whatsapp/messages/image-messages.md', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'image',
    image: { link: 'https://example.invalid/photo.jpg', caption: 'Sample photo' },
  });

  if (mediaId) {
    await checkWaSend(env, results, 'WA send image message by id', 'business-messaging/whatsapp/messages/image-messages.md', {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'image',
      image: { id: mediaId, caption: 'Uploaded photo' },
    });
  }

  await checkWaSend(env, results, 'WA send video message', 'business-messaging/whatsapp/messages/video-messages.md', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'video',
    video: { link: 'https://example.invalid/clip.mp4', caption: 'Sample clip' },
  });

  await checkWaSend(env, results, 'WA send audio message', 'business-messaging/whatsapp/messages/audio-messages.md', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'audio',
    audio: { link: 'https://example.invalid/voice.ogg', voice: true },
  });

  await checkWaSend(env, results, 'WA send document message', 'business-messaging/whatsapp/messages/document-messages.md', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'document',
    document: { link: 'https://example.invalid/invoice.pdf', filename: 'invoice.pdf', caption: 'Your receipt' },
  });

  await checkWaSend(env, results, 'WA send sticker message', 'business-messaging/whatsapp/messages/sticker-messages.md', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'sticker',
    sticker: { link: 'https://example.invalid/sticker.webp' },
  });

  await checkWaSend(env, results, 'WA send location message', 'business-messaging/whatsapp/messages/location-messages.md', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'location',
    location: { latitude: 37.4421, longitude: -122.1615, name: 'Example Shop', address: '100 Main St' },
  });

  await checkWaSend(env, results, 'WA send contacts message', 'business-messaging/whatsapp/messages/contacts-messages.md', {
    messaging_product: 'whatsapp',
    to,
    type: 'contacts',
    contacts: [
      {
        name: { formatted_name: 'Ada Example', first_name: 'Ada', last_name: 'Example' },
        phones: [{ phone: '+15550100088', type: 'WORK' }],
        emails: [{ email: 'ada@example.invalid', type: 'WORK' }],
      },
    ],
  });

  await checkWaSend(env, results, 'WA send interactive reply buttons', 'business-messaging/whatsapp/messages/interactive-reply-buttons-messages.md', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: 'Confirm your slot?' },
      action: {
        buttons: [
          { type: 'reply', reply: { id: 'btn_yes', title: 'Yes' } },
          { type: 'reply', reply: { id: 'btn_no', title: 'No' } },
        ],
      },
    },
  });

  await checkWaSend(env, results, 'WA send interactive list message', 'business-messaging/whatsapp/messages/interactive-list-messages.md', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive: {
      type: 'list',
      header: { type: 'text', text: 'Shipping' },
      body: { text: 'Pick an option' },
      footer: { text: 'Example Retail' },
      action: {
        button: 'Options',
        sections: [
          {
            title: 'Standard',
            rows: [{ id: 'row_std', title: 'Standard', description: '3-5 days' }],
          },
        ],
      },
    },
  });

  await checkWaSend(env, results, 'WA send interactive cta_url message', 'business-messaging/whatsapp/messages/interactive-cta-url-messages.md', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive: {
      type: 'cta_url',
      header: { type: 'text', text: 'Order Ready' },
      body: { text: 'Tap to inspect dates.' },
      action: { name: 'cta_url', parameters: { display_text: 'See Dates', url: 'https://example.invalid/dates' } },
      footer: { text: 'Subject to change' },
    },
  });

  await checkWaSend(env, results, 'WA send interactive location_request_message', 'business-messaging/whatsapp/messages/location-request-messages.md', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive: {
      type: 'location_request_message',
      body: { text: 'Share your pickup location.' },
      action: { name: 'send_location' },
    },
  });

  await checkWaSend(env, results, 'WA send interactive address_message', 'business-messaging/whatsapp/messages/address-messages.md', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive: {
      type: 'address_message',
      body: { text: 'Enter delivery address.' },
      action: { name: 'address_message', parameters: { country: 'US' } },
    },
  });

  if (incomingId) {
    await checkWaSend(env, results, 'WA send reaction message', 'business-messaging/whatsapp/messages/reaction-messages.md', {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'reaction',
      reaction: { message_id: incomingId, emoji: '👍' },
    });

    await checkWaSend(
      env,
      results,
      'WA mark message as read',
      'business-messaging/whatsapp/messages/mark-message-as-read.md',
      { messaging_product: 'whatsapp', status: 'read', message_id: incomingId },
      SUCCESS_RESPONSE,
    );
  }
}
