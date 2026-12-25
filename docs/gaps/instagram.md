# Instagram module: documentation gaps

Items that could not be verified from the local Meta reference mirror (`reference/docs/`) and were therefore not invented:

1. **Exact error subcodes for messaging window, user consent, and private replies.**
   - `reference/docs/business-messaging/messenger-platform/error-codes.md` is absent from the local mirror (`reference/docs/business-messaging/instagram-messaging/features/send-message.md` links to it).
   - `reference/docs/business-messaging/instagram-messaging/features/user-profile.md` names the message `"User consent is required to access user profile."` without a numeric subcode.
   - `src/modules/instagram/errors.ts` returns Graph API `code: 10` (messaging window) and `code: 100` (consent, private reply unavailable) with descriptive messages and omits unverified subcodes.

2. **Exact subcode / error shape for `is_used_in_ad` welcome message flow updates/deletes.**
   - `reference/docs/instagram-platform/instagram-api-with-instagram-login/welcome-message-ads.md` states a flow used in an ad cannot be updated or deleted, without specifying an error code or subcode.
   - Currently returns HTTP 400 `code: 100`.

3. **Exact `story_insights` webhook payload.**
   - `reference/docs/instagram-platform/webhooks/examples.md` contains a copy-paste error under `### story_insights` (it displays a `messaging_postbacks` payload).
   - The `story_insights` webhook event is not simulated yet.

4. **Shared routes requiring engine `Route.match` / `NodeHooks.beforeRead`.**
   - `GET /{igsid}?fields=...` (User Profile API with consent check), `GET /{message_id}?fields=...` (message details limited to 20 most recent), and `GET /{conversation_id}?fields=messages` share `GET /:id` with all other Graph nodes.
   - Handlers `handleGetUserProfile` and `handleGetMessage` are implemented in `src/modules/instagram/profile.ts` and exported from `src/modules/instagram/index.ts`, awaiting `Route.match` / `NodeHooks.beforeRead` in `src/core/router.ts` (requested in `tmp/engine-requests.md`).
   - `POST /:id/messages` and other shared edge routes will likewise need `Route.match` once `messenger`, `whatsapp`, and `instagram` are loaded together.

5. **Instagram Login token type (`TokenType`).**
   - `src/core/types.ts` defines `'app' | 'user' | 'page' | 'system_user'` only. Instagram Login tokens are currently detected via `instagram_business_*` scopes and/or `Host: graph.instagram.com`.

6. **Invented insights values.**
   - `GET /{ig_user_id}/insights` and `GET /{ig_media_id}/insights` return deterministic invented numbers derived via SHA-256 from `(objectId, metric, period)`. Descriptions explicitly mark them as `"Simulated (invented) metric: ..."`. Metrics that only exist on Facebook Login return an error on Instagram Login mode as documented.
   - Demographic breakdowns, `story_navigation_action_type`, `profile_activity` breakdowns, and copyright check failures are not modeled.

7. **Media fetching and binary validation.**
   - Remote URLs passed to `image_url`, `video_url`, or `message.attachment.payload.url` are validated syntactically (HTTP/HTTPS) but never fetched over the network (simulator is strictly local). Image dimensions/aspect ratio/codec checks and live video broadcasts are not probed from remote URLs.

8. **Features out of scope / stored only.**
   - `business_discovery`, `collaborative_media`, `collaborative_media_comments`, `collaboration_invites`, `product_tagging`, `upcoming_events`, `connected_threads_user`, `agencies`, `authorized_adaccounts`, `oembed`, and `live-api` broadcast lifecycle are not simulated.
   - `conversation-routing` (Handover Protocol) and `standby` webhook routing are not simulated; `message.admin_text` and `message.handoff_reason` pass through on inbound control messages.
   - `is_ai_generated` and `branded_content_sponsor_ids` are validated and stored on containers/media without brand approval workflows.
