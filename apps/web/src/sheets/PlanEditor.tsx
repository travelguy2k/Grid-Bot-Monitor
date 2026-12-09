import { useMemo, useState } from 'react';
import {
  TriggerValidationError,
  backInRangePreset,
  describeCondition,
  distancePct,
  levelFromPct,
  priceExecutorFor,
  smartDefaultCondition,
  validatePriceTrigger,
  type AntiWick,
  type CombineMode,
  type ResumePlan,
  type StochCondition,
} from '@gridwatch/core';
import { engine, type BotView, type StochTf } from '../engine/engine';
import { fmtPrice, fmtSigned } from '../ui/format';
import { Label, Segmented, Toggle } from '../ui/primitives';

export type PlanDraft = Omit<ResumePlan, 'id' | 'botId' | 'symbol' | 'createdAt' | 'reference'>;

type ResumeKind = 'manual' | 'price' | 'stoch' | 'timer';

const CONDITIONS: { id: string; c: StochCondition | 'smart' }[] = [
  { id: 'smart', c: 'smart' },
  { id: 'k_cross_up_out_of_os', c: { kind: 'k_cross_up_out_of_os' } },
  { id: 'k_cross_down_out_of_ob', c: { kind: 'k_cross_down_out_of_ob' } },
  { id: 'kd_bull_cross_in_os', c: { kind: 'kd_bull_cross_in_os' } },
  { id: 'kd_bear_cross_in_ob', c: { kind: 'kd_bear_cross_in_ob' } },
  { id: 'k_ge_50', c: { kind: 'k_level', op: '>=', level: 50 } },
  { id: 'k_le_50', c: { kind: 'k_level', op: '<=', level: 50 } },
];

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
}

/**
 * Resume options shared by the Pause sheet and the trigger editor. Plain price levels are sent to
 * Pionex (it watches them even with the app closed); Stoch RSI and timers are watched on this device.
 */
export function usePlanEditor(v: BotView, initial?: ResumePlan | null) {
  const settings = engine.store.get().settings;
  const p0 = initial?.price;
  const [kinds, setKinds] = useState<Set<ResumeKind>>(() => {
    const s = new Set<ResumeKind>();
    if (initial?.price) s.add('price');
    if (initial?.stoch) s.add('stoch');
    if (initial?.timer) s.add('timer');
    if (!s.size) s.add('manual');
    return s;
  });
  const [up, setUp] = useState(p0?.up != null ? String(p0.up) : '');
  const [down, setDown] = useState(p0?.down != null ? String(p0.down) : '');
  const [antiWick, setAntiWick] = useState<AntiWick>(p0?.antiWick ?? settings.antiWick);
  const [tfs, setTfs] = useState<StochTf[]>(
    (initial?.stoch?.timeframes as StochTf[]) ?? settings.stochResume.timeframes,
  );
  const [required, setRequired] = useState<1 | 2 | 3>(
    initial?.stoch?.required ?? settings.stochResume.required,
  );
  const [condId, setCondId] = useState<string>(() => {
    const c = initial?.stoch?.condition;
    if (!c) return 'smart';
    return (
      CONDITIONS.find((x) => x.c !== 'smart' && JSON.stringify(x.c) === JSON.stringify(c))?.id ?? 'smart'
    );
  });
  const [evaluate, setEvaluate] = useState<'candle_close' | 'live'>(
    initial?.stoch?.evaluate ?? settings.stochResume.evaluate,
  );
  const [combineAnd, setCombineAnd] = useState(initial?.combine === 'stoch_and_price');
  const [timerMs, setTimerMs] = useState<number>(
    initial?.timer ? Math.max(60_000, initial.timer.at - Date.now()) : 30 * 60_000,
  );
  const [timerMode, setTimerMode] = useState<'whichever_first' | 'only_after'>(
    initial?.timer?.mode ?? 'whichever_first',
  );
  const [askFirst, setAskFirst] = useState(initial?.askFirst ?? settings.askFirst);

  const toggleKind = (k: ResumeKind) =>
    setKinds((prev) => {
      const n = new Set(prev);
      if (k === 'manual') return new Set(['manual']);
      n.delete('manual');
      if (n.has(k)) n.delete(k);
      else n.add(k);
      if (!n.size) n.add('manual');
      return n;
    });

  const result: PlanEditorResult = useMemo(() => {
    const price = v.price ?? v.pausePriceLocal ?? 0;
    if (kinds.has('manual'))
      return { draft: null, timerMs: null, error: null, summary: 'Stays paused until you resume it.' };
    const draft: PlanDraft = {
      combine: 'price_only',
      minPauseMs: settings.stochResume.minPauseMinutes * 60_000,
      askFirst,
      source: initial ? 'edited' : 'pause',
      ...(settings.stochResume.maxWaitHours
        ? {
            maxWait: {
              ms: settings.stochResume.maxWaitHours * 3_600_000,
              outcome: settings.stochResume.maxWaitOutcome,
            },
          }
        : {}),
    };
    let error: string | null = null;
    if (kinds.has('price')) {
      const u = parseLevel(up);
      const d = parseLevel(down);
      if (Number.isNaN(u) || Number.isNaN(d)) error = 'Enter prices as positive numbers.';
      else {
        try {
          validatePriceTrigger(u, d, price);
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
    if (kinds.has('stoch')) {
      if (!tfs.length) error = error ?? 'Pick at least one timeframe.';
      const c = CONDITIONS.find((x) => x.id === condId)!.c;
      draft.stoch = {
        timeframes: tfs,
        required: Math.min(required, Math.max(1, tfs.length)) as 1 | 2 | 3,
        condition: c === 'smart' ? smartDefaultCondition(v.move5m ?? 0) : c,
        evaluate,
      };
    }
    const combine: CombineMode =
      draft.price && draft.stoch
        ? combineAnd
          ? 'stoch_and_price'
          : 'stoch_or_price'
        : draft.stoch
          ? 'stoch_only'
          : 'price_only';
    draft.combine = combine;
    if (kinds.has('timer')) draft.timer = { at: Date.now() + timerMs, mode: timerMode };
    const bits: string[] = [];
    if (draft.price)
      bits.push(
        `price ${[draft.price.up ? `≥ ${draft.price.up}` : '', draft.price.down ? `≤ ${draft.price.down}` : ''].filter(Boolean).join(' / ')}`,
      );
    if (draft.stoch)
      bits.push(`${draft.stoch.timeframes.join('/')} ${describeCondition(draft.stoch.condition)}`);
    let summary = bits.join(combine === 'stoch_and_price' ? ' and ' : ' or ');
    if (draft.timer)
      summary = summary
        ? `${summary} ${timerMode === 'only_after' ? `(only after ${TIMERS.find((t) => t.ms === timerMs)?.label ?? ''})` : `or in ${TIMERS.find((t) => t.ms === timerMs)?.label ?? ''}`}`
        : `in ${TIMERS.find((t) => t.ms === timerMs)?.label ?? ''}`;
    const exec = priceExecutorFor(draft);
    const where =
      exec === 'pionex' && !draft.stoch && !draft.timer
        ? 'Pionex watches it, even with the app closed.'
        : exec === 'pionex'
          ? 'Pionex watches the price level; the rest is watched on this device while the app is open.'
          : 'Watched on this device while the app is open.';
    summary = `Resume when ${summary}.${askFirst ? ' Asks you first.' : ''} ${where}`;
    return { draft, timerMs: kinds.has('timer') ? timerMs : null, error, summary };
  }, [
    kinds,
    up,
    down,
    antiWick,
    tfs,
    required,
    condId,
    evaluate,
    combineAnd,
    timerMs,
    timerMode,
    askFirst,
    v.price,
    v.pausePriceLocal,
    v.move5m,
    initial,
    settings,
  ]);

  const prec = v.pricePrecision;
  const cur = v.price ?? 0;
  const grid = 'grid' in v.detail ? v.detail.grid : null;
  const outside = grid && cur && (cur < grid.lower || cur > grid.upper);

  const ui = (
    <div className="space-y-4">
      <div>
        <Label>Auto-resume</Label>
        <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Auto-resume options">
          {(['manual', 'price', 'stoch', 'timer'] as ResumeKind[]).map((k) => (
            <button
              key={k}
              aria-pressed={kinds.has(k)}
              onClick={() => toggleKind(k)}
              className={`min-h-[40px] rounded-full border px-3.5 text-[13px] font-medium ${kinds.has(k) ? 'border-accent bg-accent/15 text-accent' : 'border-border-strong text-muted'}`}
            >
              {{ manual: 'None', price: 'Price', stoch: 'Stoch RSI', timer: 'Timer' }[k]}
            </button>
          ))}
        </div>
      </div>

      {kinds.has('price') && (
        <div className="space-y-2 rounded-2xl bg-surface-2 p-3">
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
        </div>
      )}

      {kinds.has('stoch') && (
        <div className="space-y-2 rounded-2xl bg-surface-2 p-3">
          <div className="flex gap-1.5">
            {(['5m', '15m', '1h'] as StochTf[]).map((tf) => (
              <button
                key={tf}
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
          <select
            value={condId}
            onChange={(e) => setCondId(e.target.value)}
            className="h-11 w-full rounded-xl border border-border-strong bg-surface px-3 text-[14px]"
            aria-label="Stoch RSI condition"
          >
            {CONDITIONS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.c === 'smart'
                  ? `Smart: ${describeCondition(smartDefaultCondition(v.move5m ?? 0))}`
                  : describeCondition(c.c)}
              </option>
            ))}
          </select>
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
          {kinds.has('price') && (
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
        <div className="space-y-2 rounded-2xl bg-surface-2 p-3">
          <Segmented
            size="sm"
            label="Timer"
            value={String(timerMs)}
            options={TIMERS.map((t) => ({ value: String(t.ms), label: t.label }))}
            onChange={(x) => setTimerMs(Number(x))}
          />
          {(kinds.has('price') || kinds.has('stoch')) && (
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
      <p className={`text-[13px] ${result.error ? 'text-down' : 'text-muted'}`} data-testid="plan-summary">
        {result.error ?? result.summary}
      </p>
    </div>
  );
  return { ui, result };
}
