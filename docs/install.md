# Install

`chatstage` runs with Node.js 26 (zero runtime dependencies), Docker, Docker Compose, or Kubernetes (Helm). It supports two modes:

- `local` (default): listens on loopback (`127.0.0.1`), starts with visible invented seed tokens, requires no login, and exposes HTTP (`4700`) and HTTPS (`4743`).
- `server` (`CHATSTAGE_MODE=server`): listens on `0.0.0.0`, requires login or a bearer control key for the screen and `/_sim/*`, generates random seed secrets persisted in SQLite, guards outbound requests, enforces retention limits, and exposes `/healthz` and `/readyz`.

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

## Docker

Published multi-architecture images (`linux/amd64`, `linux/arm64`) are available on GitHub Container Registry with exact version (`<version>`) and minor (`<major>.<minor>`) tags. No `latest` tag is published.

```sh
docker pull ghcr.io/emresimseeek/chatstage:1.0.1
docker run --rm \
  -p 127.0.0.1:4700:4700 \
  -p 127.0.0.1:4743:4743 \
  -v chatstage-data:/data \
  ghcr.io/emresimseeek/chatstage:1.0.1
```

The container image runs as uid/gid `1000` with a read-only-compatible root filesystem, `CHATSTAGE_HOST=0.0.0.0`, `CHATSTAGE_HTTP_PORT=4700`, `CHATSTAGE_DATA=/data`, a built-in `/healthz` healthcheck, and graceful shutdown on `SIGTERM`.

For local development with Compose:

```sh
docker compose up
```

To copy the local CA certificate out of the container:

```sh
docker compose cp chatstage:/data/ca.pem ./ca.pem
```

## Kubernetes (Helm)

The Helm chart is published as an OCI artifact at `oci://ghcr.io/emresimseeek/charts/chatstage` with the release image digest pinned in `values.yaml`.

### 1. Create the authentication Secret

Create a Secret holding the administrator password (at least 16 characters) and an optional automation control key (also at least 16 characters). Never put secret values in `values.yaml`.

```sh
kubectl create namespace chatstage
kubectl -n chatstage create secret generic chatstage-auth \
  --from-literal=password='<random-string-at-least-16-chars>' \
  --from-literal=control-key='<optional-automation-key-at-least-16-chars>'
```

### 2. Install from the registry (no ingress, default)

By default, `ingress.enabled` is `false` and `config.enableHttps` is `true`. Applications in the cluster reach `chatstage` over HTTPS at `https://<release>.<namespace>.svc:4743` (or plain HTTP at `http://<release>.<namespace>.svc:4700`).

```sh
helm install chatstage oci://ghcr.io/emresimseeek/charts/chatstage \
  --version 1.0.1 \
  --namespace chatstage \
  --set secrets.password.secretName=chatstage-auth \
  --set secrets.controlKey.secretName=chatstage-auth
```

Key chart defaults:

- `replicas: 1` with `strategy.type: Recreate` (required for single-writer SQLite on a `ReadWriteOnce` PVC).
- `readOnlyRootFilesystem: true`, `allowPrivilegeEscalation: false`, `capabilities.drop: [ALL]`, `seccompProfile.type: RuntimeDefault`, uid/gid `1000`.
- Resources: request `100m` CPU / `128Mi` memory, limit `512Mi` memory.
- Probes: `startupProbe` and `livenessProbe` on `/healthz`; `readinessProbe` on `/readyz` (returns `503` during shutdown or database failure).
- Service ports: `4700` (`http`) and `4743` (`https`).
- Public URL: defaults to `https://<service>.<namespace>.svc:4743` when `ingress.enabled` is `false` and `config.enableHttps` is `true` (or `http://<service>.<namespace>.svc:4700` when `config.enableHttps` is `false`), so media and paging URLs returned to applications remain reachable inside the cluster.
- TLS certificate: generated once on the `/data` volume and kept across restarts. SANs include `localhost`, `127.0.0.1`, `<service>`, `<service>.<namespace>`, `<service>.<namespace>.svc`, and `<service>.<namespace>.svc.cluster.local`.
- NetworkPolicy: allows ingress from the same namespace, `networkPolicy.allowFromNamespaces`, and (only when `ingress.enabled` is `true`) `networkPolicy.ingressNamespaceSelector`. Egress allows DNS (`53`), TCP `443`, and `networkPolicy.allowOutbound`.

### 3. Trust the CA certificate in your application

Copy the generated CA certificate from `/data/ca.pem` into a ConfigMap in the application's namespace:

```sh
kubectl -n chatstage exec deploy/chatstage -- cat /data/ca.pem > chatstage-ca.pem
kubectl -n <app-namespace> create configmap chatstage-ca --from-file=ca.pem=chatstage-ca.pem
rm chatstage-ca.pem
```

Mount the ConfigMap in your application pod and point its TLS trust setting at it (for Node.js: `NODE_EXTRA_CA_CERTS=/etc/chatstage-ca/ca.pem`). Both the CA and the server certificate persist on the `/data` PVC across pod restarts.

### 4. Allow webhooks to in-cluster services

In `server` mode, outbound webhook and media-fetch requests block private/cluster IP ranges and plain `http://` by default. To deliver webhooks to an application inside the cluster over either `http://` or `https://`, list its service host (or a `*.svc` pattern) in `config.outboundHosts` (`CHATSTAGE_OUTBOUND_HOSTS`) and add a matching egress rule in `networkPolicy.allowOutbound` (plus allow ingress from your app namespace via `networkPolicy.allowFromNamespaces`):

```yaml
config:
  outboundHosts: "app.app-test.svc,app.app-test.svc.cluster.local"
networkPolicy:
  allowFromNamespaces:
    - app-test
  allowOutbound:
    - namespaceSelector:
        kubernetes.io/metadata.name: app-test
      ports:
        - protocol: TCP
          port: 8080
```

For HTTPS webhook targets signed by a private CA, mount the target CA and set `CHATSTAGE_TRUST`.

### 5. Open the screen with port-forward

With no ingress (or when `ingress.exposeScreen` is `false`), forward port `4700` to your workstation:

```sh
kubectl -n chatstage port-forward svc/chatstage 4700:4700
```

Open `http://127.0.0.1:4700` and sign in with the password from `chatstage-auth`. Sessions are stored as SHA-256 hashes in SQLite, expire after 12 wall-clock hours, and use `HttpOnly; SameSite=Strict`. Over forwarded plain `http://127.0.0.1:<port>`, the `Secure` attribute is omitted so browsers and HTTP clients send the cookie; over HTTPS (port `4743` or trusted `X-Forwarded-Proto: https`), `Secure` is always set. Same-origin checks remain active on login, logout, and state-changing control calls.

For automation scripts, pass the bearer key from `CHATSTAGE_CONTROL_KEY_FILE`:

```sh
curl --cacert chatstage-ca.pem -H "Authorization: Bearer <control-key>" \
  https://127.0.0.1:4743/_sim/health
```

### Optional: Expose behind an Ingress

To publish the Graph API through a TLS-terminating Ingress instead of cluster-internal HTTPS:

```sh
helm upgrade --install chatstage oci://ghcr.io/emresimseeek/charts/chatstage \
  --version 1.0.1 \
  --namespace chatstage \
  --set secrets.password.secretName=chatstage-auth \
  --set secrets.controlKey.secretName=chatstage-auth \
  --set config.enableHttps=false \
  --set config.publicUrl=https://chatstage.example.invalid \
  --set ingress.enabled=true \
  --set ingress.host=chatstage.example.invalid \
  --set ingress.exposeScreen=false \
  --set ingress.tls.secretName=chatstage-tls \
  --set ingress.tls.clusterIssuer=letsencrypt-prod
```

When `ingress.enabled` is `true` and `ingress.exposeScreen` is `false`, `CHATSTAGE_PUBLIC_GRAPH_ONLY=1` refuses `/`, `/ui/*`, and non-public `/_sim/*` paths with `404` on the public host while still serving Graph paths, signed `/_sim/media/*` links, and the OAuth dialog gate. Use `ingress.screenHost` for a dedicated screen hostname or `kubectl port-forward`.

### Updating and rolling back

SQLite runs in WAL mode with `PRAGMA user_version` schema versioning and refuses to open a database created by a newer schema version. Take an online backup before upgrading:

```sh
curl -X POST -H "Authorization: Bearer <control-key>" \
  -H "Content-Type: application/json" \
  -d '{"name":"before-upgrade.sqlite"}' \
  http://127.0.0.1:4700/_sim/backup
```

Copy the backup off the PVC with `kubectl cp` or take a volume snapshot.

Upgrade to a new chart version:

```sh
helm upgrade chatstage oci://ghcr.io/emresimseeek/charts/chatstage \
  --version <new-version> \
  --namespace chatstage \
  --reuse-values
```

Because the Deployment uses `strategy.type: Recreate`, the old pod drains cleanly on `SIGTERM` (within 10 seconds) before the new pod opens the database and runs pending migrations.

Roll back to a previous release revision:

```sh
helm history chatstage --namespace chatstage
helm rollback chatstage <revision> --namespace chatstage
```

If rolling back across a SQLite schema version change, restore the pre-upgrade backup before starting the older pod.
