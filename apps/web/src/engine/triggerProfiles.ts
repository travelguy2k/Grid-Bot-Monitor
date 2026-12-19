import {
  QuickPauseError,
  TriggerValidationError,
  levelFromPct,
  quickPauseDefaultFor,
  quickPauseLevels,
  smartDefaultCondition,
  validatePriceTrigger,
  type AntiWick,
  type CombineMode,
  type Direction,
  type GridParams,
  type ResumePlan,
  type StochCondition,
} from '@gridwatch/core';
import type { Settings } from './settings';

export type ResumeKind = 'manual' | 'price' | 'grids' | 'pct' | 'stoch' | 'timer';
export type TriggerProfileSlot = 'price' | 'grids' | 'pct' | 'stoch';
export type StochCondMode = 'smart' | 'cross_out' | 'early_turn' | 'k_level_band';

export interface StochUiState {
  mode: StochCondMode;
  lowOn: boolean;
  highOn: boolean;
  low: number;
  high: number;
}

export const PROFILE_SLOTS: readonly TriggerProfileSlot[] = ['price', 'grids', 'pct', 'stoch'];
export const PROFILE_LABELS: Record<TriggerProfileSlot, string> = {
  price: 'Price',
  grids: 'Grids',
  pct: '%',
  stoch: 'Stoch RSI',
};

export interface SavedTriggerConfig {
  kinds: ResumeKind[];
  upPrice?: string;
  downPrice?: string;
  gridsCount?: number;
  gridsDirection?: Direction;
  upPct?: string;
  downPct?: string;
  antiWick?: AntiWick;
  stochTimeframes?: ('5m' | '15m' | '1h')[];
  stochRequired?: 1 | 2 | 3;
  stochCondId?: string;
  stochLevel?: number;
  stochLowOn?: boolean;
  stochHighOn?: boolean;
  stochLow?: number;
  stochHigh?: number;
  stochEvaluate?: 'candle_close' | 'live';
  combineAnd?: boolean;
  timerMs?: number;
  timerMode?: 'whichever_first' | 'only_after';
  askFirst?: boolean;
}

export function defaultStochUiState(mode: StochCondMode): StochUiState {
  if (mode === 'k_level_band') {
    return { mode, lowOn: true, highOn: true, low: 5, high: 95 };
  }
  return { mode, lowOn: true, highOn: true, low: 20, high: 80 };
}

export function stochUiStateFromCondition(c: StochCondition | 'smart' | undefined): StochUiState {
  if (!c || c === 'smart') return defaultStochUiState('smart');
  switch (c.kind) {
    case 'k_cross_out_of_extreme':
      return { mode: 'cross_out', lowOn: true, highOn: true, low: c.low ?? 20, high: c.high ?? 80 };
    case 'k_cross_up_out_of_os':
      return { mode: 'cross_out', lowOn: true, highOn: false, low: c.level ?? 20, high: 80 };
    case 'k_cross_down_out_of_ob':
      return { mode: 'cross_out', lowOn: false, highOn: true, low: 20, high: c.level ?? 80 };
    case 'kd_cross_in_extreme':
      return { mode: 'early_turn', lowOn: true, highOn: true, low: c.low ?? 20, high: c.high ?? 80 };
    case 'kd_bull_cross_in_os':
      return { mode: 'early_turn', lowOn: true, highOn: false, low: c.level ?? 20, high: 80 };
    case 'kd_bear_cross_in_ob':
      return { mode: 'early_turn', lowOn: false, highOn: true, low: 20, high: c.level ?? 80 };
    case 'k_extreme':
      return {
        mode: 'k_level_band',
        lowOn: c.low !== null,
        highOn: c.high !== null,
        low: c.low ?? 5,
        high: c.high ?? 95,
      };
    case 'k_level':
      return c.op === '<='
        ? { mode: 'k_level_band', lowOn: true, highOn: false, low: c.level, high: 95 }
        : { mode: 'k_level_band', lowOn: false, highOn: true, low: 5, high: c.level };
  }
}

export function normalizeStochUiState(cfg?: Partial<SavedTriggerConfig> | null): StochUiState {
  const id = cfg?.stochCondId ?? 'smart';
  switch (id) {
    case 'smart':
      return defaultStochUiState('smart');
    case 'cross_out':
      return {
        mode: 'cross_out',
        lowOn: cfg?.stochLowOn ?? true,
        highOn: cfg?.stochHighOn ?? true,
        low: cfg?.stochLow ?? 20,
        high: cfg?.stochHigh ?? 80,
      };
    case 'early_turn':
      return {
        mode: 'early_turn',
        lowOn: cfg?.stochLowOn ?? true,
        highOn: cfg?.stochHighOn ?? true,
        low: cfg?.stochLow ?? 20,
        high: cfg?.stochHigh ?? 80,
      };
    case 'k_level_band':
      return {
        mode: 'k_level_band',
        lowOn: cfg?.stochLowOn ?? true,
        highOn: cfg?.stochHighOn ?? true,
        low: cfg?.stochLow ?? 5,
        high: cfg?.stochHigh ?? 95,
      };
    // Legacy single-sided and raw condition IDs from v0.1.19 and earlier:
    case 'k_cross_up_out_of_os':
      return { mode: 'cross_out', lowOn: true, highOn: false, low: cfg?.stochLevel ?? 20, high: 80 };
    case 'k_cross_down_out_of_ob':
      return { mode: 'cross_out', lowOn: false, highOn: true, low: 20, high: cfg?.stochLevel ?? 80 };
    case 'k_cross_out_of_extreme':
      return {
        mode: 'cross_out',
        lowOn: true,
        highOn: true,
        low: cfg?.stochLow ?? 20,
        high: cfg?.stochHigh ?? 80,
      };
    case 'kd_bull_cross_in_os':
      return { mode: 'early_turn', lowOn: true, highOn: false, low: cfg?.stochLevel ?? 20, high: 80 };
    case 'kd_bear_cross_in_ob':
      return { mode: 'early_turn', lowOn: false, highOn: true, low: 20, high: cfg?.stochLevel ?? 80 };
    case 'kd_cross_in_extreme':
      return {
        mode: 'early_turn',
        lowOn: true,
        highOn: true,
        low: cfg?.stochLow ?? 20,
        high: cfg?.stochHigh ?? 80,
      };
    case 'k_ge':
      return { mode: 'k_level_band', lowOn: false, highOn: true, low: 5, high: cfg?.stochLevel ?? 50 };
    case 'k_le':
      return { mode: 'k_level_band', lowOn: true, highOn: false, low: cfg?.stochLevel ?? 50, high: 95 };
    case 'k_extreme':
      return {
        mode: 'k_level_band',
        lowOn: cfg?.stochLowOn ?? true,
        highOn: cfg?.stochHighOn ?? true,
        low: cfg?.stochLow ?? 5,
        high: cfg?.stochHigh ?? 95,
      };
    default:
      return defaultStochUiState('smart');
  }
}

export function conditionFromStochUi(st: StochUiState, move5m: number): StochCondition | null {
  if (st.mode === 'smart') return smartDefaultCondition(move5m);
  if (!st.lowOn && !st.highOn) return null;
  if (st.mode === 'cross_out') {
    if (st.lowOn && st.highOn) return { kind: 'k_cross_out_of_extreme', low: st.low, high: st.high };
    return st.lowOn
      ? { kind: 'k_cross_up_out_of_os', level: st.low }
      : { kind: 'k_cross_down_out_of_ob', level: st.high };
  }
  if (st.mode === 'early_turn') {
    if (st.lowOn && st.highOn) return { kind: 'kd_cross_in_extreme', low: st.low, high: st.high };
    return st.lowOn
      ? { kind: 'kd_bull_cross_in_os', level: st.low }
      : { kind: 'kd_bear_cross_in_ob', level: st.high };
  }
  if (st.lowOn && st.highOn) return { kind: 'k_extreme', low: st.low, high: st.high };
  return st.lowOn ? { kind: 'k_level', op: '<=', level: st.low } : { kind: 'k_level', op: '>=', level: st.high };
}

export interface SymbolTriggerProfiles {
  defaultSlot: TriggerProfileSlot;
  profiles: Record<TriggerProfileSlot, SavedTriggerConfig>;
}

export interface LinePauseDefault {
  grids: number;
  side: 'buy' | 'sell' | 'either';
}

export const DEFAULT_LINE_PAUSE: LinePauseDefault = { grids: 1, side: 'either' };

export function symbolKey(symbol: string): string {
  return symbol.replace(/_PERP$/, '');
}

/** Build the 4 per-symbol saved profiles (Price, Grids, %, Stoch RSI), merging saved overrides. */
export function getSymbolProfiles(symbol: string, settings: Settings): SymbolTriggerProfiles {
  const key = symbolKey(symbol);
  const legacy = quickPauseDefaultFor(key, settings.quickPause);
  const pctVal = legacy.offset.kind === 'pct' ? String(legacy.offset.value) : '1.5';
  const pctUp = legacy.offset.kind === 'pct' && legacy.direction === 'down' ? '' : pctVal;
  const pctDown = legacy.offset.kind === 'pct' && legacy.direction === 'up' ? '' : pctVal;
  const gridsVal = legacy.offset.kind === 'grids' ? legacy.offset.value : 2;
  const gridsDir: Direction = legacy.offset.kind === 'grids' ? legacy.direction : 'either';

  const baseStochUi = stochUiStateFromCondition(settings.stochResume.condition);
  const baseStoch: Partial<SavedTriggerConfig> = {
    stochTimeframes: [...settings.stochResume.timeframes],
    stochRequired: settings.stochResume.required,
    stochCondId: baseStochUi.mode,
    stochLowOn: baseStochUi.lowOn,
    stochHighOn: baseStochUi.highOn,
    stochLow: baseStochUi.low,
    stochHigh: baseStochUi.high,
    stochEvaluate: settings.stochResume.evaluate,
    combineAnd: settings.stochResume.combine === 'stoch_and_price',
    askFirst: settings.askFirst,
  };

  const defaults: Record<TriggerProfileSlot, SavedTriggerConfig> = {
    price: {
      kinds: ['price'],
      upPrice: '',
      downPrice: '',
      antiWick: settings.antiWick,
      ...baseStoch,
    },
    grids: {
      kinds: ['grids'],
      gridsCount: gridsVal,
      gridsDirection: gridsDir,
      antiWick: { mode: 'none' },
      ...baseStoch,
    },
    pct: {
      kinds: settings.stochResume.enabled ? ['pct', 'stoch'] : ['pct'],
      upPct: pctUp,
      downPct: pctDown,
      antiWick: settings.antiWick,
      ...baseStoch,
    },
    stoch: {
      kinds: ['stoch'],
      antiWick: settings.antiWick,
      ...baseStoch,
    },
  };

  const defaultSlot: TriggerProfileSlot =
    legacy.offset.kind === 'grids' ? 'grids' : legacy.offset.kind === 'abs' ? 'price' : 'pct';

  const saved = settings.triggerProfiles?.[key] ?? settings.triggerProfiles?.[symbol];
  if (!saved) return { defaultSlot, profiles: defaults };

  return {
    defaultSlot: saved.defaultSlot ?? defaultSlot,
    profiles: {
      price: { ...defaults.price, ...(saved.profiles?.price ?? {}) },
      grids: { ...defaults.grids, ...(saved.profiles?.grids ?? {}) },
      pct: { ...defaults.pct, ...(saved.profiles?.pct ?? {}) },
      stoch: { ...defaults.stoch, ...(saved.profiles?.stoch ?? {}) },
    },
  };
}

export function getLinePauseDefault(symbol: string, settings: Settings): LinePauseDefault {
  const key = symbolKey(symbol);
  const saved = settings.linePause?.[key] ?? settings.linePause?.[symbol];
  if (!saved) return DEFAULT_LINE_PAUSE;
  return {
    grids: Math.min(50, Math.max(1, Math.round(saved.grids || 1))),
    side: saved.side === 'buy' || saved.side === 'sell' || saved.side === 'either' ? saved.side : 'either',
  };
}

/** Which of the 4 profile slots best matches a trigger config when saving as default from Pause/Edit. */
export function inferProfileSlot(
  cfg: SavedTriggerConfig,
  fallback: TriggerProfileSlot = 'pct',
): TriggerProfileSlot {
  if (cfg.kinds.includes('grids')) return 'grids';
  if (cfg.kinds.includes('pct')) return 'pct';
  if (cfg.kinds.includes('price')) return 'price';
  if (cfg.kinds.includes('stoch')) return 'stoch';
  return fallback;
}

/** Short label for the Custom button sublabel on a bot card (e.g. "±2 grids", "±1.6% + Stoch"). */
export function summarizeTriggerProfile(cfg: SavedTriggerConfig): string {
  const ks = cfg.kinds;
  if (!ks.length || ks.includes('manual')) return 'manual';
  const parts: string[] = [];
  if (ks.includes('grids')) {
    const n = cfg.gridsCount ?? 2;
    const d = cfg.gridsDirection ?? 'either';
    const arrow = d === 'either' ? '±' : d === 'up' ? '+' : '−';
    parts.push(`${arrow}${n === 1 ? 'next' : `${n}g`}`);
  } else if (ks.includes('pct')) {
    const u = cfg.upPct?.trim();
    const d = cfg.downPct?.trim();
    if (u && d && u === d) parts.push(`±${u}%`);
    else if (u && d) parts.push(`+${u}/−${d}%`);
    else if (u) parts.push(`+${u}%`);
    else if (d) parts.push(`−${d}%`);
    else parts.push('%');
  } else if (ks.includes('price')) {
    const u = cfg.upPrice?.trim();
    const d = cfg.downPrice?.trim();
    if (u && d) parts.push('Price ↕');
    else if (u) parts.push(`≥${u}`);
    else if (d) parts.push(`≤${d}`);
    else parts.push('Price');
  }
  if (ks.includes('stoch')) {
    const tfs = cfg.stochTimeframes?.length ? cfg.stochTimeframes.join('/') : '5m';
    parts.push(parts.length ? 'Stoch' : `Stoch ${tfs}`);
  }
  if (ks.includes('timer')) {
    const mins = Math.round((cfg.timerMs ?? 30 * 60_000) / 60_000);
    parts.push(mins >= 60 ? `${Math.round(mins / 60)}h` : `${mins}m`);
  }
  return parts.join(' + ') || 'custom';
}

function parsePositive(s?: string): number | null {
  const t = (s ?? '').trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : NaN;
}

export type ResolvedPlanDraft = Omit<ResumePlan, 'id' | 'botId' | 'symbol' | 'createdAt' | 'reference'>;

export interface ResolvedTriggerResult {
  draft: ResolvedPlanDraft | null;
  timerMs: number | null;
  error: string | null;
  warnings: string[];
  gridLines?: { up: number | null; down: number | null };
}

/** Resolve a SavedTriggerConfig against a live or confirmed reference price into a concrete ResumePlan draft. */
export function resolveSavedTrigger(
  cfg: SavedTriggerConfig,
  opts: {
    refPrice: number;
    precision: number;
    grid?: GridParams | null;
    move5m: number;
    settings: Settings;
    source: ResumePlan['source'];
  },
): ResolvedTriggerResult {
  const ks = new Set<ResumeKind>(cfg.kinds);
  if (!ks.size || ks.has('manual')) {
    return { draft: null, timerMs: null, error: null, warnings: [] };
  }

  const { refPrice, precision, grid, move5m, settings, source } = opts;
  const askFirst = cfg.askFirst ?? settings.askFirst;
  const antiWick = cfg.antiWick ?? (ks.has('grids') ? { mode: 'none' as const } : settings.antiWick);
  const warnings: string[] = [];
  let error: string | null = null;
  let gridLines: { up: number | null; down: number | null } | undefined;

  const draft: ResolvedPlanDraft = {
    combine: 'price_only',
    minPauseMs: settings.stochResume.minPauseMinutes * 60_000,
    askFirst,
    source,
    ...(settings.stochResume.maxWaitHours
      ? {
          maxWait: {
            ms: settings.stochResume.maxWaitHours * 3_600_000,
            outcome: settings.stochResume.maxWaitOutcome,
          },
        }
      : {}),
  };

  if (ks.has('grids')) {
    const n = Math.round(cfg.gridsCount ?? 2);
    const dir = cfg.gridsDirection ?? 'either';
    try {
      const lv = quickPauseLevels(refPrice, { kind: 'grids', value: n }, dir, precision, grid ?? undefined);
      warnings.push(...lv.warnings);
      gridLines = { up: lv.upLine ?? null, down: lv.downLine ?? null };
      draft.price = { up: lv.up, down: lv.down, executor: 'device', antiWick };
    } catch (e) {
      error = e instanceof QuickPauseError ? e.message : 'Check the grid count.';
      draft.price = { up: null, down: null, executor: 'device', antiWick };
    }
  } else if (ks.has('pct')) {
    const pctLevel = (s: string | undefined, sign: 1 | -1): number | null => {
      const t = (s ?? '').trim();
      if (!t) return null;
      const n = Number(t);
      if (!Number.isFinite(n) || n <= 0) return NaN;
      return levelFromPct(refPrice, sign * n, precision);
    };
    const u = pctLevel(cfg.upPct, 1);
    const d = pctLevel(cfg.downPct, -1);
    if (u === null && d === null) error = 'Enter a % for up, down or both.';
    else if (Number.isNaN(u) || Number.isNaN(d)) error = 'Enter percentages as positive numbers.';
    else {
      try {
        validatePriceTrigger(u, d, refPrice);
      } catch (e) {
        if (e instanceof TriggerValidationError) error = e.message;
      }
    }
    draft.price = {
      up: Number.isNaN(u) ? null : u,
      down: Number.isNaN(d) ? null : d,
      executor: 'device',
      antiWick,
    };
  } else if (ks.has('price')) {
    const u = parsePositive(cfg.upPrice);
    const d = parsePositive(cfg.downPrice);
    if (Number.isNaN(u) || Number.isNaN(d)) error = 'Enter prices as positive numbers.';
    else {
      try {
        validatePriceTrigger(u, d, refPrice);
      } catch (e) {
        if (e instanceof TriggerValidationError) error = e.message;
      }
    }
    draft.price = {
      up: Number.isNaN(u) ? null : u,
      down: Number.isNaN(d) ? null : d,
      executor: 'device',
      antiWick,
    };
  }

  if (ks.has('stoch')) {
    const tfs = cfg.stochTimeframes ?? settings.stochResume.timeframes;
    if (!tfs.length) error = error ?? 'Pick at least one timeframe.';
    const stochUi = normalizeStochUiState(cfg);
    const condition = conditionFromStochUi(stochUi, move5m);
    if (!condition) {
      error = error ?? 'Check at least one side (low or high) for Stoch RSI.';
    } else if (stochUi.mode === 'k_level_band' && stochUi.lowOn && stochUi.highOn && stochUi.low >= stochUi.high) {
      error = error ?? 'When both sides are checked, the low level must be below the high level.';
    }
    draft.stoch = {
      timeframes: tfs,
      required: Math.min(cfg.stochRequired ?? settings.stochResume.required, Math.max(1, tfs.length)) as
        | 1
        | 2
        | 3,
      condition: condition ?? smartDefaultCondition(move5m),
      evaluate: cfg.stochEvaluate ?? settings.stochResume.evaluate,
    };
  }

  const combine: CombineMode =
    draft.price && draft.stoch
      ? cfg.combineAnd
        ? 'stoch_and_price'
        : 'stoch_or_price'
      : draft.stoch
        ? 'stoch_only'
        : 'price_only';
  draft.combine = combine;

  const timerMs = ks.has('timer') ? (cfg.timerMs ?? 30 * 60_000) : null;
  if (timerMs) {
    draft.timer = { at: Date.now() + timerMs, mode: cfg.timerMode ?? 'whichever_first' };
  }

  return { draft, timerMs, error, warnings, gridLines };
}
