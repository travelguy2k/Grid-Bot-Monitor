import { DEFAULT_STOCH_ALERT, type StochAlertRule } from '@gridwatch/core';
import {
  DEFAULTS,
  DEFAULT_QUICK_PAUSE,
  DEFAULT_STOCH_RSI,
  type AntiWick,
  type DayBoundary,
  type DayRangeMode,
  type QuickPauseDefaults,
  type StochCondition,
  type StochRsiSettings,
} from '@gridwatch/core';
import type { LinePauseDefault, SymbolTriggerProfiles } from './triggerProfiles';

export type GaugeDefault = 'shown' | 'hidden' | 'running_futures';

export interface StochResumeDefaults {
  enabled: boolean;
  timeframes: ('5m' | '15m' | '1h')[];
  required: 1 | 2 | 3;
  condition: StochCondition | 'smart';
  evaluate: 'candle_close' | 'live';
  combine: 'stoch_only' | 'stoch_or_price' | 'stoch_and_price';
  minPauseMinutes: number;
  maxWaitHours: number | null;
  maxWaitOutcome: 'notify' | 'resume' | 'stay_paused';
}

export interface BackdropSettings {
  stoch: boolean;
  macd: boolean;
  bollinger: boolean;
  timeframe: '5m' | '15m' | '1h';
}

export interface Settings {
  theme: 'dark' | 'light' | 'system';
  gaugeDefault: GaugeDefault;
  showGaugeCluster: boolean;
  /** Indicator charts drawn behind the gauge cards (off by default; key renamed so older saved "on" values don't carry over). */
  indicatorBackdrop: BackdropSettings;
  /** Stoch RSI %K as a second arc inside the grid gauge: 0 at the left end, 100 at the right. */
  gaugeStochArc: boolean;
  gaugeStochArcTf: '5m' | '15m' | '1h';
  /** 'three': one arc per timeframe with a direction triangle; 'one': the chosen timeframe with %D. */
  gaugeStochArcs: 'three' | 'one';
  /** Glow the Stoch RSI arc when %K is below this or above 100 minus this. 0 = off. */
  stochGlowLevel: number;
  /** MACD histogram as an inner arc, centred at the top: right/green when positive, left/red when negative. */
  gaugeMacdArc: boolean;
  /** Speed arc (5-minute move against the spike alert level), the outermost inner arc. */
  gaugeSpeedArc: boolean;
  gaugeStochRings: boolean;
  perCardGauge: Record<string, boolean>;
  showStoch: boolean;
  /** Show the ⓘ tips next to labels. */
  showTips: boolean;
  /** Coin-margined bots: show their amounts in the coin (as Pionex does) or converted to USDT. */
  coinMarginUnits: 'coin' | 'usdt';
  perCardStoch: Record<string, boolean>;
  stoch: StochRsiSettings;
  stochPerSymbol: Record<string, Partial<StochRsiSettings>>;
  stochMode: 'live' | 'closed';
  quickPause: QuickPauseDefaults;
  /** Per-symbol 4 saved trigger profiles (Price, Grids, %, Stoch RSI) + default slot. */
  triggerProfiles: Record<string, SymbolTriggerProfiles>;
  /** Per-symbol default grid count and side for the Next line (grid-line) pause button. */
  linePause: Record<string, LinePauseDefault>;
  antiWick: AntiWick;
  askFirst: boolean;
  stochResume: StochResumeDefaults;
  spike: { pct5m: number; pct15m: number };
  perSymbolSpike: Record<string, { pct5m: number; pct15m: number }>;
  liqWarnPct: number;
  dayBoundary: DayBoundary;
  /** Daily low/high gauge window: since midnight (matching dayBoundary) or rolling 24h. */
  dayRangeMode: DayRangeMode;
  statsRange: 'since_start' | '7d' | '30d';
  excludePaused: boolean;
  earnCurrency: 'quote' | 'base';
  autoLockMinutes: number;
  stepUpMinutes: number;
  relayUrl: string;
  pushEnabled: boolean;
  pushUrl: string;
  notifications: boolean;
  /** Play a short chime for each alert while the app is on screen. */
  alertSound: boolean;
  /** Stoch RSI overbought / oversold alerts (alerts only, never pause or resume). */
  stochAlert: StochAlertRule;
  /** Notify when a bot's price hits a new daily high or low. */
  dayRangeAlert: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  gaugeDefault: 'shown',
  showGaugeCluster: true,
  indicatorBackdrop: { stoch: false, macd: false, bollinger: false, timeframe: '5m' },
  gaugeStochArc: true,
  gaugeStochArcTf: '5m',
  gaugeStochArcs: 'three',
  stochGlowLevel: 10,
  gaugeMacdArc: true,
  gaugeSpeedArc: true,
  gaugeStochRings: true,
  perCardGauge: {},
  showStoch: true,
  showTips: true,
  coinMarginUnits: 'coin',
  perCardStoch: {},
  stoch: { ...DEFAULT_STOCH_RSI },
  stochPerSymbol: {},
  stochMode: 'live',
  quickPause: {
    ...DEFAULT_QUICK_PAUSE,
    perSymbol: {
      XRP_USDT: { offset: { kind: 'pct', value: 1.6 }, direction: 'either' },
      BTC_USDT: { offset: { kind: 'pct', value: 1.2 }, direction: 'down' },
    },
  },
  triggerProfiles: {},
  linePause: {},
  antiWick: { mode: 'none' },
  askFirst: false,
  stochResume: {
    enabled: false,
    timeframes: ['5m'],
    required: 1,
    condition: 'smart',
    evaluate: 'candle_close',
    combine: 'stoch_or_price',
    minPauseMinutes: 0,
    maxWaitHours: null,
    maxWaitOutcome: 'notify',
  },
  spike: { ...DEFAULTS.spike },
  perSymbolSpike: {},
  liqWarnPct: 20,
  dayBoundary: 'local',
  dayRangeMode: 'midnight',
  statsRange: 'since_start',
  excludePaused: false,
  earnCurrency: 'quote',
  autoLockMinutes: DEFAULTS.autoLockMinutes,
  stepUpMinutes: DEFAULTS.stepUpWindowMinutes,
  relayUrl: 'http://127.0.0.1:8788',
  pushEnabled: false,
  pushUrl: '',
  notifications: false,
  alertSound: true,
  stochAlert: { ...DEFAULT_STOCH_ALERT },
  dayRangeAlert: true,
};
