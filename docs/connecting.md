# Connecting an application

Point your application's Graph API base URL at `chatstage` instead of Meta. Nothing in `chatstage` contacts Meta or any external service unless you explicitly configure an outbound allowlist or trigger a webhook to your own application.

## Addresses

| Service | Local default | Server mode |
| --- | --- | --- |
| Browser screen | `http://127.0.0.1:4700/` | `CHATSTAGE_SCREEN_HOST` or port-forward |
| Graph API (HTTP) | `http://127.0.0.1:4700` | `http://<host>:4700` (behind TLS ingress) |
| Graph API (HTTPS) | `https://127.0.0.1:4743` | Terminated by ingress (`CHATSTAGE_PUBLIC_URL`) |
| Control API | `http://127.0.0.1:4700/_sim/*` | Login session cookie or `Authorization: Bearer <control-key>` |
| Health probes | `GET /_sim/health` | `GET /healthz`, `GET /readyz` |

Version prefixes from `v20.0` through the compiled specification version (`v27.0`) are accepted, and unversioned paths use the latest version. Host headers `graph.facebook.com`, `graph.instagram.com`, `graph-video.facebook.com`, and `lookaside.fbsbx.com` are recognized automatically.

## TLS certificate (`local` mode)

On startup in `local` mode, `chatstage` generates a local test CA certificate and writes it to `data/ca.pem` (override with `CHATSTAGE_CA_OUT`). The leaf certificate covers `localhost`, `127.0.0.1`, and the standard Meta Graph hostnames (customize with `CHATSTAGE_TLS_NAMES`).

Trust the CA in your application runtime:

```sh
NODE_EXTRA_CA_CERTS=data/ca.pem node your-app.mjs
```

```sh
curl --cacert data/ca.pem https://127.0.0.1:4743/v27.0/me
```

For HTTPS webhook receivers signed by a custom local CA, pass the CA file path via `CHATSTAGE_TRUST`.

## Tokens and IDs

- **`local` mode**: read seeded apps, IDs, and visibly invented tokens from:

  ```sh
  curl http://127.0.0.1:4700/_sim/world
  ```

- **`server` mode**: secrets are generated randomly on first start and persisted in SQLite across restarts and `POST /_sim/reset`. Read them via the **Server** button in the screen or:

  ```sh
  curl -H "Authorization: Bearer <control-key>" https://chatstage.example.invalid/_sim/secrets
  ```

  Rotate server secrets with **Renew secrets** in the screen or `POST /_sim/secrets/renew`. App secrets are 32 lowercase hex characters; generated access tokens start with `EAA` and are 200 characters long.

Graph API requests accept tokens via `Authorization: Bearer <token>`, `Authorization: OAuth <token>`, `?access_token=<token>`, or the `access_token` body parameter. Composite app tokens (`{app_id}|{app_secret}`) are also accepted. Graph API routes are always authenticated by their Graph token, never by the simulator login cookie.

## Webhooks

1. Register an app callback URL and verify token via `POST /{app_id}/subscriptions`. `chatstage` performs the `GET` `hub.challenge` handshake immediately and verifies the echoed challenge.
2. Subscribe each asset (Page or WABA) via `POST /{asset_id}/subscribed_apps`. For Instagram, subscribe the linked Page with Facebook Login, or the Instagram account itself with Instagram Login.
3. Every outbound webhook POST includes `X-Hub-Signature-256: sha256=<hex>` computed with HMAC-SHA256 using the app secret over the exact UTF-8 request body.
4. Non-`2xx` responses are retried according to per-object schedules (see [Limits and faults](limits-and-faults.md)). Inspect deliveries, skip diagnostics, and replay deliveries via the **Webhooks** screen or `/_sim/webhooks`.

![Webhook delivery log and inspector](images/webhooks.png)

In `server` mode, outbound webhook and media-fetch requests require HTTPS and block private, loopback, link-local, metadata, unspecified, and multicast IP addresses after DNS resolution (re-validating redirects). To send webhooks to an internal or plain-HTTP receiver, list exact hostnames or `*.suffix` patterns in `CHATSTAGE_OUTBOUND_HOSTS`.

## Media URLs

In `local` mode, media assets are served at `/_sim/media/<id>` on the HTTP and the HTTPS port. In `server` mode, unsigned requests to `/_sim/media/<id>` require authentication; call `POST /_sim/media/<id>/sign` to mint an expiring HMAC-signed URL (`?exp=<unix>&sig=<hmac>`) that can be fetched without a login cookie until expiry.

## OAuth dialog and WebRTC voice calls

- OAuth dialog routes (`GET /dialog/oauth`, `POST /oauth/dialog/submit`, `POST /oauth/dialog/cancel`) require the screen session in `server` mode. Cross-site navigations display a same-origin continue gate preserving all query parameters without weakening `SameSite=Strict`.
- Browser WebRTC voice calls connect directly between the simulator screen and your application (no audio passes through `chatstage`). For calls across restrictive networks or NATs, provide STUN/TURN servers via `CHATSTAGE_ICE_SERVERS`.
- See [`examples/call-peer`](../examples/call-peer/README.md) for a minimal dependency-free WebRTC calling peer.
