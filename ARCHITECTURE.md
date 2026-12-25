# meta-sim: how it is built

meta-sim is a local stand-in for the Meta business platform: Graph API, WhatsApp Cloud API with voice calls, Messenger,
Instagram messaging, Pages, Business Manager and the Marketing API (ad accounts, campaigns, insights, conversions). A product points its
Graph base URL at meta-sim and works without a Meta account, a verified business or real money. Everything a customer, an ad viewer
or Meta itself would do is done from meta-sim's own screen or its control API.

**What it proves and what not.** It checks a product against what Meta has *published*. Where Meta's servers behave differently
from their documentation, only a run against Meta shows it. Nothing here ever sends a request to Meta or to a real person.

## Sources of truth, in this order

1. `reference/spec/facebook-business-sdk-codegen/api_specs/specs/*.json`: Meta's own machine readable description (version in
   `version.txt`, v27.0): 1226 objects, 1567 edges, 9834 fields, enums in `enum_types.json`.
2. `reference/spec/openapi/business-messaging-api_v23.0.yaml`: Meta's OpenAPI description of the WhatsApp Business API, 78 paths.
3. `reference/docs/**`: Meta's documentation pages as Markdown (paths as on developers.facebook.com/documentation). Behaviour,
   webhook bodies, error codes and limits come from here.

`reference/` is not in git (Meta's copyright, size); `META_SIM_REFERENCE` names another folder. `scripts/fetch-reference.sh` fetches it again; `scripts/build-spec.ts` compiles
source 1 and 2 into `spec/*.json`, which is in git with Meta's licence notices.

Rule: nothing is written from memory. A behaviour names its page in a comment (`// docs: business-messaging/whatsapp/calling/reference`).
When sources disagree, the newer documentation page wins and the difference is noted in `docs/differences.md`. What is not documented is
not invented: it is listed in `docs/gaps.md`.

## Technology

- Node.js 26 (`.nvmrc`), TypeScript run directly (type stripping: no enums, namespaces or parameter properties), `tsc --noEmit` as the check.
- No runtime dependency. HTTP is `node:http`/`node:https`, storage is `node:sqlite`, tests are `node:test`. Development only: `typescript`,
  `@types/node`, pinned exactly, published at least 14 days ago, installed with pnpm.
- The screen is plain TypeScript-free ES modules and CSS served as files, no build step.

## Layout

```
spec/                 compiled specification (generated, in git)
src/main.ts           reads settings, starts the listeners
src/core/             the Graph engine; knows no product
  http.ts             listeners, body parsing (JSON, form, multipart), limits
  router.ts           /{version}/{node}[/{edge}], module routes first, then the generic engine
  errors.ts           GraphError and every shared error (code, subcode, type, status, fbtrace_id)
  auth.ts             tokens, scopes, app secret proof
  fields.ts           parser of fields=id,name,adsets.limit(5){id,name}
  paging.ts           cursors before/after, limit, next/previous, summary
  validate.ts         parameters against the specification: required, type, enum
  store.ts            objects and connections in SQLite; the only file that contains SQL
  batch.ts            batch requests, ids=, method override
  webhooks.ts         subscriptions, challenge, signing, delivery with retries, delivery log
  events.ts           in-process event stream for the screen (server-sent events)
  clock.ts, ids.ts    time and id sources; tests replace them
  faults.ts           faults switched on from the screen: error code, delay, lost webhook, restricted account
src/modules/<name>/   behaviour on top of the engine; one folder per product
  index.ts            exports `const module: SimModule`
src/control/          /_sim/* control API used by the screen, scripts and tests
ui/                   the screen
seed/                 the starting world: one business, app, page, Instagram account, WhatsApp number, ad account
test/                 one program per folder; unit tests without network, a few against a started server
```

## The engine

**Objects.** Every Graph object is a row: `id`, `type` (specification name, such as `Campaign`), `fields` (JSON), `created`, `updated`,
`deleted`. **Connections** are rows `(from_id, edge, to_id, position)`. Reading a node or edge that the specification knows therefore works
without code: the engine loads it, checks the asked fields against the specification, expands nested fields and pages the result.
Creating, updating and deleting through a specified edge works the same way, with parameters checked first.

**Unknown is an error, never a silent success.** An unknown field answers `(#100) Tried accessing nonexisting field (x) on node type (Y)`, a
missing permission, a wrong token, an unknown object and a missing parameter answer Meta's documented error. An edge the specification has
but whose effect is not simulated still stores and reads data and appears in the coverage list as `stored`; one with behaviour is `simulated`.

**Modules** add what a specification cannot say.

```ts
export interface SimModule {
  name: string;
  /** Exact routes that are not node/edge shaped, or that need their own handling. Checked before the generic engine. */
  routes?: Route[];
  /** Around the generic engine, by specification type or `Type/edge`. */
  hooks?: Record<string, NodeHooks>;
  /** Control calls under /_sim/<name>/... for the screen. */
  control?: Route[];
  /** Objects this module puts into a new world. */
  seed?(ctx: SimContext): void;
}
export interface NodeHooks {
  beforeCreate?(ctx: RequestContext, params: Params): Params;   // throws GraphError to refuse
  afterCreate?(ctx: RequestContext, object: GraphObject): void; // side effects: events, webhooks, status changes
  beforeUpdate?(ctx: RequestContext, object: GraphObject, params: Params): Params;
  afterUpdate?(ctx: RequestContext, object: GraphObject): void;
  beforeDelete?(ctx: RequestContext, object: GraphObject): void;
  /** Computed fields, asked only when the caller names them. */
  read?: Record<string, (ctx: RequestContext, object: GraphObject) => unknown>;
}
```

A module never touches another module's files or SQL. It uses `ctx.store`, `ctx.webhooks`, `ctx.events`, `ctx.clock`, `ctx.faults`.

**Versions.** `/vNN.N/` is accepted from v20.0 to the specification's version; no version means the newest. One behaviour for all versions,
unless a documentation page names a difference.

**Listeners.** HTTP on `127.0.0.1:4700` (screen, control API, Graph) and HTTPS on `127.0.0.1:4743` (Graph) with a certificate of its own test authority,
written to `data/ca.pem` for products that accept only TLS. Settings are `META_SIM_*` variables with these defaults: `META_SIM_HOST` (`0.0.0.0` in
the container), ports, `META_SIM_PUBLIC_URL` (the HTTPS address put into media links and paging), `META_SIM_TLS_NAMES` (names and addresses in the
certificate), `META_SIM_CA_OUT`, `META_SIM_TRUST` (authorities trusted for webhooks), `META_SIM_DATA`. A `compose.yml` in the folder runs it in a container
with Node's official image, pinned by digest, publishing only to loopback. The control API and
the screen answer only to loopback unless `META_SIM_CONTROL_FROM` names more addresses. Host names of Meta (`graph.facebook.com`,
`graph.instagram.com`, `graph-video.facebook.com`, `lookaside.fbsbx.com`) are recognised in the `Host` header.

**Webhooks** follow Meta: subscription by app and object, the `hub.challenge` check, `X-Hub-Signature-256` with the app secret, retry with
growing gaps when the answer is not 200, everything visible in the delivery log. Order and time come from `ctx.clock`.

**Logs** hold method, path, status and time; never tokens, secrets or message text.

## WhatsApp voice calls

The screen is the customer's phone, so the browser is the WebRTC peer and sound flows directly between the browser and the product; meta-sim
carries only signalling and never touches the sound.

- Customer calls: the browser makes the SDP offer, meta-sim sends the `calls` webhook with `event: connect`; the product answers with `pre_accept`,
  `accept`, `reject` or `terminate` on `/{phone}/calls`; its SDP answer goes to the browser.
- Business calls: the product posts `action: connect` with its offer; permission rules apply; the screen rings; the browser's answer goes
  back in the webhook, followed by the status webhooks.
- The SDP is brought to the shape Meta documents (Opus, DTLS, complete ICE candidates in the body, no trickle).
- SIP signalling is a later package.

## First goal: the calls a messaging product makes

Before anything else these work exactly as documented. They are the acceptance list of packages 1 and 2.

| Call | Used for |
|---|---|
| `GET /me/accounts`, `GET or POST /oauth/access_token` | connecting a page |
| `GET /{id}?fields=id` | connecting an Instagram account |
| `POST`, `GET`, `DELETE /{page or ig id}/subscribed_apps` | connecting and health |
| `POST /{waba}/subscribed_apps`, `GET /{waba}/phone_numbers?fields=id&limit=100` | connecting a WhatsApp number |
| `GET /{phone}?fields=quality_rating,status,code_verification_status` | health |
| `GET`, `POST`, `DELETE /{waba}/message_templates` | templates |
| `POST /{phone}/messages`, `POST /{page or ig id}/messages` | sending, read marks, typing |
| `POST /{phone}/media`, `GET /{media}?fields=url,mime_type`, download of that address | media |
| the `hub.challenge` request and signed webhooks to the addresses the product registered | receiving |

The `WhatsAppBusinessPhoneNumber` object is absent from source 1. Its fields and edges come from source 2 and the reference pages, and the
compiler merges them into the same form (`spec/additions/*.json`, each with its page), so the engine has one kind of specification.

## Packages

| # | Package | Folder |
|---|---|---|
| 1 | Engine, specification compiler, control API, seed, test harness | `src/core`, `scripts`, `src/control`, `seed` |
| 2 | WhatsApp: messages, media, templates, phone numbers, profile, statuses, errors, 24 hour window, flows | `src/modules/whatsapp` |
| 3 | WhatsApp voice calls | `src/modules/calling` |
| 4 | Messenger and Pages | `src/modules/messenger`, `src/modules/pages` |
| 5 | Instagram: messaging, media, comments, publishing | `src/modules/instagram` |
| 6 | Login, apps, tokens, permissions, Business Manager | `src/modules/login`, `src/modules/business` |
| 7 | Marketing API: ad accounts, campaigns, ad sets, ads, creatives, review and delivery state, budgets, insights, async reports | `src/modules/ads` |
| 8 | Audiences, pixels, Conversions API, lead forms, catalogs | `src/modules/audiences`, `conversions`, `leads`, `catalog` |
| 9 | The screen: phone for all three channels, calls, ads manager, business settings, webhook log, faults | `ui` |

Package 1 comes first and alone. Then 2 and the phone view of 9 together, so that a WhatsApp conversation with a product works in both directions first;
3 to 8 run beside them, each only in its own folders. The other views of 9 follow the modules they show.

## Checks

- `npm run check`: types, plus a script that fails on a file over 500 lines, a function over 100, an import across modules, SQL outside `store.ts`.
- `npm test`: unit tests, under a minute, no internet, fixed clock and ids.
- `npm run conformance`: Meta's official Business SDK, development dependency only, runs its calls against meta-sim. It is the independent
  judge of "the same as Meta": code we did not write.
- `docs/coverage.md` is generated: every specified edge with `simulated`, `stored` or `missing`.
