# Gaps (business & oauth)

## Undocumented or simulator-only surfaces

- Login for Business configuration CRUD has no public Graph API endpoint; the specification exposes only `Application.config_ids`. Configurations are managed via `/_sim/oauth/configs`.
- App role mutations (`administrators`, `developers`, `testers`, `analytics_users`) and App Review access level transitions (`standard` / `advanced`, `live` / `in_review` / `rejected` / `not_submitted`) are dashboard-only actions in Meta. They are exposed via `/_sim/business/apps/:id/*`.
- `Business` has no documented `restriction_status` field in the specification. Restrictions are surfaced via documented side-effects (`AdAccount.account_status = 2`, `AdAccount.disable_reason = 11`, `WhatsAppBusinessPhoneNumber.status = RESTRICTED`, `account_update` webhooks), the `business.restriction_changed` event, and `/_sim/business/restrictions`.
- `POST /oauth/access_token` code exchange currently handles issued dialog/Embedded Signup codes and `client_code` records. Legacy `code` values not issued by the dialog are rejected with code `100` (`Invalid verification code format.`).
- Client-side WhatsApp Embedded Signup v4/v5 UI screens (OTP SMS, QR scan, business creation wizard) are condensed into a single simulator dialog page with selectable finish event (`FINISH` or `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`) and cancel step (`ASSET_SELECTION`, `PHONE_NUMBER_SETUP`, etc.).
- Data deletion callback delivery uses `POST /data_deletion/callback` (verifying `signed_request` with HMAC-SHA256) and `GET /data_deletion/status/:code`. Triggering an outbound HTTP POST to an external app's configured `data_deletion_callback_url` generates the signed request via `/_sim/oauth/data-deletion/trigger`.
- OAuth dialog redirects allow loopback URIs (`127.0.0.1`, `localhost`) when `strict_redirect_uri` is `false` so local tests work without pre-registering every ephemeral port.
- Business Manager asset sharing for WABAs (`POST /{business}/client_whatsapp_business_accounts`) is absent from the v27.0 spec; sharing is exposed under `/_sim/business/portfolios/:id/share-waba` and fires the `PARTNER_ADDED` `account_update` webhook.
- Automatic permission enforcement for `business_management` / `ads_read` / app review `standard` vs `advanced` access is available via `/_sim/business/access-check` and `canAppAccessExternalAsset()`, rather than rewriting every sibling module's Graph routes.

## Control API

### Under `/_sim/business`

| Method & Path | Body / Query | Response / Effect |
| --- | --- | --- |
| `GET /_sim/business/portfolios` | — | Lists business portfolios with `verification_status`, `restriction`, users, system users and connected assets. |
| `POST /_sim/business/portfolios/:id/verification` | `{ status, rejection_reasons? }` | Sets `Business.verification_status` (`unverified` maps to `not_verified`, or any spec enum: `not_verified`, `pending`, `pending_submission`, `pending_need_more_info`, `verified`, `rejected`, `failed`, `revoked`, `expired`, `ineligible`). Emits `business.verification_changed` and dispatches `PARTNER_CLIENT_CERTIFICATION_STATUS_UPDATE` on owned/client WABAs. |
| `GET /_sim/business/restrictions` | — | Lists restriction records. |
| `POST /_sim/business/restrictions` | `{ object_id, restricted, restriction_types?, reason?, remediation?, expiration?, block_api? }` | Stores restriction record; updates `AdAccount.account_status` (`2` disabled / `1` active) and `disable_reason` (`11`/`0`) or `WhatsAppBusinessPhoneNumber.status` (`RESTRICTED`/`CONNECTED`); toggles `faults.restrictAccount` when `block_api: true` (returns HTTP 403 code `1404163` on generic engine calls); emits `business.restriction_changed`; dispatches `account_update` (`ACCOUNT_RESTRICTION` or `DISABLED_UPDATE` `REINSTATE`). |
| `GET /_sim/business/apps/:id` | — | Returns app settings, `app_mode`, roles and permission access levels. |
| `POST /_sim/business/apps/:id/settings` | partial app fields (`name`, `app_mode`, `app_domains`, `valid_oauth_redirect_uris`, `data_deletion_callback_url`, `owner_business`, etc.) | Updates `Application` node settings (and app name in `apps` table when provided). |
| `POST /_sim/business/apps/:id/access-level` | `{ permission, access_level: "standard" \| "advanced", status?: "live" \| "in_review" \| "rejected" \| "not_submitted" }` | Sets permission review state and access level. Emits `business.app_access_changed`. |
| `POST /_sim/business/apps/:id/roles` | `{ user_id, role: "administrators" \| "developers" \| "testers" \| "analytics_users", action?: "add" \| "remove" }` | Adds or removes an app role. Emits `business.app_role_changed`. |
| `GET /_sim/business/agency-requests` | — | Lists pending/resolved agency asset sharing requests. |
| `POST /_sim/business/agency-requests/:id/resolve` | `{ action: "approve" \| "reject" }` | Approves (connects asset + `agencies`/`clients`) or rejects request. |
| `POST /_sim/business/portfolios/:id/share-waba` | `{ waba_id }` | Shares WABA onto `client_whatsapp_business_accounts` and dispatches `PARTNER_ADDED`. |
| `GET /_sim/business/access-check` | `?app_id=&user_id=&permission=&asset_id=` | Evaluates development mode role access and live mode `advanced` access for external business assets. |

### Under `/_sim/oauth`

| Method & Path | Body / Query | Response / Effect |
| --- | --- | --- |
| `GET /_sim/oauth/settings`, `POST /_sim/oauth/settings` | `{ strict_redirect_uri, default_redirect_uris, short_lived_ttl_s, long_lived_ttl_s, code_ttl_s, embedded_code_ttl_s }` | Reads or updates OAuth settings. |
| `GET /_sim/oauth/configs`, `POST /_sim/oauth/configs`, `DELETE /_sim/oauth/configs/:id` | `{ app_id?, name, login_variation, token_type, expiration_days, scopes, assets, redirect_uris }` | Manages Login for Business configurations. |
| `GET /_sim/oauth/tokens` | — | Lists issued tokens with `token_preview`, scopes, validity and `granular_scopes` metadata. |
| `POST /_sim/oauth/tokens/expire` | `{ token }` | Sets `expiresAt` into the past (`nowSeconds() - 1`). |
| `POST /_sim/oauth/tokens/invalidate` | `{ token, reason? }` | Marks token invalid (`isValid: false`) so calls fail with code `190` subcode `467`. |
| `POST /_sim/oauth/tokens/system-user` | `{ app_id?, system_user_id?, business_id?, scopes, assets?, expires_in_s? }` | Mints a system user token with granular scopes. |
| `POST /_sim/oauth/embedded-signup/complete` | `{ app_id?, user_id?, business_id?, waba_id?, phone_number_id?, config_id?, scopes?, page_ids?, ad_account_ids?, ig_account_ids?, finish_event? }` | Headlessly completes Embedded Signup and returns `{ code, message_event }`. |
| `GET /_sim/oauth/data-deletion/requests` | — | Lists processed data deletion requests. |
| `POST /_sim/oauth/data-deletion/trigger` | `{ app_id?, user_id? }` | Builds an HMAC-SHA256 `signed_request` for testing `POST /data_deletion/callback`. |
