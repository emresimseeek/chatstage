# Instagram module: differences between Meta documentation sources

Contradictions found inside `reference/docs/` and how `meta-sim` resolves them:

1. **Carousel maximum item count (10 vs 20).**
   - `reference/docs/instagram-platform/content-publishing.md` says carousels support up to **20** images/videos.
   - `reference/docs/instagram-platform/instagram-graph-api/reference/error-codes.md` (subcode `2207028`) says carousels need **at least 2 and no more than 10** photos/videos.
   - Resolution: defaults to `carousel_max: 10` (matching the explicit error message), configurable via `POST /_sim/instagram/settings` (`carousel_max` between 2 and 20).

2. **Daily content publishing quota (50 vs 100).**
   - `reference/docs/instagram-platform/content-publishing.md` (Rate Limit section) says **100** API-published posts per 24-hour moving period.
   - `reference/docs/instagram-platform/content-publishing.md` (Carousel Limitations section) and `reference/docs/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit.md` say **50** (`quota_total: 50`).
   - Resolution: defaults to `publishing_quota_total: 50`, configurable via `POST /_sim/instagram/settings`.

3. **Webhook payload envelope wrapping.**
   - `reference/docs/business-messaging/instagram-messaging/webhooks.md` wraps webhook payloads as an object: `{ "object": "instagram", "entry": [...] }`.
   - Several snippets in `reference/docs/instagram-platform/webhooks/examples.md` show an outer JSON array `[ { "object": "instagram", "entry": [...] } ]`.
   - Resolution: sends `{ "object": "instagram", "entry": [...] }` (the standard Meta webhook POST object envelope).

4. **`comments` webhook payload differences between Facebook Login and Instagram Login.**
   - In `reference/docs/instagram-platform/webhooks/examples.md`:
     - Facebook Login / Unified Login puts comments inside `entry[].changes[]` with `field` and `value.comment_id`.
     - Business Login for Instagram puts `field` and `value` directly on `entry[]` with `value.id`.
     - Mentions are a separate `mentions` field on Facebook Login, but folded into `comments` on Instagram Login.
   - Resolution: `src/modules/instagram/webhooks.ts` emits the respective shape based on `webhook_mode` (`facebook` or `instagram`).

5. **`message_echoes` webhook field and permission typo.**
   - `reference/docs/instagram-platform/webhooks/fields.md` lists `message_echoes` as a separate field for Instagram Login (with an apparent doc typo listing `instagram_business_manage_comments` as its permission), while Facebook Login / Instagram Messaging API delivers echoes under `messages` with `message.is_echo: true`.
   - Resolution: emits `message_echoes` in `instagram` webhook mode and `messages` (with `is_echo: true`) in `facebook` mode.

6. **Attachment upload reuse example.**
   - `reference/docs/business-messaging/instagram-messaging/features/send-message.md` sends a reusable `attachment_id` with `type: "image"`; `reference/docs/business-messaging/instagram-messaging/features/attachment-upload.md` uses `type: "MEDIA_SHARE"` with `payload.attachment_id`.
   - Resolution: `src/modules/instagram/messaging.ts` accepts `payload.attachment_id` for both media types (`image`, `video`, `audio`, `file`) and `MEDIA_SHARE`.

7. **`story_insights` example payload.**
   - `reference/docs/instagram-platform/webhooks/examples.md` shows a `postback` payload under the `story_insights` heading. Ignored; listed in `docs/gaps/instagram.md`.

8. **Image attachment formats between Messaging and Publishing.**
   - `send-message.md` / `attachment-upload.md` allow PNG/JPEG (and GIF on upload) for messaging attachments, while `content-publishing.md` allows JPEG only for published feed/carousel/story posts.
   - Resolution: messaging attachment uploads accept standard image types up to 8 MiB; publishing containers follow `content-publishing.md`.

9. **Unlinked Page conversations (observed on the real API, December 2026).**
   - `GET /{page}/conversations?platform=instagram` on a Page without a linked Instagram professional account returns `400` code `100`, subcode `2534013` (localized).

10. **Round 5 alignment (December 2026).**
    - Send API and `messenger_profile` share the table-driven parameter validator in `src/core/param-check.ts` (`message` + `sender_action` `100/2018014`, unknown keys in `message`, missing `message.attachment.type`, `persistent_menu` button type message, `ice_breakers` `100/2534058`).
    - `GET /{ig}/conversations` and `GET /{mid}` expose the documented `UnifiedThread` and message fields (`unread_count`, `message_count`, `can_reply`, `senders`, `participants`, `former_participants`, `link`, `snippet`, `shares`, `tags`, `reactions`, `reply_to`).
