import { useEffect, useState } from 'react';
import {
  DEFAULT_QUICK_PAUSE,
  GRID_PAUSE_PRESETS,
  MAX_GRID_PAUSE,
  QuickPauseError,
  averages,
  describeCondition,
  describeLevels,
  nextLines,
  quickPauseLevels,
  summarizePlan,
  type Direction,
  type QuickPauseOffset,
  type Timeframe,
} from '@gridwatch/core';
import { engine, short, type BotView } from '../engine/engine';
import { useStore } from '../engine/store';
import { verifyPassphrase } from '../engine/vault';
import { PriceChart } from '../ui/PriceChart';
import { StochChips } from '../ui/StochChips';
import { botToday, fmtBotAmount, kindLabel, liqDistancePct, pionexTriggerText } from '../ui/botStats';
import { fmtDateTime, fmtDuration, fmtNum, fmtPrice, fmtSigned, fmtUsd } from '../ui/format';
import {
  BoltIcon,
  BottomSheet,
  Button,
  HoldButton,
  Label,
  PauseIcon,
  PlayIcon,
  Row,
  Segmented,
  Toggle,
} from '../ui/primitives';
import { usePlanEditor } from './PlanEditor';

const close = () => engine.open(null);

function useBot(id: string): BotView | undefined {
  return useStore(engine.store, (s) => s.bots[id]);
}

// ------------------------------------------------------------------ Pause

function PauseSheet({ botId, line = false }: { botId: string; line?: boolean }) {
  const v = useBot(botId);
  const [keepTp, setKeepTp] = useState(true);
  const [keepSl, setKeepSl] = useState(true);
  const [when, setWhen] = useState<'now' | 'line'>(line ? 'line' : 'now');
  const [side, setSide] = useState<'buy' | 'sell' | 'either'>('either');
  const editor = usePlanEditor(v!);
  if (!v || v.detail.kind !== 'futures_grid') return null;
  const blocked = engine.controlsBlockedReason(botId);
  const { draft, timerMs, error } = editor.result;
  const lines = engine.pauseLinesFor(botId);
  const prec = v.pricePrecision;
  return (
    <BottomSheet open onClose={close} title={`Pause ${short(v.detail.symbol)}`} testId="pause-sheet">
      <div className="space-y-4">
        <div className="rounded-2xl bg-surface-2 p-3 text-[13px] text-muted">
          Pausing cancels the grid&apos;s open orders. Your position stays open and funding keeps accruing.
          Price now <span className="num text-text">{fmtPrice(v.price, v.pricePrecision)}</span>.
        </div>
        <div>
          <Toggle checked={keepTp} onChange={setKeepTp} label="Keep take-profit active" />
          <Toggle checked={keepSl} onChange={setKeepSl} label="Keep stop-loss active" />
        </div>
        <div className="space-y-2">
          <Label>When</Label>
          <Segmented
            value={when}
            options={[
              { value: 'now', label: 'Now' },
              { value: 'line', label: 'At next grid line' },
            ]}
            onChange={setWhen}
          />
          {when === 'line' && (
            <>
              <Segmented
                value={side}
                options={[
                  { value: 'buy', label: 'Buy line ↓' },
                  { value: 'either', label: 'Either' },
                  { value: 'sell', label: 'Sell line ↑' },
                ]}
                onChange={setSide}
              />
              <p className="text-[12px] text-muted" data-testid="line-pause-preview">
                Pauses as soon as price is just past the{' '}
                {[
                  side !== 'sell' && lines?.downLine != null
                    ? `buy line ${fmtPrice(lines.downLine, prec)}`
                    : null,
                  side !== 'buy' && lines?.upLine != null
                    ? `sell line ${fmtPrice(lines.upLine, prec)}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' or ')}
                , so that line has filled. Sent to Pionex, so it fires even with the app closed. Pionex's API
                can't cancel it afterwards: cancel in the Pionex app.
              </p>
            </>
          )}
        </div>
        {when === 'now' && editor.ui}
        {blocked && <p className="text-[13px] text-warn">{blocked}</p>}
        <HoldButton
          label={when === 'now' ? 'Hold to pause' : 'Hold to arm'}
          tone="warn"
          icon={<PauseIcon />}
          disabled={!!blocked || (when === 'now' && !!error) || !!v.pending || (when === 'line' && !lines)}
          testId="confirm-pause"
          className="w-full"
          onHold={() =>
            engine.guarded('Pause a bot', () => {
              close();
              if (when === 'line')
                engine.armLinePause(botId, side, { keepTakeProfit: keepTp, keepStopLoss: keepSl });
              else
                void engine.pause(botId, {
                  keepTakeProfit: keepTp,
                  keepStopLoss: keepSl,
                  plan: draft && (draft.price || draft.stoch) ? draft : null,
                  timerMs,
                });
            })
          }
        />
      </div>
    </BottomSheet>
  );
}

// ------------------------------------------------------------------ Quick pause

/** Round a price step to two significant digits, snapped to 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 (×10ⁿ). */
export function nicePrice(x: number, precision: number): number {
  if (!(x > 0)) return 0;
  const e = Math.floor(Math.log10(x));
  const f = x / 10 ** e;
  const steps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  const best = steps.reduce((a, b) => (Math.abs(b - f) < Math.abs(a - f) ? b : a));
  return Number((best * 10 ** e).toFixed(Math.max(0, Math.min(precision, 10))));
}

function ordinal(n: number): string {
  const t = n % 100;
  const suffix = t >= 11 && t <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
}

function QuickPauseSheet({ botId }: { botId: string }) {
  const v = useBot(botId);
  const settings = useStore(engine.store, (s) => s.settings);
  const def = engine.quickDefaults(botId);
  const [kind, setKind] = useState<QuickPauseOffset['kind']>(def.offset.kind);
  const [value, setValue] = useState(String(def.offset.value));
  const [dir, setDir] = useState<Direction>(def.direction);
  const [remember, setRemember] = useState(false);
  if (!v || v.detail.kind !== 'futures_grid') return null;
  const ref = v.price ?? 0;
  let preview = '';
  let warn: string[] = [];
  let error: string | null = null;
  let gridLines: { up: number | null; down: number | null } | null = null;
  const offset: QuickPauseOffset = { kind, value: Number(value) };
  const grids = Math.round(Number(value)) || 1;
  const stepGrids = (d: number) => setValue(String(Math.min(MAX_GRID_PAUSE, Math.max(1, grids + d))));
  try {
    const lv = quickPauseLevels(ref, offset, dir, v.pricePrecision, v.detail.grid);
    preview = describeLevels(ref, lv, v.pricePrecision);
    warn = lv.warnings;
    if (kind === 'grids') gridLines = { up: lv.upLine ?? null, down: lv.downLine ?? null };
  } catch (e) {
    error = e instanceof QuickPauseError ? e.message : 'Check the offset.';
  }
  const blocked = engine.controlsBlockedReason(botId);
  const base = v.detail.symbol.replace(/_PERP$/, '');
  // Older versions saved fractions (0.01 meant 1%): use the current defaults instead.
  const pctChips = settings.quickPause.presetChips.some((c) => c < 0.5)
    ? DEFAULT_QUICK_PAUSE.presetChips
    : settings.quickPause.presetChips;
  // Price chips: the same moves as the % chips, in the coin's price, rounded to tidy numbers.
  const priceChips = [
    ...new Set(pctChips.map((pct) => nicePrice((ref * pct) / 100, v.pricePrecision))),
  ].filter((c) => c > 0);
  const chips = kind === 'pct' ? pctChips : priceChips;
  return (
    <BottomSheet open onClose={close} title={`Quick pause ${short(v.detail.symbol)}`} testId="quick-sheet">
      <div className="space-y-4">
        <p className="text-[13px] text-muted">
          {kind === 'grids'
            ? 'Pauses now and resumes automatically once price has passed this many grid lines from the price Pionex confirms at pause.'
            : 'Pauses now and resumes automatically when price moves this far from the price Pionex confirms at pause.'}
        </p>
        <Segmented
          value={kind}
          options={[
            { value: 'pct', label: 'Percent' },
            { value: 'abs', label: `Price (${v.detail.quote})` },
            { value: 'grids', label: 'Grids' },
          ]}
          onChange={(k) => {
            setKind(k);
            setValue(k === 'pct' ? '1.5' : k === 'grids' ? '2' : String(priceChips[1] ?? ''));
          }}
          label="Offset type"
        />
        {kind === 'grids' ? (
          <div className="space-y-2" data-testid="grid-pause">
            <div className="grid grid-cols-4 gap-1.5">
              {GRID_PAUSE_PRESETS.map((c) => (
                <button
                  key={c}
                  onClick={() => setValue(String(c))}
                  aria-pressed={grids === c}
                  className={`min-h-[40px] rounded-full border text-[13px] ${grids === c ? 'border-accent text-accent' : 'border-border-strong'}`}
                >
                  {c === 1 ? 'Instant' : `${c} grids`}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => stepGrids(-1)}
                disabled={grids <= 1}
                aria-label="Fewer grids"
                data-testid="grids-down"
                className="h-12 w-16 rounded-xl border border-border-strong bg-surface-2 text-[18px] disabled:opacity-40"
              >
                ▼
              </button>
              <div className="flex h-12 flex-1 items-baseline justify-center gap-1.5 rounded-xl border border-border-strong bg-surface-2 pt-2.5">
                <span className="num text-[20px] leading-none" data-testid="grids-value">
                  {grids}
                </span>
                <span className="text-[13px] text-muted">{grids === 1 ? 'grid' : 'grids'} to pass</span>
              </div>
              <button
                onClick={() => stepGrids(1)}
                disabled={grids >= MAX_GRID_PAUSE}
                aria-label="More grids"
                data-testid="grids-up"
                className="h-12 w-16 rounded-xl border border-border-strong bg-surface-2 text-[18px] disabled:opacity-40"
              >
                ▲
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <input
              inputMode="decimal"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="num h-12 w-28 rounded-xl border border-border-strong bg-surface-2 px-3 text-[17px]"
              aria-label="Offset"
            />
            <span className="text-muted">{kind === 'pct' ? '%' : v.detail.quote}</span>
            <div className="flex flex-1 flex-wrap justify-end gap-1.5">
              {chips.map((c) => (
                <button
                  key={c}
                  onClick={() => setValue(String(c))}
                  className="min-h-[36px] rounded-full border border-border-strong px-2.5 text-[12px]"
                >
                  {c}
                  {kind === 'pct' ? '%' : ''}
                </button>
              ))}
            </div>
          </div>
        )}
        <Segmented
          value={dir}
          options={[
            { value: 'up', label: 'Up ▲' },
            { value: 'down', label: 'Down ▼' },
            { value: 'either', label: 'Either ↕' },
          ]}
          onChange={setDir}
          label="Direction"
        />
        <div className="rounded-2xl bg-surface-2 p-3 text-[13px]">
          {error ? (
            <span className="text-down">{error}</span>
          ) : gridLines ? (
            <span data-testid="grid-pause-preview">
              Resumes once price is just past the{' '}
              {grids === 1 ? 'next grid line' : `${ordinal(grids)} grid line`}{' '}
              {[
                gridLines.up !== null ? `up (${fmtPrice(gridLines.up, v.pricePrecision)})` : null,
                gridLines.down !== null ? `down (${fmtPrice(gridLines.down, v.pricePrecision)})` : null,
              ]
                .filter(Boolean)
                .join(' or ')}
              , so it triggers at <span className="num">{preview.replace(/^.*→ resumes at /, '')}</span>. It
              fires as soon as price gets there, with no anti-wick wait; the small step past the line allows
              for slippage. Counted from <span className="num">{fmtPrice(ref, v.pricePrecision)}</span> now;
              final levels use the confirmed pause price.
            </span>
          ) : (
            <span>
              Resumes at <span className="num">{preview}</span> (from{' '}
              <span className="num">{fmtPrice(ref, v.pricePrecision)}</span> now; final levels use the
              confirmed pause price).
            </span>
          )}
          {warn.map((w) => (
            <div key={w} className="mt-1 text-warn">
              {w}
            </div>
          ))}
        </div>
        <Toggle
          checked={remember}
          onChange={setRemember}
          label={`Make this the default for ${short(v.detail.symbol)}`}
        />
        {blocked && <p className="text-[13px] text-warn">{blocked}</p>}
        <HoldButton
          label="Hold to quick pause"
          tone="accent"
          icon={<BoltIcon />}
          disabled={!!blocked || !!error || !!v.pending}
          testId="confirm-quick"
          className="w-full"
          onHold={() =>
            engine.guarded('Quick pause', () => {
              close();
              if (remember)
                void engine.updateSettings({
                  quickPause: {
                    ...settings.quickPause,
                    perSymbol: { ...settings.quickPause.perSymbol, [base]: { offset, direction: dir } },
                  },
                });
              void engine.quickPause(botId, { offset, direction: dir });
            })
          }
        />
      </div>
    </BottomSheet>
  );
}

// ------------------------------------------------------------------ Trigger editor (paused bot)

function TriggerSheet({ botId }: { botId: string }) {
  const v = useBot(botId);
  const editor = usePlanEditor(v!, v?.plan?.plan ?? null);
  const [busy, setBusy] = useState(false);
  if (!v) return null;
  const { draft, error, timerMs } = editor.result;
  const save = async () => {
    setBusy(true);
    if (!draft) await engine.clearPlan(botId, true);
    else {
      const base = v.plan?.plan;
      const plan = {
        ...draft,
        id: base?.id ?? crypto.randomUUID(),
        botId,
        symbol: v.detail.symbol,
        createdAt: Date.now(),
        reference:
          base?.reference ??
          (v.pausePriceLocal ? { price: v.pausePriceLocal, confirmedAt: v.pausedAt ?? Date.now() } : null),
        ...(timerMs
          ? { timer: { at: Date.now() + timerMs, mode: draft.timer?.mode ?? 'whichever_first' } }
          : {}),
      };
      await engine.setPlan(botId, plan);
    }
    setBusy(false);
    close();
  };
  return (
    <BottomSheet
      open
      onClose={close}
      title={`Resume trigger · ${short(v.detail.symbol)}`}
      testId="trigger-sheet"
    >
      <div className="space-y-4">
        {editor.ui}
        <div className="grid grid-cols-2 gap-2">
          {v.plan ? (
            <Button tone="ghost" onClick={() => void engine.clearPlan(botId, true).then(close)}>
              Remove trigger
            </Button>
          ) : (
            <Button tone="ghost" onClick={close}>
              Cancel
            </Button>
          )}
          <Button
            tone="accent"
            disabled={!!error || busy}
            onClick={() => engine.guarded('Change a resume trigger', () => void save())}
            data-testid="save-trigger"
          >
            {busy ? 'Saving…' : 'Save trigger'}
          </Button>
        </div>
      </div>
    </BottomSheet>
  );
}

// ------------------------------------------------------------------ Resume

function ResumeSheet({ botId }: { botId: string }) {
  const v = useBot(botId);
  if (!v) return null;
  const blocked = engine.controlsBlockedReason(botId);
  const prec = v.pricePrecision;
  const moved =
    v.pausePriceLocal && v.price ? ((v.price - v.pausePriceLocal) / v.pausePriceLocal) * 100 : null;
  const next = 'grid' in v.detail && v.price ? nextLines(v.detail.grid, v.price, 'adjacent') : null;
  return (
    <BottomSheet open onClose={close} title={`Resume ${short(v.detail.symbol)}`} testId="resume-sheet">
      <div className="space-y-3">
        <Row label="Paused for" value={v.pausedAt ? fmtDuration(Date.now() - v.pausedAt) : '—'} />
        <Row label="Paused at" value={fmtPrice(v.pausePriceLocal, prec)} />
        <Row label="Price now" value={`${fmtPrice(v.price, prec)} (${fmtSigned(moved, 2, '%')})`} />
        {v.plan && (
          <Row
            label="Trigger"
            value={summarizePlan(
              v.plan.plan,
              prec,
              v.plan.plan.stoch ? describeCondition(v.plan.plan.stoch.condition) : undefined,
            ).replace('Resume: ', '')}
          />
        )}
        <StochChips stoch={v.stoch} />
        <p className="text-[12px] text-muted">
          The grid restarts around the current price. Any resume trigger is cleared.
        </p>
        {blocked && <p className="text-[13px] text-warn">{blocked}</p>}
        <HoldButton
          label="Hold to resume now"
          tone="up"
          icon={<PlayIcon />}
          className="w-full"
          disabled={!!blocked || !!v.pending}
          testId="confirm-resume"
          onHold={() =>
            engine.guarded('Resume a bot', () => {
              close();
              void engine.resumeNow(botId);
            })
          }
        />
        {next && (next.upLine !== null || next.downLine !== null) && (
          <>
            <HoldButton
              label="Hold to resume at next grid line"
              tone="accent"
              icon={<PlayIcon />}
              className="w-full"
              disabled={!!blocked || !!v.pending}
              testId="resume-next-line"
              onHold={() =>
                engine.guarded('Resume a bot', () => {
                  close();
                  void engine.resumeAtNextLine(botId);
                })
              }
            />
            <p className="text-[12px] text-muted">
              Resumes once price is just past{' '}
              {[
                next.upLine !== null ? `${fmtPrice(next.upLine, prec)} ↑` : null,
                next.downLine !== null ? `${fmtPrice(next.downLine, prec)} ↓` : null,
              ]
                .filter(Boolean)
                .join(' or ')}
              . Pionex watches it, even with the app closed.
            </p>
            {pionexTriggerText(v, next.up, next.down) && (
              <p className="text-[12px] text-faint" data-testid="pionex-units-next">
                {pionexTriggerText(v, next.up, next.down)}
              </p>
            )}
          </>
        )}
        <Button tone="ghost" className="w-full" onClick={() => engine.open({ kind: 'trigger', botId })}>
          {v.plan ? 'Edit trigger instead' : 'Set a trigger instead'}
        </Button>
      </div>
    </BottomSheet>
  );
}

// ------------------------------------------------------------------ Stat definitions

const DEFS: Record<string, { title: string; body: string }> = {
  apr_today: {
    title: "Today's APR",
    body: "Today's grid profit ÷ investment, scaled to a year: profit / investment × (86,400 ÷ seconds so far today) × 365 × 100. It swings a lot early in the day, so it's dimmed for the first hour. Unrealized PnL is not included.",
  },
  grids_today: {
    title: 'Grids today',
    body: "Completed buy–sell pairs since the start of the day, counted from Pionex's paired-order total in snapshots this app took. If the app was closed at the day boundary, the count starts from the first snapshot and is marked partial.",
  },
  profit_today: {
    title: 'Profit today',
    body: 'Grid profit earned since the start of the day (from snapshots). It does not include unrealized PnL or funding.',
  },
  tokens_today: {
    title: 'Tokens earned today',
    body: "Today's grid profit expressed in the bot's coin (XRP, BTC…): profit since the start of the day ÷ today's average price. It shows what the grid earned, not a change in your coin balance. Unrealized PnL and funding are not included.",
  },
  funding_today: {
    title: 'Funding today',
    body: 'Net funding fees since the start of the day across futures bots. Positive means you received funding, negative means you paid it. Funding keeps accruing while a bot is paused.',
  },
  bots: {
    title: 'Bots',
    body: 'Running and paused bots on this key. Cross-margin and copy bots are shown view-only, and Pionex has no API pause for spot grids.',
  },
  stoch: {
    title: 'Stoch RSI',
    body: 'RSI 14, Stochastic 14, %K smoothing 3, %D smoothing 3, matching TradingView. Above 80 is overbought (OB), below 20 is oversold (OS). Arrows show which way %K moved; "✕ bull/bear" marks a %K/%D cross in the last 3 candles. Live readings include the forming candle and can change until it closes.',
  },
};

function StatSheet({ botId, stat }: { botId: string | null; stat: string }) {
  const v = useStore(engine.store, (s) => (botId ? s.bots[botId] : undefined));
  const settings = useStore(engine.store, (s) => s.settings);
  const def = DEFS[stat] ?? { title: stat, body: '' };
  const range = settings.statsRange;
  const avg =
    v && 'gridProfit' in v.detail
      ? averages(range, {
          now: Date.now(),
          botStart: v.detail.createdAt,
          lifetimeGrids: v.detail.completedGrids,
          lifetimeProfit: v.detail.gridProfit,
          rows: [v.yesterday, v.today].filter((r): r is NonNullable<typeof r> => !!r),
          pausedMs: 0,
          excludePaused: settings.excludePaused,
        })
      : null;
  return (
    <BottomSheet open onClose={close} title={def.title} testId="stat-sheet">
      <p className="text-[14px] text-muted">{def.body}</p>
      {v && avg && (
        <div className="mt-4">
          <Segmented
            size="sm"
            value={range}
            options={[
              { value: 'since_start', label: 'Since start' },
              { value: '7d', label: '7 days' },
              { value: '30d', label: '30 days' },
            ]}
            onChange={(r) => void engine.updateSettings({ statsRange: r })}
            label="Average range"
          />
          <Row label="Days running" value={fmtNum(avg.days, 1)} />
          <Row label="Avg grids / day" value={fmtNum(avg.avgDailyGrids, 1)} />
          <Row label="Avg earning / day" value={fmtUsd(avg.avgDailyProfit)} />
          <Row
            label="Yesterday's APR"
            value={engine.yesterdayApr(v) === null ? '—' : `${fmtNum(engine.yesterdayApr(v), 1)}%`}
          />
          {avg.partialHistory && (
            <p className="mt-1 text-[12px] text-warn">
              This device hasn&apos;t seen the whole range, so the average uses what it has.
            </p>
          )}
        </div>
      )}
    </BottomSheet>
  );
}

// ------------------------------------------------------------------ Step-up

function StepUpSheet({ reason }: { reason: string }) {
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const minutes = useStore(engine.store, (s) => s.settings.stepUpMinutes);
  return (
    <BottomSheet
      open
      onClose={() => engine.completeStepUp(false)}
      title="Confirm it's you"
      testId="stepup-sheet"
    >
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          const ok = await verifyPassphrase(pass);
          setBusy(false);
          if (ok) engine.completeStepUp(true);
          else setErr('That passphrase did not unlock your key.');
        }}
      >
        <p className="text-[13px] text-muted">
          {reason} needs your passphrase. Controls stay unlocked for {minutes} minutes.
        </p>
        <input
          type="password"
          autoComplete="current-password"
          value={pass}
          onChange={(e) => setPass(e.target.value)}
          className="h-12 w-full rounded-xl border border-border-strong bg-surface-2 px-3"
          aria-label="Passphrase"
          autoFocus
        />
        {err && <p className="text-[13px] text-down">{err}</p>}
        <Button type="submit" tone="accent" className="w-full" disabled={busy || !pass}>
          {busy ? 'Checking…' : 'Confirm'}
        </Button>
      </form>
    </BottomSheet>
  );
}

// ------------------------------------------------------------------ Pause all

function PauseAllSheet({ quick: quick0 }: { quick: boolean }) {
  const all = useStore(engine.store, (s) => s.bots);
  const order = useStore(engine.store, (s) => s.order);
  const [bots] = useState(() =>
    order
      .map((id) => all[id]!)
      .filter((v) => v.detail.kind === 'futures_grid' && v.detail.status === 'running'),
  );
  const [quick, setQuick] = useState(quick0);
  const [results, setResults] = useState<{ symbol: string; ok: boolean; message: string }[] | null>(null);
  return (
    <BottomSheet open onClose={close} title="Pause all futures bots" testId="pauseall-sheet">
      <div className="space-y-3">
        <ul className="space-y-1">
          {bots.map((v) => (
            <li key={v.detail.id} className="flex justify-between text-[14px]">
              <span>{short(v.detail.symbol)}</span>
              <span className="num text-muted">{fmtPrice(v.price, v.pricePrecision)}</span>
            </li>
          ))}
        </ul>
        <Toggle
          checked={quick}
          onChange={setQuick}
          label="Use each bot's Quick Pause auto-resume"
          hint="Off: all stay paused until you resume them."
        />
        {results ? (
          <ul className="space-y-1 text-[13px]">
            {results.map((r) => (
              <li key={r.symbol} className={r.ok ? 'text-up' : 'text-down'}>
                {short(r.symbol)}: {r.message}
              </li>
            ))}
          </ul>
        ) : (
          <HoldButton
            label={`Hold to pause ${bots.length} bot${bots.length === 1 ? '' : 's'}`}
            tone="warn"
            icon={<PauseIcon />}
            className="w-full"
            holdMs={1500}
            disabled={!bots.length}
            testId="confirm-pause-all"
            onHold={() =>
              engine.guarded('Pause all bots', () => void engine.pauseAll(quick).then(setResults))
            }
          />
        )}
      </div>
    </BottomSheet>
  );
}

// ------------------------------------------------------------------ Detail + chart

function DetailSheet({ botId }: { botId: string }) {
  const v = useBot(botId);
  const settings = useStore(engine.store, (s) => s.settings);
  const [tf, setTf] = useState<Timeframe>('5m');
  if (!v) return null;
  const d = v.detail;
  const prec = v.pricePrecision;
  const today = botToday(v, settings);
  const liq = liqDistancePct(v);
  return (
    <BottomSheet open onClose={close} title={`${short(d.symbol)} · ${kindLabel(v)}`} testId="detail-sheet">
      <div className="space-y-3">
        <Segmented
          size="sm"
          value={tf}
          options={(['1m', '5m', '15m', '1h'] as Timeframe[]).map((x) => ({ value: x, label: x }))}
          onChange={setTf}
          label="Chart timeframe"
        />
        <PriceChart
          symbol={d.symbol}
          tf={tf}
          grid={'grid' in d ? d.grid : null}
          precision={prec}
          pausePrice={d.status === 'paused' ? v.pausePriceLocal : null}
          triggers={v.plan?.plan.price ?? null}
        />
        <StochChips stoch={v.stoch} nextClose={v.nextClose} />
        <div>
          <Label>Grid</Label>
          {'grid' in d && (
            <>
              <Row
                label="Range"
                value={`${fmtPrice(d.grid.lower, prec)} – ${fmtPrice(d.grid.upper, prec)}`}
              />
              <Row
                label="Grids"
                value={`${d.grid.rows} · ${d.grid.mode === 'inverse' ? 'arithmetic (coin-margined)' : d.grid.mode}`}
              />
            </>
          )}
          {'investment' in d && <Row label="Investment" value={fmtBotAmount(v, d.investment)} />}
          {'gridProfit' in d && (
            <Row
              label="Grid profit (lifetime)"
              value={fmtBotAmount(v, d.gridProfit)}
              tone={d.gridProfit && d.gridProfit > 0 ? 'up' : 'muted'}
            />
          )}
          {'completedGrids' in d && <Row label="Completed grids" value={d.completedGrids ?? '—'} />}
          <Row
            label="Profit today"
            value={fmtSigned(today.profit)}
            tone={today.profit && today.profit > 0 ? 'up' : 'muted'}
          />
          <Row label="Funding today" value={fmtSigned(today.funding)} />
        </div>
        {d.kind === 'futures_grid' && (
          <div>
            <Label>Position</Label>
            <Row label="Size" value={fmtNum(d.position, 2)} />
            <Row label="Entry" value={fmtPrice(d.entryPrice, prec)} />
            <Row label="Mark" value={fmtPrice(v.mark, prec)} />
            <Row
              label="Unrealized PnL"
              value={fmtBotAmount(v, d.unrealizedPnl, { signed: true })}
              tone={d.unrealizedPnl && d.unrealizedPnl < 0 ? 'down' : 'up'}
            />
            <Row
              label="Liquidation"
              value={`${fmtPrice(d.liquidationPrice, prec)} (${liq === null ? '—' : `${fmtNum(liq, 1)}%`})`}
              tone={liq !== null && liq < settings.liqWarnPct ? 'warn' : undefined}
            />
            <Row
              label="Funding rate"
              value={v.fundingRate === null ? '—' : `${fmtSigned(v.fundingRate * 100, 4, '%')}`}
            />
            <Row label="Next funding" value={v.nextFundingTime ? fmtDateTime(v.nextFundingTime) : '—'} />
            <Row label="Funding (lifetime)" value={fmtBotAmount(v, d.totalFundingFee, { signed: true })} />
          </div>
        )}
        <div>
          <Label>Display</Label>
          <Toggle
            checked={settings.perCardGauge[botId] ?? settings.gaugeDefault !== 'hidden'}
            onChange={(x) =>
              void engine.updateSettings({ perCardGauge: { ...settings.perCardGauge, [botId]: x } })
            }
            label="Show gauge on card"
          />
          <Toggle
            checked={settings.perCardStoch[botId] ?? settings.showStoch}
            onChange={(x) =>
              void engine.updateSettings({ perCardStoch: { ...settings.perCardStoch, [botId]: x } })
            }
            label="Show Stoch RSI on card"
          />
        </div>
        <p className="num text-[11px] text-faint">
          Bot id {d.id} · created {fmtDateTime(d.createdAt)} · Pionex status {d.rawStatus}
        </p>
      </div>
    </BottomSheet>
  );
}

// ------------------------------------------------------------------ host

export function SheetHost() {
  const sheet = useStore(engine.store, (s) => s.sheet);
  const tab = useStore(engine.store, (s) => s.tab);
  useEffect(() => {
    if (sheet) navigator.vibrate?.(8);
  }, [sheet]);
  void tab;
  if (!sheet) return null;
  switch (sheet.kind) {
    case 'pause':
      return <PauseSheet key={sheet.botId} botId={sheet.botId} line={sheet.line} />;
    case 'quick_pause':
      return <QuickPauseSheet key={sheet.botId} botId={sheet.botId} />;
    case 'trigger':
      return <TriggerSheet key={sheet.botId} botId={sheet.botId} />;
    case 'resume':
      return <ResumeSheet key={sheet.botId} botId={sheet.botId} />;
    case 'stat':
      return <StatSheet botId={sheet.botId} stat={sheet.stat} />;
    case 'step_up':
      return <StepUpSheet reason={sheet.reason} />;
    case 'pause_all':
      return <PauseAllSheet quick={sheet.quick} />;
    case 'detail':
    case 'chart':
      return <DetailSheet key={sheet.botId} botId={sheet.botId} />;
  }
}
