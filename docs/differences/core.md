# Differences: core

Differences observed on the real API, December 2026, compared to Meta's compiled specification or documentation:

- **Missing access token**: returns HTTP 400, code `104`, `OAuthException`, `"An access token is required to request this resource."` with `www-authenticate` header (instead of 401/190).
- **Unparsable access token**: returns HTTP 401, code `190` without `error_subcode`, `"Invalid OAuth access token - Cannot parse access token"`, with `www-authenticate` header and without `facebook-api-version`.
- **Unknown object / alias**: returns HTTP 400, code `100`, subcode `33`, `GraphMethodException` with `"Unsupported <method> request. Object with ID '<id>' ... Please read the Graph API documentation at https://developers.facebook.com/docs/graph-api"` (instead of code `803`).
- **Unknown field**: returns `"(#100) Tried accessing nonexisting field (<field>)"` without `on node type (...)` and without `error_data`.
- **Unknown edge / future version**: returns HTTP 400, code `2500`, `"Unknown path components: /..."`. Older versions (e.g. `v2.0`) are served rather than rejected.
- **Field syntax error**: returns HTTP 400, code `2500`, `"Syntax error \"Expected ..., got ...\" at character <pos>: <input>"`.
- **`error_data` / enums / unknown top-level parameters**: `error_data` is omitted by default (only included where documented or observed, e.g. Marketing API). Enum errors format as `(#100) Param <name> must be one of {A, B} - got "<val>".` (with `[i]` index for list items). Unknown top-level parameters on GET and POST are ignored rather than refused.
- **`appsecret_proof` error**: returns HTTP 400, code `100`, `GraphMethodException`, `"Invalid appsecret_proof provided in the API argument"` without `(#104)` prefix and without `facebook-api-version`.
- **Pagination**: `limit=abc` returns HTTP 200 with `{ "data": [] }` instead of 400; `limit=-1` (negative) falls back to the default page size (returns data and paging); unreadable `after`/`before` cursors are ignored rather than rejected.
- **Unknown fields in selections**: top-level nodes reject unknown fields even alongside known ones (`fields=id,nope` on a phone number returns `(#100) Tried accessing nonexisting field (nope)`), and unknown non-edge object subfields (`throughput{nope}`) are likewise rejected. `WhatsAppBusinessAccount` ignores unknown fields when multiple fields are requested (`fields=nope,nada` -> `200 {"id":"..."}`). Edge sub-selections (`phone_numbers{nope}`, `phone_numbers{id,nope{a}}`) ignore unknown fields. Unreadable field modifiers (e.g. `phone_numbers.limit(x)`) omit the edge rather than returning 400.
- **GET on non-readable edges**: an edge declared on another method or another node type in the spec (`messages`, `calls`, `media`, `message_templates`) returns `(#100) Tried accessing nonexisting field (<edge>)` rather than `100/33`; completely unknown edges return `2500 Unknown path components: /<edge>`.
- **Enum validation order & casing**: live API accepts enum values case-insensitively and reports errors using server-side declaration order; `spec/enums.json` (sourced from Meta's SDK `enum_types.json`) is sorted alphabetically, so derived errors match the exact set of values with alphabetical ordering.
- **App token boundaries**: `GET /me` with an app token returns `400/2500` (`"An active access token must be used to query information about the current user."`); reading a WABA or WhatsApp phone number with an app token returns `401/190` (`"Authentication Error"`, without `www-authenticate`).
- **Unknown ad account reads**: `GET /act_<id>` and `GET /act_<id>/campaigns` return `403/200` (`"(#200) Ad account owner has NOT grant ads_management or ads_read permission..."`); `POST /act_<id>/campaigns` validates required parameters first (`special_ad_categories`).
- **Batch errors**: non-array or invalid JSON `batch` returns `400 GraphBatchException` (no `code`, no `facebook-api-version`, with `www-authenticate`); invalid items inside `batch` return per-item errors inside the `200` response array.
- **Unhandled 500 errors**: unexpected failures return `500/1 OAuthException` (`"An unknown error has occurred."`, no `is_transient`, with `www-authenticate`) and log the cause server-side.
- **Unsupported `/search`**: missing or unknown `type` returns `400/100/33 GraphMethodException`.
- **Page insights & app subscriptions**: `GET /{page}/insights` without `metric` returns `400/3001/1504028` before permission checks (with localized `error_user_title`/`error_user_msg`, Turkish on `locale=tr_TR`); `POST /{app}/subscriptions` with an unknown `object` returns `500/1`.
- **Messenger pre-checks**: `POST /{page}/messages` checks `recipient` format (`"(#100) param recipient must be non-empty."`), spec enums (`sender_action`), `tag` (`"(#100) Invalid tag."`), and `message.attachment.type` before checking recipient existence; `POST /{page}/message_attachments` omits the trailing period on missing `message`; `GET /{page}/messenger_profile` returns `200 {"data":[]}` for missing or unknown fields; `POST /{page}/personas` returns `400/100 "name is required"` without `www-authenticate`.
- **`Application` roles**: `GET /{app}/roles` includes `app_id` on each row and returns `paging.cursors`.
- **`ids=` parameter**: deprecated in `v26.0+` (HTTP 400, code `100`, `FacebookApiException`, `"The ids query parameter is deprecated in v26.0+."`); continues to work on earlier versions.
- **Page-only edges with non-Page token**: `GET /{page}/conversations` with a non-Page token returned HTTP 400, code `190` without subcode `2069032` and with `"(#190) This method must be called with a Page Access Token"`; `pages-api/error-codes.md` documents subcode `2069032` (retained on `/{page}/subscribed_apps`).
- **`debug_token`**: invalid token responses include `"scopes": []`; missing `input_token` returns `"(#100) For field 'debug_token': The parameter input_token is required"` (without trailing period).
- **`/oauth/access_token` without `client_id`**: returns HTTP 400, code `101`, `"Missing client_id parameter."`.
- **`Application` default fields**: include `link` alongside `id` and `name`.
- **Batch `name`/`{result=...}` & `include_headers`**: referencing a named batch item via `{result=<name>:...}` implicitly omits that item's response as `null` (unless `omit_response_on_success: false`). `include_headers: false` inside a JSON batch body is ignored (still returns headers); query/form `include_headers=false` suppresses them.
- **`suppress_http_code=1`**: forces HTTP 200 on error responses while preserving the error JSON body and headers (including `www-authenticate`).
- **Invalid version prefixes**: paths like `/vX/<id>` return HTTP 400, code `2500`, `Unknown path components: /<id>`.
- **POST on edges belonging to other node types**: returns HTTP 400, code `100`, subcode `33`, `GraphMethodException` (`Unsupported post request. Object with ID '<segment>' ...`) instead of `2500`.
- **`sort` and `filtering`**: invalid `sort` returns `(#100) Cannot sort by <field>_<direction>`; non-array `filtering` returns `(#100) param filtering must be an array.`; unsupported filter field returns `(#100) Filtering field '<field>' with operation '<op_lower>' is not supported`.
- **Non-app token on `/{app}/subscriptions`**: returns HTTP 400, code `104`, `"An access token is required to request this resource."` without `www-authenticate`.
- **`/oauth/access_token`**: unsupported `grant_type` returns `400/100` `"Invalid grant_type: '<val>'. Supported types: authorization_code, client_credentials"`; wrong `client_secret` returns `400/1` `"Error validating client secret."`.
- **`/{asset}/assigned_users?business=<id>`**: invalid Business ID returns `(#100) Param business is not a valid business id ID`.

## Round 4 observations (real API, December 2026)

- **Nested edge expansion inside `fields=`**: selections such as `whatsapp_business_profile{about,vertical}`, `message_templates.limit(1){name,status}`, and `subscribed_apps` run the same route handler as calling the edge directly, including paging `next`/`previous` links.
- **`GET /me/permissions/{permission}`** (and `/{user}/permissions/{permission}`): returns `{ data: [{ permission, status }] }` filtered to that permission.
- **`GET /me/picture`** (and `/{user|page}/picture`): returns `{ data: { height, is_silhouette, url, width } }` when `redirect=0`/`false`, otherwise redirects with HTTP `302`.
- **`GET /debug_token`**: an unparsable `access_token` returns HTTP `400` (not `401`) with code `190`.
- **`GET /oauth/access_token`**: `grant_type=fb_exchange_token` without `client_secret` returns `400` code `1` (`Error validating client secret.`); invalid verification `code` returns `400` code `100` (`Invalid verification code format.`, without `(#100)` prefix).

## Round 5 observations (real API, December 2026)

- **`POST /app/uploads`**: accepts an empty body `{}` and returns `200 { "id": "upload:..." }`.
- **`GET /{waba}/subscribed_apps` with Page token**: returns `403`, code `200`, `(#200) You do not have permission to access this field.`.
- **`POST /{app}/subscriptions`**: missing `callback_url` returns `400`, code `100`, `"Missing callback_url"` (without `(#100)` prefix); invalid subscription `fields` returns `400`, code `1`, subcode `1929002`, `"An unknown error occurred"`, `error_user_title: "Invalid Permissions"`, `is_transient: false` before webhook endpoint verification.
- **`GET /{app}/subscriptions?object=<type>`**: filters returned subscriptions by object.
