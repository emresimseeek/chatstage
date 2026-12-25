# Connecting an application

Point your application's Graph API base URL at `chatstage` instead of Meta. Nothing in `chatstage` contacts Meta unless you explicitly configure an outbound allowlist or trigger a webhook to your own application.

## Using the Connect dialog

Open the screen (`http://127.0.0.1:4700/` locally) and select **Connect** in the left rail (or go directly to `#/connect/whatsapp`, `#/connect/messenger`, or `#/connect/instagram`).

1. **Choose a channel** on the left: WhatsApp, Messenger, or Instagram. Each row shows whether it is connected, the time of the last delivery, or a failing status.
2. **Step 1 — Enter these in your application.** Copy the credentials in Meta's naming order (use **Copy all** for `Name: value` lines, or the eye toggle to reveal secrets):
   - WhatsApp: `Phone number ID`, `WhatsApp Business Account ID`, `Access token`, `App secret`, `App ID`
   - Messenger: `Page ID`, `Page access token`, `App secret`, `App ID`
   - Instagram: `Instagram account ID`, `Access token`, `App secret`, `App ID`
   - **Graph API address** (and **Graph API (HTTP)** when the server also listens on plain HTTP locally so you can skip TLS setup for a first try)
   - **Certificate (CA)** download row when HTTPS uses the generated local CA
   - If a channel has more than one number, page, or account, pick it from the **Account** dropdown above step 1.
3. **Step 2 — Paste the two values your application gives you.** Enter your **Callback URL** and **Verify token**. Reachability is checked automatically while typing. Click **Connect** (or **Save** when already connected).
4. After connecting, use **Send a test message** to send a message as the first sample customer and verify that the webhook arrives. Use **Disconnect** (with confirmation) to stop webhook deliveries for that channel.

## Without the screen (`curl`)

In `server` mode, pass `-H "Authorization: Bearer <control-key>"` (or a login session cookie).

1. Read connection values, Graph URLs, and current status:

   ```sh
   curl http://127.0.0.1:4700/_sim/connect
   ```

2. Check that your callback URL is reachable:

   ```sh
   curl -X POST http://127.0.0.1:4700/_sim/connect/whatsapp/check \
     -H 'Content-Type: application/json' \
     -d '{"callback_url":"http://127.0.0.1:3000/webhooks/whatsapp"}'
   ```

3. Verify the `hub.challenge` handshake and subscribe all channel fields:

   ```sh
   curl -X POST http://127.0.0.1:4700/_sim/connect/whatsapp \
     -H 'Content-Type: application/json' \
     -d '{"callback_url":"http://127.0.0.1:3000/webhooks/whatsapp","verify_token":"my-verify-token"}'
   ```

To disconnect a channel, send `DELETE /_sim/connect/<channel>`.

## Addresses

| Service | Local default | Server mode |
| --- | --- | --- |
| Browser screen | `http://127.0.0.1:4700/` | `CHATSTAGE_SCREEN_HOST` or port-forward |
| Graph API (HTTP) | `http://127.0.0.1:4700` | `http://<host>:4700` (behind TLS ingress) |
| Graph API (HTTPS) | `https://127.0.0.1:4743` | Terminated by ingress (`CHATSTAGE_PUBLIC_URL`) |
| Control API | `http://127.0.0.1:4700/_sim/*` | Login session cookie or `Authorization: Bearer <control-key>` |
| Health probes | `GET /_sim/health` | `GET /healthz`, `GET /readyz` |

Version prefixes from `v20.0` through the compiled specification version (`v27.0`) are accepted, and unversioned paths use the latest version.

## TLS certificate (`local` mode)

In `local` mode, `chatstage` generates a test CA certificate at `data/ca.pem` (override with `CHATSTAGE_CA_OUT`, downloadable at `/ca.pem`). For HTTPS calls, trust the CA in your application runtime:

```sh
NODE_EXTRA_CA_CERTS=data/ca.pem node your-app.mjs
curl --cacert data/ca.pem https://127.0.0.1:4743/v27.0/me
```

For HTTPS webhook receivers signed by a custom local CA, pass the CA file path via `CHATSTAGE_TRUST`.

## Outbound rules and media links

- Every outbound webhook POST includes `X-Hub-Signature-256: sha256=<hex>` computed with HMAC-SHA256 using the app secret over the exact UTF-8 body.
- In `server` mode, outbound requests require HTTPS and block private, loopback, link-local, metadata, and multicast IP addresses after DNS resolution. To allow an internal or plain-HTTP receiver, list exact hostnames or `*.suffix` patterns in `CHATSTAGE_OUTBOUND_HOSTS`.
- In `local` mode, media assets are served at `/_sim/media/<id>`. In `server` mode, outward media URLs are signed automatically for 7 days (`?exp=<unix>&sig=<hmac>`); call `POST /_sim/media/<id>/sign` only if you need a custom TTL.
- In `server` mode, secrets persist across restarts and `POST /_sim/reset`; rotate them from **Settings → Server settings** or `POST /_sim/secrets/renew`.
- Browser WebRTC voice calls connect directly between the simulator screen and your application. For restrictive networks, provide STUN/TURN servers via `CHATSTAGE_ICE_SERVERS` (see [`examples/call-peer`](../examples/call-peer/README.md)).
