# Install

`chatstage` runs with Docker, Node.js 26, or Kubernetes (Helm). For every `CHATSTAGE_*` setting and default, see [configuration.md](configuration.md).

## Docker

One command (no clone and no Node.js needed):

```sh
docker run --rm -p 127.0.0.1:4700:4700 -p 127.0.0.1:4743:4743 -v chatstage-data:/data ghcr.io/emresimseeek/chatstage:1.1.0
```

You see three lines at the end of the log: the screen address (`http://127.0.0.1:4700`), the API address (HTTP `4700` and HTTPS `4743`), and the CA address (`http://127.0.0.1:4700/ca.pem`).

Next: open `http://127.0.0.1:4700`. To use HTTPS from your app, download the CA: `curl -fsSL http://127.0.0.1:4700/ca.pem -o ca.pem` and set `NODE_EXTRA_CA_CERTS=ca.pem`.

With Compose, `docker compose up` runs the published image; `docker compose -f compose.dev.yml up` mounts this source directory.

## Node.js

Requires Node.js 26 (see `.nvmrc`). No package install is needed.

```sh
git clone https://github.com/emresimseeek/chatstage.git && cd chatstage && npm start
```

You see the same three address lines. Data, SQLite, and `ca.pem` live in `./data` (override with `CHATSTAGE_DATA`).

Next: open `http://127.0.0.1:4700` or point your application at `http://127.0.0.1:4700` / `https://127.0.0.1:4743`.

## Kubernetes (Helm)

One command, no pre-created Secret required:

```sh
helm install chatstage oci://ghcr.io/emresimseeek/charts/chatstage --version 1.1.0 --namespace chatstage --create-namespace
```

If your application lives in another namespace, pass it in one place so `outboundHosts` and NetworkPolicy rules are derived automatically:

```sh
helm install chatstage oci://ghcr.io/emresimseeek/charts/chatstage --version 1.1.0 --namespace chatstage --create-namespace \
  --set application.namespace=app-test --set application.service=app --set application.port=8080
```

Without `application`, an application in the same namespace works out of the box. To use an existing Secret instead of auto-generated files, set `secrets.password.secretName` (and optionally `secrets.controlKey.secretName`).

Helm prints the ready commands for this release:

1. **Read the password:** `kubectl -n chatstage exec deploy/chatstage -- cat /data/password` (generated once with mode `0600` on first start; never logged).
2. **Open the screen:** `kubectl -n chatstage port-forward svc/chatstage 4700:4700` and open `http://127.0.0.1:4700`.
3. **Connect your app:** use the printed `Application URL` (`https://chatstage.chatstage.svc:4743` by default). Fetch the public CA without `kubectl exec`: `curl -fsSL http://chatstage.chatstage.svc:4700/ca.pem`.

For TLS-terminating Ingress, set `ingress.enabled=true`, `ingress.host`, `config.enableHttps=false`, and `config.publicUrl`. See [configuration.md](configuration.md) for `CHATSTAGE_PUBLIC_GRAPH_ONLY`, `CHATSTAGE_SCREEN_HOST`, and `CHATSTAGE_TRUST`.

## Upgrade and backup

Take an online SQLite backup before upgrading:

```sh
curl -X POST -H "Authorization: Bearer <control-key>" -H "Content-Type: application/json" \
  -d '{"name":"before-upgrade.sqlite"}' http://127.0.0.1:4700/_sim/backup
```

Upgrade in place (the chart uses `strategy.type: Recreate` so SQLite drains cleanly before the new pod starts):

```sh
helm upgrade chatstage oci://ghcr.io/emresimseeek/charts/chatstage --version <new-version> --namespace chatstage --reuse-values
```

Roll back with `helm rollback chatstage <revision> --namespace chatstage`. If a schema version changed, restore the pre-upgrade backup before starting the older pod.
