# meta-sim

A local simulator of the Meta business platform for development and end-to-end tests: Graph API, WhatsApp Cloud API with voice calls,
Messenger, Instagram, Pages, Business Manager and the Marketing API. It never contacts Meta.

## Start

```bash
npm start
```

Or with Docker Compose:

```bash
docker compose up
```

Requirements: Node.js 26 (see `.nvmrc`) with no runtime dependencies. Development tools (`typescript`, `@types/node`) install with `pnpm install`.

## Addresses

- HTTP (Graph API and control API): `http://127.0.0.1:4700`
- HTTPS (Graph API): `https://127.0.0.1:4743`
- Generated local CA certificate: `data/ca.pem` (override with `META_SIM_CA_OUT`)
- Control endpoints (loopback only by default): `/_sim/health`, `/_sim/reset`, `/_sim/world`, `/_sim/events`, `/_sim/webhooks`, `/_sim/webhooks/replay`, `/_sim/faults`, `/_sim/clock`, `/_sim/objects`, `/_sim/coverage`

Settings are read from `META_SIM_HOST`, `META_SIM_HTTP_PORT`, `META_SIM_HTTPS_PORT`, `META_SIM_PUBLIC_URL`, `META_SIM_TLS_NAMES`, `META_SIM_CA_OUT`, `META_SIM_TRUST`, `META_SIM_DATA` and `META_SIM_CONTROL_FROM`.

## Connect a product

Point your application's Graph base URL to `http://127.0.0.1:4700` or `https://127.0.0.1:4743`. When using HTTPS, trust `data/ca.pem` in your client or runtime (for example, `NODE_EXTRA_CA_CERTS=data/ca.pem`). Read seeded IDs and visibly invented starting tokens from `GET http://127.0.0.1:4700/_sim/world`.

## Write a module

1. Create `src/modules/<name>/index.ts` exporting a default `SimModule`.
2. Register exact routes in `routes`, generic engine lifecycle hooks in `hooks`, control routes in `control`, and optional seed objects in `seed`.
3. Add one import line and entry for your module in `src/core/modules.ts`.
4. Never import from another module or write SQL directly; use `ctx.store`, `ctx.webhooks`, `ctx.events`, `ctx.clock`, and `ctx.faults`.

## Scripts

- `npm start`: run the simulator
- `npm run check`: run `tsc --noEmit` and structural size/import/SQL checks
- `npm test`: run unit tests (`node --test`)
- `npm run build-spec`: compile `spec/*.json` from local reference specs
- `npm run coverage`: regenerate `docs/coverage.md`
- `npm run conformance`: SDK conformance check placeholder

This project is not affiliated with or endorsed by Meta.
