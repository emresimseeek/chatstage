# Differences (ads)

- **`review_feedback` vs `ad_review_feedback`.**
  - `reference/docs/ads-commerce/marketing-api/ads-webhooks/effective-status.md` and `with-issues-ad-objects.md` show polling `GET /{ad_id}?fields=...,review_feedback,...`.
  - The compiled v27.0 specification (`spec/objects.json`) for `Ad` defines `ad_review_feedback`, not `review_feedback`.
  - This simulator implements `ad_review_feedback` to match the compiled v27.0 specification.
- **`special_ad_categories` vs `special_ad_category`.**
  - `reference/docs/ads-commerce/marketing-api/audiences/special-ad-category.md` still shows legacy `special_ad_category` examples.
  - `reference/docs/ads-commerce/marketing-api/reference/ad-campaign-group.md` states `special_ad_category` was deprecated in Marketing API v7.0 and replaced by the required array parameter `special_ad_categories`.
  - This simulator enforces `special_ad_categories` as required on campaign creation.
- **Error code `2238055` reused in `error-reference.md`.**
  - `reference/docs/ads-commerce/marketing-api/error-reference.md` lists `2238055` for both conflicting Instagram identity fields and campaign budget minimums.
  - This simulator uses `2238055` for conflicting `instagram_user_id`/`instagram_actor_id` and `1885272` for budget-too-low errors.
