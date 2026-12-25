# Limits and faults

`chatstage` includes a clock-driven rate limit engine, webhook retry schedules, account health states, and runtime fault injection. All timers run on the simulator clock (`POST /_sim/clock`) so tests stay deterministic without sleeping.

## Fault injection (`/_sim/faults`)

Inject errors, latency, dropped webhooks, and restricted accounts at runtime:

```sh
curl -X POST http://127.0.0.1:4700/_sim/faults \
  -H "Content-Type: application/json" \
  -d '{
    "rules": [
      {
        "id": "slow-send",
        "enabled": true,
        "pathPrefix": "/messages",
        "httpStatus": 500,
        "errorCode": 2,
        "message": "Temporary failure",
        "delayMs": 250,
        "remaining": 1
      }
    ],
    "restrictedAccountIds": ["100000000001"]
  }'
```

Rule fields: `id`, `enabled`, `pathPrefix?`, `objectId?`, `errorCode?`, `errorSubcode?`, `httpStatus?`, `message?`, `delayMs?`, `dropWebhook?`, `remaining?`. Objects listed in `restrictedAccountIds` return HTTP `403` with code `1404163`.

## WhatsApp health states

Accounts (WABA) and phone numbers default to `ok` (`AVAILABLE`, with no `errors[]` in `health_status`). Switch them independently to `ok`, `unverified`, `locked`, `unregistered`, or `payment_missing`:

- `GET|POST /_sim/whatsapp/accounts/:wabaId/state` — `health_state`, `business_verification_status`, `account_review_status`, `ownership_type`
- `GET|POST /_sim/whatsapp/phones/:phoneId/state` — `health_state`, `status`, `quality_rating`, `code_verification_status`, `name_status`, `messaging_limit_tier`, `allowed_recipients_enabled`, `allowed_recipients`

When restricted, sending fails with `131031` (`locked`), `133010` (`unregistered`), or `141006` (`payment_missing`), and `health_status.entities[].errors` reports the matching entry.

## Rate limits (`/_sim/limits`)

Rules are defined in `src/core/limit-rules.ts` and can be toggled globally or per rule, edited, exhausted immediately, or reset:

- `GET /_sim/limits` — `{ enabled, nowMs, rules, counters }`
- `POST /_sim/limits` — `{ enabled?, rules?: { [key]: { enabled?, limit?, windowMs? } } }`
- `POST /_sim/limits/exhaust` — `{ ruleKey, bucketKey? }` fills a counter or turns on a switch-only rule so the next matching request fails
- `POST /_sim/limits/reset` — `{ bucketKey?, ruleKey?, all? }` clears counters or restores defaults

### Rule groups

- **Graph API** (`graph_app` code `4`, `graph_user` code `17`, `graph_page` code `32`, `buc_pages` code `80001`): hourly rolling windows marked `published: false` because Meta does not publish fixed capacities on the referenced rate-limiting overview page. Defaults: `5000/h`, `5000/h`, `4800/h`, `4800/h`.
- **WhatsApp Cloud API**:
  - Throughput: `80` mps (`wa_throughput`), `1000` mps (`wa_throughput_high`), `20` mps Business app (`wa_throughput_coex`), code `130429`.
  - WABA management (`buc_waba` `200/h` inactive, `buc_waba_active` `5000/h` active, `buc_credit_line` `5000/h`), code `80008`.
  - Pair rate limit (`wa_pair`): token bucket burst `45`, refill `1` per `6s`, code `131056`.
  - Switch-only rules (off by default, `published: false`): `wa_marketing_per_user` (code `131049`, adaptive per-user limit with no published threshold) and `wa_spam` (code `131048`, unpublished spam threshold).
- **Messenger Platform**: `msgr_24h` (`200/24h`, code `32`), `msgr_conversations` (`2/s`, `613`), `msgr_send_text` (`300/s`, `613`), `msgr_send_media` (`10/s`, `613`), `msgr_private_reply` (`750/h`, `613`), `msgr_profile` (`10/10m`, `613`), `msgr_user_settings` (`10/10m`, `613`), `msgr_high_volume` (`40/s`, `613`).
- **Instagram**: `buc_instagram` (`200/h`, `80002`, `published: false`), `ig_conversations` (`2/s`, `613`), `ig_send_text` (`300/s`, `613`), `ig_send_media` (`10/s`, `613`), `ig_private_reply` (`750/h`, `613`), `ig_private_reply_live` (`100/s`, `613`), `ig_publishing` (`50/24h`, code `9`, subcode `2207042`).
- **Marketing API**: `ads_score_dev` (max `60`, `300s` decay/block, code `17/2446079`), `ads_score_full` (max `9000`, `300s` decay, `60s` block), `ads_qps` (`100/s`, `613/5044001`), `ads_object_edit` (`1/30s`, `613/4841018`), `ads_spend_cap` (`10/24h`, `17/1885172`), `ads_adset_budget` (`4/h`, `613/1487632`), `buc_ads_management` (`300/h` dev base, `80004`), `buc_custom_audience` (`5000/h` dev base, `80003`), `buc_ads_insights` (`600/h` dev base, `4/1504022`).
- **Catalog**: `buc_catalog` (`20000/h` base, `80009`), `buc_catalog_batch` (`200/h` base, `80014`).

## Webhook retry schedules

Failed webhook deliveries are scheduled in `src/core/webhook-retry.ts` and dispatched when you advance the clock via `POST /_sim/clock`:

| Object | Total window | Behavior on exhaust | Schedule notes |
| --- | --- | --- | --- |
| `whatsapp_business_account` | `7 days` | Keep active | Decreasing frequency from `1s` up to `46h` |
| `page` | `1 hour` | Disable/unsubscribe | Alert threshold at `15m`; intervals from `1s` to `15m` |
| `instagram` | `1 hour` | Disable/unsubscribe | Alert threshold at `15m`; intervals from `1s` to `15m` |
| default (other Graph objects) | `36 hours` | Keep active | Decreasing frequency from `1s` up to `13h` |

Exact retry intervals are not published by Meta; the simulator preserves the documented total retry windows and alert/disable behavior.

## Not automatically enforced

- Business portfolio messaging limit error code: emits a failed status webhook with `130429` (`Rate limit hit`) and `error_data.details` describing the portfolio limit (exact separate code is unpublished).
- Ad creation daily-spend-based limit (`613/1487225`): exact formula is unpublished.
- High-volume Instagram inbox banner (`72,000` messages): no window or HTTP error code is published.
