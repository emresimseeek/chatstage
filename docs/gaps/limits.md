# Gaps: Rate limits, messaging limits, and webhook retries

Items that are not published as exact numbers or exact retry schedules in the local `reference/docs/` snapshot:

## Absent documentation pages

- `graph-api/overview/rate-limiting` is referenced by multiple pages (`about-the-platform.md`, `ads-commerce/marketing-api/overview/rate-limiting.md`) but is absent from `reference/docs/`.
  - App-level (`graph_app`, code `4`), User-level (`graph_user`, code `17`), Page-level (`graph_page`, code `32`), BUC Pages (`buc_pages`, code `80001`), and BUC Instagram (`buc_instagram`, code `80002`) therefore use configurable default hourly limits (`5000/h`, `5000/h`, `4800/h`, `4800/h`, `200/h` respectively) marked `published: false` in `src/core/limit-rules.ts` and flagged in the Limits panel.
- `business-messaging/whatsapp/support/error-codes.md` is absent from `reference/docs/`.
  - Exact numeric error code for **business portfolio messaging limit exceeded** is not published in `messaging-limits.md`; the simulator emits a failed status webhook with code `130429` (`Rate limit hit`) and `error_data.details` naming the portfolio messaging limit.
  - Exact rule/threshold for **131048** (spam rate limit) is not published; implemented as a switch-only rule (`wa_spam`, off by default).

## Unpublished rules and schedules

- **Per-user marketing template limit (`131049`)**: `business-messaging/whatsapp/templates/marketing-templates/per-user-limits.md:7-28` states the limit is adaptive based on user read rate and inbox volume, with no numeric threshold published. Implemented as a switch-only rule (`wa_marketing_per_user`, off by default) that emits a failed status webhook with code `131049` for marketing templates sent outside a customer service window.
- **Webhook retry delay intervals**:
  - WhatsApp (`business-messaging/whatsapp/webhooks/create-webhook-endpoint.md:95-97`): documents decreasing frequency for up to 7 days, without publishing exact intervals. Schedule kept in `src/core/webhook-retry.ts` (`WEBHOOK_RETRY_SCHEDULES.whatsapp_business_account`).
  - Page / Instagram messaging (`business-messaging/messenger-platform/webhooks.md:318-323`): documents an alert after 15 minutes and disabling/unsubscribing after 1 hour, without publishing exact intervals. Schedule kept in `WEBHOOK_RETRY_SCHEDULES.page` / `.instagram`.
  - General Graph objects (`instagram-platform/webhooks/setup.md:142-145`): documents decreasing frequency for up to 36 hours, without publishing exact intervals. Schedule kept in `WEBHOOK_RETRY_SCHEDULES.default`.
- **Marketing API access tier detection**: defaults to `development_access` (score max 60, decay 300s, block 300s); `ads_score_full` (max 9000, decay 300s, block 60s) is configured as a rule in `src/core/limit-rules.ts`.
- **Ad creation daily-spend-based limit (`613/1487225`)**: `ads-commerce/marketing-api/overview/rate-limiting.md:133` does not publish the exact formula linking daily spend limit to ad creation count; not enforced automatically.
- **High-volume Instagram inbox banner (72,000 messages)**: `messenger-platform/overview/rate-limiting.md:60` gives no time window or HTTP error code; not enforced automatically.
