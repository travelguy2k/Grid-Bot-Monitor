import type { Timeframe } from '../types/index.js';

type Tf = Exclude<Timeframe, '1m'>;

/**
 * Stoch RSI alert rule: tell me when %K reaches overbought or oversold on these timeframes.
 * Alerts only; they never pause or resume anything.
 */
export interface StochAlertRule {
  enabled: boolean;
  timeframes: Tf[];
  overbought: number;
  oversold: number;
  /** true: alert only when every chosen timeframe is in the same zone at once. */
  requireAll: boolean;
}

export const DEFAULT_STOCH_ALERT: StochAlertRule = {
  enabled: true,
  timeframes: ['5m', '15m', '1h'],
  overbought: 80,
  oversold: 20,
  requireAll: false,
};

export type StochAlertZone = 'ob' | 'os' | 'mid';

export interface StochAlertState {
  zones: Partial<Record<Tf, { zone: StochAlertZone; openTime: number }>>;
  /** requireAll: the zone every timeframe shared at the last check (null when they didn't agree). */
  aligned: 'ob' | 'os' | null;
}

export const EMPTY_STOCH_ALERT_STATE: StochAlertState = { zones: {}, aligned: null };

export interface StochAlertEvent {
  zone: 'ob' | 'os';
  timeframes: Tf[];
  values: Partial<Record<Tf, number>>;
}

/** A closed-candle reading per timeframe. */
export type StochAlertReadings = Partial<Record<Tf, { k: number; openTime: number } | null>>;

export function stochAlertZone(
  k: number,
  rule: Pick<StochAlertRule, 'overbought' | 'oversold'>,
): StochAlertZone {
  return k >= rule.overbought ? 'ob' : k <= rule.oversold ? 'os' : 'mid';
}

/**
 * Feed closed-candle readings; returns the alerts to send and the new state.
 * An alert fires when %K *enters* a zone (the first reading GridWatch sees only sets the baseline),
 * so a timeframe that stays overbought for an hour alerts once, not every candle.
 */
export function checkStochAlert(
  rule: StochAlertRule,
  readings: StochAlertReadings,
  state: StochAlertState,
): { events: StochAlertEvent[]; state: StochAlertState } {
  if (!rule.enabled || rule.timeframes.length === 0) return { events: [], state };
  const zones = { ...state.zones };
  const events: StochAlertEvent[] = [];
  const entered: { tf: Tf; zone: 'ob' | 'os'; k: number }[] = [];
  for (const tf of rule.timeframes) {
    const r = readings[tf];
    if (!r) continue;
    const prev = zones[tf];
    if (prev && r.openTime <= prev.openTime) continue; // same candle as last time
    const zone = stochAlertZone(r.k, rule);
    if (prev && prev.zone !== zone && zone !== 'mid') entered.push({ tf, zone, k: r.k });
    zones[tf] = { zone, openTime: r.openTime };
  }

  let aligned = state.aligned;
  if (rule.requireAll) {
    const all = rule.timeframes.map((tf) => zones[tf]?.zone);
    const z = all.every((x) => x === 'ob') ? 'ob' : all.every((x) => x === 'os') ? 'os' : null;
    if (z && z !== state.aligned && Object.keys(state.zones).length > 0) {
      const values: Partial<Record<Tf, number>> = {};
      for (const tf of rule.timeframes) {
        const r = readings[tf];
        if (r) values[tf] = r.k;
      }
      events.push({ zone: z, timeframes: [...rule.timeframes], values });
    }
    aligned = z;
  } else {
    for (const zone of ['ob', 'os'] as const) {
      const hits = entered.filter((e) => e.zone === zone);
      if (hits.length)
        events.push({
          zone,
          timeframes: hits.map((h) => h.tf),
          values: Object.fromEntries(hits.map((h) => [h.tf, h.k])),
        });
    }
  }
  return { events, state: { zones, aligned } };
}

/** "XRP 15m Stoch RSI overbought (86)" style title. */
export function describeStochAlert(short: string, e: StochAlertEvent): { title: string; body: string } {
  const what = e.zone === 'ob' ? 'overbought' : 'oversold';
  const vals = e.timeframes.map((tf) => `${tf} ${Math.round(e.values[tf] ?? 0)}`).join(' · ');
  return {
    title: `${short} Stoch RSI ${what} (${e.timeframes.join('/')})`,
    body: `${vals}. GridWatch doesn't act on this; pause or resume in Pionex if you want to.`,
  };
}
