# Gaps: growth modules (`audiences`, `conversions`, `leads`, `catalog`)

Behaviours not fully specified in `reference/docs/` or `spec/` and therefore simplified or left out:

## Audiences
- Exact size-bucketing thresholds for small Customer File Custom Audiences. Meta hides exact counts and returns `approximate_count_lower_bound` / `approximate_count_upper_bound` (and `-1` for inactive lookalikes), without publishing the exact bucket boundaries. The simulator returns `[0, 0]` for empty, `[20, 100]` for `1..99`, 100-wide buckets for `100..999`, and ±10% rounded buckets for `>= 1000`.
- Background processing duration for uploaded batches and lookalike population (documented as "up to 24 hours" / "1-6 hours") is not deterministically specified; uploaded sessions transition to `finished` on `last_batch_flag: true` and lookalikes start ready (`delivery_status.code = 200`).
- `POST /{audience}/salts` is stored/unsimulated; no encryption salt negotiation is performed.
- Engagement/website rule evaluation (`rule`, `rule_v2`, `rule_aggregation`) is validated as JSON on creation but does not dynamically match stored conversion events.
- `GET /{audience}/ads` returns empty unless ads are linked externally via the `ads` module.

## Conversions API
- Maximum tolerated future skew for `event_time` is not published explicitly. The simulator uses a 5-minute tolerance (`FUTURE_TOLERANCE_SECONDS = 300`).
- Exact `error_subcode` values for every individual validation failure (bad hashing, missing currency, missing `client_user_agent`, invalid `action_source`) are not enumerated in `reference/docs/ads-commerce/conversions-api/`. Only code `100` (and subcode `2804050` for stale `event_time`) are returned.
- Deduplication by `fbp` / `external_id` across browser+server requires a browser Pixel event stream which is not simulated; deduplication enforces the documented `(event_id, event_name)` 48-hour window on server events.
- `stats` aggregations `browser_type`, `device_os`, `device_type`, `event_detection_method`, `url_by_rule`, and `custom_data_field` fall back to counting by event name because server events do not carry parsed user-agent device breakdowns.
- External Dataset Quality API scoring (`dataset-quality-api.md`) is not simulated.

## Lead Ads
- Direct `GET /{lead_id}` without a `fields` parameter cannot throw `(#200) Requires leads_retrieval` in a `NodeHooks.read` hook because `src/core/router.ts` has no `beforeRead` hook. Permission is enforced on `GET /{form}/leads`, `GET /{ad}/leads`, and on `Lead` computed fields (`field_data`, `custom_disclaimer_responses`, `ad_id`, `form_id`).
- Page-level lead rate limit (`200 * 24 * leads_in_90d`) and Leads Access Manager per-user customization are not simulated.
- Gated content file upload (`upload_gated_file`) and `cover_photo` binary storage are not simulated.
- Legacy `/ads/lead_gen/export_csv/` TSV export endpoint is not simulated.

## Catalog
- External feed fetching over `http://`, `https://`, `ftp://`, or `sftp://` is intentionally not performed (simulator never calls outside addresses). Scheduled feeds ingest synthetic payloads attached via `POST /_sim/catalog/feeds/{id}/payload`.
- Only `item_type=PRODUCT_ITEM` field validation is implemented in full; vertical-specific schemas (`HOTEL`, `FLIGHT`, `VEHICLE`, `HOME_LISTING`, `DESTINATION`, `APP_AND_SOFTWARE`) only enforce identifier presence and method rules.
- `items_batch` asynchronous processing delay is modeled deterministically as 1,000 ms (`started` -> `finished` on `ctx.clock`).
- Product category taxonomy validation (`fb_product_category`, `google_product_category`) and image resolution/aspect-ratio checks are not performed.
- `ProductCatalog/diagnostics` emits groups for missing images, missing brand, short descriptions, and out-of-stock items; policy violation and event-source diagnostic groups are not generated.
