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
- **Pagination**: `limit=abc` returns HTTP 200 with `{ "data": [] }` instead of 400; unreadable `after`/`before` cursors are ignored rather than rejected.
- **`ids=` parameter**: deprecated in `v26.0+` (HTTP 400, code `100`, `FacebookApiException`, `"The ids query parameter is deprecated in v26.0+."`); continues to work on earlier versions.
- **Page-only edges with non-Page token**: `GET /{page}/conversations` with a non-Page token returned HTTP 400, code `190` without subcode `2069032` and with `"(#190) This method must be called with a Page Access Token"`; `pages-api/error-codes.md` documents subcode `2069032` (retained on `/{page}/subscribed_apps`).
- **`debug_token`**: invalid token responses include `"scopes": []`; missing `input_token` returns `"(#100) For field 'debug_token': The parameter input_token is required"` (without trailing period).
- **`/oauth/access_token` without `client_id`**: returns HTTP 400, code `101`, `"Missing client_id parameter."`.
- **`Application` default fields**: include `link` alongside `id` and `name`.
