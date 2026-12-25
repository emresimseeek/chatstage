# Security

## Reporting a vulnerability

Please do not open a public issue. Private vulnerability reporting is enabled on this repository: use **Report a vulnerability** on the [Security tab](https://github.com/emresimseeek/chatstage/security/advisories/new) to open a private report.

Include the version or commit SHA, steps to reproduce, and impact. Use made-up data and remove tokens, keys, and passwords.

## Supported versions

Fixes go into the latest release. Update before reporting if you can.

## Running chatstage safely

- Use `CHATSTAGE_MODE=server` for any non-loopback or long-running deployment.
- Mount `CHATSTAGE_PASSWORD_FILE` and (if needed) `CHATSTAGE_CONTROL_KEY_FILE` from a secrets store; each must be at least 16 characters.
- Run behind TLS termination with `CHATSTAGE_PUBLIC_URL` set to the public `https://` URL, and set `CHATSTAGE_PUBLIC_GRAPH_ONLY=1` so the screen and control API are not exposed on the public Graph host.
- Restrict `CHATSTAGE_TRUSTED_PROXIES` and `CHATSTAGE_OUTBOUND_HOSTS` to the smallest set needed.
- Keep regular SQLite backups via `POST /_sim/backup` and run the container as a non-root user with a read-only root filesystem (as in `deploy/chart`).
- Keep it updated to the latest release.
