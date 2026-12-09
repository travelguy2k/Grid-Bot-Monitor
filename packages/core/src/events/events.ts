import type { Candle } from '../types/index.js';

export type Importance = 'low' | 'medium' | 'high';
export type EventCategory = 'us_macro' | 'central_bank' | 'crypto' | 'manual';

export interface MarketEvent {
  id: string;
  name: string;
  /** Key into the curated explainer content, e.g. "us_cpi_yoy". */
  typeKey: string;
  category: EventCategory;
  region: string;
  /** Scheduled time, UTC ms. Displayed in the device's time zone. */
  at: number;
  importance: Importance;
  consensus: number | null;
  previous: number | null;
  actual: number | null;
  unit: string;
  relatedSymbols: string[] | 'all_crypto';
  sourceUrl: string;
  status: 'scheduled' | 'rescheduled' | 'cancelled' | 'released';
}

/** Pluggable calendar source. Sources are chosen in Phase 3 after a licence review. */
export interface EventSource {
  id: string;
  name: string;
  fetch(fromUtc: number, toUtc: number): Promise<MarketEvent[]>;
}

export interface ScheduledAlert {
  eventId: string;
  fireAt: number;
  leadMinutes: number;
}

export interface EventAlertPrefs {
  leadMinutes: number;
  secondLeadMinutes: number | null;
  minImportance: Importance;
  categories: EventCategory[];
  quietHours: { startHour: number; endHour: number } | null;
  perEvent: Record<string, { enabled: boolean; leadMinutes?: number }>;
}

const RANK: Record<Importance, number> = { low: 0, medium: 1, high: 2 };

/** Local hour of a UTC instant, given the device zone's offset function. */
function localHour(ts: number, offsetMs: (ts: number) => number): number {
  return new Date(ts + offsetMs(ts)).getUTCHours();
}

function inQuietHours(hour: number, q: { startHour: number; endHour: number }): boolean {
  return q.startHour <= q.endHour
    ? hour >= q.startHour && hour < q.endHour
    : hour >= q.startHour || hour < q.endHour;
}

/**
 * Alerts to schedule. Times are absolute UTC instants, so DST and time zones only matter for
 * quiet hours (checked in local time at the moment the alert would fire).
 */
export function scheduleAlerts(
  events: MarketEvent[],
  prefs: EventAlertPrefs,
  now: number,
  offsetMs: (ts: number) => number,
): ScheduledAlert[] {
  const out: ScheduledAlert[] = [];
  for (const e of events) {
    if (e.status === 'cancelled' || e.status === 'released') continue;
    const per = prefs.perEvent[e.id];
    if (per && !per.enabled) continue;
    if (!per && (RANK[e.importance] < RANK[prefs.minImportance] || !prefs.categories.includes(e.category)))
      continue;
    const leads = [per?.leadMinutes ?? prefs.leadMinutes];
    if (prefs.secondLeadMinutes !== null) leads.push(prefs.secondLeadMinutes);
    for (const lead of new Set(leads)) {
      const fireAt = e.at - lead * 60_000;
      if (fireAt <= now) continue;
      if (
        prefs.quietHours &&
        e.importance !== 'high' &&
        inQuietHours(localHour(fireAt, offsetMs), prefs.quietHours)
      )
        continue;
      out.push({ eventId: e.id, fireAt, leadMinutes: lead });
    }
  }
  return out.sort((a, b) => a.fireAt - b.fireAt);
}

export interface ScheduleDiff {
  add: ScheduledAlert[];
  cancel: ScheduledAlert[];
  /** Events whose time moved or that were cancelled, so the app can say so. */
  changedEvents: { eventId: string; change: 'rescheduled' | 'cancelled' }[];
}

/** Compare the old and new calendars and the alerts derived from them. */
export function diffSchedule(
  prevEvents: MarketEvent[],
  nextEvents: MarketEvent[],
  prevAlerts: ScheduledAlert[],
  nextAlerts: ScheduledAlert[],
): ScheduleDiff {
  const key = (a: ScheduledAlert) => `${a.eventId}@${a.fireAt}`;
  const prevKeys = new Set(prevAlerts.map(key));
  const nextKeys = new Set(nextAlerts.map(key));
  const nextById = new Map(nextEvents.map((e) => [e.id, e]));
  const changedEvents: ScheduleDiff['changedEvents'] = [];
  for (const p of prevEvents) {
    const n = nextById.get(p.id);
    if (!n || n.status === 'cancelled') changedEvents.push({ eventId: p.id, change: 'cancelled' });
    else if (n.at !== p.at) changedEvents.push({ eventId: p.id, change: 'rescheduled' });
  }
  return {
    add: nextAlerts.filter((a) => !prevKeys.has(key(a))),
    cancel: prevAlerts.filter((a) => !nextKeys.has(key(a))),
    changedEvents,
  };
}

// ------------------------------------------------------------------ historical reaction stats

export interface ReactionStats {
  samples: number;
  horizons: Record<'5m' | '15m' | '60m', { avgAbsPct: number; maxAbsPct: number }>;
  pctOver1At5m: number;
  /** Only when enough samples with consensus are available. */
  directionSplit: { beatUpPct: number; missUpPct: number; beatSamples: number; missSamples: number } | null;
  /** Candle precision actually used (older events only have coarse candles on Pionex). */
  precisionMinutes: number;
}

export const MIN_SAMPLES = 6;
export const MIN_SPLIT_SAMPLES = 4;

export interface ReleaseWithCandles {
  event: MarketEvent;
  /** Candles starting at or just before the release, oldest first. */
  candles: Candle[];
  candleMinutes: number;
}

function moveAfter(candles: Candle[], at: number, minutes: number): number | null {
  const startC = [...candles].reverse().find((c) => c.openTime <= at);
  if (!startC) return null;
  const end = at + minutes * 60_000;
  const endC = [...candles].reverse().find((c) => c.openTime < end);
  if (!endC || endC.openTime < startC.openTime) return null;
  return ((endC.close - startC.open) / startC.open) * 100;
}

export function reactionStats(releases: ReleaseWithCandles[], lastN = 12): ReactionStats | null {
  const recent = [...releases].sort((a, b) => b.event.at - a.event.at).slice(0, lastN);
  if (recent.length < MIN_SAMPLES) return null;
  const hz = { '5m': 5, '15m': 15, '60m': 60 } as const;
  const horizons = {} as ReactionStats['horizons'];
  for (const [k, m] of Object.entries(hz) as ['5m' | '15m' | '60m', number][]) {
    const moves = recent
      .map((r) => moveAfter(r.candles, r.event.at, m))
      .filter((x): x is number => x !== null)
      .map(Math.abs);
    horizons[k] = {
      avgAbsPct: moves.length ? moves.reduce((a, b) => a + b, 0) / moves.length : 0,
      maxAbsPct: moves.length ? Math.max(...moves) : 0,
    };
  }
  const m5 = recent.map((r) => moveAfter(r.candles, r.event.at, 5)).filter((x): x is number => x !== null);
  const pctOver1At5m = m5.length ? (m5.filter((x) => Math.abs(x) > 1).length / m5.length) * 100 : 0;

  const withC = recent.filter((r) => r.event.consensus !== null && r.event.actual !== null);
  const beat = withC.filter((r) => r.event.actual! > r.event.consensus!);
  const miss = withC.filter((r) => r.event.actual! < r.event.consensus!);
  const upShare = (rs: ReleaseWithCandles[]) => {
    const mv = rs.map((r) => moveAfter(r.candles, r.event.at, 15)).filter((x): x is number => x !== null);
    return mv.length ? (mv.filter((x) => x > 0).length / mv.length) * 100 : 0;
  };
  const directionSplit =
    beat.length >= MIN_SPLIT_SAMPLES && miss.length >= MIN_SPLIT_SAMPLES
      ? {
          beatUpPct: upShare(beat),
          missUpPct: upShare(miss),
          beatSamples: beat.length,
          missSamples: miss.length,
        }
      : null;
  return {
    samples: recent.length,
    horizons,
    pctOver1At5m,
    directionSplit,
    precisionMinutes: Math.max(...recent.map((r) => r.candleMinutes)),
  };
}

// ------------------------------------------------------------------ scenario guide

export interface ScenarioContent {
  typeKey: string;
  version: number;
  /** "Hotter / above expected → …" lines, curated and reviewed in the repo. */
  above: string;
  inLine: string;
  below: string;
}

export const NOT_A_PREDICTION = "Not a prediction. Markets don't always react as expected.";

export function scenarioLines(c: ScenarioContent, hasConsensus: boolean): string[] {
  if (!hasConsensus) return [NOT_A_PREDICTION];
  return [
    `Above expected → ${c.above}`,
    `In line → ${c.inLine}`,
    `Below expected → ${c.below}`,
    NOT_A_PREDICTION,
  ];
}

/** Which scenario applies once the actual result is out (for the follow-up notification). */
export function scenarioFor(actual: number, consensus: number, tolerance = 0): 'above' | 'in_line' | 'below' {
  if (actual > consensus + tolerance) return 'above';
  if (actual < consensus - tolerance) return 'below';
  return 'in_line';
}

export function preEventTitle(e: MarketEvent, leadMinutes: number): string {
  const imp =
    e.importance === 'high' ? 'High impact' : e.importance === 'medium' ? 'Medium impact' : 'Low impact';
  const when = leadMinutes >= 60 && leadMinutes % 60 === 0 ? `${leadMinutes / 60} h` : `${leadMinutes} min`;
  return `In ${when}: ${e.name} · ${imp}`;
}
