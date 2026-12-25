import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STOCH_RSI,
  StochConditionTracker,
  TIMEFRAME_MS,
  WATCH_GAP_MS,
  type BotDetail,
  type Candle,
  type FuturesGridDetail,
  type ResumePlan,
  type SpotGridDetail,
  type StochRsiSettings,
  type StochTriggerConfig,
} from '@gridwatch/core';
import {
  applyNativeOutcomes,
  buildNativeSyncPlans,
  checkStochDuringGap,
  effectivePlanLastWatchedAt,
  isDeviceWatchedPlan,
  isNativeWatcherHealthy,
  needsNativeResync,
  parseNativeResumeState,
  shouldWebTickSkipPlan,
  type NativeResumeOutcome,
  type NativeResumeState,
  type StoredPlanEntry,
} from '../src/engine/nativeResume';

function makePlan(overrides: Partial<ResumePlan> = {}): ResumePlan {
  return {
    id: 'plan-1',
    botId: 'bot-1',
    symbol: 'XRP_USDT_PERP',
    createdAt: 1_000,
    reference: { price: 2.45, confirmedAt: 1_000 },
    price: { up: 2.5, down: 2.4, executor: 'device', antiWick: { mode: 'none' } },
    combine: 'price_only',
    minPauseMs: 0,
    askFirst: false,
    source: 'pause',
    ...overrides,
  };
}

function makeFuturesBot(overrides: Partial<FuturesGridDetail> = {}): FuturesGridDetail {
  return {
    id: 'bot-1',
    kind: 'futures_grid',
    symbol: 'XRP_USDT_PERP',
    base: 'XRP',
    quote: 'USDT',
    status: 'paused',
    rawStatus: 'PAUSED',
    createdAt: 0,
    grid: { upper: 3, lower: 2, rows: 10, mode: 'arithmetic' },
    trend: 'long',
    leverage: 3,
    coinMargined: false,
    marginCoin: 'USDT',
    investment: 100,
    position: 0,
    entryPrice: null,
    liquidationPrice: null,
    gridProfit: 0,
    completedGrids: 0,
    totalFee: 0,
    totalFundingFee: 0,
    unrealizedPnl: 0,
    marginBalance: 100,
    pausePrice: 2.45,
    resumeTriggers: { up: null, down: null },
    tpSlActiveWhilePaused: { tp: true, sl: true },
    controllable: true,
    ...overrides,
  };
}

function makeSpotBot(overrides: Partial<SpotGridDetail> = {}): SpotGridDetail {
  return {
    id: 'spot-1',
    kind: 'spot_grid',
    symbol: 'XRP_USDT',
    base: 'XRP',
    quote: 'USDT',
    status: 'paused',
    rawStatus: 'PAUSED',
    createdAt: 0,
    grid: { upper: 3, lower: 2, rows: 10, mode: 'arithmetic' },
    investment: 100,
    gridProfit: 0,
    completedGrids: 0,
    baseAmount: 10,
    quoteAmount: 50,
    controllable: false,
    ...overrides,
  };
}

function makeCandles(closes: number[], tfMs: number, startTime = 0): Candle[] {
  return closes.map((close, i) => ({
    openTime: startTime + i * tfMs,
    open: close,
    high: close,
    low: close,
    close,
    volume: 10,
    closed: true,
  }));
}

describe('parseNativeResumeState', () => {
  it('returns null on malformed JSON or non-object input', () => {
    expect(parseNativeResumeState('{not valid json')).toBeNull();
    expect(parseNativeResumeState(null)).toBeNull();
    expect(parseNativeResumeState(undefined)).toBeNull();
    expect(parseNativeResumeState(42)).toBeNull();
    expect(parseNativeResumeState(true)).toBeNull();
  });

  it('returns empty state for blank string', () => {
    expect(parseNativeResumeState('')).toEqual({ plans: [], outcomes: [], serviceRunning: false });
    expect(parseNativeResumeState('   ')).toEqual({ plans: [], outcomes: [], serviceRunning: false });
  });

  it('drops invalid entries and sanitizes bad field types from JSON strings and objects', () => {
    const raw = JSON.stringify({
      serviceRunning: 1,
      plans: [
        null,
        { planId: '', botId: 'b1', status: 'watching', lastWatchedAt: 1000 },
        { planId: 'p-bad-status', botId: 'b1', status: 'bogus', lastWatchedAt: 1000 },
        { planId: 'p1', botId: 'b1', status: 'watching', note: '', lastWatchedAt: 'not-a-number' },
        { planId: 'p2', botId: 'b2', status: 'asking', note: 'Resume now?', lastWatchedAt: 50_000 },
      ],
      outcomes: [
        'bad',
        { id: 'o-bad-kind', planId: 'p1', botId: 'b1', symbol: 'XRP_USDT_PERP', kind: 'unknown' },
        { id: '', planId: 'p1', botId: 'b1', symbol: 'XRP_USDT_PERP', kind: 'resumed' },
        {
          id: 'o1',
          planId: 'p1',
          botId: 'b1',
          symbol: 'XRP_USDT_PERP',
          ts: 'bad',
          kind: 'resumed',
          reason: 123,
          price: 'NaN',
        },
      ],
    });

    const parsed = parseNativeResumeState(raw);
    expect(parsed).toEqual({
      serviceRunning: true,
      plans: [
        { planId: 'p1', botId: 'b1', status: 'watching', note: null, lastWatchedAt: 0 },
        { planId: 'p2', botId: 'b2', status: 'asking', note: 'Resume now?', lastWatchedAt: 50_000 },
      ],
      outcomes: [
        {
          id: 'o1',
          planId: 'p1',
          botId: 'b1',
          symbol: 'XRP_USDT_PERP',
          ts: 0,
          kind: 'resumed',
          reason: '',
          price: null,
        },
      ],
    });

    // Also accepts already-parsed objects and drops non-finite numbers.
    const fromObj = parseNativeResumeState({
      serviceRunning: false,
      plans: [{ planId: 'p3', botId: 'b3', status: 'firing', lastWatchedAt: Number.POSITIVE_INFINITY }],
      outcomes: [
        {
          id: 'o2',
          planId: 'p3',
          botId: 'b3',
          symbol: 'BTC_USDT_PERP',
          ts: Number.NaN,
          kind: 'unconfirmed',
          reason: 'timeout',
          price: Number.NaN,
        },
      ],
    });
    expect(fromObj).toEqual({
      serviceRunning: false,
      plans: [{ planId: 'p3', botId: 'b3', status: 'firing', note: null, lastWatchedAt: 0 }],
      outcomes: [
        {
          id: 'o2',
          planId: 'p3',
          botId: 'b3',
          symbol: 'BTC_USDT_PERP',
          ts: 0,
          kind: 'unconfirmed',
          reason: 'timeout',
          price: null,
        },
      ],
    });
  });
});

describe('native watcher health window (90 s) and resync check', () => {
  const baseState = (overrides: Partial<NativeResumeState> = {}): NativeResumeState => ({
    serviceRunning: true,
    plans: [{ planId: 'plan-1', botId: 'bot-1', status: 'watching', note: null, lastWatchedAt: 100_000 }],
    outcomes: [],
    ...overrides,
  });

  it('treats exactly 90 000 ms as healthy and 90 001 ms as stale', () => {
    expect(WATCH_GAP_MS).toBe(90_000);
    const state = baseState();
    expect(isNativeWatcherHealthy(state, 'plan-1', 100_000 + WATCH_GAP_MS)).toBe(true);
    expect(isNativeWatcherHealthy(state, 'plan-1', 100_000 + WATCH_GAP_MS + 1)).toBe(false);
  });

  it('requires serviceRunning=true, matching planId, and positive lastWatchedAt', () => {
    expect(isNativeWatcherHealthy(null, 'plan-1', 100_000)).toBe(false);
    expect(isNativeWatcherHealthy(baseState({ serviceRunning: false }), 'plan-1', 100_000)).toBe(false);
    expect(isNativeWatcherHealthy(baseState(), 'other-plan', 100_000)).toBe(false);
    expect(
      isNativeWatcherHealthy(
        baseState({
          plans: [{ planId: 'plan-1', botId: 'bot-1', status: 'watching', note: null, lastWatchedAt: 0 }],
        }),
        'plan-1',
        10_000,
      ),
    ).toBe(false);
  });

  it('skips web tick when healthy or when native status is firing', () => {
    const staleFiring = baseState({
      serviceRunning: false,
      plans: [{ planId: 'plan-1', botId: 'bot-1', status: 'firing', note: null, lastWatchedAt: 0 }],
    });
    expect(shouldWebTickSkipPlan(staleFiring, 'plan-1', 500_000)).toBe(true);
    expect(shouldWebTickSkipPlan(baseState(), 'plan-1', 190_000)).toBe(true);
    expect(shouldWebTickSkipPlan(baseState(), 'plan-1', 190_001)).toBe(false);
  });

  it('combines web and native lastWatchedAt for effectivePlanLastWatchedAt', () => {
    const state = baseState();
    expect(effectivePlanLastWatchedAt(50_000, state, 'plan-1')).toBe(100_000);
    expect(effectivePlanLastWatchedAt(120_000, state, 'plan-1')).toBe(120_000);
    expect(effectivePlanLastWatchedAt(null, null, 'plan-1')).toBeNull();
  });

  it('detects when native needs a re-sync (serviceRunning=false or missing plan)', () => {
    const expected = buildNativeSyncPlans(
      { 'bot-1': { plan: makePlan(), pausedAt: 1_000 } },
      { 'bot-1': { detail: makeFuturesBot(), plan: { status: 'watching' } } },
      { stoch: DEFAULT_STOCH_RSI, stochPerSymbol: {} },
      (s) => s.replace(/_USDT_PERP$/, ''),
    );
    expect(needsNativeResync(baseState(), [])).toBe(false);
    expect(needsNativeResync(baseState({ serviceRunning: false }), [])).toBe(false);
    expect(needsNativeResync(baseState(), expected)).toBe(false);
    expect(needsNativeResync(baseState({ serviceRunning: false }), expected)).toBe(true);
    expect(needsNativeResync(baseState({ plans: [] }), expected)).toBe(true);
  });
});

describe('sync filter (isDeviceWatchedPlan & buildNativeSyncPlans)', () => {
  const shortFn = (s: string) => s.replace(/_USDT_PERP$/, '');
  const settings = {
    stoch: { ...DEFAULT_STOCH_RSI, overbought: 80, oversold: 20 },
    stochPerSymbol: { XRP_USDT_PERP: { rsiLength: 10 } },
  };

  it('skips Pionex-only price triggers but watches Pionex price combined with stoch or timer', () => {
    const pionexOnly = makePlan({
      price: { up: 2.5, down: 2.4, executor: 'pionex', antiWick: { mode: 'none' } },
    });
    expect(isDeviceWatchedPlan(pionexOnly)).toBe(false);

    const pionexPlusStoch = makePlan({
      price: { up: 2.5, down: 2.4, executor: 'pionex', antiWick: { mode: 'none' } },
      stoch: {
        timeframes: ['5m'],
        required: 1,
        condition: { kind: 'k_cross_up_out_of_os' },
        evaluate: 'candle_close',
      },
      combine: 'stoch_or_price',
    });
    expect(isDeviceWatchedPlan(pionexPlusStoch)).toBe(true);

    const pionexPlusTimer = makePlan({
      price: { up: 2.5, down: 2.4, executor: 'pionex', antiWick: { mode: 'none' } },
      timer: { at: 60_000, mode: 'whichever_first' },
    });
    expect(isDeviceWatchedPlan(pionexPlusTimer)).toBe(true);
  });

  it('includes paused, pausing, and adjusting futures bots; skips running, canceled, fired, spot, and Pionex-only', () => {
    const plansStore: Record<string, StoredPlanEntry> = {
      pausedBot: { plan: makePlan({ id: 'p-paused', botId: 'pausedBot' }), pausedAt: 100 },
      pausingBot: { plan: makePlan({ id: 'p-pausing', botId: 'pausingBot' }), pausedAt: 200 },
      adjustingBot: { plan: makePlan({ id: 'p-adjusting', botId: 'adjustingBot' }), pausedAt: 300 },
      runningBot: { plan: makePlan({ id: 'p-running', botId: 'runningBot' }), pausedAt: 400 },
      canceledBot: { plan: makePlan({ id: 'p-canceled', botId: 'canceledBot' }), pausedAt: 500 },
      firedBot: { plan: makePlan({ id: 'p-fired', botId: 'firedBot' }), pausedAt: 600 },
      pionexBot: {
        plan: makePlan({
          id: 'p-pionex',
          botId: 'pionexBot',
          price: { up: 2.5, down: 2.4, executor: 'pionex', antiWick: { mode: 'none' } },
        }),
        pausedAt: 700,
      },
      spotBot: { plan: makePlan({ id: 'p-spot', botId: 'spotBot' }), pausedAt: 800 },
      missingBot: { plan: makePlan({ id: 'p-missing', botId: 'missingBot' }), pausedAt: 900 },
    };

    const bots: Record<string, { detail: BotDetail; plan?: { status: string } | null }> = {
      pausedBot: { detail: makeFuturesBot({ id: 'pausedBot', status: 'paused', coinMargined: true }) },
      pausingBot: { detail: makeFuturesBot({ id: 'pausingBot', status: 'pausing' }) },
      adjustingBot: { detail: makeFuturesBot({ id: 'adjustingBot', status: 'adjusting' }) },
      runningBot: { detail: makeFuturesBot({ id: 'runningBot', status: 'running' }) },
      canceledBot: { detail: makeFuturesBot({ id: 'canceledBot', status: 'canceled' }) },
      firedBot: {
        detail: makeFuturesBot({ id: 'firedBot', status: 'paused' }),
        plan: { status: 'fired' },
      },
      pionexBot: { detail: makeFuturesBot({ id: 'pionexBot', status: 'paused' }) },
      spotBot: { detail: makeSpotBot({ id: 'spotBot', status: 'paused' }) },
    };

    const synced = buildNativeSyncPlans(plansStore, bots, settings, shortFn);
    expect(synced.map((p) => p.planId)).toEqual(['p-paused', 'p-pausing', 'p-adjusting']);
    expect(synced[0]).toMatchObject({
      planId: 'p-paused',
      botId: 'pausedBot',
      shortName: 'XRP',
      coinMargined: true,
      levels: { overbought: 80, oversold: 20 },
      stochSettings: { ...DEFAULT_STOCH_RSI, rsiLength: 10 },
    });
  });
});

describe('applyNativeOutcomes', () => {
  it('is idempotent when applied twice and never emits duplicates', () => {
    let seq = 0;
    const makeId = () => `id-${++seq}`;
    const plansStore: Record<string, StoredPlanEntry> = {
      'bot-1': { plan: makePlan({ id: 'plan-1', botId: 'bot-1' }), pausedAt: 1_000 },
    };
    const outcomes: NativeResumeOutcome[] = [
      {
        id: 'out-1',
        planId: 'plan-1',
        botId: 'bot-1',
        symbol: 'XRP_USDT_PERP',
        ts: 50_000,
        kind: 'resumed',
        reason: 'price level reached',
        price: 2.51,
      },
    ];

    const first = applyNativeOutcomes({
      outcomes,
      plansStore,
      appliedOutcomeIds: [],
      now: 60_000,
      makeId,
    });
    expect(first.ackIds).toEqual(['out-1']);
    expect(first.nextAppliedIds).toEqual(['out-1']);
    expect(first.plansChanged).toBe(true);
    expect(first.nextPlansStore['bot-1']).toBeUndefined();
    expect(first.finishedBotIds).toEqual(['bot-1']);
    expect(first.removedPlanIds).toEqual(['plan-1']);
    expect(first.activities).toHaveLength(1);
    expect(first.audits).toEqual([
      {
        id: 'id-1',
        ts: 50_000,
        botId: 'bot-1',
        symbol: 'XRP_USDT_PERP',
        action: 'trigger_fired',
        priceAtAction: 2.51,
        detail: { executor: 'phone-service', reason: 'price level reached' },
        result: 'ok',
      },
    ]);

    // Applying the exact same outcomes a second time produces no duplicate side effects,
    // while still returning ackIds so native can discard them.
    const second = applyNativeOutcomes({
      outcomes,
      plansStore: first.nextPlansStore,
      appliedOutcomeIds: first.nextAppliedIds,
      now: 65_000,
      makeId,
    });
    expect(second.ackIds).toEqual(['out-1']);
    expect(second.plansChanged).toBe(false);
    expect(second.activities).toEqual([]);
    expect(second.audits).toEqual([]);
    expect(second.finishedBotIds).toEqual([]);
    expect(second.removedPlanIds).toEqual([]);
    expect(second.planOverlays).toEqual([]);
  });

  it('does not remove a newer plan when an outcome carries an older planId', () => {
    const plansStore: Record<string, StoredPlanEntry> = {
      'bot-1': { plan: makePlan({ id: 'plan-new', botId: 'bot-1' }), pausedAt: 20_000 },
    };
    const outcomes: NativeResumeOutcome[] = [
      {
        id: 'out-old-resumed',
        planId: 'plan-old',
        botId: 'bot-1',
        symbol: 'XRP_USDT_PERP',
        ts: 15_000,
        kind: 'resumed',
        reason: 'timer ended',
        price: 2.48,
      },
      {
        id: 'out-old-ended',
        planId: 'plan-older',
        botId: 'bot-1',
        symbol: 'XRP_USDT_PERP',
        ts: 14_000,
        kind: 'ended',
        reason: 'bot is already running',
        price: null,
      },
    ];

    const res = applyNativeOutcomes({
      outcomes,
      plansStore,
      appliedOutcomeIds: [],
      now: 30_000,
      makeId: () => 'audit-1',
    });
    expect(res.plansChanged).toBe(false);
    expect(res.nextPlansStore['bot-1']?.plan.id).toBe('plan-new');
    expect(res.removedPlanIds).toEqual(['plan-old', 'plan-older']);
  });

  it('maps asking, failed, and unconfirmed outcomes to plan overlays and skips locallyFinishedPlanIds', () => {
    const outcomes: NativeResumeOutcome[] = [
      {
        id: 'o-ask',
        planId: 'p-ask',
        botId: 'b1',
        symbol: 'XRP_USDT_PERP',
        ts: 10,
        kind: 'asking',
        reason: 'price level reached',
        price: 2.5,
      },
      {
        id: 'o-fail',
        planId: 'p-fail',
        botId: 'b2',
        symbol: 'BTC_USDT_PERP',
        ts: 20,
        kind: 'failed',
        reason: 'permission denied',
        price: null,
      },
      {
        id: 'o-unconf',
        planId: 'p-unconf',
        botId: 'b3',
        symbol: 'ETH_USDT_PERP',
        ts: 30,
        kind: 'unconfirmed',
        reason: '',
        price: null,
      },
      {
        id: 'o-local',
        planId: 'p-local',
        botId: 'b4',
        symbol: 'SOL_USDT_PERP',
        ts: 40,
        kind: 'resumed',
        reason: 'manual',
        price: 150,
      },
    ];

    const res = applyNativeOutcomes({
      outcomes,
      plansStore: {},
      appliedOutcomeIds: [],
      locallyFinishedPlanIds: new Set(['p-local']),
      now: 50,
      makeId: () => 'a',
    });
    expect(res.ackIds).toEqual(['o-ask', 'o-fail', 'o-unconf', 'o-local']);
    expect(res.activities).toEqual([]);
    expect(res.audits).toEqual([]);
    expect(res.planOverlays).toEqual([
      { botId: 'b1', planId: 'p-ask', status: 'asking', note: 'price level reached' },
      { botId: 'b2', planId: 'p-fail', status: 'failed', note: 'permission denied' },
      {
        botId: 'b3',
        planId: 'p-unconf',
        status: 'failed',
        note: 'Resume unconfirmed — check the bot in Pionex',
      },
    ]);
  });
});

describe('checkStochDuringGap', () => {
  const tfMs = TIMEFRAME_MS['5m'];
  const stochSettings: StochRsiSettings = {
    rsiLength: 3,
    stochLength: 3,
    kSmoothing: 1,
    dSmoothing: 1,
    overbought: 80,
    oversold: 20,
  };
  const levels = { overbought: 80, oversold: 20 };
  // Indices 5 & 6 have %K = 0 (oversold), index 7 jumps to %K = 100 (crosses up out of OS).
  const crossUpCloses = [100, 102, 101, 103, 101, 99, 97, 105, 110];
  // Stays oversold through index 7 (%K = 0 on indices 5, 6, 7).
  const stayOsCloses = [100, 102, 101, 103, 101, 99, 97, 95];

  it('detects a cross that closed during the gap when seeded from pre-gap baseline', () => {
    const config: StochTriggerConfig = {
      timeframes: ['5m'],
      required: 1,
      condition: { kind: 'k_cross_up_out_of_os' },
      evaluate: 'candle_close',
    };
    const tracker = new StochConditionTracker(config, levels);
    const candles = makeCandles(crossUpCloses, tfMs);
    // Candle 6 closes at 7 * tfMs (baseline, %K = 0); candle 7 closes at 8 * tfMs (in gap, %K = 100).
    const met = checkStochDuringGap(
      tracker,
      config,
      levels,
      { '5m': candles },
      stochSettings,
      7 * tfMs,
      9 * tfMs,
      true,
    );
    expect(met).toBe(true);
  });

  it('ignores candles closing after gapTo, forming candles, and non-crossing series', () => {
    const config: StochTriggerConfig = {
      timeframes: ['5m'],
      required: 1,
      condition: { kind: 'k_cross_up_out_of_os' },
      evaluate: 'candle_close',
    };
    const candles = makeCandles(crossUpCloses, tfMs);

    // Gap ends at 7 * tfMs, before candle 7 closes at 8 * tfMs.
    const tEarly = new StochConditionTracker(config, levels);
    expect(
      checkStochDuringGap(tEarly, config, levels, { '5m': candles }, stochSettings, 6 * tfMs, 7 * tfMs, true),
    ).toBe(false);

    // Candle 7 is still forming (closed: false), so it must not count as a gap close.
    const forming = candles.slice(0, 8).map((c, i) => (i === 7 ? { ...c, closed: false } : c));
    const tForming = new StochConditionTracker(config, levels);
    expect(
      checkStochDuringGap(
        tForming,
        config,
        levels,
        { '5m': forming },
        stochSettings,
        7 * tfMs,
        9 * tfMs,
        true,
      ),
    ).toBe(false);

    // Series that remains oversold through the gap never crosses.
    const tFlat = new StochConditionTracker(config, levels);
    expect(
      checkStochDuringGap(
        tFlat,
        config,
        levels,
        { '5m': makeCandles(stayOsCloses, tfMs) },
        stochSettings,
        6 * tfMs,
        8 * tfMs,
        true,
      ),
    ).toBe(false);
  });

  it('catches a live-mode cross when the forming candle observed before sleep closed during the gap', () => {
    const config: StochTriggerConfig = {
      timeframes: ['5m'],
      required: 1,
      condition: { kind: 'k_cross_up_out_of_os' },
      evaluate: 'live',
    };
    const tracker = new StochConditionTracker(config, levels);
    // Before sleep: observed closed candle 6 (%K = 0) and forming candle 7 (%K = 15, not crossed yet).
    expect(tracker.observe({ timeframe: '5m', k: 0, d: 0, openTime: 6 * tfMs, closed: true })).toBe(false);
    expect(tracker.observe({ timeframe: '5m', k: 15, d: 15, openTime: 7 * tfMs, closed: false })).toBe(false);

    // During the gap, candle 7 closed with %K = 100.
    const candles = makeCandles(crossUpCloses.slice(0, 8), tfMs);
    const met = checkStochDuringGap(
      tracker,
      config,
      levels,
      { '5m': candles },
      stochSettings,
      7 * tfMs,
      8 * tfMs,
      false,
    );
    expect(met).toBe(true);
  });
});
