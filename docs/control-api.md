# Control API

The screen (`ui/`), scripts, and tests drive the simulator through `/_sim/*` and the Server-Sent Events stream (`GET /_sim/events?stream=1`).

![WhatsApp templates view](images/whatsapp-templates.png)

- In `local` mode, `/_sim/*` accepts loopback addresses (and anything listed in `CHATSTAGE_CONTROL_FROM`).
- In `server` mode, `/_sim/*` requires either a valid login session cookie (with matching `Origin` on writes and SSE) or `Authorization: Bearer <control-key>`.

Response conventions: bodies are JSON; timestamps are Unix milliseconds; paginated lists return `{ "data": [...], "next": "<cursor>" | null }`, newest first, with `limit` up to `100`; errors return `{ "error": { "code": "<word>", "message": "..." } }` with `400`, `401`, `403`, `404`, or `409`.

## Core endpoints

| Call | Does |
| --- | --- |
| `GET /_sim/health` | `{ ok, mode, specVersion, objects, nowMs }` |
| `GET /_sim/config` | `{ mode, publicUrl, iceServers, retention }` |
| `GET /_sim/world` | `{ apps, tokens, objects }` (seeded and created entities) |
| `POST /_sim/reset` | Resets world state (`{ mode?: "full" \| "minimal" }`) |
| `GET /_sim/coverage` | Live summary of simulated vs stored specification edges |
| `GET /_sim/events` | Event history, or SSE stream with `?stream=1` / `Accept: text/event-stream` |
| `GET /_sim/logs/requests` | Recent request log entries (no tokens, secrets, or message text) |
| `GET /_sim/objects`, `POST /_sim/objects` | List or directly insert Graph objects (`{ type, id?, fields?, fromId?, edge? }`) |
| `GET /_sim/media/:id` | Download stored media (requires auth or valid signature in `server` mode) |
| `POST /_sim/media/:id/sign` | Create an expiring signed media URL (`{ ttlSeconds? }`, default `300`) |
| `GET /_sim/clock`, `POST /_sim/clock` | Read or move simulated clock (`{ setNowMs?, advanceMs? }`); triggers due webhook retries and returns `{ nowMs, iso, webhooksRetried }` |
| `GET /_sim/faults`, `POST /_sim/faults` | Read or set fault rules and `restrictedAccountIds` |
| `GET /_sim/limits`, `POST /_sim/limits` | Read or update rate limit rules and global switch |
| `POST /_sim/limits/exhaust` | Fill a counter to its limit or turn on a switch rule (`{ ruleKey, bucketKey? }`) |
| `POST /_sim/limits/reset` | Clear one bucket, one rule, or everything (`{ bucketKey?, ruleKey?, all? }`) |
| `GET /_sim/webhooks` | Webhook delivery log (`?limit=`) |
| `GET /_sim/webhooks/skipped` | Undelivered webhook diagnostics (`?limit=`) |
| `GET /_sim/webhooks/diagnose` | Check why an event would be skipped (`?object=&objectId=&field=&appId=`) |
| `POST /_sim/webhooks/replay` | Re-deliver a stored webhook (`{ id }`) |
| `POST /_sim/webhooks/dispatch` | Dispatch a custom webhook (`{ object, objectId, field, payload, appId? }`) |
| `GET /_sim/secrets`, `POST /_sim/secrets/renew` | Read or rotate server-mode secrets |
| `POST /_sim/backup` | Create a consistent SQLite backup under `<CHATSTAGE_DATA>/backups/` (`{ name? }`) |
| `POST /_sim/prune` | Trigger an immediate retention pruning pass |
| `GET /_sim/auth/status`, `POST /_sim/auth/login`, `POST /_sim/auth/logout` | Server-mode session lifecycle |
| `GET /_sim/chats` | Unified conversation list across WhatsApp, Messenger, and Instagram (`?channel=&q=&cursor=&limit=`) |
| `GET /_sim/activity` | Combined `to_app` webhooks and `from_app` Graph calls for one conversation (`?channel=&business=&contact=&cursor=&limit=`) |
| `GET /_sim/connect` | Graph/CA URLs, channel connection status, and reusable credentials in setup order (`?account=`) |
| `POST /_sim/connect/:channel` | Verify callback (`hub.challenge`), subscribe object with all channel fields, and subscribe app to WABA/Page/IG account |
| `POST /_sim/connect/:channel/check` | Check callback reachability under outbound rules (`{ reachable, http_status, duration_ms }`) |
| `DELETE /_sim/connect/:channel` | Remove channel webhook subscription and object `subscribed_apps` entry (`?account=`) |

## Chat modules: `whatsapp`, `messenger`, `instagram`

`{business}` is the phone number ID, Page ID, or Instagram account ID; `{contact}` is the customer ID (`wa_id`, PSID, IGSID).

| Call under `/_sim/<module>` | Does |
| --- | --- |
| `GET /businesses` | `[{ id, name, handle, picture }]` (`handle` is the displayed number or username) |
| `GET /contacts`, `POST /contacts` | List or create channel customers (`{ id, name, handle, picture }`; creation needs only `name`) |
| `GET /chats/{business}` | `[{ contact, last_message, unread, window_open_until }]` |
| `GET /chats/{business}/{contact}/messages` | Messages in the shape below |
| `POST /chats/{business}/{contact}/messages` | Customer sends a message (`{ type, ... }`; media as `{ data_base64, mime_type, filename }`) |
| `POST /chats/{business}/{contact}/read` | Customer marks messages read up to `{ message_id }` |
| `POST /chats/{business}/{contact}/typing` | Customer typing indicator (where supported) |
| `POST /chats/{business}/{contact}/reactions` | `{ message_id, emoji }` (empty emoji removes it) |
| `POST /chats/{business}/{contact}/messages/{id}/edit`, `/unsend` | Edit or unsend where supported |
| `POST /chats/{business}/{contact}/echoes` | WhatsApp only: business writes from the WhatsApp Business app (`smb_message_echoes`; `type`: `text`, `image`, `video`, `document`; opens no 24-hour window) |
| `POST /chats/{business}/{contact}/echoes/{id}/edit`, `/delete` | WhatsApp only: edit (`{ text }`) or delete/revoke a business message from the WhatsApp Business app |
| `POST /messages/{id}/status` | Set status manually: `{ status: "sent" \| "delivered" \| "read" \| "failed", error_code? }` |
| `GET /settings`, `POST /settings` | `{ delivery: "auto" \| "manual", delivered_after_ms, read: "auto" \| "manual" }` plus channel switches |

Message shape:

```json
{
  "id": "provider message id",
  "channel": "whatsapp",
  "business": "...",
  "contact": "...",
  "direction": "in",
  "type": "text",
  "at": 0,
  "text": "...",
  "media": { "id": "...", "url": "/_sim/media/...", "mime_type": "...", "filename": "...", "size": 0, "caption": "...", "voice": false },
  "location": { "latitude": 0, "longitude": 0, "name": "", "address": "" },
  "contacts": [],
  "interactive": {},
  "template": { "name": "", "language": "", "header": {}, "body": "", "footer": "", "buttons": [] },
  "reply_to": "message id",
  "reactions": [{ "by": "business", "emoji": "" }],
  "status": "accepted",
  "error": { "code": 0, "title": "" },
  "edited": false,
  "unsent": false
}
```

`direction` is `in` for customer messages and `out` for business messages. `type` is one of `text`, `image`, `video`, `audio`, `document`, `sticker`, `location`, `contacts`, `interactive`, `button_reply`, `list_reply`, `template`, `system`, `unsupported`. `status` is set on `out`: `accepted`, `sent`, `delivered`, `read`, `failed`.

Stream events (`GET /_sim/events?stream=1`): `chat.message`, `chat.status`, `chat.typing`, `chat.read`.

## Calls: `calling`

| Call under `/_sim/calling` | Does |
| --- | --- |
| `POST /calls` | Customer calls: `{ business, contact, sdp? }` (`sdp` optional for SIP SDES numbers) |
| `POST /calls/{id}/answer` | Customer answers a business call: `{ sdp?, source?: "silence" \| "tone" }` (`sdp` optional for SIP SDES calls) |
| `POST /calls/{id}/decline`, `POST /calls/{id}/hangup` | Customer declines or ends |
| `GET /calls`, `GET /calls/{id}` | List or inspect calls |
| `GET /permissions/{business}/{contact}`, `POST` | Read or set call permission (`{ state: "none" \| "temporary" \| "permanent", until }`) |
| `POST /permissions/{business}/{contact}/request` | Apply call permission request limits (`1/24h`, `2/7d` prod; `25/24h`, `100/7d` sandbox) |
| `WS /_sim/calling/sip/media/{id}` | Same-origin authenticated WebSocket carrying Opus binary frames and `{ type: "dtmf", digit }` JSON for active SIP SDES calls |

Call shape: `{ id, business, contact, direction: "in" | "out", state, signaling?, key_exchange?, media_ws?, sdp_offer, sdp_answer, started_at, answered_at, ended_at, end_reason, duration_s }`. `state` is `ringing`, `connecting`, `active`, or `ended`. Emits `call.changed`.

## Messenger Calls: `messenger-calls`

`{business}` is the Page ID; `{contact}` is the customer PSID. Browser WebRTC peers complete waiting Graph requests (`connect`, `accept`, `media_update`) by delivering an SDP answer for `pending.request_id` within `5000` ms. If no browser answers in time, the server synthesizes a formally valid SDP answer from the offer and marks `media: false`.

| Call under `/_sim/messenger-calls` | Does |
| --- | --- |
| `POST /calls` | Customer places a call: `{ business, contact, video? }` |
| `GET /calls`, `GET /calls/:id` | List or inspect calls (`?business=&contact=&state=&limit=&cursor=`) |
| `POST /calls/:id/answer-sdp` | Browser delivers SDP answer for waiting Graph request: `{ request_id, sdp, sdp_renegotiation? }` |
| `POST /calls/:id/accept` | Customer accepts an outgoing call: `{ sdp_renegotiation?, video? }` |
| `POST /calls/:id/media` | Customer changes media state (mute/unmute/video): `{ sdp_renegotiation, video, muted }` |
| `POST /calls/:id/decline` | Customer declines an outgoing call |
| `POST /calls/:id/hangup` | Customer hangs up a ringing or active call |
| `POST /calls/tick` | Advance/expire overdue ringing calls on the simulated clock |
| `GET /state/:business/:contact` | `{ feature_enabled, icon_enabled, within_call_hours, can_call, reason, permission: { state, until } }` |
| `POST /permissions/:business/:contact` | Set permission state: `{ state: "none" \| "temporary" \| "permanent" \| "declined", until?, message_id? }` |
| `GET /settings/:business`, `POST /settings/:business` | Read or update simulator switches: `{ feature_enabled?, country?, ring_timeout_ms? }` |

Public call shape:

```json
{
  "id": "c_...",
  "business": "page_id",
  "contact": "psid",
  "direction": "in",
  "state": "ringing",
  "video": false,
  "media": false,
  "version": 0,
  "pending": { "request_id": "...", "kind": "connect", "sdp_offer": "v=0..." },
  "started_at": 0,
  "answered_at": null,
  "ended_at": null,
  "end_reason": null,
  "duration_s": 0,
  "ring_timeout_ms": 60000,
  "webhook_accepted": true,
  "webhook_status": 200
}
```

`direction` is `in` (`user_initiated`) or `out` (`business_initiated`). `state` is `ringing`, `connecting`, `active`, or `ended`. `pending` is `null` unless a Graph HTTP request is waiting for an SDP answer (`kind`: `"connect" | "accept" | "media_update"`). Emits `messenger_call.changed` with the public call object. A finished or missed call appends a call line to the Messenger thread (`type: "call"` with `direction`, `video`, `duration`, `missed`).

## Ads, leads, conversions, business, and OAuth

- **`/_sim/ads`**: `POST /review/{ad}` (`{ result: "approved" \| "rejected", reason? }`), `POST /advance` (`{ hours }`), `GET /settings`, `POST /settings`. Emits `ads.changed`.
- **`/_sim/leads`**: `POST /{form}/submit` (`{ answers }`), dispatching the lead webhook.
- **`/_sim/conversions`**: `GET /events` (events sent to Conversions API with verdicts).
- **`/_sim/business`**:
  - `GET /portfolios`, `POST /portfolios/:id/verification` (`{ status, rejection_reasons? }`), `POST /portfolios/:id/share-waba` (`{ waba_id }`)
  - `GET /restrictions`, `POST /restrictions` (`{ object_id, restricted, restriction_types?, reason?, remediation?, expiration?, block_api? }`)
  - `GET /apps/:id`, `POST /apps/:id/settings`, `POST /apps/:id/access-level`, `POST /apps/:id/roles`
  - `GET /agency-requests`, `POST /agency-requests/:id/resolve` (`{ action: "approve" \| "reject" }`)
  - `GET /access-check?app_id=&user_id=&permission=&asset_id=`
- **`/_sim/oauth`**:
  - `GET /settings`, `POST /settings`
  - `GET /configs`, `POST /configs`, `DELETE /configs/:id`
  - `GET /tokens`, `POST /tokens/expire`, `POST /tokens/invalidate`, `POST /tokens/system-user`
  - `POST /embedded-signup/complete`
  - `GET /data-deletion/requests`, `POST /data-deletion/trigger`
- **`/_sim/whatsapp`** (health and state helpers):
  - `GET /accounts/:wabaId/state`, `POST /accounts/:wabaId/state` (`health_state`, `business_verification_status`, `account_review_status`, `ownership_type`)
  - `GET /phones/:phoneId/state`, `POST /phones/:phoneId/state` (`health_state`, `status`, `quality_rating`, `code_verification_status`, `name_status`, `messaging_limit_tier`, `allowed_recipients_enabled`, `allowed_recipients`)
