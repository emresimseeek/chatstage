# Conformance report

Checked commit: `2fdaa0e` | SDK: `facebook-nodejs-business-sdk@27.0.0` (devDependency only, Meta Platform License) | Runtime: 3.05s

## Summary

- Total checks: 92
- Passed: 79
- Failed: 13
- Non-loopback requests blocked: 0

## Counts by module

| Module | Total | Passed | Failed |
| --- | ---: | ---: | ---: |
| ads | 8 | 7 | 1 |
| audiences | 1 | 0 | 1 |
| business | 2 | 2 | 0 |
| calling | 7 | 3 | 4 |
| catalog | 1 | 0 | 1 |
| conversions | 1 | 0 | 1 |
| core | 8 | 7 | 1 |
| errors | 5 | 4 | 1 |
| instagram | 9 | 8 | 1 |
| leads | 1 | 0 | 1 |
| messenger | 10 | 10 | 0 |
| pages | 4 | 3 | 1 |
| whatsapp | 35 | 35 | 0 |

## Failed checks (known differences)

- `[sdk/ads]` Approve ad, advance clock, and read synchronous insights via SDK (doc: `ads-commerce/marketing-api/insights`) — expected: no exception; actual: FacebookRequestError status=400 msg=(#100) Invalid parameter: id is not valid for POST (node) body={"message":"(#100) Invalid parameter: id is not valid for POST (node)","type":"OAuthException","code":100,"fbtrace_id":"SIMTRACE00000018","error_data":{"blame_field_specs":[["id"]]}}
- `[sdk/audiences]` Create CustomAudience and upload hashed users via SDK (doc: `ads-commerce/marketing-api/audiences/guides/custom-audiences`) — expected: no exception; actual: FacebookRequestError status=400 msg=(#100) Invalid parameter: id is not valid for POST customaudiences body={"message":"(#100) Invalid parameter: id is not valid for POST customaudiences","type":"OAuthException","code":100,"fbtrace_id":"SIMTRACE00000037","error_data":{"blame_field_specs":[["id"]]}}
- `[sdk/conversions]` Send Conversions API Purchase event via EventRequest SDK (doc: `ads-commerce/marketing-api/conversions-api/using-the-api`) — expected: no exception; actual: FacebookRequestError status=400 msg=(#100) data[0]: user_data.em must be SHA-256 hashed (64 lowercase hex characters) body={"message":"(#100) data[0]: user_data.em must be SHA-256 hashed (64 lowercase hex characters)","type":"OAuthException","code":100,"fbtrace_id":"SIMTRACE00000039","error_data":{"blame_field_specs":[["data[0]"]],"events_accepted":0,"invalid_events":[{"index":0,"message":"user_data.em must be SHA-256 hashed (64 lowercase hex characters)"}]}}
- `[sdk/leads]` Create LeadgenForm, submit lead, and read leads via SDK (doc: `ads-commerce/marketing-api/guides/lead-ads/retrieving`) — expected: no exception; actual: FacebookRequestError status=400 msg=(#100) Invalid parameter: id is not valid for POST leadgen_forms body={"message":"(#100) Invalid parameter: id is not valid for POST leadgen_forms","type":"OAuthException","code":100,"fbtrace_id":"SIMTRACE00000040","error_data":{"blame_field_specs":[["id"]]}}
- `[sdk/catalog]` Create ProductCatalog and run items_batch via SDK (doc: `ads-commerce/commerce-platform/catalog/batch-api`) — expected: no exception; actual: FacebookRequestError status=400 msg=(#100) Invalid parameter: id is not valid for POST owned_product_catalogs body={"message":"(#100) Invalid parameter: id is not valid for POST owned_product_catalogs","type":"OAuthException","code":100,"fbtrace_id":"SIMTRACE00000041","error_data":{"blame_field_specs":[["id"]]}}
- `[sdk/errors]` Insufficient permission arrives as FacebookRequestError code 10 or 200 (doc: `ads-commerce/marketing-api/error-reference`) — expected: FacebookRequestError code in [10,200,294]; actual: resolved with {"_data":{"id":"1000000000039"},"_fields":["account_id","adlabels","advantage_state_info","bid_constraints","bid_strategy","boosted_object_id","brand_lift_studies","budget_rebalance_flag","budget_remaining","buying_type","campaign_group_active_time","can_create_brand_lift_study","can_use_spend_cap","configured_status","created_time","daily_budget","effective_status","frequency_control_specs","has_secondary_skadnetwork_reporting","id","is_adset_budget_sharing_enabled","is_budget_schedule_enabled","is_direct_send_campaign","is_message_campaign","is_meta_moment_maker_enabled","is_pca_unified","is_reels_trending_ads_enabled","is_skadnetwork_attribution","issues_info","last_budget_toggling_time","lifetime_budget","name","objective","pacing_type","primary_attribution","promoted_object","recommendations","smart_promotion_type","source_campaign","source_campaign_id","source_recommendation_type","special_ad_categories","special_ad_category","special_ad_category_country","spend_cap","start_time","status","stop_time","topline_id","updated_time"],"_changes":{"id":"1000000000039"},"id":"1000000000039","_api":{"accessToken":"sim-page-token-0001","locale":"en_US","_debug":false,"_showHeader":false}}
- `[docs/calling]` WA call pre_accept (doc: `business-messaging/whatsapp/calling/user-initiated-calls.md`) — expected: HTTP 200 matching documented shape; actual: HTTP 200 $.messaging_product: undocumented extra key body={"messaging_product":"whatsapp","success":true}
- `[docs/calling]` WA call accept (doc: `business-messaging/whatsapp/calling/user-initiated-calls.md`) — expected: HTTP 200 matching documented shape; actual: HTTP 200 $.messaging_product: undocumented extra key body={"messaging_product":"whatsapp","success":true}
- `[docs/calling]` WA call terminate (doc: `business-messaging/whatsapp/reference/whatsapp-business-phone-number/calling-api.md`) — expected: HTTP 200 matching documented shape; actual: HTTP 200 $.messaging_product: undocumented extra key body={"messaging_product":"whatsapp","success":true}
- `[errors/core]` Error 200/10/294: Insufficient scope for ads_management (doc: `ads-commerce/marketing-api/error-reference.md`) — expected: HTTP [400|403] code [10|200|294]; actual: status 200 not in [400,403]; missing error object body={"id":"1000000000281"}
- `[errors/calling]` Error 138006: Business call without user call permission (doc: `business-messaging/whatsapp/reference/whatsapp-business-phone-number/calling-api.md`) — expected: HTTP [400|403] code [138006]; actual: status 401 not in [400,403] body={"error":{"message":"No approved call permission found","type":"OAuthException","code":138006,"fbtrace_id":"SIMTRACE00000131","error_data":{"details":"Obtain temporary or permanent call permission before placing a business-initiated call."}}}
- `[errors/pages]` Error 190 subcode 2069032: Page endpoint called with non-Page token (doc: `pages-api/error-codes.md`) — expected: HTTP [400|401|403] code [190|200] subcode [2069032]; actual: status 200 not in [400,401,403]; missing error object body={"success":true}
- `[errors/instagram]` Error 100 subcode 2207023: Unknown IG media type (doc: `instagram-platform/instagram-graph-api/reference/error-codes.md`) — expected: HTTP [400] code [100] subcode [2207023]; actual: status 403 not in [400]; code 200 not in [100]; subcode null not in [2207023] body={"error":{"message":"(#200) Requires instagram_content_publish permission to manage the object","type":"OAuthException","code":200,"fbtrace_id":"SIMTRACE00000133"}}

## SDK license note

`facebook-nodejs-business-sdk@27.0.0` is installed strictly as a development dependency for local conformance checks under Meta's Platform License (non-exclusive, royalty-free use in connection with Facebook web services and APIs). It is not imported by `src/` or shipped at runtime.
