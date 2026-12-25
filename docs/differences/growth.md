# Differences: growth modules (`audiences`, `conversions`, `leads`, `catalog`)

Contradictions found between `reference/spec/` (v27.0) and `reference/docs/`:

## Audiences
- `lookalike_spec.country` and `lookalike_spec.location_spec`: older documentation examples include these fields, whereas the v27.0 section in `ads-commerce/marketing-api/audiences/guides/lookalike-audiences.md` states they are no longer accepted in v27.0. The simulator follows v27.0 and rejects `country`/`location_spec` on v27.0 requests.
- `POST /{custom_audience_id}/users` and `/usersreplace`: `reference/docs/ads-commerce/marketing-api/reference/custom-audience/users.md` documents `operation_status: 471` blocking uploads with code `100`, subcode `1713230`, and `usersreplace` errors using code `2650` (`1870145`, `1870147`, `1870158`, `1870159`). These error codes are absent from the machine-readable spec.

## Conversions API
- `AdsPixel/events` parameter `data`: `spec/objects.json` types `data` as `list<JSON-encoded string>`, while `reference/docs/ads-commerce/conversions-api/using-the-api.md` sends a JSON array of event objects (or a JSON-encoded string of that array in form-encoded requests). The simulator accepts both forms.
- `POST /{id}/events` partial failure vs `event_time`: `using-the-api.md` states two distinct rules — stale `event_time` (> 7 days, or > 62 days for `physical_store`) rejects the entire request and processes no events, whereas other invalid events in a batch return an error while valid events carrying an `event_id` are still accepted. The simulator implements both rules as documented.
- Hashed `user_data` metadata suffix (observed on `facebook-nodejs-business-sdk` v27.0.0, December 2026): the official SDK's `capi-param-builder-nodejs` appends a `.` and base64 tag (e.g. `.AQQCAQMC`) to lowercase 64-hex SHA-256 PII digests. The simulator accepts both plain 64-hex digests and digests with that suffix.

## Lead Ads
- `LeadgenForm.status`: `spec/objects.json` declares `status` as plain `string` with no enum table, while the documentation uses `ACTIVE`, `ARCHIVED`, and `DELETED`. The simulator validates against those three values.
- `LeadgenForm` creation parameter `privacy_policy`: `spec/objects.json` lists `privacy_policy: Object`, while the read field is `privacy_policy_url`. Both are preserved as provided.
- `GET/POST /{page}/leadgen_forms` permission (observed on the real API, December 2026): requires `pages_manage_ads` (`403 #200`).

## Catalog
- `ProductItem.availability` values: `ads-commerce/marketing-api/reference/product-catalog/items_batch.md` lists `in stock`, `out of stock`, `available for order`, `discontinued`, whereas `check_batch_request_status.md` example warnings mention `available_soon`, `for_rent`, `for_sale`, `off_market`, `recently_sold`, `sale_pending` (real-estate availability values). The simulator accepts the commerce values plus spec enum values `preorder` and `pending`.
- `ProductCatalog/products` vs `items_batch`: `POST /products` specifies `price` as `unsigned int` (minor units) plus required `currency`, while `POST /items_batch` specifies `price` as a string formatted `"9.99 USD"`. Both formats are supported on their respective endpoints.
