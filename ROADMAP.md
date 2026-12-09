# Roadmap (v2.0+)

Not built in v1. `core` keeps clean, serialisable summaries and feature flags
(`packages/core/src/config.ts`) so these can be added without refactoring.

- **AI analysis with your own Anthropic or OpenAI key**, stored and called only on your device:
  weekly plain-English review of pause performance with suggested tweaks; a plain-English rule
  builder that outputs a structured rule for you to confirm; "ask your data" Q&A; post-event
  recaps. The AI never pauses or resumes anything, and the app shows exactly what would be sent first.
- **Volatility forecast:** expected move next hour per symbol (GARCH, Chronos/TimesFM), adaptive
  Quick Pause offsets, and a "grid range narrow vs expected volatility" warning.
- **Conditional pause** using Pionex's native pause-at-price (`mode: conditional`).
- "Did pausing help?" counterfactual report and Quick Pause backtester.
- Scheduled pauses around events.
- BTC-lead alerts; cross-exchange wick check.
- Rule-based auto-pause with guardrails.
- Grid fill heatmap and range-drift warning.
- Liquidation stress slider.
- TradingView webhook → "Open & pause" alerts.
- Pause journal, Pixel Watch / Galaxy Watch tile, daily summary.
