# WhatsApp module gaps

Items not yet fully documented in local `reference/` or pending engine support:

1. **Error code catalog page**: `reference/docs/business-messaging/whatsapp/support/error-codes.md` is not present in the local reference snapshot; error codes implemented here come from mentions across `messages/*`, `webhooks/reference/messages/*`, `business-phone-numbers/*`, `block-users.md`, and `templates/*`.
2. **Single-segment node routes (`GET/POST/DELETE /:id`)**: `src/core/router.ts` does not yet support a `match` predicate on `Route` or `defaultFields` on `NodeHooks`. Until added (requested in `tmp/engine-requests.md`):
   - `GET /{media_id}` returns full metadata when `?fields=` names them (`messaging_product,url,mime_type,sha256,file_size`); calling without `?fields=` returns default `{ id }`.
   - `GET /upload:<session>` and `POST /upload:<session>` (Resumable Upload API transfer step) are implemented and exported (`handleResumableUploadTransfer`) but not mounted on `/:session` to avoid shadowing Graph node lookups.
   - `GET /{flow_id}` / `POST /{flow_id}` / `DELETE /{flow_id}` use generic node storage; `/{waba_id}/flows`, `/{flow_id}/assets`, `/{flow_id}/publish`, and `/{flow_id}/deprecate` are mounted directly.
3. **Authorization `OAuth` header**: `src/core/auth.ts` checks `Authorization: Bearer <token>` only. Resumable Upload API docs use `Authorization: OAuth <token>`; requested in `tmp/engine-requests.md`.
4. **Media caching / remote `link` fetch**: Sending media by external `link` stores the URL without fetching remote bytes (simulator makes no outbound network requests).
5. **WhatsApp Flows JSON schema validation**: `flow_json` is checked for valid JSON syntax only; full screen/component schema validation is not simulated.
6. **Template language allowlist**: Language codes are checked against `^[a-z]{2,3}(?:_[A-Z]{2})?$` rather than the full table in `supported-languages.md`.
7. **Media pixel / codec checks**: Image dimensions (4096px max), animated WebP decoding, H.264/AAC video codecs, and Ogg/Opus codec inspection are not performed (no external binary dependencies).
8. **Groups API, Payments, Direct Send, MM Lite**: Out of scope for this pass.
9. **Resumable template `header_handle` resolution**: Handles returned by `POST /upload:<session>` are stored on media metadata but not validated against template header creation.
10. **Control API binary uploads**: Inbound media via `/_sim/whatsapp/chats/:business/:contact/messages` accepts `data_base64` per `docs/contracts.md`.
