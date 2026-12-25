# Running chatstage as a Long-Running Service

chatstage supports two runtime modes:

- `local` (default): listens on loopback, uses fixed visible seed secrets, no login. Non-loopback requests to `/_sim/*` and the screen are refused unless `CHATSTAGE_CONTROL_FROM` permits them.
- `server` (`CHATSTAGE_MODE=server`): listens on HTTP behind a TLS-terminating ingress, requires login or a bearer control key for the screen and `/_sim/*`, generates random seed secrets stored in SQLite, guards outbound HTTP/HTTPS requests, enforces data retention limits, and exposes `/healthz` and `/readyz`.

## Install on Kubernetes (Helm)

1. Create a Secret holding the administrator password (at least 16 characters) and, optionally, an automation control key (also at least 16 characters). Never commit secret values into `values.yaml`.

```sh
kubectl create namespace chatstage
kubectl -n chatstage create secret generic chatstage-auth \
  --from-literal=password='<random-string-at-least-16-chars>' \
  --from-literal=control-key='<optional-automation-key-at-least-16-chars>'
```

2. Build and push your container image from the repository root (`Dockerfile` uses the same pinned Node 26 base image as `compose.yml`, runs as uid `1000`, and ships only runtime files).

3. Install the chart from `deploy/chart`:

```sh
helm upgrade --install chatstage ./deploy/chart \
  --namespace chatstage \
  --set image.repository=<registry>/chatstage \
  --set image.tag=<tag> \
  --set config.publicUrl=https://chatstage.example.invalid \
  --set secrets.password.secretName=chatstage-auth \
  --set secrets.controlKey.secretName=chatstage-auth \
  --set ingress.enabled=true \
  --set ingress.host=chatstage.example.invalid \
  --set ingress.exposeScreen=false \
  --set ingress.tls.secretName=chatstage-tls \
  --set ingress.tls.clusterIssuer=letsencrypt-prod
```

Key chart defaults:
- `replicas: 1` with `strategy.type: Recreate` (required for single-writer SQLite on a `ReadWriteOnce` PVC).
- `readOnlyRootFilesystem: true`, `allowPrivilegeEscalation: false`, `capabilities.drop: [ALL]`, `seccompProfile.type: RuntimeDefault`, uid/gid `1000`.
- Resources: request `100m` CPU / `128Mi` memory, limit `512Mi` memory.
- Probes: `startupProbe` and `livenessProbe` on `/healthz`; `readinessProbe` on `/readyz` (returns `503` if the database check fails or shutdown has started).
- `ingress.exposeScreen`: `false` sets `CHATSTAGE_PUBLIC_GRAPH_ONLY=1` so the Ingress routes `/` (all versioned and unversioned Graph calls, batch `POST /`, signed `/_sim/media/*` links, and dialog login) while the application refuses `/`, `/ui/*`, and other `/_sim/*` paths on the public host with `404`.
- `ingress.screenHost`: optional second hostname dedicated to the simulator screen and `/_sim/*` control API (sets `CHATSTAGE_SCREEN_HOST`).
- `networkPolicy`: allows ingress only from the configured ingress namespace selector and `allowFromNamespaces`; allows egress only to DNS (53), TCP 443, and entries in `allowOutbound`.

## First Login

When `ingress.exposeScreen` is `false`, access the screen through port-forwarding:

```sh
kubectl -n chatstage port-forward svc/chatstage 4700:4700
```

Open `http://127.0.0.1:4700` and sign in with the password from `chatstage-auth`.

- Sessions use random tokens stored only as SHA-256 hashes in SQLite, expire after 12 real wall-clock hours, and set `HttpOnly; Secure; SameSite=Strict`.
- Security controls (sessions, login rate limits, signed media links) and data retention (`stored_at`) always use real wall-clock time, so advancing or rewinding the simulated clock does not log users out or delete messages/media.
- OAuth dialog routes (`GET /dialog/oauth`, `POST /oauth/dialog/submit`, `POST /oauth/dialog/cancel`) require the screen login in server mode. Cross-site launches show a same-origin login/continue gate page preserving all query parameters without weakening `SameSite=Strict`. Unregistered `redirect_uri` values are rejected on both submit and cancel.
- In server mode, app secrets are 32 lowercase hex characters and generated access tokens start with `EAA` followed by 197 alphanumeric characters (200 characters total).
- Unexpected `500` errors return `An unknown error has occurred.` (code `1`) and write details only to the server log.
- State-changing requests and the SSE stream require a matching origin when authenticated with a session cookie.
- Repeated failed logins trigger progressive slow-down and lockouts per client address (5 failures) and globally (20 failures).
- Client addresses are read from `X-Forwarded-For` only when the peer address is inside `CHATSTAGE_TRUSTED_PROXIES`.

For automation scripts, send the key from `CHATSTAGE_CONTROL_KEY_FILE`:

```sh
curl -H "Authorization: Bearer <control-key>" https://chatstage.example.invalid/_sim/health
```

## Connect an Application

1. Open the **Server** button in the screen (or call `GET /_sim/secrets` with your session or control key) to read the generated values:
   - `appId` and `appSecret`
   - `tokens.user`, `tokens.page`, and `tokens.system`
2. Point your application's Graph API base URL at `CHATSTAGE_PUBLIC_URL` (for example `https://chatstage.example.invalid/v27.0`).
3. Graph API calls are guarded only by their Graph tokens, never by the simulator login cookie.
4. All absolute URLs emitted by the simulator (media links, paging links, OAuth dialogs) use `CHATSTAGE_PUBLIC_URL`.
5. Server secrets survive pod restarts and `POST /_sim/reset`. To rotate them, use **Renew secrets** in the screen or call `POST /_sim/secrets/renew`.
6. To allow webhooks or outbound fetches to reach HTTP or internal hosts, add exact hostnames or `*.suffix` patterns to `CHATSTAGE_OUTBOUND_HOSTS`. All other outbound calls require HTTPS and reject private, loopback, link-local, metadata, unspecified, and multicast addresses after DNS resolution (connecting to the resolved IP and re-validating every redirect).
7. For browser voice calls through restrictive networks, pass a JSON array of ICE servers in `CHATSTAGE_ICE_SERVERS`.
8. Signed `/_sim/media/<id>?exp=<unix>&sig=<hmac>` links created via `POST /_sim/media/<id>/sign` remain readable without login until expiry; unsigned requests to `/_sim/media/<id>` require authentication.

## Backup and Retention

SQLite runs in WAL mode with schema versioning (`PRAGMA user_version`) and refuses to open a database created by a newer schema version. Background pruning runs in small bounded batches according to the `CHATSTAGE_RETENTION_*` settings.

To create a consistent online backup inside `<CHATSTAGE_DATA>/backups/`:

```sh
curl -X POST -H "Authorization: Bearer <control-key>" \
  -H "Content-Type: application/json" \
  -d '{"name":"before-upgrade.sqlite"}' \
  https://chatstage.example.invalid/_sim/backup
```

Copy the resulting file off the PVC using `kubectl cp` or your cluster's volume snapshot tooling.

## Update

1. Create a backup (see above).
2. Update `image.tag` (or `image.digest`) and run `helm upgrade`.
3. Because the Deployment uses `Recreate`, the old pod shuts down cleanly on `SIGTERM` (returning `503` on `/readyz` and draining within 10 seconds) before the new pod opens the SQLite PVC.
4. Startup automatically runs pending ordered schema migrations. If a rollback image sees a newer schema version, it exits with a clear error rather than corrupting data; restore the pre-upgrade backup if downgrading across schema versions.
