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

10. **Send API validation order and error texts (observed on the real API, December 2026)**
    - `messaging_type` enum is validated before `recipient`, with `{RESPONSE, UPDATE, MESSAGE_TAG, UTILITY}` and format `(#100) Param messaging_type must be one of {...} - got "X".` (no `error_data`).
    - Missing `recipient` returns `(#100) The parameter recipient is required` with no `error_data`.
    - Unknown or non-PSID `recipient.id` returns `(#100) Parameter error: You cannot send messages to this id`; `#551` is reserved for a known user who cannot be reached.
    - `POST /{page}/messenger_profile` ignores unknown top-level parameters and rejects bodies with none of the known properties (`get_started,persistent_menu,whitelisted_domains,account_linking_url,home_url,ice_breakers,platform,description,commands`).
    - `GET /{page}/thread_owner` with a non-PSID `recipient` returns `(#100) Param recipient is not a valid PSID/live_chat_id/IGSID ID`.
    - Calling Page messaging edges (`conversations`, etc.) with a non-Page token returns `400 (#190) This method must be called with a Page Access Token` (no subcode).

11. **Page read permissions (observed on the real API, December 2026)**
    - `GET /{page}` (default fields or `id,name,category` or `instagram_business_account`) and `GET /me` with a Page token require `pages_read_engagement` (`400 #100`); `pages_manage_metadata` alone is refused.
    - `GET /{page}/feed` without `pages_read_engagement` returns `400 #10` (not `403 #200`).

12. **Round 3 observations (real API, December 2026)**
    - `POST /{page}/messages` validates `notification_type` (`{REGULAR, SILENT_PUSH, NO_PUSH}` without `- got "..."`), `message.text` length (`<= 2000`), and `message.quick_replies[i].content_type` before recipient existence.
    - `recipient.phone_number` requires `pages_messaging_phone_number` (`403 #230`); invalid `comment_id` returns `400/100/1893060` with localized user title/message.
    - `POST /{page}/messenger_profile` validates `greeting` entries against supported locales and non-empty text (dropping invalid entries); when no valid property remains, it returns `(#100) Requires one of the params: ...`. Missing `get_started.payload` and `persistent_menu[i].locale` omit the trailing period.
    - `pass_thread_control`, `release_thread_control`, `request_thread_control`, and `extend_thread_control` validate PSID existence (`#100 Parameter error: You cannot send messages to this id`).
    - `GET /{page}/custom_labels` and `POST /{page}/custom_labels` return `400/2/2018344` ("Privacy ToS not accepted") when `inbox_label_tos_accepted` is `false` on the Page object (defaults to `true` so label creation tests continue to work).
    - `GET /{page}/tabs` returns `400/200/2069033` (feature unavailable on New Pages Experience, localized).
    - `GET /{page}/ratings` returns `400/283` (`pages_read_user_content`).
    - `GET /{page}/insights?metric=<bad>` validates the metric name before checking permissions (`400 #100 The value must be a valid insights metric`).
    - `GET /t_<unknown>` returns `400/33/1893013` (localized invalid conversation ID).

13. **Round 4 observations (real API, December 2026)**
    - `POST /{page}/messages` checks `text` + `attachment` (`dynamic_text`) exclusivity (`100/2018191`), `quick_replies` max count (`105`), and text quick reply `title`/`image_url` presence (`100/2018098`) before recipient lookup.
    - For a well-formed numeric PSID (`>= 10` digits) not known to the Page, `POST /{page}/messages` (and thread control handover calls) returns `400` code `-1`, subcode `2018012` (EN `(#-1) Unexpected internal error` / TR `(#-1) Beklenmeyen dahili hata`); non-PSID identifiers return `(#100) Parameter error: You cannot send messages to this id`.
    - `GET /{page}/conversations?user_id=<unknown>` returns `400` code `2` (`is_transient: true`, `(#2) Service temporarily unavailable`).
    - `GET /{page}/thread_owner?recipient=<unknown>` returns `(#100) Param recipient is not a valid PSID/live_chat_id/IGSID ID` even for well-formed numeric IDs not known to the Page.

14. **Round 5 observations (real API, December 2026)**
    - `POST /{page}/messages` checks `message` + `sender_action` exclusivity (`100/2018014`, `(#100) Cannot send both message and state at the same time`), unknown keys in `message` (`(#100) Invalid keys "..." were found in param "message".`), missing `message.attachment.type` (`(#100) The parameter message[attachment][type] is required`), and `persona_id` validity (`(#100) Param persona_id is not a valid persona ID`) before PSID existence lookup.
    - `POST /{page}/messenger_profile`: unsupported `persistent_menu[i][call_to_actions][j][type]` returns `(#100) Param persistent_menu[i][call_to_actions][j][type] is not supported. Please check developer docs for details.`; invalid `ice_breakers` returns `400/100/2534058` (localized `error_user_title`, `error_data.blame_field_specs`, `is_transient: false`); invalid `whitelisted_domains[i]` returns `(#100) Param whitelisted_domains[i] is not a valid URI.`.
    - `POST /{page}/personas` without `profile_picture_url` returns `400/100` `"profile_picture_url is required"` without `(#100)` prefix and without `www-authenticate`.
    - `POST /{page}/message_attachments` without file or URL returns `400/100/2018005` (localized wrong file count message).
    - `POST /{page}/feed` (and `photos`) without `pages_read_engagement` returns `400` code `283` (`(#283) Requires pages_read_engagement permission to manage the object`).
    - `GET /{page}/conversations` supports documented `UnifiedThread` fields (`unread_count`, `message_count`, `can_reply`, `senders`, `participants`, `former_participants`, `link`, `snippet`, `is_owner`, `is_subscribed`, `folder`, `scoped_thread_key`, `wallpaper`, `linked_group`, `name`, `messages`).
