import { useCallback, useMemo, useState } from 'react';
import {
  GRID_PAUSE_PRESETS,
  MAX_GRID_PAUSE,
  backInRangePreset,
  describeCondition,
  distancePct,
  levelFromPct,
  priceExecutorFor,
  type AntiWick,
  type Direction,
  type ResumePlan,
} from '@gridwatch/core';
import { engine, short, type BotView, type StochTf } from '../engine/engine';
import { useStore } from '../engine/store';
import {
  defaultStochUiState,
  normalizeStochUiState,
  resolveSavedTrigger,
  stochUiStateFromCondition,
  type ResumeKind,
  type SavedTriggerConfig,
  type StochCondMode,
  type StochUiState,
} from '../engine/triggerProfiles';
import { isAndroid } from '../platform/native';
import { BatteryUnrestrictedCard } from '../ui/BatteryCard';
import { pionexTriggerText } from '../ui/botStats';
import { fmtPrice, fmtSigned } from '../ui/format';
import { TipHeading } from '../ui/InfoTip';
import { Segmented, Toggle } from '../ui/primitives';

export type PlanDraft = Omit<ResumePlan, 'id' | 'botId' | 'symbol' | 'createdAt' | 'reference'>;

const RESUME_KINDS: readonly ResumeKind[] = ['manual', 'price', 'grids', 'pct', 'stoch', 'timer'];
const RESUME_LABELS: Record<ResumeKind, string> = {
  manual: 'None',
  price: 'Price',
  grids: 'Grids',
  pct: '%',
  stoch: 'Stoch RSI',
  timer: 'Timer',
};

const STOCH_MODES: readonly StochCondMode[] = ['smart', 'cross_out', 'early_turn', 'k_level_band'];

interface StochPreset {
  label: string;
  lowOn: boolean;
  highOn: boolean;
  low: number;
  high: number;
}

interface StochModeSpec {
  lowLabel: string;
  highLabel: string;
  lowMin: number;
  lowMax: number;
  highMin: number;
  highMax: number;
  presets: StochPreset[];
}

function stochModeSpec(mode: StochCondMode): StochModeSpec | null {
  if (mode === 'cross_out') {
    return {
      lowLabel: 'Rising out of OS',
      highLabel: 'Falling out of OB',
      lowMin: 5,
      lowMax: 50,
      highMin: 50,
      highMax: 95,
      presets: [
        { label: '20 / 80', lowOn: true, highOn: true, low: 20, high: 80 },
        { label: '10 / 90', lowOn: true, highOn: true, low: 10, high: 90 },
        { label: '5 / 95', lowOn: true, highOn: true, low: 5, high: 95 },
      ],
    };
  }
  if (mode === 'early_turn') {
    return {
      lowLabel: 'Early turn up',
      highLabel: 'Early turn down',
      lowMin: 5,
      lowMax: 50,
      highMin: 50,
      highMax: 95,
      presets: [
        { label: '20 / 80', lowOn: true, highOn: true, low: 20, high: 80 },
        { label: '10 / 90', lowOn: true, highOn: true, low: 10, high: 90 },
        { label: '5 / 95', lowOn: true, highOn: true, low: 5, high: 95 },
      ],
    };
  }
  if (mode === 'k_level_band') {
    return {
      lowLabel: '%K at or below',
      highLabel: '%K at or above',
      lowMin: 5,
      lowMax: 95,
      highMin: 5,
      highMax: 95,
      presets: [
        { label: '5 / 95', lowOn: true, highOn: true, low: 5, high: 95 },
        { label: '10 / 90', lowOn: true, highOn: true, low: 10, high: 90 },
        { label: '20 / 80', lowOn: true, highOn: true, low: 20, high: 80 },
        { label: '≤ 50', lowOn: true, highOn: false, low: 50, high: 95 },
        { label: '≥ 50', lowOn: false, highOn: true, low: 5, high: 50 },
      ],
    };
  }
  return null;
}

/** Plain-language name for each condition mode in the picker. */
function modeOptionLabel(mode: StochCondMode, move5m: number | null): string {
  switch (mode) {
    case 'smart':
      return (move5m ?? 0) >= 0 ? 'Smart: Falling out of OB (80)' : 'Smart: Rising out of OS (20)';
    case 'cross_out':
      return 'Turn out of zone (OS / OB)';
    case 'early_turn':
      return 'Early turn (%K/%D cross)';
    case 'k_level_band':
      return '%K level / extremes';
  }
}

/** What each condition means and when to use it, shown under the picker. */
function conditionHelp(st: StochUiState, move5m: number | null): string {
  switch (st.mode) {
    case 'smart': {
      const up = (move5m ?? 0) >= 0;
      const pct = move5m === null ? '' : ` (${move5m >= 0 ? '+' : ''}${move5m.toFixed(2)}% in the last 5 minutes)`;
      return up
        ? `Smart looks at the last 5 minutes and picks for you. Price rose${pct}, so it waits for the rise to tire: "Falling out of overbought", when %K drops back below 80.`
        : `Smart looks at the last 5 minutes and picks for you. Price fell${pct}, so it waits for the drop to tire: "Rising out of oversold", when %K climbs back above 20.`;
    }
    case 'cross_out':
      if (st.lowOn && st.highOn)
        return `Waits until %K leaves either extreme: climbs back above ${st.low} (oversold) or drops back below ${st.high} (overbought).`;
      if (st.lowOn)
        return `Waits until %K has been at or below ${st.low} (oversold) and climbs back above it. Fires later but more reliably than "Early turn up".`;
      if (st.highOn)
        return `Waits until %K has been at or above ${st.high} (overbought) and drops back below it. Fires later but more reliably than "Early turn down".`;
      return 'Check one or both sides below.';
    case 'early_turn':
      if (st.lowOn && st.highOn)
        return `Fires on an early %K/%D cross on either side: bullish turn up below ${st.low}, or bearish turn down above ${st.high}.`;
      if (st.lowOn)
        return `Fires when %K crosses above %D while still below ${st.low}. Catches turns up sooner than "Rising out of OS".`;
      if (st.highOn)
        return `Fires when %K crosses below %D while still above ${st.high}. Catches turns down sooner than "Falling out of OB".`;
      return 'Check one or both sides below.';
    case 'k_level_band':
      if (st.lowOn && st.highOn)
        return `Fires as soon as %K reaches either extreme: at or below ${st.low}, or at or above ${st.high}.`;
      if (st.lowOn)
        return `Fires as soon as %K is at or below ${st.low}, whichever way it got there.`;
      if (st.highOn)
        return `Fires as soon as %K is at or above ${st.high}, whichever way it got there.`;
      return 'Check one or both sides below.';
  }
}

const snap5 = (n: number) => Math.round(n / 5) * 5;

const TIMERS = [
  { ms: 15 * 60_000, label: '15m' },
  { ms: 30 * 60_000, label: '30m' },
  { ms: 60 * 60_000, label: '1h' },
  { ms: 4 * 60 * 60_000, label: '4h' },
];

function parseLevel(s: string): number | null {
  const t = s.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : NaN;
}

export interface PlanEditorResult {
  draft: PlanDraft | null;
  timerMs: number | null;
  error: string | null;
  summary: string;
  warnings: string[];
  gridLines?: { up: number | null; down: number | null };
}

export interface PlanEditorOptions {
  initialConfig?: SavedTriggerConfig | null;
  defaultMakeDefault?: boolean;
  showMakeDefault?: boolean;
}

function configFromPlan(initial: ResumePlan | null | undefined): SavedTriggerConfig | null {
  if (!initial) return null;
  const kinds: ResumeKind[] = [];
  if (initial.price) kinds.push('price');
  if (initial.stoch) kinds.push('stoch');
  if (initial.timer) kinds.push('timer');
  if (!kinds.length) kinds.push('manual');
  const st = stochUiStateFromCondition(initial.stoch?.condition);
  return {
    kinds,
    upPrice: initial.price?.up != null ? String(initial.price.up) : '',
    downPrice: initial.price?.down != null ? String(initial.price.down) : '',
    antiWick: initial.price?.antiWick,
    stochTimeframes: initial.stoch?.timeframes as StochTf[] | undefined,
    stochRequired: initial.stoch?.required,
    stochCondId: st.mode,
    stochLowOn: st.lowOn,
    stochHighOn: st.highOn,
    stochLow: st.low,
    stochHigh: st.high,
    stochEvaluate: initial.stoch?.evaluate,
    combineAnd: initial.combine === 'stoch_and_price',
    timerMs: initial.timer ? Math.max(60_000, initial.timer.at - Date.now()) : undefined,
    timerMode: initial.timer?.mode,
    askFirst: initial.askFirst,
  };
}

/**
 * 6-option resume trigger editor shared by Pause, Custom pause, and Trigger sheets:
 * None, Price, Grids, %, Stoch RSI, Timer — with multi-trigger combinations and "Make default".
 */
export function usePlanEditor(
  v: BotView,
  initial?: ResumePlan | null,
  options: PlanEditorOptions = {},
) {
  const settings = engine.store.get().settings;
  const mode = useStore(engine.store, (s) => s.mode);
  const batteryUnrestricted = useStore(engine.store, (s) => s.batteryUnrestricted);
  const seed = options.initialConfig ?? configFromPlan(initial);

  const [kinds, setKinds] = useState<Set<ResumeKind>>(() => {
    const s = new Set<ResumeKind>(seed?.kinds?.length ? seed.kinds : ['manual']);
    return s;
  });
  const [up, setUp] = useState(seed?.upPrice ?? '');
  const [down, setDown] = useState(seed?.downPrice ?? '');
  const [gridsCount, setGridsCount] = useState<number>(seed?.gridsCount ?? 2);
  const [gridsDir, setGridsDir] = useState<Direction>(seed?.gridsDirection ?? 'either');
  const [upPct, setUpPct] = useState(seed?.upPct ?? '1');
  const [downPct, setDownPct] = useState(seed?.downPct ?? '1');
  const [antiWick, setAntiWick] = useState<AntiWick>(seed?.antiWick ?? settings.antiWick);
  const [tfs, setTfs] = useState<StochTf[]>(
    (seed?.stochTimeframes as StochTf[]) ?? settings.stochResume.timeframes,
  );
  const [required, setRequired] = useState<1 | 2 | 3>(
    seed?.stochRequired ?? settings.stochResume.required,
  );
  const [stochUi, setStochUi] = useState<StochUiState>(() => normalizeStochUiState(seed));
  const [evaluate, setEvaluate] = useState<'candle_close' | 'live'>(
    seed?.stochEvaluate ?? settings.stochResume.evaluate,
  );
  const [combineAnd, setCombineAnd] = useState(seed?.combineAnd ?? false);
  const [timerMs, setTimerMs] = useState<number>(seed?.timerMs ?? 30 * 60_000);
  const [timerMode, setTimerMode] = useState<'whichever_first' | 'only_after'>(
    seed?.timerMode ?? 'whichever_first',
  );
  const [askFirst, setAskFirst] = useState(seed?.askFirst ?? settings.askFirst);
  const [makeDefault, setMakeDefault] = useState(options.defaultMakeDefault ?? false);

  const loadConfig = useCallback(
    (cfg: SavedTriggerConfig) => {
      setKinds(new Set<ResumeKind>(cfg.kinds.length ? cfg.kinds : ['manual']));
      setUp(cfg.upPrice ?? '');
      setDown(cfg.downPrice ?? '');
      setGridsCount(cfg.gridsCount ?? 2);
      setGridsDir(cfg.gridsDirection ?? 'either');
      setUpPct(cfg.upPct ?? '1');
      setDownPct(cfg.downPct ?? '1');
      setAntiWick(cfg.antiWick ?? (cfg.kinds.includes('grids') ? { mode: 'none' } : settings.antiWick));
      setTfs((cfg.stochTimeframes as StochTf[]) ?? settings.stochResume.timeframes);
      setRequired(cfg.stochRequired ?? settings.stochResume.required);
      setStochUi(normalizeStochUiState(cfg));
      setEvaluate(cfg.stochEvaluate ?? settings.stochResume.evaluate);
      setCombineAnd(cfg.combineAnd ?? false);
      setTimerMs(cfg.timerMs ?? 30 * 60_000);
      setTimerMode(cfg.timerMode ?? 'whichever_first');
      setAskFirst(cfg.askFirst ?? settings.askFirst);
    },
    [settings],
  );

  const toggleKind = (k: ResumeKind) =>
    setKinds((prev) => {
      const n = new Set(prev);
      if (k === 'manual') return new Set(['manual']);
      n.delete('manual');
      // Price, Grids, and % are three mutually exclusive ways to define the price trigger level.
      if (k === 'price') {
        n.delete('grids');
        n.delete('pct');
      } else if (k === 'grids') {
        n.delete('price');
        n.delete('pct');
        if (!prev.has('grids')) setAntiWick({ mode: 'none' });
      } else if (k === 'pct') {
        n.delete('price');
        n.delete('grids');
      }
      if (n.has(k)) n.delete(k);
      else n.add(k);
      if (!n.size) n.add('manual');
      return n;
    });

  const config: SavedTriggerConfig = useMemo(
    () => ({
      kinds: RESUME_KINDS.filter((k) => kinds.has(k)),
      upPrice: up,
      downPrice: down,
      gridsCount,
      gridsDirection: gridsDir,
      upPct,
      downPct,
      antiWick,
      stochTimeframes: tfs,
      stochRequired: required,
      stochCondId: stochUi.mode,
      stochLowOn: stochUi.lowOn,
      stochHighOn: stochUi.highOn,
      stochLow: stochUi.low,
      stochHigh: stochUi.high,
      stochEvaluate: evaluate,
      combineAnd,
      timerMs,
      timerMode,
      askFirst,
    }),
    [
      kinds,
      up,
      down,
      gridsCount,
      gridsDir,
      upPct,
      downPct,
      antiWick,
      tfs,
      required,
      stochUi,
      evaluate,
      combineAnd,
      timerMs,
      timerMode,
      askFirst,
    ],
  );

  const prec = v.pricePrecision;
  const cur = v.price ?? 0;
  const grid = 'grid' in v.detail ? v.detail.grid : null;
  const outside = grid && cur && (cur < grid.lower || cur > grid.upper);

  const result: PlanEditorResult = useMemo(() => {
    const price = v.price ?? v.pausePriceLocal ?? 0;
    if (kinds.has('manual')) {
      return {
        draft: null,
        timerMs: null,
        error: null,
        summary: 'Stays paused until you resume it.',
        warnings: [],
      };
    }
    const resolved = resolveSavedTrigger(config, {
      refPrice: price,
      precision: prec,
      grid,
      move5m: v.move5m ?? 0,
      settings,
      source: initial ? 'edited' : 'pause',
    });
    const draft = resolved.draft;
    if (!draft) {
      return {
        draft: null,
        timerMs: null,
        error: resolved.error,
        summary: 'Stays paused until you resume it.',
        warnings: resolved.warnings,
      };
    }
    const bits: string[] = [];
    if (draft.price) {
      const lvStr = [
        draft.price.up !== null ? `≥ ${draft.price.up.toFixed(prec)}` : '',
        draft.price.down !== null ? `≤ ${draft.price.down.toFixed(prec)}` : '',
      ]
        .filter(Boolean)
        .join(' / ');
      if (kinds.has('grids')) {
        const gLabel = gridsCount === 1 ? 'next grid line' : `${gridsCount} grids`;
        bits.push(`${gLabel}${lvStr ? ` (${lvStr})` : ''}`);
      } else {
        bits.push(`price ${lvStr}`);
      }
    }
    if (draft.stoch) {
      bits.push(`${draft.stoch.timeframes.join('/')} ${describeCondition(draft.stoch.condition)}`);
    }
    let summary = bits.join(draft.combine === 'stoch_and_price' ? ' and ' : ' or ');
    if (draft.timer) {
      const tLabel = TIMERS.find((t) => t.ms === timerMs)?.label ?? `${Math.round(timerMs / 60_000)}m`;
      summary = summary
        ? `${summary} ${timerMode === 'only_after' ? `(only after ${tLabel})` : `or in ${tLabel}`}`
        : `in ${tLabel}`;
    }
    const exec = priceExecutorFor(draft);
    const androidBg = isAndroid() && mode === 'relay';
    const where =
      exec === 'pionex' && !draft.stoch && !draft.timer
        ? 'Pionex watches it, even with the app closed.'
        : exec === 'pionex'
          ? androidBg
            ? 'Pionex watches the price level; your phone watches the rest in the background.'
            : 'Pionex watches the price level; the rest is watched on this device while the app is open.'
          : androidBg
            ? 'Watched by your phone in the background.'
            : 'Watched on this device while the app is open.';
    summary = `Resume when ${summary}.${askFirst ? ' Asks you first.' : ''} ${where}`;
    return {
      draft,
      timerMs: resolved.timerMs,
      error: resolved.error,
      summary,
      warnings: resolved.warnings,
      gridLines: resolved.gridLines,
    };
  }, [
    config,
    kinds,
    gridsCount,
    timerMs,
    timerMode,
    askFirst,
    mode,
    v.price,
    v.pausePriceLocal,
    v.move5m,
    prec,
    grid,
    initial,
    settings,
  ]);

  const hasPriceMode = kinds.has('price') || kinds.has('grids') || kinds.has('pct');
  const stepGrids = (d: number) =>
    setGridsCount((g) => Math.min(MAX_GRID_PAUSE, Math.max(1, g + d)));

  const antiWickUi = (
    <>
      <TipHeading label="Anti-wick">
        Stops a quick spike (a wick) from resuming the bot. <b>Instant</b>: resume the moment price touches
        the level (Pionex can watch this even with the app closed). <b>Hold 30s</b>: price must stay past it
        for 30 seconds. <b>1m close</b>: a 1-minute candle must close past it.
      </TipHeading>
      <Segmented
        size="sm"
        label="Anti-wick"
        value={antiWick.mode === 'hold' ? 'hold' : antiWick.mode}
        options={[
          { value: 'none', label: 'Instant' },
          { value: 'hold', label: 'Hold 30s' },
          { value: 'candle_close_1m', label: '1m close' },
        ]}
        onChange={(m) =>
          setAntiWick(
            m === 'hold'
              ? { mode: 'hold', ms: 30_000 }
              : m === 'none'
                ? { mode: 'none' }
                : { mode: 'candle_close_1m' },
          )
        }
      />
      {antiWick.mode !== 'none' && (
        <p className="text-[11px] text-faint">
          Anti-wick needs this device to watch, so the trigger is not sent to Pionex.
        </p>
      )}
    </>
  );

  const showDefaultToggle = options.showMakeDefault !== false && !kinds.has('manual');

  const ui = (
    <div className="space-y-4">
      <div>
        <TipHeading label="Auto-resume">
          <b>None</b>: stays paused until you resume it. <b>Price</b>: resumes at an exact price level.{' '}
          <b>Grids</b>: resumes after price crosses a set number of grid lines. <b>%</b>: resumes after a
          percent move. <b>Stoch RSI</b>: resumes when momentum turns. <b>Timer</b>: resumes after a set time.
          Combine multiple options so they work together.
        </TipHeading>
        <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Auto-resume options">
          {RESUME_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kinds.has(k)}
              onClick={() => toggleKind(k)}
              className={`min-h-[40px] rounded-full border px-3.5 text-[13px] font-medium ${kinds.has(k) ? 'border-accent bg-accent/15 text-accent' : 'border-border-strong text-muted'}`}
            >
              {RESUME_LABELS[k]}
            </button>
          ))}
        </div>
      </div>

      {kinds.has('price') && (
        <div className="space-y-2 rounded-2xl bg-surface-2 p-3" data-testid="price-panel">
          <div className="flex items-center justify-between text-[12px] text-muted">
            <span>Price now</span>
            <span className="num text-text">{fmtPrice(cur, prec)}</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="text-[12px] text-up">Resume at or above</span>
              <input
                inputMode="decimal"
                value={up}
                onChange={(e) => setUp(e.target.value)}
                placeholder="—"
                className="num mt-1 h-11 w-full rounded-xl border border-border-strong bg-surface px-3 text-[15px]"
                aria-label="Resume at or above"
              />
              {parseLevel(up) && cur ? (
                <span className="num text-[11px] text-faint">
                  {fmtSigned(distancePct(Number(up), cur), 2, '%')} away
                </span>
              ) : null}
            </label>
            <label className="block">
              <span className="text-[12px] text-down">Resume at or below</span>
              <input
                inputMode="decimal"
                value={down}
                onChange={(e) => setDown(e.target.value)}
                placeholder="—"
                className="num mt-1 h-11 w-full rounded-xl border border-border-strong bg-surface px-3 text-[15px]"
                aria-label="Resume at or below"
              />
              {parseLevel(down) && cur ? (
                <span className="num text-[11px] text-faint">
                  {fmtSigned(distancePct(Number(down), cur), 2, '%')} away
                </span>
              ) : null}
            </label>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {[0.5, 1, 2, 3].map((pct) => (
              <button
                key={pct}
                type="button"
                className="min-h-[36px] rounded-full border border-border-strong px-3 text-[12px]"
                onClick={() => {
                  setUp(String(levelFromPct(cur, pct, prec)));
                  setDown(String(levelFromPct(cur, -pct, prec)));
                }}
              >
                ±{pct}%
              </button>
            ))}
            {outside && grid && (
              <button
                type="button"
                className="min-h-[36px] rounded-full border border-accent px-3 text-[12px] text-accent"
                onClick={() => {
                  const p = backInRangePreset(grid, cur);
                  setUp(p.up !== null ? String(p.up) : '');
                  setDown(p.down !== null ? String(p.down) : '');
                }}
              >
                Back in range
              </button>
            )}
          </div>
          {antiWickUi}
        </div>
      )}

      {kinds.has('grids') && (
        <div className="space-y-3 rounded-2xl bg-surface-2 p-3" data-testid="grid-pause">
          <div className="flex items-center justify-between text-[12px] text-muted">
            <span>Grid lines to pass</span>
            <span className="num text-text">Price now {fmtPrice(cur, prec)}</span>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {GRID_PAUSE_PRESETS.map((c) => {
              const prefix = gridsDir === 'either' ? '±' : gridsDir === 'up' ? '+' : '−';
              return (
                <button
                  key={c}
                  type="button"
                  onClick={() => setGridsCount(c)}
                  aria-pressed={gridsCount === c}
                  className={`min-h-[40px] rounded-full border text-[13px] ${gridsCount === c ? 'border-accent bg-accent/15 text-accent' : 'border-border-strong'}`}
                >
                  {c === 1 ? 'Next line' : `${prefix}${c} grids`}
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => stepGrids(-1)}
              disabled={gridsCount <= 1}
              aria-label="Fewer grids"
              data-testid="grids-down"
              className="h-12 w-16 rounded-xl border border-border-strong bg-surface text-[18px] disabled:opacity-40"
            >
              ▼
            </button>
            <div className="flex h-12 flex-1 items-baseline justify-center gap-1.5 rounded-xl border border-border-strong bg-surface pt-2.5">
              <span className="num text-[20px] leading-none" data-testid="grids-value">
                {gridsCount}
              </span>
              <span className="text-[13px] text-muted">
                {gridsCount === 1 ? 'grid' : 'grids'} to pass
              </span>
            </div>
            <button
              type="button"
              onClick={() => stepGrids(1)}
              disabled={gridsCount >= MAX_GRID_PAUSE}
              aria-label="More grids"
              data-testid="grids-up"
              className="h-12 w-16 rounded-xl border border-border-strong bg-surface text-[18px] disabled:opacity-40"
            >
              ▲
            </button>
          </div>
          <Segmented
            size="sm"
            value={gridsDir}
            options={[
              { value: 'down', label: 'Down ▼' },
              { value: 'either', label: 'Either ↕' },
              { value: 'up', label: 'Up ▲' },
            ]}
            onChange={setGridsDir}
            label="Grid direction"
          />
          {!result.error && result.gridLines && (
            <p className="text-[12px] text-muted" data-testid="grid-pause-preview">
              Resumes if price{' '}
              {[
                result.gridLines.up !== null
                  ? `rises ${gridsCount === 1 ? '1 grid' : `${gridsCount} grids`} (past ${fmtPrice(result.gridLines.up, prec)})`
                  : null,
                result.gridLines.down !== null
                  ? `drops ${gridsCount === 1 ? '1 grid' : `${gridsCount} grids`} (past ${fmtPrice(result.gridLines.down, prec)})`
                  : null,
              ]
                .filter(Boolean)
                .join(' or ')}
              .
            </p>
          )}
          {result.warnings.map((w) => (
            <p key={w} className="text-[12px] text-warn">
              {w}
            </p>
          ))}
          {antiWickUi}
        </div>
      )}

      {kinds.has('pct') && (
        <div className="space-y-2 rounded-2xl bg-surface-2 p-3" data-testid="pct-panel">
          <div className="flex items-center justify-between text-[12px] text-muted">
            <span>Price now</span>
            <span className="num text-text">{fmtPrice(cur, prec)}</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['up', upPct, setUpPct, 'text-up', 'Resume if up', 1],
                ['down', downPct, setDownPct, 'text-down', 'Resume if down', -1],
              ] as const
            ).map(([key, val, set, tone, label, sign]) => {
              const n = Number(val);
              const ok = val.trim() !== '' && Number.isFinite(n) && n > 0 && cur > 0;
              return (
                <label key={key} className="block">
                  <span className={`text-[12px] ${tone}`}>{label}</span>
                  <div className="relative mt-1">
                    <input
                      inputMode="decimal"
                      value={val}
                      onChange={(e) => set(e.target.value)}
                      placeholder="off"
                      className="num h-11 w-full rounded-xl border border-border-strong bg-surface px-3 pr-8 text-[15px]"
                      aria-label={`${label} percent`}
                    />
                    <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-faint">
                      %
                    </span>
                  </div>
                  <span className="num text-[11px] text-faint">
                    {ok ? `at ${fmtPrice(levelFromPct(cur, sign * n, prec), prec)}` : 'off'}
                  </span>
                </label>
              );
            })}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {[0.5, 1, 2, 3, 5].map((pct) => (
              <button
                key={pct}
                type="button"
                className="min-h-[36px] rounded-full border border-border-strong px-3 text-[12px]"
                onClick={() => {
                  setUpPct(String(pct));
                  setDownPct(String(pct));
                }}
              >
                ±{pct}%
              </button>
            ))}
          </div>
          {antiWickUi}
        </div>
      )}

      {kinds.has('stoch') && (
        <div className="space-y-2 rounded-2xl bg-surface-2 p-3" data-testid="stoch-panel">
          <TipHeading label="Timeframes">
            Which candles to watch. 5m reacts fastest but is noisy; 1h is slower and steadier. The number is
            Stoch RSI %K right now (0–100): above 80 is overbought, below 20 oversold.
          </TipHeading>
          <div className="flex gap-1.5">
            {(['5m', '15m', '1h'] as StochTf[]).map((tf) => (
              <button
                key={tf}
                type="button"
                aria-pressed={tfs.includes(tf)}
                onClick={() => setTfs((t) => (t.includes(tf) ? t.filter((x) => x !== tf) : [...t, tf]))}
                className={`min-h-[36px] flex-1 rounded-full border text-[12px] ${tfs.includes(tf) ? 'border-accent bg-accent/15 text-accent' : 'border-border-strong text-muted'}`}
              >
                {tf}
                {v.stoch[tf] ? <span className="num ml-1">{v.stoch[tf]!.k.toFixed(0)}</span> : null}
              </button>
            ))}
          </div>
          {tfs.length > 1 && (
            <TipHeading label="How many timeframes">
              <b>Any 1</b>: resume when any one picked timeframe meets the condition. <b>All</b>: wait until
              every picked timeframe does (fewer false starts, later resume).
            </TipHeading>
          )}
          {tfs.length > 1 && (
            <Segmented
              size="sm"
              label="How many timeframes"
              value={String(Math.min(required, tfs.length)) as '1' | '2' | '3'}
              options={[1, 2, 3]
                .filter((n) => n <= tfs.length)
                .map((n) => ({
                  value: String(n) as '1' | '2' | '3',
                  label: n === tfs.length ? 'All' : `Any ${n}`,
                }))}
              onChange={(n) => setRequired(Number(n) as 1 | 2 | 3)}
            />
          )}
          <TipHeading label="Condition">
            <b>%K</b> is the fast Stoch RSI line, <b>%D</b> its slower average. <b>OB</b> = overbought (high,
            buying may be running out), <b>OS</b> = oversold (low, selling may be running out).
          </TipHeading>
          <select
            value={stochUi.mode}
            onChange={(e) => setStochUi(defaultStochUiState(e.target.value as StochCondMode))}
            className="h-11 w-full rounded-xl border border-border-strong bg-surface px-3 text-[14px]"
            aria-label="Stoch RSI condition"
            data-testid="stoch-condition-select"
          >
            {STOCH_MODES.map((m) => (
              <option key={m} value={m}>
                {modeOptionLabel(m, v.move5m)}
              </option>
            ))}
          </select>
          <p className="text-[12px] leading-snug text-faint" data-testid="condition-help">
            {conditionHelp(stochUi, v.move5m)}
          </p>
          {stochModeSpec(stochUi.mode) &&
            (() => {
              const spec = stochModeSpec(stochUi.mode)!;
              return (
                <div className="space-y-2" data-testid="stoch-sides">
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label="Stoch RSI presets">
                    {spec.presets.map((p) => {
                      const active =
                        stochUi.lowOn === p.lowOn &&
                        stochUi.highOn === p.highOn &&
                        (!p.lowOn || stochUi.low === p.low) &&
                        (!p.highOn || stochUi.high === p.high);
                      return (
                        <button
                          key={p.label}
                          type="button"
                          aria-pressed={active}
                          onClick={() =>
                            setStochUi((prev) => ({
                              ...prev,
                              lowOn: p.lowOn,
                              highOn: p.highOn,
                              low: p.low,
                              high: p.high,
                            }))
                          }
                          className={`min-h-[34px] rounded-full border px-2.5 text-[12px] font-medium ${active ? 'border-accent bg-accent/15 text-accent' : 'border-border-strong text-muted'}`}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                  {(
                    [
                      {
                        key: 'low' as const,
                        on: stochUi.lowOn,
                        val: stochUi.low,
                        min: spec.lowMin,
                        max: spec.lowMax,
                        label: spec.lowLabel,
                        tone: 'text-up',
                      },
                      {
                        key: 'high' as const,
                        on: stochUi.highOn,
                        val: stochUi.high,
                        min: spec.highMin,
                        max: spec.highMax,
                        label: spec.highLabel,
                        tone: 'text-down',
                      },
                    ] as const
                  ).map((side) => (
                    <div
                      key={side.key}
                      className={`flex items-center justify-between gap-2 rounded-xl border bg-surface px-2.5 py-1.5 ${side.on ? 'border-border-strong' : 'border-border-strong/50 opacity-60'}`}
                    >
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={side.on}
                        data-testid={`stoch-${side.key}-toggle`}
                        onClick={() =>
                          setStochUi((prev) =>
                            side.key === 'low'
                              ? { ...prev, lowOn: !prev.lowOn }
                              : { ...prev, highOn: !prev.highOn },
                          )
                        }
                        className="flex min-h-[36px] flex-1 items-center gap-2 text-left text-[13px] font-medium"
                      >
                        <span
                          aria-hidden="true"
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-[12px] font-bold ${side.on ? 'border-accent bg-accent text-bg' : 'border-border-strong bg-surface-2'}`}
                        >
                          {side.on ? '✓' : ''}
                        </span>
                        <span className={side.on ? side.tone : 'text-muted'}>{side.label}</span>
                      </button>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          aria-label={`Lower ${side.label} by 5`}
                          disabled={!side.on || side.val <= side.min}
                          onClick={() =>
                            setStochUi((prev) =>
                              side.key === 'low'
                                ? { ...prev, low: Math.max(side.min, snap5(prev.low) - 5) }
                                : { ...prev, high: Math.max(side.min, snap5(prev.high) - 5) },
                            )
                          }
                          className="h-9 w-9 rounded-full border border-border-strong text-[16px] disabled:opacity-30"
                        >
                          −
                        </button>
                        <span
                          className="num w-8 text-center text-[15px] font-semibold"
                          data-testid={`stoch-${side.key}-value`}
                        >
                          {side.val}
                        </span>
                        <button
                          type="button"
                          aria-label={`Raise ${side.label} by 5`}
                          disabled={!side.on || side.val >= side.max}
                          onClick={() =>
                            setStochUi((prev) =>
                              side.key === 'low'
                                ? { ...prev, low: Math.min(side.max, snap5(prev.low) + 5) }
                                : { ...prev, high: Math.min(side.max, snap5(prev.high) + 5) },
                            )
                          }
                          className="h-9 w-9 rounded-full border border-border-strong text-[16px] disabled:opacity-30"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              );
            })()}
          <TipHeading label="Check">
            <b>On candle close</b>: only counts once the candle has finished, so a brief spike can&apos;t trigger
            it.
            <b> Live</b>: checks the candle still forming; faster, but the reading can change (repaint) before
            the candle closes.
          </TipHeading>
          <Segmented
            size="sm"
            label="Evaluate"
            value={evaluate}
            options={[
              { value: 'candle_close', label: 'On candle close' },
              { value: 'live', label: 'Live (can repaint)' },
            ]}
            onChange={setEvaluate}
          />
          {hasPriceMode && (
            <TipHeading label="Combine with price">
              <b>OR</b>: whichever happens first resumes the bot. <b>AND</b>: both the price/grid level and the
              Stoch RSI condition must be true.
            </TipHeading>
          )}
          {hasPriceMode && (
            <Segmented
              size="sm"
              label="Combine"
              value={combineAnd ? 'and' : 'or'}
              options={[
                { value: 'or', label: 'Stoch OR price' },
                { value: 'and', label: 'Stoch AND price' },
              ]}
              onChange={(x) => setCombineAnd(x === 'and')}
            />
          )}
        </div>
      )}

      {kinds.has('timer') && (
        <div className="space-y-2 rounded-2xl bg-surface-2 p-3" data-testid="timer-panel">
          <TipHeading label="Timer">
            Resume after this long. <b>Whichever first</b>: the timer or your other trigger, whichever comes
            first. <b>Only after timer</b>: your other trigger only counts once the time is up.
          </TipHeading>
          <Segmented
            size="sm"
            label="Timer"
            value={String(timerMs)}
            options={TIMERS.map((t) => ({ value: String(t.ms), label: t.label }))}
            onChange={(x) => setTimerMs(Number(x))}
          />
          {(hasPriceMode || kinds.has('stoch')) && (
            <Segmented
              size="sm"
              label="Timer mode"
              value={timerMode}
              options={[
                { value: 'whichever_first', label: 'Whichever first' },
                { value: 'only_after', label: 'Only after timer' },
              ]}
              onChange={setTimerMode}
            />
          )}
        </div>
      )}

      {!kinds.has('manual') && (
        <Toggle
          checked={askFirst}
          onChange={setAskFirst}
          label="Ask me before resuming"
          hint="Sends a reminder instead of resuming by itself."
        />
      )}
      {showDefaultToggle && (
        <Toggle
          checked={makeDefault}
          onChange={setMakeDefault}
          label={`Make this the default for ${short(v.detail.symbol)}`}
          hint="Saves to your Custom pause profile and uses it on long press."
        />
      )}
      <p className={`text-[13px] ${result.error ? 'text-down' : 'text-muted'}`} data-testid="plan-summary">
        {result.error ?? result.summary}
      </p>
      {!result.error &&
        result.draft?.price &&
        priceExecutorFor(result.draft) === 'pionex' &&
        pionexTriggerText(v, result.draft.price.up, result.draft.price.down) && (
          <p className="text-[12px] text-faint" data-testid="pionex-units">
            {pionexTriggerText(v, result.draft.price.up, result.draft.price.down)}
          </p>
        )}
      {isAndroid() &&
        mode === 'relay' &&
        !result.error &&
        result.draft &&
        !(priceExecutorFor(result.draft) === 'pionex' && !result.draft.stoch && !result.draft.timer) &&
        batteryUnrestricted === false && <BatteryUnrestrictedCard />}
    </div>
  );
  return { ui, result, config, makeDefault, setMakeDefault, loadConfig };
}
