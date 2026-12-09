/**
 * App-wide constants. The product name is a placeholder: change it here only.
 */
export const APP_NAME = 'GridWatch';

export const PIONEX_REST_BASE = 'https://api.pionex.com';
export const PIONEX_WS_PUBLIC = 'wss://ws.pionex.com/wsPub';
export const PIONEX_WS_PRIVATE = 'wss://ws.pionex.com/ws';

/** Hosts the app may contact (besides the user-configured push service). Used by the CSP and the privacy test. */
export const PIONEX_HOSTS = ['api.pionex.com', 'ws.pionex.com'] as const;

/** Pionex rejects timestamps more than 20 s away from server time. */
export const PIONEX_RECV_WINDOW_MS = 20_000;

/** Pionex budget is 10 req/s per IP and per account. Stay well under it. */
export const PIONEX_MAX_REQ_PER_SEC = 5;

export const DEFAULTS = {
  autoLockMinutes: 15,
  stepUpWindowMinutes: 10,
  capabilityRecheckHours: 6,
  spike: { pct5m: 2, pct15m: 4 },
  cooldownMinutes: { suddenMove: 15, other: 30 },
  stochRsi: { rsiLength: 14, stochLength: 14, kSmoothing: 3, dSmoothing: 3, overbought: 80, oversold: 20 },
  antiWickHoldMs: 30_000,
  aprEarlyEstimateMinutes: 60,
  quickPauseUndoMs: 5_000,
  eventLeadMinutes: 5,
  staleAfterMs: 30_000,
  widgetStaleAfterMs: 30 * 60_000,
} as const;

/** Feature flags, so v2 features can be added without refactoring. All v2 flags are off in v1. */
export interface FeatureFlags {
  pushService: boolean;
  eventAlerts: boolean;
  conditionalPause: boolean;
  aiAnalysis: boolean;
  volatilityForecast: boolean;
}

export const DEFAULT_FLAGS: FeatureFlags = {
  pushService: false,
  eventAlerts: false,
  conditionalPause: false,
  aiAnalysis: false,
  volatilityForecast: false,
};
