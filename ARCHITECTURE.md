# chatstage architecture

`chatstage` is a local stand-in for the Meta business platform: Graph API, WhatsApp Cloud API with WebRTC voice calls, Messenger, Instagram messaging and publishing, Pages, Business Manager, OAuth, and the Marketing API. An application points its Graph base URL at `chatstage` and runs without a Meta account, verified business, or real money.

**What it proves and what not.** It checks an application against Meta's published specifications and documentation (plus documented observations of the live API). Where undocumented server quirks differ, only a run against Meta shows it.

## Sources of truth

1. **Compiled Graph API and Marketing API specs** (`spec/objects.json`, `spec/enums.json`, v27.0): 1,231 objects, 1,582 edges, 9,882 fields, 1,048 enums (including `spec/additions/`).
2. **Compiled WhatsApp OpenAPI spec** (`spec/whatsapp-paths.json`, v23.0): 78 paths.
3. **Meta documentation pages**: behavior, webhook payloads, error codes, and limits (cited in comments as `// docs: <page-path>`).
4. **Live API observations (December 2026)**: error wording, validation order, and auth boundaries where they differ from documentation.

Upstream source repositories are not committed (copyright and size). `scripts/fetch-reference.sh` fetches them into a local folder (`CHATSTAGE_REFERENCE`, default `./reference`), and `scripts/build-spec.ts` compiles them into `spec/*.json`, keeping Meta's license notices intact.

Known contradictions and limitations are tracked in [docs/differences.md](docs/differences.md).

## Technology

- Node.js 26 (`.nvmrc`), TypeScript executed directly (type stripping: no enums, namespaces, or parameter properties), `tsc --noEmit` for type checking.
- Zero runtime dependencies: `node:http`/`node:https` for transport, `node:sqlite` for storage, `node:test` for unit tests.
- Development dependencies (`typescript`, `@types/node`, `facebook-nodejs-business-sdk`) are pinned to exact versions and installed with `pnpm`.
- The browser screen (`ui/`) uses plain ES modules and CSS with no build step.

## Layout

```
spec/                 compiled specification and Meta license notices
src/main.ts           loads CHATSTAGE_* settings, starts HTTP/HTTPS listeners
src/core/             Graph engine (product-agnostic)
  access.ts           server-mode login, sessions, bearer key, origin/proxy checks
  auth.ts             Bearer/OAuth tokens, scopes, appsecret_proof
  batch.ts            batch requests, {result=...}, ids=, method override
  clock.ts, ids.ts    controllable time and ID sources
  config.ts           CHATSTAGE_* environment parsing and defaults
  errors.ts           GraphError and shared error builders
  events.ts           in-process event bus and SSE streaming
  faults.ts           error injection, latency, dropped webhooks, restricted accounts
  fields.ts           field selection parser and nested expansion
  http.ts             listeners, body parsing (JSON, form, multipart), limits
  limit-rules.ts      rate limit rule definitions
  limits.ts           rate limit engine (rolling, token bucket, score, switch)
  modules.ts          explicit registry of active modules
  outbound.ts         guarded outbound HTTP/HTTPS fetches for webhooks and media
  paging.ts           before/after cursors, limit, next/previous
  param-check.ts      shared parameter validation helpers
  permissions.ts      shared permission helpers
  route-match.ts      route matching and coverage helpers
  router.ts           /{version}/{node}[/{edge}], Route.match, hooks, generic engine
  server.ts           server bootstrap, health probes, retention pruning
  spec.ts             specification registry
  store.ts            SQLite storage (the only file containing SQL)
  tls.ts              local CA and leaf certificate generator
  types.ts            shared engine and module interfaces
  usage.ts            usage and rate limit tracking wrapper
  validate.ts         parameter validation against the specification
  webhook-retry.ts    per-object webhook retry schedules
  webhooks.ts         subscriptions, challenge, HMAC signing, delivery log, retries
src/control/          /_sim/* control API and static UI file server
src/modules/<name>/   channel and product behavior on top of the engine
seed/                 starting world (full and minimal modes) and SVG/WAV generators
ui/                   built-in browser screen
deploy/chart/         Kubernetes Helm chart
conformance/          SDK and documented-example conformance runner
examples/call-peer/   minimal WebRTC voice calling peer example
scripts/              build-spec, coverage, structural check, fetch-reference
test/                 unit tests (node:test)
```

## The engine

**Objects and connections.** Every Graph object is a row `(id, type, fields, created, updated, deleted)` in SQLite. Connections are rows `(from_id, edge, to_id, position)`. Reading, creating, updating, and deleting any specified node or edge works generically: fields and parameters are validated against `spec/`.

**Unknown is an error.** Unknown fields return `(#100) Tried accessing nonexisting field (<field>)`, and missing permissions, invalid tokens, unknown objects, and missing parameters return Meta's documented errors. Unsimulated specification edges still store and read data and are listed as `stored` in [docs/coverage.md](docs/coverage.md); edges with module behavior are `simulated`.

**Modules.** Each folder under `src/modules/<name>/` exports a `SimModule` implementing any of:

- `routes`: exact or matched routes (`Route.match`) checked before the generic engine
- `hooks`: `NodeHooks` (`beforeRead`, `beforeCreate`, `afterCreate`, `beforeUpdate`, `afterUpdate`, `beforeDelete`, `read`, `defaultFields`)
- `control`: control endpoints mounted under `/_sim/<name>/*`
- `init` / `seed`: module initialization and starting data

Modules never import sibling modules or run SQL; they interact through `ctx.store`, `ctx.webhooks`, `ctx.events`, `ctx.clock`, `ctx.faults`, and `ctx.usage`.

**Versions and listeners.** `/vNN.N/` prefixes from `v20.0` to the compiled version are accepted; unversioned paths use the latest. In `local` mode, HTTP listens on `127.0.0.1:4700` and HTTPS on `127.0.0.1:4743` with a local CA certificate written to `data/ca.pem`. See [docs/configuration.md](docs/configuration.md) for all `CHATSTAGE_*` variables.

**Webhooks and logs.** Webhooks follow Meta's subscription flow, `hub.challenge` check, `X-Hub-Signature-256` HMAC signing, and retry schedules driven by `ctx.clock`. Request logs record method, path, status, and duration — never tokens, secrets, or message bodies.

## WhatsApp voice calls

The screen acts as the customer's phone, so the browser is the WebRTC peer and audio flows directly between the browser and your application. `chatstage` carries only signalling:

- Customer-initiated: browser creates the SDP offer → `chatstage` sends the `calls` webhook (`event: connect`) → your application sends `pre_accept`, `accept`, `reject`, or `terminate` on `/{phone}/calls`.
- Business-initiated: your application posts `action: connect` with its offer → permission rules run → screen rings → browser's answer returns via webhook, followed by status webhooks.
- SDPs are normalized to complete non-trickle ICE bodies (Opus, DTLS).

## Modules

- `ads` — Marketing API: ad accounts, campaigns, ad sets, ads, creatives, review/delivery states, budgets, deterministic insights, targeting, rules, and async batch requests
- `audiences` — Custom Audiences, lookalikes, hashed user uploads, and sharing
- `business` — Business Manager portfolios, verification status, restrictions, app roles/access levels, and agency requests
- `calling` — WhatsApp Business Calling signalling, permissions, and settings
- `catalog` — product catalogs, items, batch updates, feeds, and diagnostics
- `conversions` — Conversions API event ingestion, validation, deduplication, and stats
- `instagram` — Instagram messaging, media publishing, comments, replies, insights, and hashtags
- `leads` — Lead Ads forms, submissions, and webhooks
- `login` — `/me`, `/me/accounts`, `/me/picture`, `/me/permissions`, `/{app}/subscriptions`, and `/{id}/subscribed_apps`
- `messenger` — Messenger Send API, attachments, Messenger Profile, personas, labels, conversations, and Handover Protocol
- `oauth` — OAuth login dialog, JS SDK endpoint, Embedded Signup v4, token exchange, `debug_token`, and data deletion callbacks
- `pages` — Page reads, feed/posts, comments, insights, and permission checks
- `whatsapp` — WhatsApp Cloud API messages, media, resumable uploads, templates, flows, phone numbers, profiles, health states, analytics, and limits

## Checks

- `npm run check`: runs `tsc --noEmit` and `scripts/check.ts` (file line limit `500`, function line limit `100`, no cross-module imports, SQL only in `src/core/store.ts`, no unguarded route collisions).
- `npm test`: runs unit tests (`node --test`), offline with controlled clock and IDs.
- `npm run conformance`: runs `facebook-nodejs-business-sdk` and documented-example checks against a loopback instance; writes [docs/conformance.md](docs/conformance.md).
- `npm run coverage`: regenerates [docs/coverage.md](docs/coverage.md).
