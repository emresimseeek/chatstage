# Gaps: Messenger Platform and Pages API

## Out of scope / not simulated

- **Messenger Calls** (`calling/*`, `/{page_id}/calls`, `page-messenger-call-settings`, `page-messenger-call-permissions`): not part of package 4. Call signalling is handled separately for WhatsApp voice calls.
- **URL attachment fetching over network**: `message.attachment.payload.url` and `message_attachments` store the URL and reusable `attachment_id` without issuing outbound HTTP requests (meta-sim never calls external addresses). Error subcodes `2018008` and `2018294` are defined in `src/modules/messenger/errors.ts` for fault injection or future local-fetch support.
- **Sticker catalog API** (`/sticker_packs`, `/sticker_packs/{id}/stickers`, `/sticker_search`): sending a sticker via `sticker_id` works (including `369239263222822`), while the 105-pack first-party catalog is not bundled.
- **Marketing Messages / Sponsored Messages / Utility Messages** (`marketing-messages-on-messenger/*`, `utility-messages.md`, `messenger_template_status_update`): template creation/review lifecycle for utility messages and recurring marketing message cadence enforcement are not simulated. `notification_messages_token` is accepted as a recipient identifier.
- **One-Time Notification token lifecycle**: `one_time_notif_token` is accepted as a recipient identifier; token issuance and single-use consumption from opt-in buttons are not simulated.
- **Messenger Extensions Webview SDK** (`webview/*`): client-side JS SDK behavior is outside a server simulator.
- **Built-in NLP** (`built-in-nlp.md`): automatic entity extraction on inbound messages is not simulated.
- **Messaging Insights & App Events** (`analytics/*`): not simulated.
- **Messaging Policy Enforcement / Account Linking webhooks** (`messaging_policy_enforcement`, `messaging_account_linking`, `messaging_game_plays`, `send_cart`, `response_feedback`): not triggered automatically.
- **Page Insights** (`platforminsights/page.md`): follower threshold error (`2874008`) is defined in `src/modules/pages/permissions.ts`; metric series computation is not simulated.
- **Page Change Proposals** (`page_upcoming_change`, `page_change_proposal`) and **Page Search** (`/pages/search`): not simulated.
- **Page Video Uploads**: video publishing lives outside this package (`pages-api/posts.md` delegates to Video API).
- **@mentions notification fan-out**: comments containing `@[PSID]` are stored and emit `feed` webhooks, without separate mention notifications.
- **Conversation Routing `meta-business-agent` handoff triggers**: `pass_thread_control`, `take_thread_control`, `request_thread_control`, `release_thread_control`, `extend_thread_control`, and `thread_owner` are implemented; automatic first-party Meta Business Agent replies and `handoff_reason` generation are not simulated.
- **Rate limits**: documented per-page rate limits (e.g., 10 calls / 10 min for Messenger Profile API, ~500/day preflight mailbox rate budget in Send API reference) are not enforced.

## Missing from local reference docs

- `business-messaging/messenger-platform/error-codes` is linked from multiple pages (`send-messages.md`, `conversations.md`, `user-profile.md`, `template/product.md`), but the page itself is not present in `reference/docs/`. Error codes and subcodes used here come strictly from the pages that are present (`send-messages.md`, `saving-assets.md`, `template/media.md`, `template/product.md`, `user-profile.md`, `pages-api/error-codes.md`, `pages-api/comments-mentions.md`).
- `reference/messenger-profile-api/greeting` and `reference/messenger-profile-api/account-linking-url` are linked from `messenger-profile-api.md` but absent locally; only the properties documented in `messenger-profile-api.md` are validated.
- `GET /{conversation_id}?fields=messages` 20-message detail limit: `conversations.md` states that querying a message older than the 20 most recent returns a "message has been deleted" error, without giving the numeric code on that page.

## Engine dependencies noted in `tmp/engine-requests.md`

- Shared route patterns (`POST /:id/messages`) need a `Route.match` predicate in `src/core/router.ts` so `whatsapp`, `messenger`, and `instagram` can coexist cleanly in `MODULES`.
- `GET /me/accounts` is owned by `src/modules/login/index.ts` and does not currently return `tasks` and `category_list` by default.
- Node-level `beforeRead` hook on `NodeHooks` would let `pages` gate every non-public field on `GET /{page_id}` without registering a wildcard `GET /:id` route.
