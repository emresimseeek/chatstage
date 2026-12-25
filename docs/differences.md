# Known differences and limitations

`chatstage` matches Meta's published specifications (`spec/`, v27.0 Graph API / v23.0 WhatsApp OpenAPI), Meta's documentation pages, and behavior observed on the live API (December 2026). Where those sources contradict one another, the simulator follows the highest-priority source (live API observations > compiled specification > documentation pages).

Nothing in this repository copies or guarantees undocumented server quirks, live review outcomes, carrier delivery, or production auction behavior.

## Core Graph API and auth

- **Missing access token**: returns HTTP `400`, code `104`, `OAuthException`, `"An access token is required to request this resource."` with `www-authenticate` (observed on the real API, December 2026). WhatsApp Cloud API phone `POST` endpoints (`messages`, `media`, `calls`) return HTTP `401`, code `190`, `"Authentication Error"` when called without a token or with an app token; `GET` endpoints keep HTTP `400`, code `104`.
- **Unparsable access token**: returns HTTP `401` (when sent in `Authorization` header) or HTTP `400` (when sent in query/body), code `190` without `error_subcode`, `"Invalid OAuth access token - Cannot parse access token"`, with `www-authenticate` and without `facebook-api-version`.
- **Unknown object, field, edge, or version**:
  - Unknown objects return HTTP `400`, code `100`, subcode `33`, `GraphMethodException` rather than code `803`.
  - Unknown fields return `"(#100) Tried accessing nonexisting field (<field>)"` without `on node type (...)` or `error_data`.
  - Unknown edges and future versions return HTTP `400`, code `2500`, `"Unknown path components: /..."`; older versions such as `v2.0` are served rather than rejected.
  - Invalid version prefixes such as `/vX/<id>` return HTTP `400`, code `2500`, `"Unknown path components: /<id>"`.
  - Reading an edge declared only on another method or node type returns `(#100) Tried accessing nonexisting field (<edge>)`; posting to an edge belonging to another node type returns `400/100/33` `GraphMethodException`.
- **Field selection and paging quirks**:
  - Field syntax errors return HTTP `400`, code `2500`, `"Syntax error \"Expected ..., got ...\" at character <pos>: <input>"`.
  - Top-level nodes reject unknown fields even alongside known ones; `WhatsAppBusinessAccount` ignores unknown fields when multiple fields are requested, and edge sub-selections ignore unknown fields. Unreadable field modifiers omit the edge instead of returning `400`.
  - `limit=abc` returns HTTP `200` with `{ "data": [] }`; negative `limit` falls back to the default page size; unreadable `after`/`before` cursors are ignored (except `GET /{waba}/message_templates`, which returns `500/1` on an invalid `before` cursor).
- **Parameters, enums, and `error_data`**:
  - Unknown top-level parameters on `GET` and `POST` are ignored.
  - `error_data` is omitted by default unless documented or observed.
  - Enum errors format as `(#100) Param <name> must be one of {A, B} - got "<val>".` (with `[i]` for list items). Input is matched case-insensitively. Because `spec/enums.json` is sorted alphabetically, value lists in derived errors match the exact set in alphabetical order rather than the live server's internal declaration order.
- **`appsecret_proof` and `ids=`**:
  - Invalid `appsecret_proof` returns HTTP `400`, code `100`, `GraphMethodException` (`"Invalid appsecret_proof provided in the API argument"`) without the `(#104)` prefix or `facebook-api-version`.
  - `ids=` is deprecated in `v26.0+` (HTTP `400`, code `100`, `FacebookApiException`); it remains available on earlier versions.
- **Batch and error transport**:
  - Non-array or invalid JSON `batch` returns HTTP `400` `GraphBatchException` without `code` or `facebook-api-version`.
  - Referencing a named batch item via `{result=<name>:...}` omits that item's response as `null` unless `omit_response_on_success: false`. `include_headers: false` inside a JSON batch body is ignored; query/form `include_headers=false` suppresses headers.
  - `suppress_http_code=1` forces HTTP `200` on error responses while preserving the JSON error body and headers.
  - Unexpected `500` errors return `500/1 OAuthException` (`"An unknown error has occurred."`) and write details only to the server log.
- **Webhook signing encoding**: `X-Hub-Signature-256` is computed over the exact raw UTF-8 JSON bytes transmitted over the wire (some Messenger docs describe `\uXXXX` escaping, which matches HMAC verification against received body bytes).
- **Local webhook callbacks**: loopback HTTP/HTTPS callback URLs are permitted in `local` mode for offline testing; `server` mode enforces outbound host guards (see [Configuration](configuration.md)).
- **Signed media URL lifetime (`server` mode)**: outward-facing `/_sim/media/<id>` URLs carry `exp` and `sig` HMAC query parameters with a 7-day TTL (matching Meta docs saying Messenger/Instagram CDN and profile URLs expire after a few days). WhatsApp media keeps its separate 5-minute tokenized download route.
- **Spec additions**: `WhatsAppBusinessPhoneNumber` and four referenced helper types (`WhatsAppBusinessAccountToNumberCurrentStatus`, `ApplicationSubscriptions`, `WhatsAppApplication`, `WhatsAppBusinessHSM`) are absent from the upstream Graph API JSON specs and are supplied via `spec/additions/`.

## Business and OAuth

- **Token exchange route precedence**: the `oauth` module is registered before `login` so `/oauth/access_token` and `/debug_token` handle issued dialog codes, `redirect_uri` validation, `fb_attenuate_token`, and `granular_scopes`.
- **Legacy authorization codes**: `POST /oauth/access_token` exchanges codes issued by the simulator dialog, Embedded Signup, or `client_code` records. Arbitrary unissued `code` values return code `100` (`"Invalid verification code format."`).
- **Missing `client_id` / bad secret / bad `grant_type`**: missing `client_id` returns `400/101` (`"Missing client_id parameter."`); invalid `grant_type` returns `400/100` (`"Invalid grant_type: '<val>'. Supported types: authorization_code, client_credentials"`); wrong `client_secret` returns `400/1` (`"Error validating client secret."`).
- **Login for Business**: declining any requested permission during a configured Login for Business flow cancels authorization (all-or-nothing) instead of issuing a partial token. Standard Facebook Login allows partial grants and tracks declined permissions for `auth_type=rerequest`.
- **Embedded Signup**: v2/v3 are deprecated; the simulator emits v4 `WA_EMBEDDED_SIGNUP` events (`FINISH`, `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`, `CANCEL`, `ERROR`) from a single dialog page.
- **Verification status alias**: the v27.0 enum uses `not_verified` rather than `unverified`; the control API accepts `unverified` and normalizes it to `not_verified`.
- **Dashboard-only surfaces**: Login for Business config CRUD, app role mutations, App Review access levels, business restrictions, and WABA partner sharing (`PARTNER_ADDED`) have no public Graph API endpoints and are exposed via `/_sim/oauth/*` and `/_sim/business/*` (see [Control API](control-api.md)).
- **Redirect URIs in local mode**: loopback `redirect_uri` values (`127.0.0.1`, `localhost`) are accepted when `strict_redirect_uri` is `false`.
- **Manual permission access checks**: evaluating `standard` vs `advanced` app review access across external business assets is exposed through `/_sim/business/access-check` rather than enforced across every Graph route.
- **`/{app}/subscriptions` and `debug_token`**:
  - Non-app tokens on `/{app}/subscriptions` return HTTP `400`, code `104`, without `www-authenticate`.
  - Missing `callback_url` returns `400/100` (`"Missing callback_url"`); invalid subscription `fields` return `400/1/1929002` before endpoint verification.
  - `GET /{app}/subscriptions?object=<type>` filters by object.
  - `GET /debug_token` with an unparsable `access_token` returns HTTP `400` (not `401`), code `190`, with `"scopes": []`. Missing `input_token` omits the trailing period.
  - `GET /{app}/roles` includes `app_id` on each row and returns `paging.cursors`.

## WhatsApp Cloud API

- **Pricing and status webhooks**: defaults to the v24.0+ PMP model (`pricing_model: "PMP"`), omitting `conversation` unless within a free entry point window. Legacy consumers can set `status_version: "v23"` via `/_sim/whatsapp/settings`. Webhook error `href` uses `/documentation/business-messaging/whatsapp/support/error-codes`.
- **Alternate callback addresses**: a phone number's address (`POST /{phone}` with `webhook_configuration`) is verified with `hub.challenge` and goes before the account's (`POST /{waba}/subscribed_apps`), which goes before the app's; template and account events always go to the app. An alternate address receives its fields also when the app is not subscribed to them; whether the real API requires the app's field subscription there has not been checked.
- **Business app message echoes (`smb_message_echoes`)**: simulated via `/_sim/whatsapp/chats/{business}/{contact}/echoes` (`text`, `image`, `video`, `document`), `/edit`, and `/delete`. Echoes omit `wa_id` and `to` when the contact has `phone_hidden: true`, appear in the chat view as `direction: "out"`, and do not open or extend the 24-hour customer service window. `contacts[]` entries carry `{ wa_id?, user_id }` without `profile`; `edit` sends `{ original_message_id, message }` with the content in its own type (the caption for media) and `delete` sends `type: "revoke"` with `{ original_message_id }`. Only those four message types plus edit and revoke are supported on this control endpoint.
- **BSUID responses**: sending via a BSUID `recipient` omits `wa_id` and returns `user_id`; a parent BSUID returns only `input` in `contacts`.
- **Health defaults**: seeded phone numbers and WABAs default to `AVAILABLE` with no `errors[]` in `health_status`. Switch accounts or numbers to `unverified`, `locked`, `unregistered`, or `payment_missing` via `/_sim/whatsapp/*` state routes. `can_receive_call_sip` defaults to `AVAILABLE`.
- **Default fields**:
  - `GET /{phone}` and items of `GET /{waba}/phone_numbers` return `id`, `verified_name`, `code_verification_status`, `display_phone_number`, `quality_rating`, `platform_type`, `throughput`, and `webhook_configuration`.
  - `GET /{waba}` returns `id`, `name`, `timezone_id`, and `message_template_namespace` by default; `account_review_status`, `business_verification_status`, and `ownership_type` are computed when requested.
  - `GET /{waba}/message_templates` returns `id`, `name`, `language`, `category`, `parameter_format`, `components`, `status`, `disable_ios_autofill`, and `is_primary_device_delivery_only`; `quality_score`, `rejected_reason`, and `last_updated_time` are returned only when requested. Both list and node responses preserve `HEADER.text` and component `example` fields as documented.
  - `GET /{phone}/whatsapp_business_profile` returns only filled fields (or `{ data: [{ messaging_product: "whatsapp" }] }` when `?fields=` is omitted); `GET /{phone}/whatsapp_commerce_settings` returns `{ "data": [] }` until settings are posted.
  - New accounts include the sample `hello_world` template.
- **Validation ordering and exact error shapes** (observed on the real API, December 2026):
  - `POST /{phone}/messages` checks nested JSON schema (missing/invalid keys, types, enums, unexpected nested keys) before parameter content checks, recipient allow-list (`131030`), template lookup (`132001`), and finer limits (caption length, button counts). Missing `to`/`recipient` returns `"The parameter to is required."` without `(#100)`.
  - `POST /{waba}/message_templates` checks schema, component types/formats, character limits (`HEADER` 60, `BODY` 1024, `FOOTER` 60), media header examples, button fields, variable ratios (`2388293`), and `AUTHENTICATION` rules before duplicate check (`2388024`). Carousel quick-reply cards accept 2–10 items.
  - `POST /{phone}/register` removed `data_localization_region` (moved to `POST /{phone}/settings` `storage_configuration`). `POST /{phone}/register` validates 6-character length before digit checks; `POST /{phone}` accepts arbitrary `pin` values with `{ "success": true }`.
  - `POST /{waba}/flows` returns HTTP `500/1` for `categories: []` and `400/100` when `categories` is omitted.
  - `POST /app/uploads` accepts `{}` and returns `200 { "id": "upload:..." }`; non-numeric `file_length` returns `(#100) Param file_length must be a number`.
  - `WhatsAppBusinessAccount` returns HTTP `400`, code `10` (no `www-authenticate`) for `on_behalf_of_business_info`, `primary_funding_id`, and `purchase_order_number` unless the owning business has `is_bsp: true`.
  - `GET /{waba}/subscribed_apps` with a Page token returns `403/200`.
- **Unverified or out-of-scope behavior**:
  - WhatsApp Flows `flow_json` checks JSON syntax only (not full screen/component schema).
  - Media pixel dimensions, animated WebP decoding, and H.264/AAC/Opus codec inspections are not performed (zero binary/native dependencies).
  - Groups API, Payments, Direct Send, and MM Lite are not simulated.
  - Resumable upload `header_handle` values are stored on media metadata but not cross-checked against template creation.
  - Published error catalog pages do not list exact rules for `131048` (spam) or `131049` (per-user marketing template limit); both are available as toggleable switch rules (see [Limits and faults](limits-and-faults.md)).

## WhatsApp Business Calling

Where WhatsApp OpenAPI v23.0 and newer Calling documentation disagree, `chatstage` follows the newer documentation pages:

- **Permission status and limits**: `GET /{phone}/call_permissions` returns `no_permission`, `temporary`, `permanent` (not OpenAPI's `granted`/`pending`/`denied`/`expired`) with ISO 8601 `time_period` values (`PT24H`, `P7D`) and caps `1`/`2` in production (`25`/`100` in sandbox). `start_call` enforces `100` per 24 hours (`138012`), and `call_permissions` rate limit uses `100` req/s.
- **Calling settings**: enum values are uppercase (`ENABLED`, `DISABLED`, `DEFAULT`, `DISABLE_ALL` with underscore). `holiday_schedule` accepts `open_time`/`close_time` or `start_time`/`end_time` and returns `start_time`/`end_time`. Reads use `GET /{phone}/settings` (not `POST`). Default payload returns `storage_configuration: { status: "DEFAULT" }` and the four base `calling` fields; optional sections appear only after configuration. An empty `POST` returns `(#100) One feature setting must be specified`.
- **SDP and webhook direction**: `session.sdp_type` requires `"offer"` for `connect` and `"answer"` for `pre_accept`/`accept`. Non-trickle ICE is enforced (all candidates inside the SDP body; `trickle` is stripped from `a=ice-options`). Webhook `from` is always the caller and `to` is always the callee. `call_permission_reply` includes `"type": "interactive"`.
- **Action responses and errors**: `action` is required on `POST /{phone}/calls`. `pre_accept`, `accept`, `reject`, and `terminate` return `{ "success": true }`. Error `138000` returns HTTP `400`, subcode `2593051`, `is_transient: false`, `error_data`, and localized user messages (observed on the real API, December 2026); `138006` returns HTTP `400`. Schema validation on `session`, `recording`, `transcription`, and `connection` runs before `138000`.
- **Not simulated**:
  - **Recording, transcription, and voicemail audio**: fields are validated and stored, but no audio media is carried and no `call_recording_available`, `call_transcription_available`, or voicemail audio webhooks are generated.
  - **Media relay / STUN-TURN**: browsers connect directly; packet-timeout errors (`138019`–`138023`) are not synthesized.
  - **Exact ring timeout and call rate limit**: Meta documents "about 30 to 60 seconds" for ringing (`45_000` ms is used on the simulator clock) and does not publish a numeric threshold for `138005`.
  - **Multi-messaging-account routing (`138038`)**: Conversation Routing responder roles are not modeled.
  - **Voicemail preset language matrix**: any non-empty `announcement_language` is accepted with valid presets (`STANDARD`, `REGRET`, `BUSY`).
  - **Per-message call permission request limits**: enforced in `calling` via `POST /_sim/calling/permissions/{business}/{contact}/request` (not intercepted inside WhatsApp's `POST /{phone}/messages` route).

## Messenger Platform and Pages API

- **Deprecated message tags**: `CONFIRMED_EVENT_UPDATE`, `ACCOUNT_UPDATE`, and `POST_PURCHASE_UPDATE` return error code `100` (deprecated April 27, 2026). `HUMAN_AGENT` and `CUSTOMER_FEEDBACK` remain usable within their 7-day windows.
- **Echo and sticker quirks**: `message_echoes` returns numeric `attachment_id` inside template media elements. `sticker_transition_dual_attachment` defaults to `true` in `/_sim/messenger/settings` so both `sticker` and `image` attachments are emitted for testing the transition period.
- **`messaging_type` and `subscribed_apps`**: omitting `messaging_type` defaults to `RESPONSE` (or `MESSAGE_TAG` when `tag` is set). `subscribed_apps` returns boolean `{"success": true}`.
- **Page validation and error shapes** (observed on the real API, December 2026):
  - `POST /me/feed` requires `message` or `link`. `POST /{page}/feed` and `photos` without `pages_read_engagement` return `400/283`.
  - `GET /{page}` and `GET /me` with a Page token require `pages_read_engagement` (`400/100`); `GET /{page}/feed` without it returns `400/10`.
  - `GET /{page}/conversations` with a non-Page token returns `400/190` without subcode `2069032` (retained on `/{page}/subscribed_apps`).
  - `GET /{page}/insights` without `metric` returns `400/3001/1504028` before permission checks; invalid `metric` returns `400/100`.
  - `GET /{page}/custom_labels` and `POST` return `400/2/2018344` when `inbox_label_tos_accepted` is `false` (defaults to `true`).
  - `GET /{page}/tabs` returns `400/200/2069033`; `GET /{page}/ratings` returns `400/283`; `GET /t_<unknown>` returns `400/33/1893013`.
  - `POST /{page}/messages` checks `messaging_type`, `notification_type`, `message` + `sender_action` (`100/2018014`), `text` + `attachment` (`100/2018191`), `text` length (`<= 2000`), `quick_replies` (max `105`), unknown keys, `attachment.type`, `tag`, and `persona_id` before recipient lookup. Well-formed numeric unknown PSIDs (`>= 10` digits) return `400/-1/2018012`; non-PSID identifiers return `(#100) Parameter error: You cannot send messages to this id`.
  - `POST /{page}/messenger_profile` validates `greeting` locales, `persistent_menu` CTA types, `ice_breakers` (`400/100/2534058`), and `whitelisted_domains` URIs. `GET` returns `200 { "data": [] }` for missing or unknown fields.
  - `POST /{page}/personas` requires `name` and `profile_picture_url` (`400/100`, without `(#100)` or `www-authenticate`). `POST /{page}/message_attachments` without file or URL returns `400/100/2018005`.
- **Not simulated**: bundled first-party sticker catalog (sending via `sticker_id` works), marketing/utility template lifecycle, OTN token issuance (tokens accepted as recipient IDs), Webview SDK, Built-in NLP, Messaging Insights/App Events, Page Insights metric series, Page change proposals, `/pages/search`, Page Video Uploads, `@[PSID]` mention fan-out, and automatic business-agent replies.
- **Messenger Calling notes**:
  - When no browser WebRTC peer is connected to `/_sim/messenger-calls/calls/:id/answer-sdp` (or no SDP answer arrives within `5000` ms), the server synthesizes a formally valid RFC 4566/8866 SDP answer from the offer, marks `media: false`, and continues signalling so automated scripts work without a browser.
  - Because the calling application does not send back an SDP answer to `sdp_renegotiation` offers, the browser supplies an offer that retains ICE and DTLS values; the server passes it through in `session.sdp_renegotiation` and `media_update` webhooks with the incremented `session.version`.
  - DTMF RTP injection (RFC 4733), live media relay / STUN-TURN, and `call_metrics` diagnostic ingestion beyond validation/deduplication are not simulated.
- **Unpublished detail**: the Messenger `error-codes` page is not present in Meta's public docs mirror used for compilation; only codes cited directly on messaging and Pages reference pages are used. `GET /{conversation_id}?fields=messages` 20-message cutoff has no published numeric code on the conversations page.

## Instagram

- **Defaults resolving doc contradictions**:
  - Carousel max items defaults to `10` (configurable `2`–`20` via `POST /_sim/instagram/settings` `carousel_max`).
  - Daily publishing quota defaults to `50` (configurable via `POST /_sim/instagram/settings` `publishing_quota_total`).
  - Webhook payloads use the standard object envelope `{ "object": "instagram", "entry": [...] }`.
  - `comments` and `message_echoes` webhook shapes follow `webhook_mode` (`facebook` vs `instagram`).
  - Reusable `payload.attachment_id` is accepted for both media types (`image`, `video`, `audio`, `file`) and `MEDIA_SHARE`.
  - `GET /{page}/conversations?platform=instagram` on an unlinked Page returns `400/100/2534013`.
- **Unpublished subcodes**: user consent (`100`), private reply unavailable (`100`), and `is_used_in_ad` welcome message flow restrictions (`100`) omit unverified numeric subcodes. Messaging window violations return `code: 10`, `error_subcode: 2534022`.
- **Deterministic invented insights**: `GET /{ig_user_id}/insights` and `GET /{ig_media_id}/insights` return deterministic values derived via SHA-256 and marked `"Simulated (invented) metric: ..."`. Demographic breakdowns and copyright checks are not modeled.
- **Media URLs**: remote URLs are validated syntactically (HTTP/HTTPS) and are not probed for image dimensions, aspect ratio, codecs, or live broadcasts.
- **Not simulated**: `story_insights` webhook events (documentation example is a copy-paste error), `business_discovery`, collaborative media/invites, product tagging, upcoming events, Threads linking, `agencies`, `authorized_adaccounts`, `oembed`, live broadcast lifecycle, and Instagram Handover/standby routing.

## Marketing API, audiences, conversions, leads, and catalog

- **Ads**:
  - `Ad` exposes `ad_review_feedback` (matching the v27.0 spec) rather than legacy `review_feedback`.
  - Campaigns require `special_ad_categories` (replacing deprecated `special_ad_category`).
  - Error `2238055` is used for conflicting `instagram_user_id`/`instagram_actor_id`; `1885272` is used for budget-too-low errors.
  - Insights, reach estimates, delivery estimates, and Ad Library (`/ads_archive`) metrics are deterministically invented from `/_sim/ads/settings` `seed` and disclosed in `metricsNotice`.
  - Non-USD minimum daily budgets are approximate minor-unit values scaled from the USD `$1.00` baseline.
  - Async insights reports (`AdReportRun`) complete synchronously (`Job Completed`, `100%`).
  - `execution_options=["validate_only"]` applies to creation routes (`campaigns`, `adsets`, `ads`, `adcreatives`); generic `POST /{object_id}` updates still persist.
  - `POST /{rule_id}/execute` records a manual history entry without evaluating live insights expressions.
  - Uploaded ad images/videos store raw bytes with placeholder dimensions (`1200x628`, `15s`); external `file_url` fetching is disabled.
  - Unknown ad account reads (`GET /act_<id>`, `GET /act_<id>/campaigns`) return `403/200` (observed on the real API, December 2026).
- **Audiences**:
  - v27.0 rejects `lookalike_spec.country` and `lookalike_spec.location_spec`.
  - Upload/replace errors use documented codes absent from the JSON spec (`100/1713230` for `operation_status: 471`, `2650` subcodes for `usersreplace`).
  - Small audience size bounds are bucketed (`[0, 0]`, `[20, 100]`, 100-wide for `100..999`, ±10% above `1000`).
  - Uploads finish immediately when `last_batch_flag: true`; lookalikes start ready (`delivery_status.code = 200`). `POST /{audience}/salts` is stored only, and engagement rules are validated as JSON without matching conversion events.
- **Conversions API**:
  - `POST /{id}/events` accepts `data` as either a JSON array or a JSON-encoded string.
  - Stale `event_time` (> 7 days, or > 62 days for `physical_store`) rejects the entire request (`100/2804050`); other invalid events fail per item while valid events with `event_id` still process. Future clock skew tolerance is 5 minutes.
  - Both plain 64-hex SHA-256 PII hashes and SDK metadata-suffixed hashes (e.g. `.AQQCAQMC`) are accepted.
  - Deduplication enforces `(event_id, event_name)` over a 48-hour window. Device/browser `stats` breakdowns fall back to event-name counts, and Dataset Quality API scoring is not simulated.
- **Lead Ads**:
  - `LeadgenForm.status` validates against `ACTIVE`, `ARCHIVED`, `DELETED`. Creation keeps `privacy_policy` and reads expose `privacy_policy_url`.
  - `GET`/`POST /{page}/leadgen_forms` requires `pages_manage_ads` (`403/200`, observed on the real API, December 2026).
  - Page-level lead rate limits, Leads Access Manager, gated file uploads, cover photos, and legacy CSV exports are not simulated.
- **Catalog**:
  - `POST /products` accepts integer minor-unit `price` + `currency`; `POST /items_batch` accepts string `"9.99 USD"`.
  - `availability` accepts commerce values (`in stock`, `out of stock`, `available for order`, `discontinued`, `preorder`, `pending`).
  - Scheduled feeds do not fetch external URLs (`http`/`https`/`ftp`/`sftp`); attach synthetic payloads via `POST /_sim/catalog/feeds/{id}/payload`.
  - Full item schema validation targets `PRODUCT_ITEM`; other verticals check identifiers and method rules. `items_batch` completes after `1000` ms on the simulator clock.

## Screen (UI) notes

- The message inspector reads `raw_webhook` and `graph_request` when a module supplies them, and otherwise pairs the message with the matching delivery in `GET /_sim/webhooks`.
- Infinite scroll requests `limit=30` with `cursor=<next>`.
- WebRTC calls gather non-trickle ICE candidates with a 4-second fallback timer if a host interface hangs.
- The Ads view loads ad accounts via `GET /{businessId}/owned_ad_accounts` and fetches fields per account.
- App webhook subscriptions shown in the screen are derived from `GET /_sim/webhooks`.
- Built-in control API errors sometimes omit `error.code`; the screen accepts both shapes.

## WhatsApp Business Calling over SIP

The SIP guide leaves several details open or unspecified; this simulator makes the following choices:

- **Off by default:** The SIP-over-TLS listener starts only when `CHATSTAGE_SIP_PORT` is set.
- **One SIP server per phone number:** `servers` remains an array for API compatibility, and the simulator routes user-initiated calls to `servers[0]`. Per-app multi-server conflict handling is not simulated.
- **Digest authentication:** The simulator challenges inbound business-initiated `INVITE` requests with `407 Proxy Authentication Required`, `realm="wa.meta.vc"`, `algorithm=MD5`, `qop="auth"`, and a 60-second nonce TTL. Nonces are single-use without `qop` and require strictly rising `nc` with `qop="auth"`, and the digest `uri` must match the request URI. Invalid, replayed, or expired answers receive `403 Forbidden`. On outbound user-initiated `INVITE` requests, the simulator answers both `401` and `407` challenges once using the normalized business phone number (digits only) as `username` and the stored `sip_user_password`.
- **Single-hop TLS:** No UDP retransmission timers are used over TLS (RFC 3261 sections 17.1.2/17.2.2). `Content-Length` is mandatory on stream transports (RFC 3261 section 18.3). Confirmed inbound dialogs wait up to 32 seconds (`64 * T1`) for `ACK` before sending `BYE` and ending the call. Incoming `REGISTER` receives `403 Forbidden`; re-`INVITE` on an existing dialog receives `500 Internal Server Error`; `OPTIONS` receives `200 OK`.
- **SDP validation error status:** Inbound SDP validation failures return `403 Forbidden` with a `Warning` header as listed in `troubleshooting.md` (the SIP FAQ mentions `488 Not Acceptable Here` when a business SIP server rejects Meta's SDP).
- **mTLS:** Optional client-certificate verification for inbound Meta-to-business connections is not enforced by the simulator server itself; outbound connections verify the business server's certificate chain and hostname strictly using system roots plus `CHATSTAGE_TRUST`.
- **SIP `webhook_delivery`:** Disabled by default. When set to `ENABLED`, the simulator sends `call_created` and `terminate` webhooks without SDP bodies.
- **Messaging account header:** If `x-wa-meta-messaging-account-id` is present and not numeric digits, inbound `INVITE` receives `400` and an accepted outbound call is immediately terminated with `BYE`. Multi-account authorization checks are not simulated.
- **SRTP key exchange setting:** Updated `calling.srtp_key_exchange_protocol` to match Meta's documented values `DTLS` and `SDES` (previously `DTLS-SRTP`).
- **Password reset:** `sip_user_password` is kept while the SIP server entry remains configured and is regenerated only after disabling SIP, clearing `servers: []`, and re-adding the server.
