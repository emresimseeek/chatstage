# Contributing

## Before you start

For anything larger than a small fix, open an issue first.

Read these documents before changing what they cover:

- [ARCHITECTURE.md](ARCHITECTURE.md) — engine layout, module contract, and constraints
- [docs/control-api.md](docs/control-api.md) — contract between the screen and modules
- [docs/differences.md](docs/differences.md) — documented quirks and known differences

## Setup

Requires Node.js 26 (see `.nvmrc`) and `pnpm` (see `packageManager` in `package.json`) for development tools. No runtime packages are required.

| Command | Purpose |
| --- | --- |
| `npm start` | Start the simulator on `127.0.0.1:4700` (HTTP) and `4743` (HTTPS) |
| `npm run check` | Type-check (`tsc --noEmit`) and run structural checks |
| `npm test` | Run unit tests (`node --test`) |
| `npm run conformance` | Run SDK and documented-example checks against a local instance |
| `npm run coverage` | Regenerate `docs/coverage.md` |
| `npm run build-spec` | Rebuild `spec/*.json` from upstream specs (see `scripts/fetch-reference.sh`) |

## Rules

- Every change has a test, including invalid input and denied access.
- Test data is invented: no real phone numbers, customer names, tokens, or secrets.
- No runtime dependencies; keep source files under 500 lines, functions under 100 lines, no imports across sibling modules, and SQL strictly inside `src/core/store.ts`.
- Pin every dependency to an exact version, without `^` or `~`, and container images to exact tag and digest. Take only versions that have been public for at least 14 days, unless a younger one is the only fix for a known vulnerability.
- Name the provider documentation page in a comment when adding API behavior.
- Add user-visible changes to [CHANGELOG.md](CHANGELOG.md).

## Commits and pull requests

Write commit subjects as `type(scope): summary` in lower case, for example `whatsapp: validate template header format`. Do not put private names, addresses, hosts, or local paths in files, tests, screenshots, or history.

## Releasing

In `CHANGELOG.md`, give the section of the new version its date: `## [x.y.z] - YYYY-MM-DD`, and update the links at the bottom before tagging `vx.y.z`.
