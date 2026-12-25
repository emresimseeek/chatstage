# Differences: Messenger Platform and Pages API

1. **Webhook `X-Hub-Signature-256` Unicode escaping**
   - `reference/docs/business-messaging/messenger-platform/webhooks.md` notes that Meta calculates `X-Hub-Signature-256` over escaped-unicode JSON (`\u00e4\u00f6\u00e5`) with lowercase hex.
   - `src/core/webhooks.ts` signs the raw UTF-8 `JSON.stringify(payload)` body that it transmits over the wire. (In practice, verifying HMAC against the exact received HTTP body bytes matches both.)

2. **Echo template media `attachment_id` type**
   - `reference/docs/business-messaging/messenger-platform/webhooks/webhook-events/message-echoes.md` explicitly notes that the Send API expects `attachment_id` as a string, whereas `message_echoes` returns it as a number inside template media elements. Our `normalizeEchoAttachment` mirrors that documented quirk when the id is numeric.

3. **Sticker transition period dual attachments**
   - `reference/docs/business-messaging/messenger-platform/webhooks/webhook-events/messages.md` and `send-messages/sticker-api.md` document sending both `sticker` and `image` attachments until August 30, 2026, after which only `sticker` is sent. Our module exposes `sticker_transition_dual_attachment` in `/_sim/messenger/settings` (default `true`) so callers can test both shapes.

4. **Deprecated Message Tags (`CONFIRMED_EVENT_UPDATE`, `ACCOUNT_UPDATE`, `POST_PURCHASE_UPDATE`)**
   - `reference/docs/business-messaging/messenger-platform/send-messages.md` warns that effective April 27, 2026 all API requests using these tags return error code `100`.
   - `src/modules/messenger/validate-message.ts` enforces error code `100` for those three tags, while keeping `HUMAN_AGENT` and `CUSTOMER_FEEDBACK` working within their 7-day windows.

5. **`subscribed_apps` success value**
   - `reference/docs/business-messaging/messenger-platform/webhooks.md` shows `{"success": "true"}` (string), while `src/modules/login/index.ts` returns `{"success": true}` (boolean). `login` owns `subscribed_apps`.

6. **`POST /me/messages` `messaging_type` default**
   - `reference/docs/business-messaging/messenger-platform/send-messages.md` lists `messaging_type` as a required component, whereas multiple examples in the same doc and `send-messages/saving-assets.md` omit it. Following `messenger-platform-send-api.md` (where `messaging_type` is optional), omitting it defaults to `RESPONSE` (or `MESSAGE_TAG` when `tag` is present).

7. **Page `POST /me/feed` error on missing `message` and `link`**
   - `spec/objects.json` lists no required parameters on `Page/feed`, whereas `pages-api/posts.md` requires `message` or `link` for a feed post. Our handler enforces that at least one is provided.

8. **Messenger `message_attachments` / `Page/messages` spec return type**
   - `spec/objects.json` lists `Page/messages` as returning `Page`, while `reference/docs/business-messaging/messenger-platform/reference/messenger-platform-send-api.md` documents `{ recipient_id, message_id, attachment_id? }`. Our handler returns the documented response.

9. **Local HTTP/HTTPS webhook callback URLs**
   - `reference/docs/business-messaging/messenger-platform/webhooks.md` requires public HTTPS callbacks with valid CA certificates. meta-sim allows local loopback HTTP/HTTPS callbacks for offline testing.
