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
- **Unknown fields in selections**: a single top-level unknown field returns `(#100) Tried accessing nonexisting field (<field>)`; multiple fields (`fields=nope,nada`) or nested selections (`phone_numbers{nope}`) silently ignore unknown fields.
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
