# UI gaps and contract notes

Notes recorded while building `ui/` against `docs/contracts.md` and `src/control/index.ts`.

## Raw webhook and Graph request per message

- `docs/contracts.md` defines the message shape returned by `GET /_sim/<channel>/chats/{business}/{contact}/messages` without `raw_webhook` or `graph_request` fields.
- The inspector panel reads `message.raw_webhook` and `message.graph_request` when a module includes them, and otherwise matches the most recent entry in `GET /_sim/webhooks` containing the message `id` alongside the full message JSON returned by the control API.
- If exact per-message Graph request capture is needed in every channel, the engine or chat modules can add optional `graph_request` and `raw_webhook` fields to the control message payload.

## Paging direction for infinite scroll upwards

- `docs/contracts.md` says lists answer `{ "data": [...], "next": "<cursor>" | null }`, newest first, with `limit` at most 100.
- The phone view sends `limit=30` and passes `cursor=<next>` when scrolling up for older messages. If a module expects a different query parameter name (`after` or `before`), it should alias `cursor` or document it in `docs/contracts.md`.

## Calling SDP renegotiation / ICE mode

- Meta's Calling API documentation (`reference/docs/business-messaging/whatsapp/calling/reference.md`) expects complete RFC 8866 SDPs without trickle ICE.
- `ui/lib/webrtc.js` waits for `iceGatheringState === 'complete'` (with a 4-second fallback if a host interface hangs during gathering) before sending SDP through `/_sim/calling/calls` or `/_sim/calling/calls/{id}/answer`.
- Local loopback calls work without external STUN/TURN servers (`iceServers: []`); if a product runs on a separate host, STUN configuration may need to be supplied by the server.

## Business and Ads views

- `Business` and `Ads` navigation entries render honest "not ready" placeholder views as requested until the corresponding modules and screen designs are wired.

## Control API errors

- `docs/contracts.md` specifies `{ "error": { "code": "<word>", "message": "..." } }`, while built-in `src/control/index.ts` errors sometimes omit `code`. The UI handles both shapes safely.
