# Install

`chatstage` runs with Node.js 26 (zero runtime dependencies), Docker Compose, or Kubernetes (Helm). It supports two modes:

- `local` (default): listens on loopback (`127.0.0.1`), starts with visible invented seed tokens, requires no login, and exposes HTTP (`4700`) and HTTPS (`4743`).
- `server` (`CHATSTAGE_MODE=server`): listens on `0.0.0.0` behind TLS termination, requires login or a bearer control key for the screen and `/_sim/*`, generates random seed secrets persisted in SQLite, guards outbound requests, enforces retention limits, and exposes `/healthz` and `/readyz`.

## Node.js

Requires Node.js 26 (see `.nvmrc`). No `npm install` or `pnpm install` is required to run the server.

```sh
git clone https://github.com/emresimseeek/chatstage.git
cd chatstage
npm start
```

Development tools (`typescript`, `@types/node`, and `facebook-nodejs-business-sdk` for conformance checks) install with `pnpm install`.

Default local addresses:

- Screen and HTTP Graph API: `http://127.0.0.1:4700`
- HTTPS Graph API: `https://127.0.0.1:4743`
- Local CA certificate: `data/ca.pem`
- SQLite database: `data/chatstage.sqlite`

To reset or override the data folder:

```sh
CHATSTAGE_DATA=/tmp/chatstage-data npm start
```

## Docker Compose

The repository includes a `Dockerfile` and `compose.yml` pinned to the official Node.js 26 slim image by tag and digest. Both publish ports only to loopback (`127.0.0.1`).

```sh
docker compose up
```

Data and the generated CA certificate persist in the `chatstage-data` Docker volume mounted at `/data`. To inspect or copy the CA certificate:

```sh
docker compose cp chatstage:/data/ca.pem ./ca.pem
```

To build a standalone container image:

```sh
docker build -t chatstage:local .
docker run --rm \
  -p 127.0.0.1:4700:4700 \
  -v chatstage-data:/data \
  chatstage:local
```

The container image runs as uid/gid `1000` with `CHATSTAGE_HOST=0.0.0.0`, `CHATSTAGE_HTTP_PORT=4700`, and `CHATSTAGE_DATA=/data`, and ships only `package.json`, `src/`, `seed/`, `spec/`, and `ui/`.

## Kubernetes (Helm)

The Helm chart under `deploy/chart` deploys `chatstage` in `server` mode.

1. Create a Secret holding the administrator password (at least 16 characters) and an optional automation control key (also at least 16 characters). Never commit secret values into `values.yaml`.

```sh
kubectl create namespace chatstage
kubectl -n chatstage create secret generic chatstage-auth \
  --from-literal=password='<random-string-at-least-16-chars>' \
  --from-literal=control-key='<optional-automation-key-at-least-16-chars>'
```

2. Build and push your container image from the repository root.

3. Install or upgrade the chart:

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
- Probes: `startupProbe` and `livenessProbe` on `/healthz`; `readinessProbe` on `/readyz` (returns `503` on database failure or shutdown).
- `ingress.exposeScreen: false` sets `CHATSTAGE_PUBLIC_GRAPH_ONLY=1` so the public host serves Graph paths, signed `/_sim/media/*` links, and the OAuth dialog gate, while refusing `/`, `/ui/*`, and other `/_sim/*` paths with `404`.
- `ingress.screenHost`: optional dedicated hostname for the screen and `/_sim/*` API (sets `CHATSTAGE_SCREEN_HOST`).
- `networkPolicy`: allows ingress from the configured ingress namespace selector and `allowFromNamespaces`; allows egress to DNS (`53`), TCP `443`, and entries in `allowOutbound`.

### First login in server mode

When `ingress.exposeScreen` is `false`, access the screen via port-forwarding:

```sh
kubectl -n chatstage port-forward svc/chatstage 4700:4700
```

Open `http://127.0.0.1:4700` and sign in with the password from `chatstage-auth`. Sessions are stored as SHA-256 hashes in SQLite, expire after 12 wall-clock hours, and set `HttpOnly; Secure; SameSite=Strict`. Failed logins trigger progressive slow-down and lockouts per client address (5 failures) and globally (20 failures).

For automation scripts, pass the key from `CHATSTAGE_CONTROL_KEY_FILE`:

```sh
curl -H "Authorization: Bearer <control-key>" https://chatstage.example.invalid/_sim/health
```

### Backup and upgrades

SQLite runs in WAL mode with `PRAGMA user_version` schema versioning and refuses to open a database created by a newer schema version. To take an online backup inside `<CHATSTAGE_DATA>/backups/`:

```sh
curl -X POST -H "Authorization: Bearer <control-key>" \
  -H "Content-Type: application/json" \
  -d '{"name":"before-upgrade.sqlite"}' \
  https://chatstage.example.invalid/_sim/backup
```

Copy the resulting file off the PVC using `kubectl cp` or volume snapshots. Because the Deployment uses `Recreate`, the old pod drains within 10 seconds on `SIGTERM` before the new pod opens the database and runs pending migrations. If rolling back across schema versions, restore the pre-upgrade backup first.
