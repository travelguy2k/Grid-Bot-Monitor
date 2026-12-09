# Privacy

GridWatch is built so that the person hosting it **cannot** see your Pionex API key, balances,
bots, positions, fills or actions. This page lists everything that leaves your device.

## What leaves your device

| Where it goes                                                  | What                                                                                                                                                                                                           | When                                        |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Pionex (`api.pionex.com`, `ws.pionex.com`)                     | Signed requests with your API key (never the secret), market-data requests                                                                                                                                     | Whenever the app or its background job runs |
| The optional price-alert service (off by default)              | A push endpoint plus public-market rules: symbol + thresholds, or symbol + price level + direction, or symbol + timeframe + Stoch RSI rule, or event categories + importance + lead times (+ optional symbols) | Only if you turn it on in Settings          |
| Your own relay on `127.0.0.1` (optional, browser version only) | The same signed requests as above, forwarded to Pionex                                                                                                                                                         | Only if you start it yourself               |

Nothing else. No analytics, no crash reporting, no third-party scripts, no fonts from Google.

## What the price-alert service never receives

Your key, balances, bots, grid levels, positions, PnL or anything about your account. Alerts it
sends contain only public information (symbol, % move, price). It can never pause or resume a bot.
It keeps no IP addresses in logs, and a registration expires after 30 days without a refresh.

## What stays on your device

Your encrypted API secret, settings, snapshots, daily stats, audit log, alert history and resume
triggers. "Delete all data" in Settings wipes them. Backups are encrypted files you move yourself;
they never pass through any server.

## The honest caveat

Whoever serves the app's code could, in theory, ship code that behaves differently. Mitigations:
the code is open source, native builds are signed, build hashes are published, and you can
self-host. Use a key without Withdraw (Pionex's API has no withdrawals for normal keys) and
without spot Trade permission.
