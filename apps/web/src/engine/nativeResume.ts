import {
  StochConditionTracker,
  TIMEFRAME_MS,
  WATCH_GAP_MS,
  stochRsiSeries,
  type AuditEntry,
  type BotDetail,
  type Candle,
  type Levels,
  type ResumePlan,
  type StochObservation,
  type StochRsiSettings,
  type StochTriggerConfig,
  type Timeframe,
} from '@gridwatch/core';
import type { Settings } from './settings';

export type NativePlanStatus = 'watching' | 'asking' | 'firing' | 'resumed' | 'failed' | 'stopped';
export type NativeOutcomeKind = 'resumed' | 'failed' | 'asking' | 'ended' | 'unconfirmed';

/** One device-watched plan serialized to Android's ResumePlanStore via syncResumePlans. */
export interface NativeResumePlanPayload {
  planId: string;
  botId: string;
  symbol: string;
  shortName: string;
  plan: ResumePlan;
  pausedAt: number;
  stochSettings: StochRsiSettings;
  levels: Levels;
  coinMargined: boolean;
}

/** Per-plan status reported back by Android's readResumeState. */
export interface NativePlanSnapshot {
  planId: string;
  botId: string;
  status: NativePlanStatus;
  note: string | null;
  lastWatchedAt: number;
}

/** One unacknowledged background event reported by Android's readResumeState. */
export interface NativeResumeOutcome {
  id: string;
  planId: string;
  botId: string;
  symbol: string;
  ts: number;
  kind: NativeOutcomeKind;
  reason: string;
  price: number | null;
}

/** Parsed payload of GridWatchNativePlugin.readResumeState(). */
export interface NativeResumeState {
  plans: NativePlanSnapshot[];
  outcomes: NativeResumeOutcome[];
  serviceRunning: boolean;
}

export interface StoredPlanEntry {
  plan: ResumePlan;
  pausedAt: number;
}

export interface NativeOutcomeActivity {
  kind: 'resume' | 'info';
  symbol: string;
  text: string;
}

export interface NativePlanStatusOverlay {
  botId: string;
  planId: string;
  status: 'asking' | 'failed';
  note: string;
}

export interface NativeOutcomesResult {
  /** All outcome IDs seen (including already-applied ones) so native can discard them after save. */
  ackIds: string[];
  /** Updated bounded list of applied outcome IDs to persist before acknowledging. */
  nextAppliedIds: string[];
  /** Updated plansStore with resumed/ended plans removed when planId matches. */
  nextPlansStore: Record<string, StoredPlanEntry>;
  /** True when nextPlansStore differs from the input plansStore. */
  plansChanged: boolean;
  /** Bot IDs whose plan finished on native (suppresses duplicate state_changed alerts on next poll). */
  finishedBotIds: string[];
  /** Plan IDs removed because of resumed/ended outcomes. */
  removedPlanIds: string[];
  /** Plan UI status transitions for asking / failed / unconfirmed outcomes. */
  planOverlays: NativePlanStatusOverlay[];
  /** Activity entries to record (resumed / ended). */
  activities: NativeOutcomeActivity[];
  /** Audit entries to persist (resumed / ended, executor: 'phone-service'). */
  audits: AuditEntry[];
}

const VALID_PLAN_STATUSES = new Set<NativePlanStatus>([
  'watching',
  'asking',
  'firing',
  'resumed',
  'failed',
  'stopped',
]);

const VALID_OUTCOME_KINDS = new Set<NativeOutcomeKind>([
  'resumed',
  'failed',
  'asking',
  'ended',
  'unconfirmed',
]);

const MAX_APPLIED_OUTCOME_IDS = 200;

/** True when a resume plan needs device-side watching (everything except a plain Pionex-executed price trigger). */
export function isDeviceWatchedPlan(plan: Pick<ResumePlan, 'price' | 'stoch' | 'timer'>): boolean {
  return !(plan.price?.executor === 'pionex' && !plan.stoch && !plan.timer);
}

/**
 * Builds the full set of device-watched plans to sync to the Android background service.
 * Skips Pionex-only price triggers, bots that are running or canceled, and plans already finished locally.
 */
export function buildNativeSyncPlans(
  plansStore: Record<string, StoredPlanEntry>,
  bots: Record<string, { detail: BotDetail; plan?: { status: string } | null }>,
  settings: Pick<Settings, 'stoch' | 'stochPerSymbol'>,
  shortNameFn: (symbol: string) => string,
): NativeResumePlanPayload[] {
  const out: NativeResumePlanPayload[] = [];
  const levels: Levels = {
    overbought: settings.stoch.overbought,
    oversold: settings.stoch.oversold,
  };
  for (const [botId, entry] of Object.entries(plansStore)) {
    if (!isDeviceWatchedPlan(entry.plan)) continue;
    const bot = bots[botId];
    if (
      !bot ||
      bot.detail.kind !== 'futures_grid' ||
      bot.detail.status === 'running' ||
      bot.detail.status === 'canceled'
    )
      continue;
    if (bot.plan?.status === 'fired') continue;
    const symbol = bot.detail.symbol;
    const stochSettings: StochRsiSettings = {
      ...settings.stoch,
      ...(settings.stochPerSymbol[symbol] ?? {}),
    };
    out.push({
      planId: entry.plan.id,
      botId,
      symbol,
      shortName: shortNameFn(symbol),
      plan: entry.plan,
      pausedAt: entry.pausedAt,
      stochSettings,
      levels: { ...levels },
      coinMargined: bot.detail.coinMargined,
    });
  }
  return out;
}

/** Parses readResumeState()'s json field (accepts either a JSON string or an already-parsed object). */
export function parseNativeResumeState(raw: unknown): NativeResumeState | null {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return { plans: [], outcomes: [], serviceRunning: false };
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;

  const plans: NativePlanSnapshot[] = [];
  if (Array.isArray(rec.plans)) {
    for (const item of rec.plans) {
      if (!item || typeof item !== 'object') continue;
      const p = item as Record<string, unknown>;
      const planId = typeof p.planId === 'string' ? p.planId : '';
      const botId = typeof p.botId === 'string' ? p.botId : '';
      const rawStatus = typeof p.status === 'string' ? (p.status as NativePlanStatus) : 'watching';
      if (!planId || !botId || !VALID_PLAN_STATUSES.has(rawStatus)) continue;
      const note = typeof p.note === 'string' && p.note.length > 0 ? p.note : null;
      const lastWatchedAt =
        typeof p.lastWatchedAt === 'number' && Number.isFinite(p.lastWatchedAt) ? p.lastWatchedAt : 0;
      plans.push({ planId, botId, status: rawStatus, note, lastWatchedAt });
    }
  }

  const outcomes: NativeResumeOutcome[] = [];
  if (Array.isArray(rec.outcomes)) {
    for (const item of rec.outcomes) {
      if (!item || typeof item !== 'object') continue;
      const o = item as Record<string, unknown>;
      const id = typeof o.id === 'string' ? o.id : '';
      const planId = typeof o.planId === 'string' ? o.planId : '';
      const botId = typeof o.botId === 'string' ? o.botId : '';
      const symbol = typeof o.symbol === 'string' ? o.symbol : '';
      const kind = typeof o.kind === 'string' ? (o.kind as NativeOutcomeKind) : null;
      if (!id || !planId || !botId || !kind || !VALID_OUTCOME_KINDS.has(kind)) continue;
      const ts = typeof o.ts === 'number' && Number.isFinite(o.ts) ? o.ts : 0;
      const reason = typeof o.reason === 'string' ? o.reason : '';
      const price = typeof o.price === 'number' && Number.isFinite(o.price) ? o.price : null;
      outcomes.push({ id, planId, botId, symbol, ts, kind, reason, price });
    }
  }

  return {
    plans,
    outcomes,
    serviceRunning: Boolean(rec.serviceRunning),
  };
}

export function nativePlanFor(state: NativeResumeState | null, planId: string): NativePlanSnapshot | null {
  if (!state) return null;
  return state.plans.find((p) => p.planId === planId) ?? null;
}

/**
 * True when Android's foreground service is running and has watched this plan within WATCH_GAP_MS (90 s).
 * While healthy, the phone service owns firing this plan.
 */
export function isNativeWatcherHealthy(
  state: NativeResumeState | null,
  planId: string,
  now: number,
): boolean {
  if (!state || !state.serviceRunning) return false;
  const p = nativePlanFor(state, planId);
  if (!p || p.lastWatchedAt <= 0) return false;
  return now - p.lastWatchedAt <= WATCH_GAP_MS;
}

/**
 * True when web tick() must not evaluate or fire this plan because Android's service is healthy or
 * already firing it.
 */
export function shouldWebTickSkipPlan(
  state: NativeResumeState | null,
  planId: string,
  now: number,
): boolean {
  if (isNativeWatcherHealthy(state, planId, now)) return true;
  return nativePlanFor(state, planId)?.status === 'firing';
}

/**
 * Combines the web view's lastWatchedAt with the native watcher's lastWatchedAt for a plan, so
 * opening the app after the phone service was watching does not look like an unwatched gap.
 */
export function effectivePlanLastWatchedAt(
  appLastWatchedAt: number | null,
  state: NativeResumeState | null,
  planId: string,
): number | null {
  const nativeAt = nativePlanFor(state, planId)?.lastWatchedAt ?? 0;
  const appAt = appLastWatchedAt ?? 0;
  const best = Math.max(appAt, nativeAt);
  return best > 0 ? best : null;
}

/**
 * True when there is at least one actively watched plan and either the Android service is not
 * running or native lacks one of those plans.
 */
export function needsNativeResync(
  state: NativeResumeState | null,
  expectedWatching: readonly NativeResumePlanPayload[],
): boolean {
  if (!state || expectedWatching.length === 0) return false;
  if (!state.serviceRunning) return true;
  return expectedWatching.some((p) => !nativePlanFor(state, p.planId));
}

/**
 * Pure, idempotent application of unacknowledged Android background resume outcomes.
 * Applying the same outcomes twice with the persisted `nextAppliedIds` produces no duplicate
 * activity, audit, or plan mutations, while still returning `ackIds` so native can clean up.
 */
export function applyNativeOutcomes(opts: {
  outcomes: readonly NativeResumeOutcome[];
  plansStore: Record<string, StoredPlanEntry>;
  appliedOutcomeIds: readonly string[];
  locallyFinishedPlanIds?: ReadonlySet<string>;
  now: number;
  makeId: () => string;
}): NativeOutcomesResult {
  const seen = new Set(opts.appliedOutcomeIds);
  const nextApplied = [...opts.appliedOutcomeIds];
  const nextPlansStore: Record<string, StoredPlanEntry> = { ...opts.plansStore };
  const ackIds: string[] = [];
  const finishedBotIds: string[] = [];
  const removedPlanIds: string[] = [];
  const planOverlays: NativePlanStatusOverlay[] = [];
  const activities: NativeOutcomeActivity[] = [];
  const audits: AuditEntry[] = [];
  let plansChanged = false;

  for (const o of opts.outcomes) {
    ackIds.push(o.id);
    if (seen.has(o.id)) continue;
    seen.add(o.id);
    nextApplied.push(o.id);

    // If this web session already finished the same plan via finishResumeClaim, ack silently.
    if (opts.locallyFinishedPlanIds?.has(o.planId)) continue;

    switch (o.kind) {
      case 'resumed':
        activities.push({
          kind: 'resume',
          symbol: o.symbol,
          text: o.reason ? `Resumed in background: ${o.reason}` : 'Resumed in background',
        });
        audits.push({
          id: opts.makeId(),
          ts: o.ts || opts.now,
          botId: o.botId,
          symbol: o.symbol,
          action: 'trigger_fired',
          priceAtAction: o.price,
          detail: { executor: 'phone-service', reason: o.reason || null },
          result: 'ok',
        });
        finishedBotIds.push(o.botId);
        removedPlanIds.push(o.planId);
        if (nextPlansStore[o.botId]?.plan.id === o.planId) {
          delete nextPlansStore[o.botId];
          plansChanged = true;
        }
        break;
      case 'ended':
        activities.push({
          kind: 'info',
          symbol: o.symbol,
          text: o.reason ? `Background watch ended: ${o.reason}` : 'Background watch ended',
        });
        audits.push({
          id: opts.makeId(),
          ts: o.ts || opts.now,
          botId: o.botId,
          symbol: o.symbol,
          action: 'trigger_fired',
          priceAtAction: o.price,
          detail: { executor: 'phone-service', outcome: 'ended', reason: o.reason || null },
          result: 'ok',
        });
        finishedBotIds.push(o.botId);
        removedPlanIds.push(o.planId);
        if (nextPlansStore[o.botId]?.plan.id === o.planId) {
          delete nextPlansStore[o.botId];
          plansChanged = true;
        }
        break;
      case 'asking':
        planOverlays.push({
          botId: o.botId,
          planId: o.planId,
          status: 'asking',
          note: o.reason || 'Resume now?',
        });
        break;
      case 'failed':
        planOverlays.push({
          botId: o.botId,
          planId: o.planId,
          status: 'failed',
          note: o.reason || 'Background resume failed',
        });
        break;
      case 'unconfirmed':
        planOverlays.push({
          botId: o.botId,
          planId: o.planId,
          status: 'failed',
          note: o.reason || 'Resume unconfirmed — check the bot in Pionex',
        });
        break;
    }
  }

  return {
    ackIds,
    nextAppliedIds: nextApplied.slice(-MAX_APPLIED_OUTCOME_IDS),
    nextPlansStore,
    plansChanged,
    finishedBotIds,
    removedPlanIds,
    planOverlays,
    activities,
    audits,
  };
}

type StochTimeframe = Exclude<Timeframe, '1m'>;

/**
 * Replays closed Stoch RSI candles across an unwatched gap (gapFrom, gapTo] in chronological close
 * order so late Stoch triggers ask instead of auto-resuming.
 * When `seedBaseline` is true (a tracker freshly restored on boot), primes each timeframe with the
 * last closed candle at or before `gapFrom` before replaying gap candles.
 */
export function checkStochDuringGap(
  tracker: StochConditionTracker,
  config: StochTriggerConfig,
  levels: Levels,
  candlesByTf: Partial<Record<StochTimeframe, Candle[]>>,
  stochSettings: StochRsiSettings,
  gapFrom: number,
  gapTo: number,
  seedBaseline: boolean,
): boolean {
  if (tracker.satisfied) return true;
  type GapEvent = { closeTime: number; obs: StochObservation };
  const baselines: StochObservation[] = [];
  const events: GapEvent[] = [];

  for (const tf of config.timeframes) {
    const tfMs = TIMEFRAME_MS[tf];
    const closed = (candlesByTf[tf] ?? []).filter((c) => c.closed && c.openTime + tfMs <= gapTo);
    const series = stochRsiSeries(closed, stochSettings);

    let base: StochObservation | null = null;
    for (const pt of series) {
      if (pt.k === null || pt.d === null) continue;
      const closeTime = pt.openTime + tfMs;
      if (closeTime <= gapFrom) {
        base = { timeframe: tf, k: pt.k, d: pt.d, openTime: pt.openTime, closed: true };
      } else if (closeTime <= gapTo) {
        events.push({
          closeTime,
          obs: { timeframe: tf, k: pt.k, d: pt.d, openTime: pt.openTime, closed: true },
        });
      }
    }
    if (base) baselines.push(base);
  }

  if (seedBaseline) {
    for (const b of baselines) tracker.observe(b);
  }

  events.sort((a, b) => a.closeTime - b.closeTime);
  for (const ev of events) {
    if (tracker.observe(ev.obs)) return true;
  }

  // In live mode, a forming candle observed right before sleep shares openTime with its closed candle;
  // replay with a baseline-primed probe so a cross completed when that candle closed is not missed.
  if (!seedBaseline && config.evaluate === 'live' && events.length > 0) {
    const probe = new StochConditionTracker(config, levels);
    for (const b of baselines) probe.observe(b);
    for (const ev of events) {
      if (probe.observe(ev.obs)) return true;
    }
  }

  return tracker.satisfied;
}
