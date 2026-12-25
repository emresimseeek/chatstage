# Configuration

All runtime settings are read from `CHATSTAGE_*` environment variables (`src/core/config.ts`, `seed/mode.ts`). Empty or unset values fall back to the defaults below.

## Core and listeners

| Variable | Default | Description |
| --- | --- | --- |
| `CHATSTAGE_MODE` | `local` | Runtime mode: `local` or `server`. |
| `CHATSTAGE_HOST` | `127.0.0.1` (`local`), `0.0.0.0` (`server`) | Bind address for HTTP/HTTPS listeners. The `Dockerfile` and `compose.yml` set `0.0.0.0`. |
| `CHATSTAGE_HTTP_PORT` | `4700` | HTTP listener port (`0` picks an ephemeral port). |
| `CHATSTAGE_HTTPS_PORT` | `4743` | HTTPS listener port (`0` picks an ephemeral port). |
| `CHATSTAGE_HTTPS_ENABLED` | `true` (`local`), `false` (`server`) | Enable the built-in HTTPS listener. In `server` mode, accepts `1`/`true`/`yes` or `0`/`false`/`no`. |
| `CHATSTAGE_PUBLIC_URL` | `https://<publicHost>:<httpsPort>` (or `http://<publicHost>:<httpPort>` when `server` mode disables HTTPS) | Base URL emitted in media links, paging links, and OAuth dialogs. When `CHATSTAGE_HOST` is `0.0.0.0` or `::`, `<publicHost>` defaults to `127.0.0.1`. |
| `CHATSTAGE_HTTP_PUBLIC_URL` | `CHATSTAGE_PUBLIC_URL` if set in `server` mode, else `http://<publicHost>:<httpPort>` | Base URL emitted for plain HTTP Graph requests. |
| `CHATSTAGE_DATA` | `./data` (`/data` in container) | Directory for `chatstage.sqlite`, `id-counter.txt`, `ca.pem`, and `backups/`. |
| `CHATSTAGE_SEED` | `full` | Starting world dataset: `full` or `minimal`. |
| `CHATSTAGE_LOG_REQUESTS` | enabled | Set to `0` to disable stdout request logs. Logs never include tokens, secrets, or message bodies. |
| `CHATSTAGE_MAX_BODY_MB` | `25` | Maximum incoming HTTP request body size in MiB. |

## TLS and outbound requests

| Variable | Default | Description |
| --- | --- | --- |
| `CHATSTAGE_TLS_NAMES` | `localhost,127.0.0.1,graph.facebook.com,graph.instagram.com,graph-video.facebook.com,lookaside.fbsbx.com` | Comma-separated hostnames and IP addresses included in the generated local TLS certificate. |
| `CHATSTAGE_CA_OUT` | `<CHATSTAGE_DATA>/ca.pem` | Output path for the generated local CA certificate. The public CA is also served at `GET /ca.pem` on the HTTP port (never the private key). |
| `CHATSTAGE_TRUST` | *(empty)* | Comma-separated PEM CA file paths trusted when delivering webhooks over HTTPS. |
| `CHATSTAGE_OUTBOUND_HOSTS` | *(empty)* | Comma-separated allowlist of hostnames or `*.suffix` patterns permitted to use plain HTTP or internal/private IP addresses in `server` mode. |
| `CHATSTAGE_OUTBOUND_TIMEOUT_MS` | `5000` | Timeout in milliseconds for outbound webhook deliveries and media URL fetches. |
| `CHATSTAGE_OUTBOUND_MAX_MB` | `10` | Maximum response body size in MiB for outbound fetches. |

## Access control and screen

| Variable | Default | Description |
| --- | --- | --- |
| `CHATSTAGE_CONTROL_FROM` | `127.0.0.1,::1,::ffff:127.0.0.1` | Comma-separated client IP addresses allowed to access the screen and `/_sim/*` in `local` mode. |
| `CHATSTAGE_TRUSTED_PROXIES` | *(empty)* | Comma-separated proxy IPs or CIDRs whose `X-Forwarded-For` header is trusted for client address resolution. |
| `CHATSTAGE_PUBLIC_GRAPH_ONLY` | `false` | When `true`/`1`/`yes` in `server` mode, refuses `/`, `/ui/*`, and non-public `/_sim/*` paths with `404` on the Graph host. |
| `CHATSTAGE_SCREEN_HOST` | *(empty)* | Comma-separated hostnames allowed to serve the screen and `/_sim/*` when `server` mode is active. |
| `CHATSTAGE_PASSWORD_FILE` | *(auto-generated)* | Path to a file containing the admin login password for `server` mode (at least 16 characters). If unset, `chatstage` generates `<CHATSTAGE_DATA>/password` (mode `0600`) on first start and reuses it. |
| `CHATSTAGE_CONTROL_KEY_FILE` | *(auto-generated)* | Path to a file containing the bearer control API key for `server` mode (at least 16 characters). If unset, `chatstage` generates `<CHATSTAGE_DATA>/control-key` (mode `0600`) on first start and reuses it. |
| `CHATSTAGE_ICE_SERVERS` | `[]` | JSON array of `RTCIceServer` objects (`{ urls, username?, credential? }`) passed to the browser for WebRTC calling. |

## SIP calling (optional, off by default)

| Variable | Default | Description |
| --- | --- | --- |
| `CHATSTAGE_SIP_PORT` | *(unset, disabled)* | Enables the SIP-over-TLS listener on this port when set (Meta uses `5061`; `0` picks an ephemeral port). |
| `CHATSTAGE_SIP_HOST` | `CHATSTAGE_HOST` | Bind address for the SIP-over-TLS listener. |
| `CHATSTAGE_SIP_MEDIA_PORTS` | *(unset)* | UDP port range for SDES/SRTP media sockets in `start-end` form (for example `40000-40099`). |
| `CHATSTAGE_SIP_MEDIA_ADDRESS` | *(unset)* | IP address or hostname advertised in SDP `c=` lines for server-side media. |
| `CHATSTAGE_SIP_MAX_CONNECTIONS` | `128` | Maximum concurrent inbound SIP TLS connections. |
| `CHATSTAGE_SIP_MAX_DIALOGS` | `256` | Maximum concurrent open SIP dialogs. |
| `CHATSTAGE_SIP_MAX_MESSAGE_BYTES` | `65536` | Maximum size of a single SIP message over TLS in bytes. |

Outbound SIP-over-TLS connections reuse `CHATSTAGE_TRUST` for additional trusted CA files and `CHATSTAGE_OUTBOUND_HOSTS` for allowlisting private/loopback SIP hosts in `server` mode.

## Retention (`server` mode)

Background pruning runs every 60 seconds using real wall-clock timestamps (`stored_at`), unaffected by changes to the simulated clock.

| Variable | Default | Description |
| --- | --- | --- |
| `CHATSTAGE_RETENTION_REQUEST_LOG_MAX` | `10000` | Maximum retained request log rows. |
| `CHATSTAGE_RETENTION_REQUEST_LOG_DAYS` | `7` | Maximum age of request log rows in days. |
| `CHATSTAGE_RETENTION_WEBHOOK_MAX` | `5000` | Maximum retained webhook delivery rows. |
| `CHATSTAGE_RETENTION_WEBHOOK_DAYS` | `7` | Maximum age of webhook delivery rows in days. |
| `CHATSTAGE_RETENTION_MESSAGE_MAX` | `10000` | Maximum retained stored messages. |
| `CHATSTAGE_RETENTION_MESSAGE_DAYS` | `30` | Maximum age of stored messages in days. |
| `CHATSTAGE_RETENTION_MEDIA_MAX_MB` | `200` | Maximum stored media size in MiB. |
| `CHATSTAGE_RETENTION_MEDIA_DAYS` | `30` | Maximum age of stored media in days. |

## Build scripts and examples

| Variable | Default | Description |
| --- | --- | --- |
| `CHATSTAGE_REFERENCE` | `./reference` | Override directory used by `scripts/fetch-reference.sh` and `scripts/build-spec.ts`. |
| `CHATSTAGE_URL` | `http://127.0.0.1:4700` | Target simulator URL used by `examples/call-peer/server.mjs`. |
