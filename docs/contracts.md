# Contract between the screen and the modules

The screen (`ui/`) uses only the control API and the event stream. Every module offers what stands here under exactly these names; more is
allowed, less is not. Bodies are JSON; times are Unix milliseconds; lists answer `{ "data": [...], "next": "<cursor>" | null }`, newest first, `limit` at
most 100. Errors: `{ "error": { "code": "<word>", "message": "..." } }` with 400, 404 or 409.

## Chat modules: `whatsapp`, `messenger`, `instagram`

`{business}` is the phone number id, page id or Instagram account id; `{contact}` is the customer's id on that channel (`wa_id`, PSID, IGSID).

| Call under `/_sim/<module>` | Does |
|---|---|
| `GET /businesses` | `[{ id, name, handle, picture }]`, `handle` being the shown number or user name |
| `GET /contacts`, `POST /contacts` | customers of the channel `{ id, name, handle, picture }`; creating needs only `name` |
| `GET /chats/{business}` | `[{ contact, last_message, unread, window_open_until }]` |
| `GET /chats/{business}/{contact}/messages` | messages in the form below |
| `POST /chats/{business}/{contact}/messages` | the customer writes: `{ type, ... }` as in the message form without `id`; media as `{ data_base64, mime_type, filename }` |
| `POST /chats/{business}/{contact}/read` | the customer reads everything up to `{ message_id }` |
| `POST /chats/{business}/{contact}/typing` | the customer types, where the channel tells the business so |
| `POST /chats/{business}/{contact}/reactions` | `{ message_id, emoji }`, empty emoji takes it back |
| `POST /chats/{business}/{contact}/messages/{id}/edit`, `/unsend` | where the channel has it |
| `POST /messages/{id}/status` | plays a state by hand: `{ status: "sent" \| "delivered" \| "read" \| "failed", error_code? }` |
| `GET /settings`, `POST /settings` | `{ delivery: "auto" \| "manual", delivered_after_ms, read: "auto" \| "manual" }` and the channel's own switches |

Message:

```json
{
  "id": "provider message id", "channel": "whatsapp", "business": "...", "contact": "...",
  "direction": "in", "type": "text", "at": 0,
  "text": "...", "media": { "id": "...", "url": "/_sim/media/...", "mime_type": "...", "filename": "...", "size": 0, "caption": "...", "voice": false },
  "location": { "latitude": 0, "longitude": 0, "name": "", "address": "" },
  "contacts": [], "interactive": {}, "template": { "name": "", "language": "", "header": {}, "body": "", "footer": "", "buttons": [] },
  "reply_to": "message id", "reactions": [{ "by": "business", "emoji": "" }],
  "status": "accepted", "error": { "code": 0, "title": "" }, "edited": false, "unsent": false
}
```

`direction` is `in` for the customer's message and `out` for the business's. `type`: `text`, `image`, `video`, `audio`, `document`, `sticker`, `location`, `contacts`, `interactive`,
`button_reply`, `list_reply`, `template`, `system`, `unsupported`. Fields that do not apply are absent. A template carries its finished text with the variables
filled in, as a customer sees it. `status` only on `out`: `accepted`, `sent`, `delivered`, `read`, `failed`.

Events on the stream (`GET /_sim/events`): `chat.message` (a message, new or changed), `chat.status` `{ channel, id, status, error }`, `chat.typing`
`{ channel, business, contact, by, on }`, `chat.read` `{ channel, business, contact, by, up_to }`.

## Calls: module `calling`

| Call under `/_sim/calling` | Does |
|---|---|
| `POST /calls` | the customer calls: `{ business, contact, sdp }`, answers the call |
| `POST /calls/{id}/answer` | the customer answers a business call: `{ sdp }` |
| `POST /calls/{id}/decline`, `POST /calls/{id}/hangup` | the customer declines or ends |
| `GET /calls`, `GET /calls/{id}` | calls in the form below |
| `GET /permissions/{business}/{contact}`, `POST` | the customer's call permission: `{ state: "none" \| "temporary" \| "permanent", until }` |

Call: `{ id, business, contact, direction: "in" | "out", state, sdp_offer, sdp_answer, started_at, answered_at, ended_at, end_reason, duration_s }`; `direction` is `in` for the
customer's call. `state`: `ringing`, `connecting` (pre-accepted), `active`, `ended`. Event `call.changed` carries the whole call at each change.

## Ads: module `ads`

The screen reads and writes ads through the Graph API itself with the seeded user token. Control calls under `/_sim/ads`: `POST /review/{ad}`
`{ result: "approved" | "rejected", reason? }`, `POST /advance` `{ hours }` (delivery and spend for that time), `GET /settings`, `POST /settings`. Event `ads.changed`
`{ type, id }`.

## Leads and conversions

`POST /_sim/leads/{form}/submit` `{ answers }` (the lead webhook follows), `GET /_sim/conversions/events` (what the product sent, with each event's verdict).

## Rate limits and webhook retries: `/_sim/limits`

| Call | Does |
|---|---|
| `GET /_sim/limits` | `{ enabled, nowMs, rules: [...], counters: [...] }` — master switch, every limit rule (`key`, `group`, `label`, `labelTr`, `kind`, `enabled`, `published`, `limit`, `windowMs`, `code`, `subcode`, `httpStatus`, `docRef`), and active counters (`key`, `ruleKey`, `used`, `limit`, `pct`, `retryAfterMs`, `blocked`). |
| `POST /_sim/limits` | `{ enabled?, rules?: { [key]: { enabled?, limit?, windowMs? } } }` — toggles enforcement globally or per rule, and adjusts limits/windows. Returns the updated snapshot. |
| `POST /_sim/limits/exhaust` | `{ ruleKey, bucketKey? }` — fills a counter to its limit immediately (or turns on a switch-only rule such as `wa_marketing_per_user` / `wa_spam`) so the next matching request returns the documented error. |
| `POST /_sim/limits/reset` | `{ bucketKey?, ruleKey?, all? }` — clears one bucket, all buckets of one rule (and turns off switch-only rules), or resets everything back to defaults (`all: true`). |

Advancing the simulator clock (`POST /_sim/clock` `{ advanceMs | setNowMs }`) also dispatches any webhook retries whose `nextRetryAt <= nowMs`, returning `{ nowMs, iso, webhooksRetried }`.
