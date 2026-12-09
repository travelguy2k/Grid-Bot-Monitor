# Personal relay (optional, your own computer only)

Pionex blocks browser pages from its API and price feed. The Android and Mac apps talk to Pionex
directly and don't need this. The relay exists only so you can run the **browser version** of
GridWatch against your real key on your own machine during development or self-hosting.

- Listens on `127.0.0.1` only, so other devices can't reach it.
- Forwards only the requests on GridWatch's allowlist (read-only GETs plus futures-grid
  pause/resume and their dry-runs). Anything else gets `403`.
- Requests are signed in the browser. The relay never sees your API secret.
- Streams public trades as Server-Sent Events at `/stream?symbol=XRP_USDT_PERP`.
- Allows exactly one browser origin (default `http://localhost:5173`).
- Logs nothing about your requests or responses.

```sh
node tools/personal-relay/relay.mjs              # or: pnpm relay
node tools/personal-relay/relay.mjs --port 8788 --origin http://localhost:5173
```

Never run this on a public server: whoever runs a relay can see the responses that pass through it.
