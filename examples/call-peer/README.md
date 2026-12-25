# call-peer example

A dependency-free local stand-in for a product that integrates with the WhatsApp Business Calling API through `chatstage`.

- `server.mjs` listens on loopback (`127.0.0.1:4800` by default), handles Meta's `hub.challenge` webhook verification, verifies `X-Hub-Signature-256`, pushes incoming `calls` webhooks to the browser via Server-Sent Events, and proxies Graph API calls (`/{phone}/calls`, `/{phone}/call_permissions`, `/{phone}/settings`) to `chatstage`.
- `index.html` opens a WebRTC `RTCPeerConnection` with complete ICE gathering (no trickle), synthesizes a 440 Hz tone via Web Audio API, answers incoming customer calls (`pre_accept` / `accept`), and places outbound business-initiated calls (`connect`).

## Run

```bash
CHATSTAGE_URL=http://127.0.0.1:4700 \
PORT=4800 \
node examples/call-peer/server.mjs
```

Open `http://127.0.0.1:4800` in a browser on this machine. No runtime packages are required.
