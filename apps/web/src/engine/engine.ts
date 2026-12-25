import {
  AlertDeduper,
  CandleBuilder,
  CrossingTracker,
  PauseController,
  PionexClient,
  PriceTriggerWatcher,
  SpikeDetector,
  StochConditionTracker,
  TIMEFRAME_MS,
  WATCH_GAP_MS,
  applySnapshot,
  computeDayRange,
  crossedDuringGap,
  dayKey,
  detectCapabilities,
  evaluatePlan,
  finalDayApr,
  dayLengthMs,
  linesAway,
  nextLines,
  priceExecutorFor,
  quickPauseDefaultFor,
  quickPauseLevels,
  readStochRsi,
  smartDefaultCondition,
  snapGridTriggers,
  startOfDay,
  type AlertRecord,
  type AlertType,
  type AuditEntry,
  type BotDetail,
  type BotSummary,
  type Candle,
  type Capabilities,
  type CrossingEvent,
  type DailyStatsRow,
  type DayRange,
  type Direction,
  type QuickPauseOffset,
  type ResumePlan,
  type StochRsiReading,
  type Timeframe,
  type Transport,
} from '@gridwatch/core';
import { PauseLedger, type PauseRecord } from './pauseLedger';
import { PauseHistory, type PauseEpisode } from './pauseHistory';
import {
  EMPTY_STOCH_ALERT_STATE,
  checkStochAlert,
  describeStochAlert,
  type StochAlertReadings,
  type StochAlertState,
} from '@gridwatch/core';
import { MockClock, MockPionex } from '@gridwatch/core/mock';
import { webSigner, newId } from '../platform/crypto';
import { db, kvGet, kvSet } from '../platform/db';
import {
  ackResumeOutcomes,
  backgroundDayStart,
  batteryStatus,
  claimResume,
  confirmIdentity,
  desktopLog,
  deviceWord,
  finishResumeClaim,
  forgetBackgroundKey,
  isAndroid,
  isDesktop,
  isNative,
  loadSavedKey,
  nativeNotify,
  nativeTransport,
  readResumeState,
  shareKeyWithBackground,
  syncResumePlans,
  writeWidgetSnapshot,
  type WidgetSnapshot,
} from '../platform/native';
import {
  applyNativeOutcomes,
  buildNativeSyncPlans,
  checkStochDuringGap,
  effectivePlanLastWatchedAt,
  isDeviceWatchedPlan,
  isNativeWatcherHealthy,
  nativePlanFor,
  needsNativeResync,
  shouldWebTickSkipPlan,
  type NativePlanStatusOverlay,
  type NativeResumeState,
} from './nativeResume';
import { relayTransport } from '../platform/transport';
import { dataCheckText, recordingTransport } from './dataCheck';
import { DEFAULT_SETTINGS, type Settings } from './settings';
import {
  getLinePauseDefault,
  getSymbolProfiles,
  resolveSavedTrigger,
  summarizeTriggerProfile,
  symbolKey,
  type LinePauseDefault,
  type SavedTriggerConfig,
  type SymbolTriggerProfiles,
  type TriggerProfileSlot,
} from './triggerProfiles';
import { Store } from './store';
import { playChime } from '../ui/chime';

export type Tab = 'overview' | 'bots' | 'history' | 'alerts' | 'settings';
export type StochTf = '5m' | '15m' | '1h';
const STOCH_TFS: StochTf[] = ['5m', '15m', '1h'];

export interface PlanRuntime {
  plan: ResumePlan;
  pausedAt: number;
  priceWatcher: PriceTriggerWatcher | null;
  stoch: StochConditionTracker | null;
  status: 'pionex' | 'watching' | 'asking' | 'fired' | 'failed';
  note: string | null;
  /** Start of an unwatched gap (> WATCH_GAP_MS), held until gap candles and missed timers are evaluated. */
  gapSince?: number | null;
  /** True while fetching gap candles to check whether price or Stoch RSI triggered while unwatched. */
  checkingGap?: boolean;
  /** True when a freshly restored tracker needs a pre-gap baseline candle before replaying gap candles. */
  gapNeedsBaseline?: boolean;
  /** Timestamp up to which gap candles have already been verified. */
  gapCheckedTo?: number | null;
  /** True if a device-side price level was crossed during an unwatched gap. */
  crossedWhileUnwatched?: boolean;
  /** True if the Stoch RSI condition was met during an unwatched gap. */
  stochWhileUnwatched?: boolean;
}

export interface ArmedPause {
  side: 'buy' | 'sell' | 'either';
  /** Number of grid lines to cross (1 = next line). */
  grids?: number;
  /** Pause once price is at or below / at or above these (just past the line). */
  down: number | null;
  up: number | null;
  downLine: number | null;
  upLine: number | null;
  opts: { keepTakeProfit: boolean; keepStopLoss: boolean };
  armedAt: number;
  /** 'pionex': a conditional pause Pionex watches, even with the app closed. 'device': watched here. */
  executor: 'pionex' | 'device';
}

export interface BotView {
  detail: BotDetail;
  price: number | null;
  prevPrice: number | null;
  mark: number | null;
  price15mAgo: number | null;
  move5m: number | null;
  dayRange: DayRange | null;
  crossing: CrossingEvent | null;
  stoch: Record<StochTf, StochRsiReading | null>;
  nextClose: Record<StochTf, number>;
  today: DailyStatsRow | null;
  yesterday: DailyStatsRow | null;
  plan: PlanRuntime | null;
  pausedAt: number | null;
  pausePriceLocal: number | null;
  /** Pause line and same-price lots for the paused counter (this device only). */
  pauseRecord: PauseRecord | null;
  pending: 'pausing' | 'resuming' | null;
  /** "Pause at the next grid line": watched on this device while the app is open. */
  armedPause: ArmedPause | null;
  lastError: string | null;
  updatedAt: number;
  pricePrecision: number;
  fundingRate: number | null;
  nextFundingTime: number | null;
}

export interface ActivityItem {
  id: string;
  ts: number;
  kind: 'fill' | 'pause' | 'resume' | 'alert' | 'cross' | 'info';
  symbol: string | null;
  text: string;
}

export interface Toast {
  id: string;
  text: string;
  tone: 'neutral' | 'up' | 'down' | 'warn';
  action?: { label: string; botId: string; kind: 'edit_trigger' | 'open_pause' };
  until: number;
}

export type Sheet =
  | { kind: 'pause'; botId: string; line?: boolean }
  | { kind: 'quick_pause'; botId: string }
  | { kind: 'trigger'; botId: string }
  | { kind: 'resume'; botId: string }
  | { kind: 'stat'; botId: string | null; stat: string }
  | { kind: 'step_up'; reason: string }
  | { kind: 'pause_all'; quick: boolean }
  | { kind: 'detail'; botId: string }
  | { kind: 'chart'; botId: string };

export interface AppState {
  mode: 'none' | 'mock' | 'relay';
  phase: 'loading' | 'onboarding' | 'locked' | 'ready';
  bots: Record<string, BotView>;
  order: string[];
  caps: Capabilities | null;
  balanceUsdt: number;
  equityNow: number | null;
  equityDayStart: number | null;
  equityHistory: { ts: number; equity: number }[];
  connection: 'live' | 'stale' | 'offline' | 'connecting';
  lastUpdate: number;
  activity: ActivityItem[];
  alerts: AlertRecord[];
  audit: AuditEntry[];
  settings: Settings;
  stepUpUntil: number;
  toast: Toast | null;
  tab: Tab;
  sheet: Sheet | null;
  profileLabel: string | null;
  error: string | null;
  /** Onboarding was opened from Settings to replace the key: the old key stays until the new one is saved. */
  changingKey: boolean;
  /** Alerts up to this time have been seen (the Alerts tab was open): the tab's red dot counts newer ones. */
  alertsSeenAt: number;
  /** Pauses and how each worked out (this device only). */
  pauseHistory: PauseEpisode[];
  /** Android only: latest snapshot from the background resume watcher service. */
  nativeResume: NativeResumeState | null;
  /** Android only: whether battery optimization is set to Unrestricted (null elsewhere / unknown). */
  batteryUnrestricted: boolean | null;
}

const initial: AppState = {
  changingKey: false,
  alertsSeenAt: Number(globalThis.localStorage?.getItem('gw.alertsSeenAt') ?? 0) || 0,
  pauseHistory: [],
  nativeResume: null,
  batteryUnrestricted: null,
  mode: 'none',
  phase: 'loading',
  bots: {},
  order: [],
  caps: null,
  balanceUsdt: 0,
  equityNow: null,
  equityDayStart: null,
  equityHistory: [],
  connection: 'connecting',
  lastUpdate: 0,
  activity: [],
  alerts: [],
  audit: [],
  settings: DEFAULT_SETTINGS,
  stepUpUntil: 0,
  toast: null,
  tab: 'overview',
  sheet: null,
  profileLabel: null,
  error: null,
};

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Everything that runs while the app is open: price feed, polling, indicators, triggers,
 * snapshots and controls. UI components only read the store and call these methods.
 */
export class Engine {
  readonly store = new Store<AppState>(initial);
  private client: PionexClient | null = null;
  private controller: PauseController | null = null;
  private mock: MockPionex | null = null;
  private clock = { now: () => Date.now() };
  private timers: number[] = [];
  private cleanups: (() => void)[] = [];
  private sources: EventSource[] = [];
  private sourceSymbols = new Set<string>();
  private spikes = new Map<string, SpikeDetector>();
  private crossers = new Map<string, CrossingTracker>();
  private candles = new Map<string, Record<Timeframe, CandleBuilder>>();
  private livePrice = new Map<string, { price: number; ts: number }>();
  private ledger = new PauseLedger();
  private pauseHistory = new PauseHistory();
  /** Stoch RSI alert state per market symbol. */
  private stochAlertState = new Map<string, StochAlertState>();
  /** Seen daily/24h high & low per market symbol for new-extreme alerts. */
  private dayRangeSeen = new Map<string, { key: string; low: number; high: number }>();
  private dedupe = new AlertDeduper();
  private lastWatchedAt = Date.now();
  private savedLastWatchedAt: number | null = null;
  private lastBotListAt = 0;
  private plansStore: Record<string, { plan: ResumePlan; pausedAt: number }> = {};
  private plansLoaded = false;
  private appliedNativeOutcomeIds: string[] = [];
  private locallyFinishedPlanIds = new Set<string>();
  private nativeHandledBots = new Map<string, number>();
  private nativePlanOverlays = new Map<string, NativePlanStatusOverlay>();
  private nativePollInFlight: Promise<void> | null = null;
  private lastNativeResyncAt = 0;
  private firingPlans = new Set<string>();
  private gapCheckInFlight = new Set<string>();
  private lastGapRetry = new Map<string, number>();
  private polling = false;

  // ------------------------------------------------------------------ lifecycle

  async boot(): Promise<void> {
    const saved = await kvGet<Partial<Settings>>('settings');
    const settings = { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
    this.store.set({ settings });
    applyTheme(settings.theme);
    void this.refreshBatteryStatus();
    const mode = await kvGet<'mock' | 'relay'>('mode');
    const profile = await kvGet<{ label: string }>('profile');
    // The phone app keeps the key in the Android Keystore: open straight to your bots.
    const stored = mode === 'mock' ? null : await loadSavedKey().catch(() => null);
    if (mode === 'mock') await this.startMock();
    else if (stored) await this.startRelay(stored.key, stored.secret, profile?.label ?? 'Pionex');
    else if (mode === 'relay' && profile)
      this.store.set({ phase: 'locked', mode: 'relay', profileLabel: profile.label });
    else this.store.set({ phase: 'onboarding' });
  }

  async startMock(): Promise<void> {
    this.stop();
    const clock = new MockClock(Date.now());
    this.mock = new MockPionex({ clock, controlDelayMs: 2_500, failureRate: 0.05, seed: 7 });
    this.clock = { now: () => Date.now() };
    await kvSet('mode', 'mock');
    this.store.set({ mode: 'mock', phase: 'ready', profileLabel: 'Demo (mock data)' });
    await this.connect(this.mock, { key: 'demo', secret: 'demo' });
  }

  async startRelay(apiKey: string, secret: string, label: string): Promise<void> {
    this.stop();
    this.mock = null;
    await kvSet('mode', 'relay');
    this.store.set({ mode: 'relay', phase: 'ready', profileLabel: label, changingKey: false });
    // In the Android/Mac app requests go straight to Pionex; in a browser they need the personal relay.
    const transport = recordingTransport(
      isNative() ? nativeTransport() : relayTransport(this.store.get().settings.relayUrl),
    );
    await this.connect(transport, { key: apiKey, secret });
    // Save the key in native secure storage for the widget, background checks, and Android background resume plans.
    shareKeyWithBackground(apiKey, secret).catch(() => undefined);
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    for (const c of this.cleanups) c();
    this.cleanups = [];
    for (const s of this.sources) s.close();
    this.sources = [];
    this.sourceSymbols.clear();
    this.plansLoaded = false;
    this.nativePollInFlight = null;
    this.lastNativeResyncAt = 0;
    this.firingPlans.clear();
    this.gapCheckInFlight.clear();
    this.lastGapRetry.clear();
    this.client = null;
    this.controller = null;
  }

  lock(): void {
    // Forget the decrypted secret: drop the client that holds it.
    if (this.store.get().mode !== 'relay') return;
    this.stop();
    this.store.set({ phase: 'locked', bots: {}, order: [], stepUpUntil: 0, sheet: null });
  }

  private async connect(transport: Transport, credentials: { key: string; secret: string }): Promise<void> {
    this.store.set({ connection: 'connecting', error: null });
    this.client = new PionexClient({
      transport,
      signer: webSigner,
      clock: this.clock,
      credentials,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    });
    this.controller = new PauseController({
      client: this.client,
      clock: this.clock,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      price: (s) => this.livePrice.get(s)?.price ?? null,
      audit: (e) => void this.addAudit(e),
      newId,
      pollIntervalMs: 1_200,
    });
    await this.loadLocal();
    try {
      const client = this.client;
      const { caps, bots } = await detectCapabilities(client, this.clock);
      this.store.set({ caps });
      if (caps.botRead !== 'yes') {
        // Couldn't list the bots (offline right after the Mac wakes, a clock that's off, or a key
        // Pionex refuses). Say why and try again, rather than showing "no bots" for good.
        const why = caps.notes.join(' ') || 'Pionex did not answer.';
        desktopLog(`bot list failed: ${why}`);
        this.store.set({ connection: 'offline', error: `Couldn't load your bots: ${why} Trying again…` });
        window.setTimeout(() => {
          if (this.client !== client) return;
          this.stop();
          void this.connect(transport, credentials);
        }, 30_000);
        return;
      }
      if (this.store.get().error?.startsWith("Couldn't load your bots")) this.store.set({ error: null });
      this.lastBotListAt = Date.now();
      const order = bots.map((b) => b.id);
      const views: Record<string, BotView> = {};
      for (const b of bots) {
        const today = await this.loadDaily(
          b.id,
          dayKey(Date.now(), this.store.get().settings.dayBoundary, TZ),
        );
        const yesterday = await this.loadDaily(
          b.id,
          dayKey(Date.now() - 86_400_000, this.store.get().settings.dayBoundary, TZ),
        );
        views[b.id] = this.makeBotView(b, today, yesterday);
      }
      this.store.set({ bots: views, order });
      // Phone app: today's start figures from the background job, for days the app opens late.
      this.bgDayStart = await backgroundDayStart();
      // Apply Android background resume outcomes BEFORE the first poll and restorePlans so resumed
      // plans are removed first and never raise a duplicate state_changed alert.
      if (isAndroid() && this.store.get().mode === 'relay') {
        await this.pollNativeState();
        void this.refreshBatteryStatus();
      }
      await this.loadSymbols();
      await this.poll();
      await this.restorePlans();
      this.lastWatchedAt = Date.now();
      this.startFeeds();
      this.timers.push(window.setInterval(() => void this.poll(), this.mock ? 4_000 : 10_000));
      this.timers.push(window.setInterval(() => this.tick(), 1_000));
      this.timers.push(window.setInterval(() => void this.persistMinute(), 60_000));
      this.timers.push(window.setInterval(() => void this.refreshCaps(), 6 * 3_600_000));
      if (isAndroid() && this.store.get().mode === 'relay') {
        this.timers.push(window.setInterval(() => void this.pollNativeState(), 5_000));
      }
      // Not known yet (e.g. a network hiccup): check again soon rather than in 6 hours.
      this.timers.push(
        window.setInterval(() => {
          const c = this.store.get().caps;
          // Only after an outage note: a plain "unknown" (no real pause yet) needs no re-check.
          if (c?.botControl === 'unknown' && c.notes.some((n) => n.startsWith('Bot trading:')))
            void this.refreshCaps();
        }, 120_000),
      );
    } catch (e) {
      this.store.set({ connection: 'offline', error: (e as Error).message });
    }
  }

  async refreshCaps(): Promise<void> {
    if (!this.client) return;
    try {
      const { caps } = await detectCapabilities(this.client, this.clock);
      // A real pause or resume outranks a dry run: keep what it taught us.
      const prev = this.store.get().caps?.botControl;
      if (caps.botControl === 'unknown' && (prev === 'yes' || prev === 'no')) caps.botControl = prev;
      this.store.set({ caps });
    } catch {
      /* keep the previous result */
    }
  }

  private async loadLocal(): Promise<void> {
    const d = await db();
    const since = Date.now() - 30 * 86_400_000;
    const audit = (await d.getAllFromIndex('audit', 'ts', IDBKeyRange.lowerBound(since))).reverse();
    const alerts = (await d.getAllFromIndex('alerts', 'ts', IDBKeyRange.lowerBound(since))).reverse();
    const equityHistory = await d.getAll('equity', IDBKeyRange.lowerBound(since));
    this.plansStore = (await kvGet<typeof this.plansStore>('plans')) ?? {};
    this.savedLastWatchedAt = (await kvGet<number>('lastWatchedAt')) ?? null;
    this.appliedNativeOutcomeIds = (await kvGet<string[]>('nativeOutcomeIds')) ?? [];
    const dd = await kvGet<Record<string, number>>('dedupe');
    if (dd) this.dedupe.import(dd);
    this.store.set({ audit, alerts, equityHistory, pauseHistory: [...this.pauseHistory.list] });
  }

  private makeBotView(
    b: BotSummary,
    today: DailyStatsRow | null,
    yesterday: DailyStatsRow | null,
  ): BotView {
    return {
      detail: { ...b, controllable: false } as BotDetail,
      price: null,
      prevPrice: null,
      mark: null,
      price15mAgo: null,
      move5m: null,
      dayRange: null,
      crossing: null,
      stoch: { '5m': null, '15m': null, '1h': null },
      nextClose: { '5m': 0, '15m': 0, '1h': 0 },
      today,
      yesterday,
      plan: null,
      pausedAt: null,
      pausePriceLocal: null,
      pauseRecord: null,
      armedPause: null,
      pending: null,
      lastError: null,
      updatedAt: 0,
      pricePrecision: 4,
      fundingRate: null,
      nextFundingTime: null,
    };
  }

  private async loadDaily(botId: string, day: string): Promise<DailyStatsRow | null> {
    return (await (await db()).get('daily', [botId, day])) ?? null;
  }

  private async loadSymbols(): Promise<void> {
    if (!this.client) return;
    try {
      const syms = await this.client.symbols();
      const prec = new Map(syms.map((s) => [s.symbol, s.pricePrecision]));
      this.patchBots((v) => ({ pricePrecision: prec.get(v.detail.symbol) ?? v.pricePrecision }));
    } catch {
      /* keep default precision */
    }
  }

  // ------------------------------------------------------------------ prices

  private symbols(): string[] {
    const s = this.store.get();
    return [...new Set(s.order.map((id) => s.bots[id]!.detail.symbol))];
  }

  private ensureSymbolFeeds(symbols: string[]): void {
    const base = this.store.get().settings.relayUrl.replace(/\/$/, '');
    for (const sym of symbols) {
      if (!this.spikes.has(sym)) {
        this.spikes.set(sym, new SpikeDetector(sym, this.spikeThresholds(sym)));
        void this.seedCandles(sym);
      }
      if (!this.mock && !isNative() && !this.sourceSymbols.has(sym)) {
        this.sourceSymbols.add(sym);
        const es = new EventSource(`${base}/stream?symbol=${encodeURIComponent(sym)}`);
        es.onmessage = (e) => {
          try {
            const m = JSON.parse(e.data as string) as {
              topic?: string;
              data?: { price: string; timestamp: number }[];
            };
            if (m.topic !== 'TRADE' || !m.data?.length) return;
            const latest = m.data[0]!;
            this.onTrade(sym, Number(latest.price), latest.timestamp);
          } catch {
            /* ignore malformed */
          }
        };
        this.sources.push(es);
      }
    }
  }

  private startFeeds(): void {
    this.ensureSymbolFeeds(this.symbols());
    if (this.mock) {
      const mock = this.mock;
      this.timers.push(
        window.setInterval(() => {
          mock.advance(Date.now() - mock.clock.now());
          for (const sym of this.symbols()) this.onTrade(sym, mock.price(sym), Date.now());
        }, 1_000),
      );
      return;
    }
    if (isNative()) {
      this.startPolledFeed();
    }
  }

  /**
   * Phone and Mac apps: no relay and no trade stream, so read the latest 1-minute candle from Pionex every few
   * seconds (price, grid crossings, the forming candle), and re-load all candles every minute so
   * Stoch RSI and MACD use Pionex's own closes. Paused while the app is in the background.
   */
  private startPolledFeed(): void {
    // The Mac app keeps watching with its window hidden; the phone app pauses in the background.
    const visible = () => isDesktop() || document.visibilityState === 'visible';
    const poll = async () => {
      if (!this.client || !visible()) return;
      for (const sym of this.symbols()) {
        try {
          const k = await this.client.klines(sym, '1m', 2);
          const last = k[k.length - 1];
          if (last) this.onTrade(sym, last.close, Date.now());
        } catch {
          /* try again on the next poll */
        }
      }
    };
    const resync = () => {
      if (visible()) for (const sym of this.symbols()) void this.seedCandles(sym);
    };
    void poll();
    this.timers.push(window.setInterval(() => void poll(), 5_000));
    this.timers.push(window.setInterval(resync, 60_000));
    const onVis = () => {
      if (!visible()) return;
      if (isAndroid() && this.store.get().mode === 'relay') {
        void this.onAndroidForeground().then(() => {
          resync();
          void poll();
        });
      } else {
        resync();
        void poll();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    this.cleanups.push(() => document.removeEventListener('visibilitychange', onVis));
  }

  private async onAndroidForeground(): Promise<void> {
    await this.pollNativeState();
    void this.refreshBatteryStatus();
    void this.poll();
  }

  private spikeThresholds(sym: string) {
    const s = this.store.get().settings;
    return s.perSymbolSpike[sym] ?? s.spike;
  }

  private async seedCandles(sym: string): Promise<void> {
    if (!this.client) return;
    const map = {} as Record<Timeframe, CandleBuilder>;
    for (const tf of ['1m', '5m', '15m', '1h'] as Timeframe[]) {
      try {
        const k = await this.client.klines(sym, tf, tf === '1m' ? 60 : 250);
        map[tf] = new CandleBuilder(k, TIMEFRAME_MS[tf]);
      } catch {
        map[tf] = new CandleBuilder([], TIMEFRAME_MS[tf]);
      }
    }
    this.candles.set(sym, map);
    this.updateStoch(sym);
    const live = this.livePrice.get(sym)?.price ?? null;
    const dayRange = this.refreshDayRange(sym, live, false);
    if (dayRange) {
      this.patchBots((v) => (v.detail.symbol === sym ? { dayRange } : {}));
      this.maybeWriteWidget(true);
    }
  }

  private onTrade(sym: string, price: number, ts: number): void {
    if (!Number.isFinite(price) || price <= 0) return;
    const now = Date.now();
    this.handleWatchGap(now);
    this.livePrice.set(sym, { price, ts });
    this.lastWatchedAt = now;
    const builders = this.candles.get(sym);
    let closed1m = null;
    if (builders) {
      for (const tf of Object.keys(builders) as Timeframe[]) {
        const c = builders[tf].pushTrade(price, 0, ts);
        if (tf === '1m' && c) closed1m = c;
      }
    }
    const spike = this.spikes.get(sym);
    const events = spike?.push(price, ts) ?? [];
    for (const ev of events) {
      const pct = `${ev.pct >= 0 ? '+' : ''}${ev.pct.toFixed(2)}%`;
      this.raise(
        'sudden_move',
        sym,
        `${sym.replace('_PERP', '')} ${ev.direction === 'up' ? '▲' : '▼'} ${pct} in ${ev.window}`,
        'Open the app to pause if needed.',
        `${ev.window}`,
      );
    }
    const s = this.store.get();
    const crossings: Record<string, CrossingEvent> = {};
    for (const id of s.order) {
      const v = s.bots[id]!;
      if (v.detail.symbol !== sym || !('grid' in v.detail)) continue;
      let tr = this.crossers.get(id);
      if (!tr) this.crossers.set(id, (tr = new CrossingTracker(v.detail.grid)));
      const cx = tr.update(price, ts);
      if (cx) crossings[id] = cx;
      if (v.detail.status === 'paused')
        this.pauseHistory.watch(id, ts, cx && cx.direction === 'up' ? cx.toBlock - cx.fromBlock : 0);
      const ap = v.armedPause;
      if (ap && ap.executor === 'device' && v.detail.status === 'running' && !v.pending) {
        if ((ap.down !== null && price <= ap.down) || (ap.up !== null && price >= ap.up)) {
          const line = ap.down !== null && price <= ap.down ? ap.downLine : ap.upLine;
          this.patchBot(id, { armedPause: null });
          this.toast(`${short(sym)} crossed ${line?.toFixed(v.pricePrecision)}: pausing`, 'warn');
          void this.pause(id, ap.opts);
        }
      } else if (ap && ap.executor === 'device' && v.detail.status !== 'running')
        this.patchBot(id, { armedPause: null });
      const plan = v.plan;
      if (plan?.priceWatcher) {
        plan.priceWatcher.onPrice(price, ts);
        if (closed1m) plan.priceWatcher.onCandleClose(closed1m);
      }
    }
    const dayRange = this.refreshDayRange(sym, price, true);
    this.patchBots((v, id) =>
      v.detail.symbol !== sym
        ? {}
        : {
            prevPrice: v.price,
            price,
            move5m: spike?.movePct(5 * 60_000, ts) ?? null,
            price15mAgo: spike?.priceAgo(15 * 60_000, ts) ?? null,
            dayRange,
            crossing: crossings[id] ?? v.crossing,
          },
    );
  }

  private refreshDayRange(sym: string, livePrice: number | null, notify: boolean): DayRange | null {
    const s = this.store.get();
    const now = Date.now();
    const mode = s.settings.dayRangeMode ?? 'midnight';
    const windowStart = mode === '24h' ? now - 86_400_000 : startOfDay(now, s.settings.dayBoundary, TZ);
    const builders = this.candles.get(sym);
    const candles: Candle[] = [];
    if (builders) {
      const s15 = builders['15m'].series;
      if (!s15.length || s15[0]!.openTime > windowStart) candles.push(...builders['1h'].series);
      candles.push(...s15, ...builders['5m'].series, ...builders['1m'].series);
    }
    const range = computeDayRange(candles, livePrice, windowStart);
    if (!range) return null;
    const key = mode === '24h' ? '24h' : dayKey(now, s.settings.dayBoundary, TZ);
    const prev = this.dayRangeSeen.get(sym);
    if (!prev || prev.key !== key) {
      this.dayRangeSeen.set(sym, { key, low: range.low, high: range.high });
      return range;
    }
    if (notify && livePrice !== null && livePrice > 0) {
      const bot = s.order.map((id) => s.bots[id]!).find((v) => v.detail.symbol === sym);
      const prec = bot?.pricePrecision ?? 4;
      const label = mode === '24h' ? '24h' : 'daily';
      if (livePrice > prev.high) {
        const oldHigh = prev.high;
        if (s.settings.dayRangeAlert && this.dedupe.shouldSend('day_range', sym, now, 'high')) {
          this.raise(
            'day_range',
            sym,
            `${short(sym)} new ${label} high`,
            `${livePrice.toFixed(prec)} (above ${oldHigh.toFixed(prec)})`,
          );
        }
        this.lastWidgetWrite = 0;
      } else if (livePrice < prev.low) {
        const oldLow = prev.low;
        if (s.settings.dayRangeAlert && this.dedupe.shouldSend('day_range', sym, now, 'low')) {
          this.raise(
            'day_range',
            sym,
            `${short(sym)} new ${label} low`,
            `${livePrice.toFixed(prec)} (below ${oldLow.toFixed(prec)})`,
          );
        }
        this.lastWidgetWrite = 0;
      }
    }
    this.dayRangeSeen.set(sym, { key, low: range.low, high: range.high });
    return range;
  }

  private updateStoch(sym: string): void {
    const builders = this.candles.get(sym);
    if (!builders) return;
    const s = this.store.get().settings;
    const cfg = { ...s.stoch, ...(s.stochPerSymbol[sym] ?? {}) };
    const now = Date.now();
    const readings = {} as Record<StochTf, StochRsiReading | null>;
    const nextClose = {} as Record<StochTf, number>;
    for (const tf of STOCH_TFS) {
      builders[tf].tick(now);
      readings[tf] = readStochRsi(builders[tf].series, s.stochMode, cfg);
      nextClose[tf] = builders[tf].msUntilClose(now);
    }
    // Stoch RSI alerts: closed candles only, once per zone entry.
    const rule = s.stochAlert;
    if (rule?.enabled) {
      const closed: StochAlertReadings = {};
      for (const tf of rule.timeframes) {
        const r = readStochRsi(builders[tf].series, 'closed', cfg);
        closed[tf] = r ? { k: r.k, openTime: r.openTime } : null;
      }
      const res = checkStochAlert(rule, closed, this.stochAlertState.get(sym) ?? EMPTY_STOCH_ALERT_STATE);
      this.stochAlertState.set(sym, res.state);
      for (const e of res.events) {
        const msg = describeStochAlert(short(sym), e);
        this.raise('stoch_rsi', sym, msg.title, msg.body, `${e.zone}|${e.timeframes.join('/')}`);
      }
    }
    // Feed device-side Stoch RSI resume conditions (wait until any post-gap replay finishes).
    const st = this.store.get();
    for (const id of st.order) {
      const v = st.bots[id]!;
      if (v.detail.symbol !== sym || !v.plan?.stoch || v.plan.checkingGap) continue;
      for (const tf of STOCH_TFS) {
        const closedRead = readStochRsi(builders[tf].series, 'closed', cfg);
        const liveRead = readStochRsi(builders[tf].series, 'live', cfg);
        if (closedRead)
          v.plan.stoch.observe({
            timeframe: tf,
            k: closedRead.k,
            d: closedRead.d,
            openTime: closedRead.openTime,
            closed: true,
          });
        if (liveRead && liveRead.live)
          v.plan.stoch.observe({
            timeframe: tf,
            k: liveRead.k,
            d: liveRead.d,
            openTime: liveRead.openTime,
            closed: false,
          });
      }
    }
    this.patchBots((v) => (v.detail.symbol === sym ? { stoch: readings, nextClose } : {}));
  }

  private handleWatchGap(now: number): void {
    const s = this.store.get();
    const androidRelay = isAndroid() && s.mode === 'relay';
    const toCheck = new Map<string, number>();
    for (const id of s.order) {
      const v = s.bots[id]!;
      const rt = v.plan;
      if (!rt || rt.status !== 'watching' || v.detail.status !== 'paused') continue;
      if (androidRelay && shouldWebTickSkipPlan(s.nativeResume, rt.plan.id, now)) continue;
      const baseWatched = androidRelay
        ? (effectivePlanLastWatchedAt(this.lastWatchedAt, s.nativeResume, rt.plan.id) ?? this.lastWatchedAt)
        : this.lastWatchedAt;
      const effWatched = Math.max(baseWatched, rt.gapCheckedTo ?? 0);
      if (now - effWatched <= WATCH_GAP_MS) continue;
      const alreadyChecking = !!rt.checkingGap;
      rt.gapSince = rt.gapSince != null ? Math.min(rt.gapSince, baseWatched) : baseWatched;
      const needsGapCandles = (!!rt.plan.price && rt.plan.price.executor === 'device') || !!rt.plan.stoch;
      if (needsGapCandles) {
        if (!alreadyChecking) {
          rt.checkingGap = true;
          const prevFrom = toCheck.get(v.detail.symbol);
          toCheck.set(v.detail.symbol, prevFrom != null ? Math.min(prevFrom, rt.gapSince) : rt.gapSince);
        }
      } else {
        rt.gapCheckedTo = now;
      }
      this.patchBot(id, { plan: { ...rt } });
    }
    for (const [sym, from] of toCheck) void this.checkGapCandles(sym, from, now);
  }

  private async checkGapCandles(sym: string, gapFrom: number, gapTo: number): Promise<void> {
    if (this.gapCheckInFlight.has(sym)) return;
    const client = this.client;
    if (!client) return;
    const s0 = this.store.get();
    let needPrice = false;
    const needStochTfs = new Set<StochTf>();
    for (const id of s0.order) {
      const v = s0.bots[id]!;
      const rt = v.plan;
      if (v.detail.symbol !== sym || !rt || rt.status !== 'watching' || !rt.checkingGap) continue;
      if (rt.plan.price && rt.plan.price.executor === 'device') needPrice = true;
      if (rt.plan.stoch) {
        for (const tf of rt.plan.stoch.timeframes) needStochTfs.add(tf);
      }
    }
    if (!needPrice && needStochTfs.size === 0) return;

    this.gapCheckInFlight.add(sym);
    this.lastGapRetry.set(sym, Date.now());
    try {
      let priceCandles: Candle[] | null = null;
      if (needPrice) {
        try {
          const mins = Math.min(500, Math.max(5, Math.ceil((gapTo - gapFrom) / 60_000) + 5));
          priceCandles = await client.klines(sym, '1m', mins);
        } catch {
          priceCandles = null;
        }
      }

      const stochCandles: Partial<Record<StochTf, Candle[]>> = {};
      for (const tf of needStochTfs) {
        try {
          const needed = Math.min(500, Math.max(250, Math.ceil((gapTo - gapFrom) / TIMEFRAME_MS[tf]) + 200));
          const k = await client.klines(sym, tf, needed);
          stochCandles[tf] = k;
          const builders = this.candles.get(sym);
          if (builders) builders[tf] = new CandleBuilder(k, TIMEFRAME_MS[tf]);
        } catch {
          // Leave missing: plans needing this timeframe stay held until a retry succeeds.
        }
      }

      const s = this.store.get();
      const stochCfg = { ...s.settings.stoch, ...(s.settings.stochPerSymbol[sym] ?? {}) };
      const levels = { overbought: s.settings.stoch.overbought, oversold: s.settings.stoch.oversold };

      for (const id of s.order) {
        const v = s.bots[id]!;
        const rt = v.plan;
        if (v.detail.symbol !== sym || !rt || rt.status !== 'watching' || !rt.checkingGap) continue;
        const planNeedsPrice = !!rt.plan.price && rt.plan.price.executor === 'device';
        const planStochTfs = rt.plan.stoch?.timeframes ?? [];
        const priceReady = !planNeedsPrice || priceCandles !== null;
        const stochReady = planStochTfs.every((tf) => stochCandles[tf] !== undefined);
        if (!priceReady || !stochReady) continue;

        const planGapFrom = rt.gapSince ?? gapFrom;
        if (planNeedsPrice && rt.plan.price && priceCandles) {
          const gap1m = priceCandles.filter((c) => c.openTime + 60_000 >= planGapFrom && c.openTime <= gapTo);
          if (crossedDuringGap(rt.plan.price.up, rt.plan.price.down, gap1m) !== null) {
            rt.crossedWhileUnwatched = true;
          }
        }
        if (rt.plan.stoch && rt.stoch) {
          const met = checkStochDuringGap(
            rt.stoch,
            rt.plan.stoch,
            levels,
            stochCandles,
            stochCfg,
            planGapFrom,
            gapTo,
            rt.gapNeedsBaseline ?? false,
          );
          if (met) rt.stochWhileUnwatched = true;
        }
        rt.checkingGap = false;
        rt.gapNeedsBaseline = false;
        rt.gapCheckedTo = gapTo;
        this.patchBot(id, { plan: { ...rt } });
      }
    } finally {
      this.gapCheckInFlight.delete(sym);
    }
  }

  private async syncBotList(): Promise<void> {
    if (!this.client || Date.now() - this.lastBotListAt < 60_000) return;
    this.lastBotListAt = Date.now();
    try {
      const listed = await this.client.listBots();
      const s = this.store.get();
      const added: BotSummary[] = [];
      for (const b of listed) {
        if (!s.bots[b.id]) added.push(b);
      }
      if (!added.length) return;
      const now = Date.now();
      const boundary = s.settings.dayBoundary;
      const newViews: Record<string, BotView> = {};
      for (const b of added) {
        const today = await this.loadDaily(b.id, dayKey(now, boundary, TZ));
        const yesterday = await this.loadDaily(b.id, dayKey(now - 86_400_000, boundary, TZ));
        newViews[b.id] = this.makeBotView(b, today, yesterday);
      }
      this.store.set((cur) => ({
        bots: { ...cur.bots, ...newViews },
        order: [...cur.order, ...added.map((b) => b.id).filter((id) => !cur.order.includes(id))],
      }));
      this.ensureSymbolFeeds([...new Set(added.map((b) => b.symbol))]);
      void this.loadSymbols();
    } catch {
      /* keep current bot list until next sync */
    }
  }

  // ------------------------------------------------------------------ polling

  private async poll(): Promise<void> {
    if (!this.client || this.polling) return;
    this.polling = true;
    const client = this.client;
    try {
      if (isAndroid() && this.store.get().mode === 'relay') {
        await this.pollNativeState();
      }
      await this.syncBotList();
      const s = this.store.get();
      // 'unknown' still allows controls: every pause/resume runs Pionex's dry-run check first.
      const canControl = s.caps?.botControl !== 'no';
      const marks = new Map<string, { mark: number | null; rate: number | null; next: number | null }>();
      for (const sym of this.symbols()) {
        if (!sym.endsWith('_PERP')) continue;
        try {
          const m = await client.markPrice(sym);
          marks.set(sym, { mark: m.mark, rate: m.fundingRate, next: m.nextFundingTime });
        } catch {
          /* mark is optional */
        }
      }
      for (const id of s.order) {
        const v = this.store.get().bots[id];
        if (!v) continue;
        const mk = marks.get(v.detail.symbol);
        const mark = mk?.mark ?? this.livePrice.get(v.detail.symbol)?.price ?? null;
        const detail = await client.botDetail(v.detail, mark, canControl);
        this.onDetail(id, detail, mark, mk?.rate ?? null, mk?.next ?? null);
      }
      try {
        const bal = await client.balances();
        const usdt = bal.find((b) => b.coin === 'USDT');
        this.store.set({ balanceUsdt: (usdt?.free ?? 0) + (usdt?.locked ?? 0) });
      } catch {
        /* balance is optional for equity */
      }
      this.computeEquity();
      this.store.set({ connection: 'live', lastUpdate: Date.now(), error: null });
      this.maybeWriteWidget();
    } catch (e) {
      this.store.set({ connection: navigator.onLine ? 'stale' : 'offline', error: (e as Error).message });
    } finally {
      this.polling = false;
    }
  }

  private onDetail(
    id: string,
    detail: BotDetail,
    mark: number | null,
    rate: number | null,
    nextFunding: number | null,
  ): void {
    const prev = this.store.get().bots[id];
    if (!prev) return;
    const was = prev.detail.status;
    const now = Date.now();
    const settings = this.store.get().settings;
    // Daily row from snapshot (futures and spot)
    let today = prev.today;
    if (detail.kind === 'futures_grid' || detail.kind === 'spot_grid') {
      const snap = {
        botId: id,
        ts: now,
        completedGrids: detail.completedGrids,
        gridProfit: detail.gridProfit,
        totalFundingFee: detail.kind === 'futures_grid' ? detail.totalFundingFee : 0,
        investment: detail.investment,
        unrealizedPnl: detail.kind === 'futures_grid' ? detail.unrealizedPnl : null,
        price: this.livePrice.get(detail.symbol)?.price ?? mark,
        status: detail.status,
      };
      const r = applySnapshot(
        today,
        snap,
        settings.dayBoundary,
        TZ,
        startOfDay(now, settings.dayBoundary, TZ),
      );
      today = r.row;
      // Opened late in the day: start from what the background job saw near midnight, if it ran.
      const base = this.bgDayStart.get(id);
      if (today.partial && !prev.today && base && settings.dayBoundary === 'local') {
        today = {
          ...today,
          gridProfitStart: base.profit,
          gridsStart: base.grids ?? today.gridsStart,
          partial: false,
        };
        this.bgDayStart.delete(id);
      }
      if (r.closed) {
        void (async () => (await db()).put('daily', r.closed!))();
        this.patchBot(id, { yesterday: r.closed });
      }
      if (
        prev.detail.kind !== 'future_hedge_grid' &&
        'completedGrids' in prev.detail &&
        prev.detail.completedGrids !== null &&
        detail.completedGrids !== null &&
        detail.completedGrids > prev.detail.completedGrids
      ) {
        const n = detail.completedGrids - prev.detail.completedGrids;
        this.activity('fill', detail.symbol, `${n} grid${n > 1 ? 's' : ''} completed`);
      }
    }
    let pausedAt = prev.pausedAt;
    if (detail.status === 'paused' && was !== 'paused') pausedAt = pausedAt ?? now;
    if (detail.status === 'running') pausedAt = null;
    // Status changed without us acting → tell the user.
    if (
      prev.updatedAt > 0 &&
      !prev.pending &&
      was !== detail.status &&
      ['running', 'paused', 'canceled'].includes(detail.status)
    ) {
      const plan = this.plansStore[id];
      if (this.consumeNativeHandled(id, now)) {
        // Already handled and notified by Android's background resume service.
      } else if (was === 'running' && prev.armedPause?.executor === 'pionex' && detail.status !== 'canceled') {
        this.activity('pause', detail.symbol, 'Pionex pause trigger fired at the grid line');
        this.raise(
          'state_changed',
          detail.symbol,
          `${short(detail.symbol)} paused at the grid line`,
          'Your pause-at-next-line trigger fired in Pionex.',
        );
        void this.addAudit({
          id: newId(),
          ts: now,
          botId: id,
          symbol: detail.symbol,
          action: 'trigger_fired',
          priceAtAction: this.livePrice.get(detail.symbol)?.price ?? null,
          detail: { executor: 'pionex', kind: 'pause' },
          result: 'ok',
        });
      } else if (was === 'paused' && detail.status === 'running' && plan) {
        this.activity('resume', detail.symbol, 'Pionex resume trigger fired, grid resumed');
        this.raise(
          'state_changed',
          detail.symbol,
          `${short(detail.symbol)} grid resumed`,
          'Your Pionex-side resume trigger fired.',
        );
        void this.addAudit({
          id: newId(),
          ts: now,
          botId: id,
          symbol: detail.symbol,
          action: 'trigger_fired',
          priceAtAction: this.livePrice.get(detail.symbol)?.price ?? null,
          detail: { executor: 'pionex' },
          result: 'ok',
        });
        void this.clearPlan(id);
      } else if (['running', 'paused', 'canceled'].includes(was)) {
        this.raise(
          'state_changed',
          detail.symbol,
          `${short(detail.symbol)} is now ${detail.status}`,
          'The bot changed state outside GridWatch.',
        );
      }
    }
    // Liquidation distance alert
    if (detail.kind === 'futures_grid' && detail.liquidationPrice && mark) {
      const dist = (Math.abs(mark - detail.liquidationPrice) / mark) * 100;
      if (dist < settings.liqWarnPct / 2)
        this.raise(
          'liquidation_distance',
          detail.symbol,
          `${short(detail.symbol)} liquidation ${dist.toFixed(1)}% away`,
          `Liquidation at ${detail.liquidationPrice}.`,
        );
    }
    if ('grid' in detail) {
      const p = this.livePrice.get(detail.symbol)?.price;
      if (p && detail.status === 'running' && (p > detail.grid.upper || p < detail.grid.lower)) {
        this.raise(
          'out_of_range',
          detail.symbol,
          `${short(detail.symbol)} price is outside the grid range`,
          `Range ${detail.grid.lower}–${detail.grid.upper}.`,
        );
      }
    }
    let pauseRecord = prev.pauseRecord;
    if ('grid' in detail) {
      const lp = this.livePrice.get(detail.symbol)?.price ?? mark;
      const before = prev.pauseRecord;
      pauseRecord = { ...this.ledger.observe(id, detail.grid, detail.status, lp, now) };
      this.trackPauseEpisode(id, detail, prev, before, pauseRecord, lp, now);
    }
    // Pionex-side pause trigger: Pionex's own record is the truth (set elsewhere, fired, or cancelled
    // in the Pionex app). A trigger this app just set may not show in the first poll or two.
    let armedPause = prev.armedPause;
    if (detail.kind === 'futures_grid') {
      const t = detail.pauseTriggers;
      const has = !!t && (t.up !== null || t.down !== null);
      if (has && (detail.status === 'running' || detail.status === 'pausing')) {
        if (armedPause?.executor !== 'pionex')
          armedPause = {
            side: t!.up !== null && t!.down !== null ? 'either' : t!.up !== null ? 'sell' : 'buy',
            up: t!.up,
            down: t!.down,
            upLine: t!.up,
            downLine: t!.down,
            opts: { keepTakeProfit: true, keepStopLoss: true },
            armedAt: now,
            executor: 'pionex',
          };
      } else if (
        armedPause?.executor === 'pionex' &&
        (detail.status === 'paused' || now - (this.pionexArmedAt.get(id) ?? 0) > 20_000)
      ) {
        armedPause = null;
      }
    }
    this.patchBot(id, {
      detail,
      mark,
      armedPause,
      // No trade feed for this market (e.g. coin-margined): show the mark price.
      ...(!this.livePrice.has(detail.symbol) && mark ? { price: mark } : {}),
      today,
      pausedAt,
      pauseRecord,
      updatedAt: now,
      fundingRate: rate,
      nextFundingTime: nextFunding,
    });
    // Sync right away when a poll shows a bot paused and Android lacks its watched plan.
    if (
      isAndroid() &&
      this.plansLoaded &&
      this.store.get().mode === 'relay' &&
      detail.status === 'paused'
    ) {
      const stored = this.plansStore[id];
      const rt = this.store.get().bots[id]?.plan;
      if (
        stored &&
        isDeviceWatchedPlan(stored.plan) &&
        (!rt || rt.status === 'watching') &&
        !nativePlanFor(this.store.get().nativeResume, stored.plan.id) &&
        (was !== 'paused' || now - this.lastNativeResyncAt >= 60_000)
      ) {
        this.lastNativeResyncAt = now;
        void this.syncNative();
      }
    }
  }

  /** Pause history: opens an episode when a bot is paused, scores it when it resumes. */
  private trackPauseEpisode(
    id: string,
    detail: BotDetail,
    prev: BotView,
    before: PauseRecord | null,
    rec: PauseRecord,
    price: number | null,
    now: number,
  ): void {
    if (detail.kind !== 'futures_grid' && detail.kind !== 'spot_grid') return;
    if (detail.status === 'paused' && rec.ref) {
      if (!this.pauseHistory.open(id)) {
        const coinPx = detail.kind === 'futures_grid' && detail.coinMargined ? (prev.mark ?? price) : 1;
        const perGrid =
          detail.gridProfit !== null && detail.completedGrids && detail.completedGrids > 0 && coinPx
            ? (detail.gridProfit / detail.completedGrids) * coinPx
            : null;
        this.pauseHistory.start({
          botId: id,
          symbol: detail.symbol,
          pausedAt: rec.ref.ts,
          pausePrice: rec.ref.price,
          pauseLine: rec.ref.line,
          approx: rec.ref.approx,
          perGridUsd: perGrid,
        });
        this.store.set({ pauseHistory: [...this.pauseHistory.list] });
      }
    } else if (detail.status === 'running' && prev.detail.status === 'paused' && before?.ref && price) {
      const e = this.pauseHistory.finish(id, detail.grid, price, before.lots, now);
      if (e?.payoff) {
        const n = e.payoff.net;
        const usd = e.perGridUsd !== null ? ` (about $${Math.abs(n * e.perGridUsd).toFixed(2)})` : '';
        this.activity(
          'info',
          detail.symbol,
          `Pause result: ${n >= 0 ? '+' : '-'}${Math.abs(n).toFixed(1)} grids${usd} versus never pausing`,
        );
      }
      this.store.set({ pauseHistory: [...this.pauseHistory.list] });
    } else if (detail.status === 'canceled' && this.pauseHistory.open(id)) {
      this.pauseHistory.drop(id);
      this.store.set({ pauseHistory: [...this.pauseHistory.list] });
    }
  }

  /** When this app set a Pionex pause trigger, so a poll that doesn't show it yet isn't read as cancelled. */
  private pionexArmedAt = new Map<string, number>();
  private bgDayStart = new Map<string, { profit: number; grids: number | null }>();
  private lastWidgetWrite = 0;

  /** Native apps only: hand the home-screen widget a fresh snapshot (at most once a minute unless forced). */
  private maybeWriteWidget(force = false): void {
    if (!isNative() || (!force && Date.now() - this.lastWidgetWrite < 60_000)) return;
    this.lastWidgetWrite = Date.now();
    const s = this.store.get();
    const bots = s.order
      .map((id) => s.bots[id])
      .filter((v): v is BotView => !!v && v.detail.status !== 'canceled')
      .map((v) => {
        const d = v.detail;
        const row = v.today;
        return {
          id: d.id,
          kind: d.kind,
          symbol: d.symbol,
          short: short(d.symbol),
          status: d.status,
          price: v.price,
          precision: v.pricePrecision,
          todayProfit: row ? row.gridProfitNow - row.gridProfitStart : null,
          dayStartGridProfit: row ? row.gridProfitStart : null,
          gridProfit: 'gridProfit' in d ? d.gridProfit : null,
          completedGrids: row ? row.gridsNow : null,
          dayStartGrids: row ? row.gridsStart : null,
          gridsToday: row ? row.gridsNow - row.gridsStart : null,
          grid: 'grid' in d ? { ...d.grid } : null,
          pauseLine: d.status === 'paused' ? (v.pauseRecord?.ref?.line ?? null) : null,
          coinMargined: d.kind === 'futures_grid' && d.coinMargined,
          dayLow: v.dayRange?.low ?? null,
          dayHigh: v.dayRange?.high ?? null,
        };
      });
    const snap: WidgetSnapshot = {
      ts: Date.now(),
      dayKey: dayKey(Date.now(), s.settings.dayBoundary, TZ),
      equity: s.equityNow,
      todayPnl: s.equityNow !== null && s.equityDayStart !== null ? s.equityNow - s.equityDayStart : null,
      bots,
      stochAlert: {
        ...s.settings.stochAlert,
        enabled: s.settings.stochAlert.enabled && s.settings.notifications,
        rsiLength: s.settings.stoch.rsiLength,
        stochLength: s.settings.stoch.stochLength,
        kSmoothing: s.settings.stoch.kSmoothing,
        dSmoothing: s.settings.stoch.dSmoothing,
      },
    };
    writeWidgetSnapshot(snap).catch(() => undefined);
  }

  private computeEquity(): void {
    const s = this.store.get();
    let total = s.balanceUsdt;
    // Wait for live prices so the first equity point (the day's baseline) isn't skewed.
    if (s.order.some((id) => s.bots[id]!.detail.kind === 'spot_grid' && !s.bots[id]!.price)) return;
    for (const id of s.order) {
      const d = s.bots[id]!.detail;
      if (d.kind === 'futures_grid' && d.coinMargined) {
        // Amounts are in the coin: value = (margin balance + uPnL) × USDT per coin.
        // (Pionex's margin balance already holds investment, extra margin and realized profit.)
        const px = s.bots[id]!.mark ?? s.bots[id]!.price;
        if (!px) return;
        const coin =
          (d.marginBalance ?? d.investment + (d.gridProfit ?? 0) + (d.totalFundingFee ?? 0)) +
          (d.unrealizedPnl ?? 0);
        total += coin * px;
      } else if (d.kind === 'futures_grid')
        total += d.investment + (d.gridProfit ?? 0) + (d.unrealizedPnl ?? 0) + (d.totalFundingFee ?? 0);
      else if (d.kind === 'spot_grid') {
        const p = s.bots[id]!.price;
        total += p ? d.baseAmount * p + d.quoteAmount : d.investment + d.gridProfit;
      }
    }
    const dayStart = startOfDay(Date.now(), s.settings.dayBoundary, TZ);
    const first = s.equityHistory.find((e) => e.ts >= dayStart);
    this.store.set({ equityNow: total, equityDayStart: first?.equity ?? s.equityDayStart ?? total });
  }

  private async persistMinute(): Promise<void> {
    const s = this.store.get();
    const d = await db();
    for (const id of s.order) {
      const row = s.bots[id]!.today;
      if (row) await d.put('daily', row);
    }
    if (s.equityNow !== null) {
      const p = { ts: Date.now(), equity: s.equityNow };
      await d.put('equity', p);
      this.store.set({ equityHistory: [...s.equityHistory, p].slice(-50_000) });
    }
    await kvSet('dedupe', this.dedupe.export());
    await kvSet('lastWatchedAt', this.lastWatchedAt);
  }

  // ------------------------------------------------------------------ 1 s tick: stoch, plans, staleness

  private tick(): void {
    const now = Date.now();
    this.handleWatchGap(now);
    for (const sym of this.symbols()) this.updateStoch(sym);
    if (this.store.get().lastUpdate > 0) this.computeEquity();
    const s = this.store.get();
    const stale = s.lastUpdate > 0 && now - s.lastUpdate > 30_000;
    if (stale && s.connection === 'live') this.store.set({ connection: 'stale' });
    if (s.toast && now > s.toast.until) this.store.set({ toast: null });
    if (
      s.mode === 'relay' &&
      !isNative() &&
      s.settings.autoLockMinutes > 0 &&
      now - lastInteraction > s.settings.autoLockMinutes * 60_000
    )
      this.lock();
    const androidRelay = isAndroid() && s.mode === 'relay';
    const retryGapSyms = new Map<string, number>();
    for (const id of s.order) {
      const v = s.bots[id]!;
      const rt = v.plan;
      if (!rt || rt.status !== 'watching' || v.detail.status !== 'paused') continue;
      // On Android, while the phone service is healthy (or firing), it owns firing this plan.
      if (androidRelay && shouldWebTickSkipPlan(s.nativeResume, rt.plan.id, now)) continue;
      // Wait for gap-candle verification after sleep/disconnect before evaluating.
      if (rt.checkingGap) {
        if (
          rt.gapSince != null &&
          !this.gapCheckInFlight.has(v.detail.symbol) &&
          now - (this.lastGapRetry.get(v.detail.symbol) ?? 0) >= 10_000
        ) {
          const prevFrom = retryGapSyms.get(v.detail.symbol);
          retryGapSyms.set(
            v.detail.symbol,
            prevFrom != null ? Math.min(prevFrom, rt.gapSince) : rt.gapSince,
          );
        }
        continue;
      }
      const decision = evaluatePlan(rt.plan, {
        now,
        pausedAt: rt.pausedAt,
        priceSatisfied: rt.priceWatcher?.satisfied ?? false,
        stochSatisfied: rt.stoch?.satisfied ?? false,
        lastWatchedAt: rt.gapSince ?? this.lastWatchedAt,
        crossedWhileUnwatched: rt.crossedWhileUnwatched ?? false,
        stochWhileUnwatched: rt.stochWhileUnwatched ?? false,
      });
      if (
        rt.gapSince != null &&
        !rt.crossedWhileUnwatched &&
        !rt.stochWhileUnwatched &&
        decision.action === 'wait'
      ) {
        rt.gapSince = null;
      }
      if (decision.action === 'resume') void this.fireResume(id, decision.reason);
      else if (decision.action === 'ask' || decision.action === 'notify_missed') {
        rt.status = 'asking';
        rt.note = decision.reason;
        this.raise(
          'auto_resume_reminder',
          v.detail.symbol,
          `${short(v.detail.symbol)}: ${decision.reason}`,
          'Resume now?',
        );
        this.patchBot(id, { plan: { ...rt } });
      } else if (decision.action === 'max_wait') {
        if (decision.outcome === 'resume') void this.fireResume(id, 'maximum wait reached');
        else {
          rt.status = decision.outcome === 'notify' ? 'asking' : 'fired';
          rt.note = 'Maximum wait reached';
          this.raise(
            'auto_resume_reminder',
            v.detail.symbol,
            `${short(v.detail.symbol)}: resume condition not met in time`,
            decision.outcome === 'notify' ? 'Open to decide.' : 'Staying paused.',
          );
          this.patchBot(id, { plan: { ...rt } });
        }
      }
    }
    for (const [sym, from] of retryGapSyms) void this.checkGapCandles(sym, from, now);
  }

  private async fireResume(id: string, reason: string): Promise<void> {
    const v = this.store.get().bots[id];
    if (!v?.plan || !this.controller || v.detail.kind !== 'futures_grid') return;
    const planId = v.plan.plan.id;
    if (this.firingPlans.has(planId)) return;
    this.firingPlans.add(planId);
    try {
      // Re-check: still paused and still allowed to control.
      if (v.detail.status !== 'paused' || this.store.get().caps?.botControl === 'no') {
        v.plan.status = 'failed';
        v.plan.note = 'The bot is no longer paused, or this key lost control permission.';
        this.patchBot(id, { plan: { ...v.plan } });
        return;
      }
      let claimed = false;
      if (isAndroid() && this.store.get().mode === 'relay' && isDeviceWatchedPlan(v.plan.plan)) {
        let claim = await claimResume(planId);
        if (claim.supported && claim.status === 'unknown') {
          await this.syncNative(false);
          claim = await claimResume(planId);
        }
        if (claim.supported && !claim.granted) {
          if (claim.status === 'firing' || claim.status === 'finished') {
            void this.pollNativeState();
          } else {
            const cur = this.store.get().bots[id];
            const rt = cur?.plan;
            if (rt && rt.plan.id === planId) {
              rt.status = 'asking';
              rt.note = `${reason} — could not confirm lock with the phone service (${claim.status}). Resume manually if needed.`;
              this.raise(
                'auto_resume_reminder',
                cur.detail.symbol,
                `${short(cur.detail.symbol)}: ${reason}`,
                'Resume now?',
              );
              this.patchBot(id, { plan: { ...rt } });
            }
          }
          return;
        }
        claimed = claim.supported && claim.granted;
      }
      v.plan.status = 'fired';
      this.patchBot(id, { pending: 'resuming' });
      const r = await settle(this.controller.resume(v.detail, { reason }));
      if (claimed) {
        if (r.ok) this.locallyFinishedPlanIds.add(planId);
        await finishResumeClaim(planId, r.ok, r.ok ? reason : r.message);
      }
      this.patchBot(id, { pending: null, lastError: r.ok ? null : r.message });
      if (r.ok) {
        const price = r.confirmedPrice?.toFixed(v.pricePrecision) ?? '';
        this.raise(
          'state_changed',
          v.detail.symbol,
          `${short(v.detail.symbol)} ${reason}, grid resumed`,
          `Price ${price}.`,
        );
        this.activity('resume', v.detail.symbol, `Resumed: ${reason}`);
        await this.clearPlan(id);
        void this.poll();
      } else {
        this.raise('control_failed', v.detail.symbol, `${short(v.detail.symbol)} resume failed`, r.message);
        v.plan.status = 'failed';
        v.plan.note = r.message;
        this.patchBot(id, { plan: { ...v.plan } });
      }
    } finally {
      this.firingPlans.delete(planId);
    }
  }

  // ------------------------------------------------------------------ controls

  stepUpValid(): boolean {
    return Date.now() < this.store.get().stepUpUntil;
  }

  /** Says why a control can't run instead of doing nothing. */
  private controlReady(botId: string, what: string): boolean {
    const v = this.store.get().bots[botId];
    const why = !this.controller
      ? 'Not connected to Pionex yet. Wait a moment and try again.'
      : !v
        ? 'This bot is no longer listed.'
        : v.detail.kind !== 'futures_grid'
          ? 'Only futures grid bots can be paused or resumed from the app.'
          : null;
    if (why) {
      desktopLog(`${what} not sent: ${why}`);
      this.toast(why, 'down');
      return false;
    }
    return true;
  }

  grantStepUp(): void {
    this.store.set({ stepUpUntil: Date.now() + this.store.get().settings.stepUpMinutes * 60_000 });
  }

  controlsBlockedReason(botId: string): string | null {
    const s = this.store.get();
    const v = s.bots[botId];
    if (!v) return 'Unknown bot';
    if (v.detail.kind === 'spot_grid') return 'Pionex has no API pause for Spot Grid bots.';
    if (v.detail.kind !== 'futures_grid')
      return 'Cross-margin and copy bots are view-only in the Pionex API.';
    if (!s.caps) return 'Checking key permissions…';
    if (s.caps.botControl === 'no')
      return 'View only: pause and resume need a Pionex key with Bot trading permission. Your current key can only read.';
    if (s.connection !== 'live') return 'Controls are off while price data is stale.';
    if (!v.price || Date.now() - (this.livePrice.get(v.detail.symbol)?.ts ?? 0) > 30_000)
      return 'Waiting for live prices.';
    return null;
  }

  async pause(
    botId: string,
    opts: {
      keepTakeProfit?: boolean;
      keepStopLoss?: boolean;
      plan?: Omit<ResumePlan, 'id' | 'botId' | 'symbol' | 'createdAt' | 'reference'> | null;
      quick?: { offset: QuickPauseOffset; direction: Direction } | null;
      profile?: SavedTriggerConfig | null;
      timerMs?: number | null;
    } = {},
  ): Promise<boolean> {
    const v = this.store.get().bots[botId];
    if (!this.controlReady(botId, 'pause')) return false;
    if (!v || v.detail.kind !== 'futures_grid' || !this.controller) return false;
    const bot = v.detail;
    const move5m = v.move5m ?? 0;
    const isCustom = !!(opts.quick || opts.profile);
    desktopLog(`pause ${bot.symbol} start`);
    this.patchBot(botId, { pending: 'pausing', lastError: null });
    const r = await settle(
      this.controller.pause(bot, {
        keepTakeProfit: opts.keepTakeProfit ?? true,
        keepStopLoss: opts.keepStopLoss ?? true,
        action: isCustom ? 'quick_pause' : 'pause',
      }),
    );
    if (!r.ok) {
      desktopLog(`pause ${bot.symbol} failed: ${r.message}`);
      this.controlRefused(r);
      this.patchBot(botId, { pending: null, lastError: r.message });
      this.toast(r.message, 'down');
      navigator.vibrate?.([30, 60, 30]);
      return false;
    }
    desktopLog(`pause ${bot.symbol} ok`);
    navigator.vibrate?.(40);
    this.controlWorked();
    const ref = r.confirmedPrice ?? v.price ?? 0;
    this.patchBot(botId, {
      pending: null,
      detail: r.detail ?? { ...bot, status: 'paused' },
      pausedAt: r.confirmedAt,
      pausePriceLocal: ref,
      pauseRecord:
        ref > 0
          ? { ...this.ledger.paused(botId, bot.grid, ref, r.confirmedAt ?? Date.now()) }
          : v.pauseRecord,
    });
    this.activity(
      'pause',
      bot.symbol,
      `${isCustom ? 'Custom paused' : 'Paused'} at ${ref.toFixed(v.pricePrecision)}`,
    );

    let plan: ResumePlan | null = null;
    const settings = this.store.get().settings;
    let announce = (): void => this.toast(`Paused ${short(bot.symbol)}`, 'warn');
    if (opts.profile) {
      const resolved = resolveSavedTrigger(opts.profile, {
        refPrice: ref,
        precision: v.pricePrecision,
        grid: bot.grid,
        move5m,
        settings,
        source: 'quick_pause',
      });
      if (resolved.error) {
        this.toast(
          `Paused ${short(bot.symbol)}, but auto-resume was not set: ${resolved.error}`,
          'down',
          { label: 'Set', botId, kind: 'edit_trigger' },
          8_000,
        );
        return true;
      }
      if (resolved.draft) {
        plan = {
          ...this.basePlan(botId, bot.symbol, ref, r.confirmedAt ?? Date.now(), 'quick_pause'),
          ...resolved.draft,
        };
        if (resolved.timerMs) {
          plan.timer = {
            at: Date.now() + resolved.timerMs,
            mode: resolved.draft.timer?.mode ?? 'whichever_first',
          };
        }
        const label = summarizeTriggerProfile(opts.profile);
        const levels = plan.price
          ? [
              plan.price.up !== null ? `≥ ${plan.price.up.toFixed(v.pricePrecision)}` : null,
              plan.price.down !== null ? `≤ ${plan.price.down.toFixed(v.pricePrecision)}` : null,
            ]
              .filter(Boolean)
              .join(' / ')
          : '';
        const detail = levels ? `${label} (${levels})` : label;
        announce = () =>
          this.toast(
            `Paused ${short(bot.symbol)} · resumes on ${detail}`,
            'warn',
            { label: 'Edit', botId, kind: 'edit_trigger' },
            5_000,
          );
      }
    } else if (opts.quick) {
      let lv;
      try {
        lv = quickPauseLevels(ref, opts.quick.offset, opts.quick.direction, v.pricePrecision, bot.grid);
      } catch (e) {
        // The pause itself worked; say plainly that auto-resume could not be armed.
        this.toast(
          `Paused ${short(bot.symbol)}, but auto-resume was not set: ${(e as Error).message}`,
          'down',
          { label: 'Set', botId, kind: 'edit_trigger' },
          8_000,
        );
        return true;
      }
      plan = this.basePlan(botId, bot.symbol, ref, r.confirmedAt ?? Date.now(), 'quick_pause');
      // Grid offsets fire the moment price is just past the line (the margin covers slippage), so
      // Pionex can watch them; percent and price offsets keep the anti-wick setting.
      const antiWick = opts.quick.offset.kind === 'grids' ? ({ mode: 'none' } as const) : settings.antiWick;
      plan.price = { up: lv.up, down: lv.down, executor: 'device', antiWick };
      plan.combine = 'price_only';
      plan.askFirst = settings.askFirst;
      if (settings.stochResume.enabled) this.applyStochDefaults(plan, move5m);
      if (opts.timerMs) plan.timer = { at: Date.now() + opts.timerMs, mode: 'whichever_first' };
      const levels = [
        lv.up !== null ? `≥ ${lv.up.toFixed(v.pricePrecision)}` : null,
        lv.down !== null ? `≤ ${lv.down.toFixed(v.pricePrecision)}` : null,
      ]
        .filter(Boolean)
        .join(' / ');
      const g = opts.quick.offset.kind === 'grids' ? opts.quick.offset.value : 0;
      const after = g ? ` after ${g === 1 ? 'the next grid line' : `${g} grids`}` : '';
      announce = () =>
        this.toast(
          `Quick paused ${short(bot.symbol)} · resumes${after} at ${levels}`,
          'warn',
          { label: 'Edit', botId, kind: 'edit_trigger' },
          5_000,
        );
      // The controller already logged the pause; the levels are logged with the trigger.
    } else if (opts.plan) {
      plan = { ...this.basePlan(botId, bot.symbol, ref, r.confirmedAt ?? Date.now(), 'pause'), ...opts.plan };
      if (opts.timerMs)
        plan.timer = { at: Date.now() + opts.timerMs, mode: plan.timer?.mode ?? 'whichever_first' };
    } else if (opts.timerMs) {
      plan = this.basePlan(botId, bot.symbol, ref, r.confirmedAt ?? Date.now(), 'pause');
      plan.timer = { at: Date.now() + opts.timerMs, mode: 'whichever_first' };
      const mins = Math.round(opts.timerMs / 60_000);
      announce = () => this.toast(`Paused ${short(bot.symbol)} · auto-resume in ${mins} min`, 'warn');
    }
    if (plan) await this.setPlan(botId, plan);
    announce();
    return true;
  }

  private basePlan(
    botId: string,
    symbol: string,
    ref: number,
    at: number,
    source: ResumePlan['source'],
  ): ResumePlan {
    const s = this.store.get().settings;
    return {
      id: newId(),
      botId,
      symbol,
      createdAt: Date.now(),
      reference: { price: ref, confirmedAt: at },
      combine: 'price_only',
      minPauseMs: s.stochResume.minPauseMinutes * 60_000,
      askFirst: s.askFirst,
      source,
      ...(s.stochResume.maxWaitHours
        ? { maxWait: { ms: s.stochResume.maxWaitHours * 3_600_000, outcome: s.stochResume.maxWaitOutcome } }
        : {}),
    };
  }

  private applyStochDefaults(plan: ResumePlan, move5m: number): void {
    const d = this.store.get().settings.stochResume;
    plan.stoch = {
      timeframes: d.timeframes,
      required: d.required,
      condition: d.condition === 'smart' ? smartDefaultCondition(move5m) : d.condition,
      evaluate: d.evaluate,
    };
    plan.combine = plan.price ? d.combine : 'stoch_only';
  }

  /** The lines "pause after X grids" would use right now (1 = next grid line on the gauge). */
  pauseLinesFor(botId: string, grids = 1) {
    const v = this.store.get().bots[botId];
    if (!v || !('grid' in v.detail) || !v.price) return null;
    const n = Math.min(50, Math.max(1, Math.round(grids)));
    return snapGridTriggers(linesAway(v.detail.grid, v.price, n, 0.05), v.pricePrecision);
  }

  linePauseDefault(botId: string): LinePauseDefault {
    const v = this.store.get().bots[botId];
    if (!v) return { grids: 1, side: 'either' };
    return getLinePauseDefault(v.detail.symbol, this.store.get().settings);
  }

  async saveLinePauseDefault(symbol: string, def: LinePauseDefault): Promise<void> {
    const s = this.store.get().settings;
    const key = symbolKey(symbol);
    await this.updateSettings({
      linePause: {
        ...s.linePause,
        [key]: { grids: Math.min(50, Math.max(1, Math.round(def.grids))), side: def.side },
      },
    });
  }

  /**
   * Pause as soon as price crosses `grids` buy and/or sell lines (default 1 = next grid line).
   * Sent to Pionex as a conditional pause, so it fires even with the app closed.
   */
  async armLinePause(
    botId: string,
    side: ArmedPause['side'],
    opts: { keepTakeProfit: boolean; keepStopLoss: boolean },
    grids = 1,
  ): Promise<boolean> {
    const v = this.store.get().bots[botId];
    const count = Math.min(50, Math.max(1, Math.round(grids)));
    const n = this.pauseLinesFor(botId, count);
    if (!v || !n || v.detail.kind !== 'futures_grid') return false;
    const armed: ArmedPause = {
      side,
      grids: count,
      down: side === 'sell' ? null : n.down,
      up: side === 'buy' ? null : n.up,
      downLine: side === 'sell' ? null : n.downLine,
      upLine: side === 'buy' ? null : n.upLine,
      opts,
      armedAt: Date.now(),
      executor: 'device',
    };
    if (armed.down === null && armed.up === null) return false;
    const p = v.pricePrecision;
    const at = [
      armed.downLine !== null ? `buy line ${armed.downLine.toFixed(p)}` : null,
      armed.upLine !== null ? `sell line ${armed.upLine.toFixed(p)}` : null,
    ]
      .filter(Boolean)
      .join(' or ');
    const span = count === 1 ? '' : ` (${count} grids)`;
    let note = 'Pionex watches it, even with the app closed.';
    if (this.controller) {
      this.patchBot(botId, { armedPause: { ...armed, executor: 'pionex' } });
      const r = await this.controller.pauseAt(v.detail, {
        triggerUp: armed.up,
        triggerDown: armed.down,
        keepTakeProfit: opts.keepTakeProfit,
        keepStopLoss: opts.keepStopLoss,
        pricePrecision: p,
      });
      if (r.ok) {
        armed.executor = 'pionex';
        this.pionexArmedAt.set(botId, Date.now());
      } else
        note = `Pionex refused the pause trigger (${r.message}), so this ${deviceWord()} watches it while the app is open.`;
    } else note = 'Watched while the app is open.';
    this.patchBot(botId, { armedPause: armed });
    this.toast(`${short(v.detail.symbol)} pauses at the ${at}${span}. ${note}`, 'warn', undefined, 6_000);
    this.activity(
      'pause',
      v.detail.symbol,
      `Armed: pause at the ${at}${span} (${armed.executor === 'pionex' ? 'Pionex' : 'this device'})`,
    );
    return true;
  }

  /** Pionex's API can't cancel a conditional pause: that one is cancelled in the Pionex app. */
  cancelArmedPause(botId: string): void {
    const v = this.store.get().bots[botId];
    if (v?.armedPause?.executor === 'pionex') {
      this.toast(
        "Pionex's API can't cancel a pause trigger. Cancel it in the Pionex app (open the bot, then its pause settings); GridPilot updates within a few seconds.",
        'warn',
        undefined,
        9_000,
      );
      return;
    }
    this.patchBot(botId, { armedPause: null });
  }

  /** Resume through a Pionex-side trigger at the grid lines just below and above the price. */
  async resumeAtNextLine(botId: string): Promise<{ ok: boolean; message: string }> {
    const v = this.store.get().bots[botId];
    if (!v || v.detail.kind !== 'futures_grid' || !v.price)
      return { ok: false, message: 'No live price yet.' };
    const n = snapGridTriggers(nextLines(v.detail.grid, v.price, 'adjacent'), v.pricePrecision);
    if (n.up === null && n.down === null) return { ok: false, message: 'Price is outside the grid.' };
    const plan = this.basePlan(
      botId,
      v.detail.symbol,
      v.pausePriceLocal ?? v.price,
      v.pausedAt ?? Date.now(),
      'edited',
    );
    plan.price = { up: n.up, down: n.down, executor: 'pionex', antiWick: { mode: 'none' } };
    plan.combine = 'price_only';
    plan.askFirst = false;
    return this.setPlan(botId, plan);
  }

  quickDefaults(botId: string) {
    const v = this.store.get().bots[botId]!;
    return quickPauseDefaultFor(v.detail.symbol.replace(/_PERP$/, ''), this.store.get().settings.quickPause);
  }

  triggerProfiles(botId: string): SymbolTriggerProfiles {
    const v = this.store.get().bots[botId]!;
    return getSymbolProfiles(v.detail.symbol, this.store.get().settings);
  }

  defaultTriggerProfile(botId: string): { slot: TriggerProfileSlot; config: SavedTriggerConfig } {
    const all = this.triggerProfiles(botId);
    return { slot: all.defaultSlot, config: all.profiles[all.defaultSlot] };
  }

  async saveTriggerProfile(
    symbol: string,
    slot: TriggerProfileSlot,
    config: SavedTriggerConfig,
    makeDefault = false,
  ): Promise<void> {
    const s = this.store.get().settings;
    const key = symbolKey(symbol);
    const cur = getSymbolProfiles(symbol, s);
    await this.updateSettings({
      triggerProfiles: {
        ...s.triggerProfiles,
        [key]: {
          defaultSlot: makeDefault ? slot : cur.defaultSlot,
          profiles: { ...cur.profiles, [slot]: { ...config, kinds: [...config.kinds] } },
        },
      },
    });
  }

  async customPause(
    botId: string,
    override?: SavedTriggerConfig,
    opts?: { keepTakeProfit?: boolean; keepStopLoss?: boolean },
  ): Promise<boolean> {
    const profile = override ?? this.defaultTriggerProfile(botId).config;
    return this.pause(botId, {
      keepTakeProfit: opts?.keepTakeProfit ?? true,
      keepStopLoss: opts?.keepStopLoss ?? true,
      profile,
    });
  }

  async quickPause(
    botId: string,
    override?: { offset: QuickPauseOffset; direction: Direction },
  ): Promise<boolean> {
    if (override) return this.pause(botId, { quick: override });
    return this.customPause(botId);
  }

  /** Arm a resume plan. Plain price triggers go to Pionex; the rest is watched on the device. */
  async setPlan(botId: string, plan: ResumePlan): Promise<{ ok: boolean; message: string }> {
    const v = this.store.get().bots[botId];
    if (!v || v.detail.kind !== 'futures_grid' || !this.controller)
      return { ok: false, message: 'Unknown bot' };
    // Every edit/arm gets a fresh id so it is never confused with a previously finished plan on Android.
    const nextPlan: ResumePlan = {
      ...plan,
      id: newId(),
      ...(plan.price ? { price: { ...plan.price } } : {}),
    };
    const executor = priceExecutorFor(nextPlan);
    if (nextPlan.price) nextPlan.price = { ...nextPlan.price, executor };
    if (nextPlan.price && executor === 'pionex') {
      const r = await settle(
        this.controller.resume(v.detail, {
          triggerUp: nextPlan.price.up,
          triggerDown: nextPlan.price.down,
          pricePrecision: v.pricePrecision,
        }),
      );
      if (!r.ok) {
        this.toast(r.message, 'down');
        // Fall back to watching on this device so the user's intent isn't lost.
        nextPlan.price = { ...nextPlan.price, executor: 'device' };
      }
    } else if (v.detail.resumeTriggers?.up || v.detail.resumeTriggers?.down) {
      // Moving from a Pionex-side trigger to a device-side plan: clear Pionex's.
      await this.client?.cancelResumeTrigger(botId).catch(() => undefined);
    }
    this.plansStore[botId] = { plan: nextPlan, pausedAt: nextPlan.reference?.confirmedAt ?? Date.now() };
    await kvSet('plans', this.plansStore);
    this.patchBot(botId, { plan: this.runtimeFor(nextPlan, this.plansStore[botId]!.pausedAt) });
    await this.syncNative();
    // A Pionex-side trigger was already logged by the controller when it was sent.
    if (nextPlan.price?.executor !== 'pionex' || nextPlan.stoch || nextPlan.timer)
      void this.addAudit({
        id: newId(),
        ts: Date.now(),
        botId,
        symbol: v.detail.symbol,
        action: 'set_trigger',
        priceAtAction: v.price,
        detail: {
          source: nextPlan.source,
          combine: nextPlan.combine,
          up: nextPlan.price?.up ?? null,
          down: nextPlan.price?.down ?? null,
          executor: nextPlan.price?.executor ?? 'device',
          stoch: nextPlan.stoch ? `${nextPlan.stoch.timeframes.join('/')} ${nextPlan.stoch.condition.kind}` : null,
          timer: nextPlan.timer ? new Date(nextPlan.timer.at).toISOString() : null,
        },
        result: 'ok',
      });
    return { ok: true, message: 'Trigger set' };
  }

  private runtimeFor(plan: ResumePlan, pausedAt: number): PlanRuntime {
    const st = this.store.get().settings;
    const lv = { overbought: st.stoch.overbought, oversold: st.stoch.oversold };
    const pionexOnly = !isDeviceWatchedPlan(plan);
    return {
      plan,
      pausedAt,
      priceWatcher:
        plan.price && plan.price.executor === 'device'
          ? new PriceTriggerWatcher(plan.price.up, plan.price.down, plan.price.antiWick)
          : null,
      stoch: plan.stoch ? new StochConditionTracker(plan.stoch, lv) : null,
      status: pionexOnly ? 'pionex' : 'watching',
      note: null,
    };
  }

  private async restorePlans(): Promise<void> {
    const now = Date.now();
    const s = this.store.get();
    const androidRelay = isAndroid() && s.mode === 'relay';
    const toCheck = new Map<string, number>();
    for (const [id, p] of Object.entries(this.plansStore)) {
      const v = this.store.get().bots[id];
      if (!v || v.detail.status === 'running' || v.detail.status === 'canceled') {
        delete this.plansStore[id];
        continue;
      }
      const rt = this.runtimeFor(p.plan, p.pausedAt);
      if (androidRelay) {
        const ov = this.nativePlanOverlays.get(p.plan.id);
        const np = nativePlanFor(s.nativeResume, p.plan.id);
        if (ov) {
          rt.status = ov.status;
          rt.note = ov.note;
        } else if (np?.status === 'asking') {
          rt.status = 'asking';
          rt.note = np.note ?? 'Resume now?';
        } else if (np?.status === 'failed') {
          rt.status = 'failed';
          rt.note = np.note ?? 'Background resume failed';
        } else if (np?.status === 'stopped') {
          rt.status = 'fired';
          rt.note = np.note ?? 'Maximum wait reached';
        }
      }
      // The app was closed: anything due while unwatched must ask, never resume late.
      if (rt.status === 'watching') {
        const effLastWatched = androidRelay
          ? effectivePlanLastWatchedAt(this.savedLastWatchedAt, s.nativeResume, p.plan.id)
          : this.savedLastWatchedAt;
        const nativeHealthy = androidRelay && isNativeWatcherHealthy(s.nativeResume, p.plan.id, now);
        if (!nativeHealthy) {
          rt.note = 'Watching resumed when the app opened.';
          if (effLastWatched !== null && now - effLastWatched > WATCH_GAP_MS) {
            rt.gapSince = effLastWatched;
            if ((rt.plan.price && rt.plan.price.executor === 'device') || rt.plan.stoch) {
              rt.checkingGap = true;
              rt.gapNeedsBaseline = true;
              const prevFrom = toCheck.get(v.detail.symbol);
              toCheck.set(
                v.detail.symbol,
                prevFrom != null ? Math.min(prevFrom, effLastWatched) : effLastWatched,
              );
            } else {
              rt.gapCheckedTo = now;
            }
          }
        }
      }
      this.patchBot(id, { plan: rt, pausedAt: p.pausedAt });
    }
    for (const [sym, from] of toCheck) void this.checkGapCandles(sym, from, now);
    await kvSet('plans', this.plansStore);
    this.plansLoaded = true;
    await this.syncNative();
  }

  /** Restore saved resume plans from an encrypted backup. */
  async importPlans(plans: Record<string, { plan: ResumePlan; pausedAt: number }>): Promise<void> {
    this.plansStore = { ...plans };
    await kvSet('plans', this.plansStore);
    if (this.store.get().phase === 'ready') await this.restorePlans();
  }

  async clearPlan(botId: string, cancelPionex = false): Promise<void> {
    const v = this.store.get().bots[botId];
    if (cancelPionex && v?.plan?.plan.price?.executor === 'pionex')
      await this.client?.cancelResumeTrigger(botId).catch(() => undefined);
    if (v?.plan && cancelPionex)
      void this.addAudit({
        id: newId(),
        ts: Date.now(),
        botId,
        symbol: v.detail.symbol,
        action: 'cancel_trigger',
        priceAtAction: v.price,
        detail: {},
        result: 'ok',
      });
    delete this.plansStore[botId];
    await kvSet('plans', this.plansStore);
    this.patchBot(botId, { plan: null });
    await this.syncNative();
  }

  /** A pause or resume Pionex accepted proves the key has Bot trading. */
  /** Pionex refused a real pause or resume for lack of permission: the key is read only. */
  private controlRefused(r: { permissionDenied?: boolean }): void {
    const caps = this.store.get().caps;
    if (r.permissionDenied && caps && caps.botControl !== 'no')
      this.store.set({ caps: { ...caps, botControl: 'no' } });
  }

  private controlWorked(): void {
    const caps = this.store.get().caps;
    if (caps && caps.botControl !== 'yes') this.store.set({ caps: { ...caps, botControl: 'yes' } });
  }

  async resumeNow(botId: string): Promise<boolean> {
    const v = this.store.get().bots[botId];
    if (!this.controlReady(botId, 'resume')) return false;
    if (!v || v.detail.kind !== 'futures_grid' || !this.controller) return false;
    const planEntry = v.plan?.plan ?? this.plansStore[botId]?.plan ?? null;
    let claimedPlanId: string | null = null;
    if (
      planEntry &&
      isAndroid() &&
      this.store.get().mode === 'relay' &&
      isDeviceWatchedPlan(planEntry)
    ) {
      const claim = await claimResume(planEntry.id);
      if (claim.supported && claim.status === 'firing') {
        this.toast(`${short(v.detail.symbol)} is already being resumed.`, 'warn');
        void this.pollNativeState();
        return false;
      }
      if (claim.supported && claim.granted) claimedPlanId = planEntry.id;
    }
    desktopLog(`resume ${v.detail.symbol} start`);
    this.patchBot(botId, { pending: 'resuming', lastError: null });
    const r = await settle(this.controller.resume(v.detail, { reason: 'manual' }));
    if (claimedPlanId) {
      if (r.ok) this.locallyFinishedPlanIds.add(claimedPlanId);
      await finishResumeClaim(claimedPlanId, r.ok, r.ok ? 'manual' : r.message);
    }
    desktopLog(`resume ${v.detail.symbol} ${r.ok ? 'ok' : `failed: ${r.message}`}`);
    if (!r.ok) this.controlRefused(r);
    this.patchBot(botId, {
      pending: null,
      lastError: r.ok ? null : r.message,
      ...(r.detail ? { detail: r.detail, pausedAt: null } : {}),
    });
    if (r.ok) {
      navigator.vibrate?.(40);
      this.controlWorked();
      this.toast(`Resumed ${short(v.detail.symbol)}`, 'up');
      this.activity('resume', v.detail.symbol, 'Resumed');
      await this.clearPlan(botId);
    } else this.toast(r.message, 'down');
    return r.ok;
  }

  async pauseAll(quick: boolean): Promise<{ botId: string; symbol: string; ok: boolean; message: string }[]> {
    const s = this.store.get();
    const out = [];
    for (const id of s.order) {
      const v = s.bots[id]!;
      if (v.detail.kind !== 'futures_grid' || v.detail.status !== 'running') continue;
      const ok = quick ? await this.quickPause(id) : await this.pause(id);
      out.push({
        botId: id,
        symbol: v.detail.symbol,
        ok,
        message: ok ? 'Paused' : (this.store.get().bots[id]!.lastError ?? 'Failed'),
      });
    }
    void this.addAudit({
      id: newId(),
      ts: Date.now(),
      botId: '*',
      symbol: '*',
      action: 'pause_all',
      priceAtAction: null,
      detail: { quick, count: out.length, ok: out.filter((o) => o.ok).length },
      result: out.every((o) => o.ok) ? 'ok' : 'error',
    });
    return out;
  }

  /** Candles for the chart sheet (read-only copy). */
  candleSeries(symbol: string, tf: Timeframe) {
    return [...(this.candles.get(symbol)?.[tf].series ?? [])];
  }

  /** Controls need a fresh confirmation when a real key is in use (spec: step-up). */
  private pendingStepUp: (() => void) | null = null;

  guarded(reason: string, action: () => void): void {
    if (this.store.get().mode !== 'relay' || this.stepUpValid()) {
      action();
      return;
    }
    this.pendingStepUp = action;
    if (!isNative()) {
      this.open({ kind: 'step_up', reason });
      return;
    }
    // Phone app: fingerprint / face / screen lock first; the passphrase sheet only as a fallback.
    desktopLog(`step-up asked: ${reason}`);
    void confirmIdentity(reason).then((r) => {
      desktopLog(`step-up answer: ${r}`);
      if (r === 'ok') {
        // Run the action that asked, even if another press came in meanwhile.
        if (this.pendingStepUp === null) this.pendingStepUp = action;
        this.completeStepUp(true);
      } else if (this.pendingStepUp === action) this.open({ kind: 'step_up', reason });
    });
  }

  completeStepUp(ok: boolean): void {
    const a = this.pendingStepUp;
    this.pendingStepUp = null;
    this.open(null);
    if (ok) {
      this.grantStepUp();
      desktopLog(`step-up granted, action ${a ? 'runs' : 'missing'}`);
      try {
        a?.();
      } catch (e) {
        desktopLog(`action failed: ${String(e)}`);
        this.toast(`Could not start: ${String(e)}`, 'down');
      }
    }
  }

  /** What the app made of the data, next to Pionex's raw replies, for the Settings "Data check". */
  dataCheck(): string {
    const s = this.store.get();
    return dataCheckText({
      version: 1,
      equityNow: s.equityNow,
      equityDayStart: s.equityDayStart,
      balanceUsdt: s.balanceUsdt,
      bots: s.order.map((id) => {
        const v = s.bots[id]!;
        return {
          detail: { ...v.detail, id: '(hidden)' },
          price: v.price,
          mark: v.mark,
          today: v.today && { ...v.today, botId: '(hidden)' },
        };
      }),
    });
  }

  /** Open the key form to replace the API key. Settings stay; the old key is kept until the new one is saved. */
  changeKey(): void {
    this.stop();
    this.store.set({
      ...initial,
      settings: this.store.get().settings,
      phase: 'onboarding',
      changingKey: true,
    });
  }

  /** Back out of changing the key: reconnect with the saved one. */
  async cancelChangeKey(): Promise<void> {
    this.store.set({ changingKey: false, phase: 'loading' });
    await this.boot();
  }

  async signOut(): Promise<void> {
    this.stop();
    this.plansStore = {};
    this.nativePlanOverlays.clear();
    this.nativeHandledBots.clear();
    this.locallyFinishedPlanIds.clear();
    await syncResumePlans([]).catch(() => undefined);
    await forgetBackgroundKey().catch(() => undefined);
    await kvSet('mode', null);
    this.store.set({ ...initial, settings: this.store.get().settings, phase: 'onboarding' });
  }

  // ------------------------------------------------------------------ Android background resume sync

  /** Android only: sends the full set of device-watched plans once saved plans have been loaded. */
  private async syncNative(pollAfter = true): Promise<void> {
    if (!isAndroid() || !this.plansLoaded || this.store.get().mode !== 'relay') return;
    const s = this.store.get();
    const payload = buildNativeSyncPlans(this.plansStore, s.bots, s.settings, short);
    const ok = await syncResumePlans(payload);
    if (ok) {
      if (payload.length > 0) this.lastNativeResyncAt = Date.now();
      if (pollAfter) void this.pollNativeState();
    }
  }

  /** Android only: reads native watcher status and applies any outcomes once before acking. */
  private pollNativeState(): Promise<void> {
    if (!isAndroid() || this.store.get().mode !== 'relay') return Promise.resolve();
    if (this.nativePollInFlight) return this.nativePollInFlight;
    this.nativePollInFlight = this.doPollNativeState().finally(() => {
      this.nativePollInFlight = null;
    });
    return this.nativePollInFlight;
  }

  private async doPollNativeState(): Promise<void> {
    const state = await readResumeState();
    if (!state) return;
    const now = Date.now();
    this.store.set({ nativeResume: state });

    const res = applyNativeOutcomes({
      outcomes: state.outcomes,
      plansStore: this.plansStore,
      appliedOutcomeIds: this.appliedNativeOutcomeIds,
      locallyFinishedPlanIds: this.locallyFinishedPlanIds,
      now,
      makeId: newId,
    });

    if (res.plansChanged) this.plansStore = res.nextPlansStore;
    this.appliedNativeOutcomeIds = res.nextAppliedIds;

    for (const botId of res.finishedBotIds) this.nativeHandledBots.set(botId, now);
    for (const act of res.activities) this.activity(act.kind, act.symbol, act.text);
    for (const audit of res.audits) await this.addAudit(audit);

    const curBefore = this.store.get();
    for (const planId of res.removedPlanIds) {
      this.nativePlanOverlays.delete(planId);
      for (const id of curBefore.order) {
        if (curBefore.bots[id]?.plan?.plan.id === planId) {
          this.patchBot(id, { plan: null });
        }
      }
    }
    for (const ov of res.planOverlays) {
      this.nativePlanOverlays.set(ov.planId, ov);
      const v = this.store.get().bots[ov.botId];
      if (v?.plan && v.plan.plan.id === ov.planId) {
        this.patchBot(ov.botId, { plan: { ...v.plan, status: ov.status, note: ov.note } });
      }
    }

    // Persist local state before acknowledging outcomes so a crash before ack stays idempotent.
    if (res.plansChanged) await kvSet('plans', this.plansStore);
    if (res.ackIds.length > 0) {
      await kvSet('nativeOutcomeIds', this.appliedNativeOutcomeIds);
      await ackResumeOutcomes(res.ackIds);
    }

    // Mirror current native plan status and clear stale local gaps when native is healthy.
    const cur = this.store.get();
    for (const np of state.plans) {
      const v = cur.bots[np.botId];
      if (!v?.plan || v.plan.plan.id !== np.planId) continue;
      const rt = v.plan;
      if (rt.status === 'watching') {
        if (np.status === 'asking') {
          this.patchBot(np.botId, { plan: { ...rt, status: 'asking', note: np.note ?? 'Resume now?' } });
        } else if (np.status === 'failed') {
          this.patchBot(np.botId, {
            plan: { ...rt, status: 'failed', note: np.note ?? 'Background resume failed' },
          });
        } else if (np.status === 'stopped') {
          this.patchBot(np.botId, {
            plan: { ...rt, status: 'fired', note: np.note ?? 'Maximum wait reached' },
          });
        } else if (isNativeWatcherHealthy(state, np.planId, now) && (rt.gapSince != null || rt.checkingGap)) {
          this.patchBot(np.botId, {
            plan: {
              ...rt,
              gapSince: null,
              checkingGap: false,
              gapNeedsBaseline: false,
              crossedWhileUnwatched: false,
              stochWhileUnwatched: false,
            },
          });
        }
      }
    }

    if (res.finishedBotIds.length > 0 && this.store.get().lastUpdate > 0 && !this.polling) {
      void this.poll();
    }

    // Re-sync at most once a minute if the phone service stopped or is missing an actively watched plan.
    if (this.plansLoaded && now - this.lastNativeResyncAt >= 60_000) {
      const latest = this.store.get();
      const watching = buildNativeSyncPlans(this.plansStore, latest.bots, latest.settings, short).filter(
        (p) => {
          const st = latest.bots[p.botId]?.plan?.status;
          return st === undefined || st === 'watching';
        },
      );
      if (needsNativeResync(state, watching)) {
        this.lastNativeResyncAt = now;
        void this.syncNative(false);
      }
    }
  }

  /** Android only: refreshes whether battery optimization is set to Unrestricted. */
  async refreshBatteryStatus(): Promise<void> {
    if (!isAndroid()) return;
    const res = await batteryStatus();
    if (res.supported) this.store.set({ batteryUnrestricted: res.unrestricted });
  }

  private consumeNativeHandled(botId: string, now: number): boolean {
    const ts = this.nativeHandledBots.get(botId);
    if (ts === undefined) return false;
    this.nativeHandledBots.delete(botId);
    return now - ts < 120_000;
  }

  // ------------------------------------------------------------------ demo controls (mock only)

  injectMove(symbol: string, pct: number, seconds: number): void {
    this.mock?.injectMove(symbol, pct, seconds);
    this.toast(
      `Demo: ${pct > 0 ? 'spike' : 'dip'} ${pct > 0 ? '+' : ''}${pct}% on ${short(symbol)} over ${seconds}s`,
      'neutral',
    );
  }

  // ------------------------------------------------------------------ settings, UI state

  async updateSettings(patch: Partial<Settings>): Promise<void> {
    const settings = { ...this.store.get().settings, ...patch };
    this.store.set({ settings });
    applyTheme(settings.theme);
    await kvSet('settings', settings);
    if (patch.spike || patch.perSymbolSpike)
      for (const sym of this.symbols())
        this.spikes.set(sym, new SpikeDetector(sym, this.spikeThresholds(sym)));
    if (patch.dayRangeMode || patch.dayBoundary) {
      this.dayRangeSeen.clear();
      for (const sym of this.symbols()) {
        const live = this.livePrice.get(sym)?.price ?? null;
        const dayRange = this.refreshDayRange(sym, live, false);
        this.patchBots((v) => (v.detail.symbol === sym ? { dayRange } : {}));
      }
      this.maybeWriteWidget(true);
    }
    if (patch.stoch || patch.stochPerSymbol) {
      void this.syncNative();
    }
  }

  setTab(tab: Tab): void {
    const was = this.store.get().tab;
    this.store.set({ tab, sheet: null });
    // Opening or leaving Alerts marks everything there as seen, which clears the red dot.
    if (tab === 'alerts' || was === 'alerts') this.markAlertsSeen();
  }

  markAlertsSeen(): void {
    const now = Date.now();
    this.store.set({ alertsSeenAt: now });
    try {
      localStorage.setItem('gw.alertsSeenAt', String(now));
    } catch {
      // Not stored: the dot comes back after a restart, nothing worse.
    }
  }

  open(sheet: Sheet | null): void {
    this.store.set({ sheet });
  }

  toast(text: string, tone: Toast['tone'] = 'neutral', action?: Toast['action'], ms = 3_500): void {
    this.store.set({
      toast: { id: newId(), text, tone, until: Date.now() + ms, ...(action ? { action } : {}) },
    });
  }

  dismissToast(): void {
    this.store.set({ toast: null });
  }

  // ------------------------------------------------------------------ logs

  private async addAudit(e: AuditEntry): Promise<void> {
    this.store.set((s) => ({ audit: [e, ...s.audit].slice(0, 2_000) }));
    await (await db()).put('audit', e);
  }

  private raise(type: AlertType, symbol: string | null, title: string, body: string, extraKey = ''): void {
    if (!this.dedupe.shouldSend(type, symbol, Date.now(), extraKey)) return;
    const rec: AlertRecord = { id: newId(), ts: Date.now(), type, symbol, title, body };
    this.store.set((s) => ({ alerts: [rec, ...s.alerts].slice(0, 1_000) }));
    void (async () => (await db()).put('alerts', rec))();
    this.activity('alert', symbol, title);
    const st = this.store.get();
    if (document.visibilityState === 'visible') {
      // On screen: a chime and a toast instead of a system notification.
      if (st.settings.alertSound) playChime(type === 'liquidation_distance' || type === 'control_failed');
      if (st.tab === 'alerts') this.markAlertsSeen();
      else if (!st.toast) this.toast(title, 'warn', undefined, 6_000);
      return;
    }
    if (!st.settings.notifications) return;
    if (isNative()) {
      nativeNotify(title, body, `${type}:${symbol ?? ''}`).catch(() => undefined);
    } else if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(title, { body, tag: `${type}:${symbol ?? ''}` });
    }
  }

  private activity(kind: ActivityItem['kind'], symbol: string | null, text: string): void {
    this.store.set((s) => ({
      activity: [{ id: newId(), ts: Date.now(), kind, symbol, text }, ...s.activity].slice(0, 200),
    }));
  }

  private patchBot(id: string, patch: Partial<BotView>): void {
    this.store.set((s) => (s.bots[id] ? { bots: { ...s.bots, [id]: { ...s.bots[id]!, ...patch } } } : {}));
  }

  private patchBots(fn: (v: BotView, id: string) => Partial<BotView>): void {
    this.store.set((s) => {
      const bots = { ...s.bots };
      for (const id of s.order) {
        const p = fn(bots[id]!, id);
        if (Object.keys(p).length) bots[id] = { ...bots[id]!, ...p };
      }
      return { bots };
    });
  }

  yesterdayApr(v: BotView): number | null {
    const y = v.yesterday;
    if (!y) return null;
    const ts = Date.now() - 86_400_000;
    return finalDayApr(
      y.gridProfitNow - y.gridProfitStart,
      y.investment,
      dayLengthMs(ts, this.store.get().settings.dayBoundary, TZ),
    );
  }
}

let lastInteraction = Date.now();
if (typeof window !== 'undefined') {
  for (const ev of ['pointerdown', 'keydown', 'touchstart'])
    window.addEventListener(ev, () => (lastInteraction = Date.now()), { passive: true });
}

type ControlResult = Awaited<ReturnType<PauseController['pause']>>;

/** A refused double tap or an unexpected throw becomes a normal failed result, so no card stays stuck on "Pausing…". */
async function settle(p: Promise<ControlResult>): Promise<ControlResult> {
  try {
    return await p;
  } catch (e) {
    const dup = e instanceof Error && e.name === 'DuplicateActionError';
    return {
      ok: false,
      confirmedPrice: null,
      confirmedAt: null,
      message: dup ? 'Already done a moment ago. Wait a second and try again.' : (e as Error).message,
    };
  }
}

export function short(symbol: string): string {
  const cm = /^USDT?_([A-Z0-9]+)_PERP$/.exec(symbol); // coin-margined, e.g. USDT_XRP_PERP
  if (cm) return cm[1]!;
  return symbol.replace(/_USDT(_PERP)?$/, '').replace(/_PERP$/, '');
}

export function applyTheme(t: Settings['theme']): void {
  const dark = t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

export const TIMEZONE = TZ;
export const engine = new Engine();
