# chatstage

A local simulator of the Meta business platform for development and end-to-end tests: Graph API, WhatsApp Cloud API with voice calls,
Messenger, Instagram, Pages, Business Manager, OAuth, Marketing API, audiences, conversions, leads, and catalogs. It never contacts Meta.

## Start

```bash
npm start
```

Or with Docker Compose:

```bash
docker compose up
```

Requires Node.js 26 (see `.nvmrc`) with no runtime dependencies. Development tools install with `pnpm install`.

## Addresses

- Screen (UI): `http://127.0.0.1:4700/`
- Graph API over HTTP: `http://127.0.0.1:4700`
- Graph API over HTTPS: `https://127.0.0.1:4743`
- Generated local CA certificate: `data/ca.pem` (override with `CHATSTAGE_CA_OUT`)
- Control API (loopback only unless `CHATSTAGE_CONTROL_FROM` permits more): `http://127.0.0.1:4700/_sim/*`

Environment variables: `CHATSTAGE_HOST`, `CHATSTAGE_HTTP_PORT`, `CHATSTAGE_HTTPS_PORT`, `CHATSTAGE_PUBLIC_URL`, `CHATSTAGE_TLS_NAMES`,
`CHATSTAGE_CA_OUT`, `CHATSTAGE_TRUST`, `CHATSTAGE_DATA`, `CHATSTAGE_CONTROL_FROM`.
Meta host headers (`graph.facebook.com`, `graph.instagram.com`, `graph-video.facebook.com`, `lookaside.fbsbx.com`) are recognised.

## Connect a product

1. Point your product's Graph base URL to `http://127.0.0.1:4700` or `https://127.0.0.1:4743`.
2. For HTTPS, trust `data/ca.pem` (for example, `NODE_EXTRA_CA_CERTS=data/ca.pem`).
3. Read seeded IDs and visibly invented tokens from `GET http://127.0.0.1:4700/_sim/world`.
4. Register webhooks via `POST /{app_id}/subscriptions` (runs the `hub.challenge` handshake and signs deliveries with `X-Hub-Signature-256`) and subscribe each asset via `POST /{page_id|ig_id|waba_id}/subscribed_apps`.

## Screen

Open `http://127.0.0.1:4700/` for the built-in browser screen: customer phone view across WhatsApp, Messenger and Instagram,
WebRTC voice call controls, ads manager, webhook delivery log, and fault injection toggles.

## Control API

Core endpoints under `/_sim`:

- `GET /_sim/health`, `POST /_sim/reset`, `GET /_sim/world`, `GET /_sim/coverage`
- `GET /_sim/events` (`?stream=1` or `Accept: text/event-stream` for SSE)
- `GET /_sim/webhooks`, `POST /_sim/webhooks/replay`, `POST /_sim/webhooks/dispatch`
- `GET|POST /_sim/faults`, `GET|POST /_sim/clock`, `GET|POST /_sim/objects`, `GET /_sim/media/:id`

Module control routes live under `/_sim/<module>/*` (see `docs/contracts.md`).

## Faults

Inject errors, latency, dropped webhooks, and restricted accounts at runtime via `POST /_sim/faults`:

- `rules`: array of `{ id, enabled, pathPrefix?, objectId?, errorCode?, errorSubcode?, httpStatus?, message?, delayMs?, dropWebhook?, remaining? }`
- `restrictedAccountIds`: array of object IDs returning HTTP 403 (`code: 1404163`)

For WhatsApp, account and phone-number health states default to `ok` (everything allowed, no `errors[]` in `health_status`). You can switch them independently per account or number (values: `ok`, `unverified`, `locked`, `unregistered`, `payment_missing`):

- `GET|POST /_sim/whatsapp/accounts/:wabaId/state` (`health_state`, `business_verification_status`, `account_review_status`, `ownership_type`)
- `GET|POST /_sim/whatsapp/phones/:phoneId/state` (`health_state`, `status`, `quality_rating`, `code_verification_status`, `name_status`, `messaging_limit_tier`)
- `GET /_sim/whatsapp/businesses` exposes `waba_id`, `health_state`, `account_health_state`, and computed `health_status` for the phone screen.

When restricted, sending returns `131031` (`locked`), `133010` (`unregistered`), or `141006` (`payment_missing`), and `health_status.entities[].errors` reports the matching entry.

## Limits of what it proves

chatstage validates requests against Meta's compiled specification (`spec/`, version recorded in `docs/coverage.md`) and documented behaviour.
It does not prove undocumented server quirks, live review outcomes, real carrier/payment delivery, or Meta rate-limit behaviour under production load.
Edges without module behaviour are listed as `stored` in `docs/coverage.md`.

## Scripts

- `npm start`: run the simulator
- `npm run check`: run `tsc --noEmit` and structural checks (file/function size, module isolation, SQL scope, route collisions)
- `npm test`: run unit tests (`node --test`)
- `npm run build-spec`: compile `spec/*.json` from local reference specs
- `npm run coverage`: regenerate `docs/coverage.md`
- `npm run conformance`: run SDK conformance checks

This project is not affiliated with or endorsed by Meta.
