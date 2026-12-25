<p align="left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg" />
    <img src="docs/images/logo-light.svg" alt="chatstage" width="220" />
  </picture>
</p>

A local stand-in for the Meta business platform for development and end-to-end tests.

Not affiliated with, endorsed by, or connected to Meta; product and API names belong to their respective owners.

![chatstage phone view](docs/images/phone.png)

`chatstage` runs Graph API, WhatsApp Cloud API, WebRTC voice calling, Messenger, Instagram, Pages, Business Manager, OAuth, and Marketing API locally with zero runtime dependencies. It validates requests against the compiled API specification (`spec/`) and never contacts Meta.

## Features

- **Messaging channels** — WhatsApp Cloud API, Messenger, and Instagram messaging with templates, media, interactive messages, statuses, and 24-hour windows.
- **Voice & video calls** — WhatsApp Business Calling and Messenger voice/video calling WebRTC signalling directly between your application and the built-in browser phone.
- **Built-in screen** — Unified customer list across all channels, live activity record, "Connect your application" dialog, WhatsApp templates and flows, business settings, ads manager, webhook log, and rate-limit controls.
- **OAuth & Business** — Login dialog, Embedded Signup v4, token exchange, `debug_token`, permissions, and portfolio verification states.
- **Ads & growth** — Campaigns, ad sets, ads, deterministic insights, audiences, Conversions API, lead forms, and product catalogs.
- **Faults & limits** — Controlled clock, error injection, latency, dropped webhooks, retry schedules, and documented rate limits.

## Quickstart

With Docker (no clone and no Node.js needed):

```sh
docker run --rm -p 127.0.0.1:4700:4700 -p 127.0.0.1:4743:4743 -v chatstage-data:/data ghcr.io/emresimseeek/chatstage:1.3.0
```

Or with Node.js 26 (see `.nvmrc`; no package install is needed):

```sh
git clone https://github.com/emresimseeek/chatstage.git
cd chatstage
npm start
```

Open `http://127.0.0.1:4700` and click **Connect** in the left rail to copy your IDs, tokens, and Graph API address and register your webhook. For a first local try you can use `http://127.0.0.1:4700` (no certificate needed) or `https://127.0.0.1:4743` (CA at `http://127.0.0.1:4700/ca.pem`).

## Documentation

- [Install](docs/install.md) — Node.js, Docker Compose, and Kubernetes (Helm)
- [Configuration](docs/configuration.md) — every `CHATSTAGE_*` setting and default
- [Connecting an application](docs/connecting.md) — addresses, tokens, webhooks, and TLS
- [Control API](docs/control-api.md) — `/_sim/*` endpoints, screen contract, and events
- [Limits and faults](docs/limits-and-faults.md) — rate limits, retries, health states, and fault injection
- [Coverage](docs/coverage.md) — generated list of simulated and stored specification edges
- [Known differences](docs/differences.md) — specification differences and limitations
- [Architecture](ARCHITECTURE.md) — engine layout, modules, and checks
- [Conformance](docs/conformance.md) — SDK and documented-example check results
- [Call peer example](examples/call-peer/README.md) — dependency-free WebRTC calling peer

## Development

`pnpm install`, then `npm run check`, `npm test` and `npm run conformance`. Third-party specification notices are in [NOTICE](NOTICE).
