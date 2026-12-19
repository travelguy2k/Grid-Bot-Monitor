import { useEffect, useState } from 'react';
import {
  GRID_PAUSE_PRESETS,
  MAX_GRID_PAUSE,
  averages,
  describeCondition,
  nextLines,
  snapGridTriggers,
  summarizePlan,
  type Timeframe,
} from '@gridwatch/core';
import { engine, short, type BotView } from '../engine/engine';
import {
  PROFILE_LABELS,
  PROFILE_SLOTS,
  inferProfileSlot,
  type TriggerProfileSlot,
} from '../engine/triggerProfiles';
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
  const lineDef = engine.linePauseDefault(botId);
  const [keepTp, setKeepTp] = useState(true);
  const [keepSl, setKeepSl] = useState(true);
  const [when, setWhen] = useState<'now' | 'line'>(line ? 'line' : 'now');
  const [side, setSide] = useState<'buy' | 'sell' | 'either'>(lineDef.side);
  const [lineGrids, setLineGrids] = useState<number>(lineDef.grids);
  const [saveLineDefault, setSaveLineDefault] = useState(false);
  const editor = usePlanEditor(v!);
  if (!v || v.detail.kind !== 'futures_grid') return null;
  const blocked = engine.controlsBlockedReason(botId);
  const { draft, timerMs, error } = editor.result;
  const lines = engine.pauseLinesFor(botId, lineGrids);
  const prec = v.pricePrecision;
  const stepLineGrids = (d: number) => setLineGrids((g) => Math.min(MAX_GRID_PAUSE, Math.max(1, g + d)));
  const hasLineTarget =
    !!lines &&
    ((side !== 'sell' && lines.downLine !== null) || (side !== 'buy' && lines.upLine !== null));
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
              { value: 'line', label: 'At grid lines' },
            ]}
            onChange={setWhen}
          />
          {when === 'line' && (
            <div className="space-y-3 rounded-2xl bg-surface-2 p-3" data-testid="line-pause-panel">
              <div className="grid grid-cols-4 gap-1.5">
                {GRID_PAUSE_PRESETS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setLineGrids(c)}
                    aria-pressed={lineGrids === c}
                    className={`min-h-[40px] rounded-full border text-[13px] ${lineGrids === c ? 'border-accent bg-accent/15 text-accent' : 'border-border-strong'}`}
                  >
                    {c === 1 ? 'Next line' : `${c} grids`}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => stepLineGrids(-1)}
                  disabled={lineGrids <= 1}
                  aria-label="Fewer pause grids"
                  data-testid="line-grids-down"
                  className="h-12 w-16 rounded-xl border border-border-strong bg-surface text-[18px] disabled:opacity-40"
                >
                  ▼
                </button>
                <div className="flex h-12 flex-1 items-baseline justify-center gap-1.5 rounded-xl border border-border-strong bg-surface pt-2.5">
                  <span className="num text-[20px] leading-none" data-testid="line-grids-value">
                    {lineGrids}
                  </span>
                  <span className="text-[13px] text-muted">
                    {lineGrids === 1 ? 'grid' : 'grids'} crossed
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => stepLineGrids(1)}
                  disabled={lineGrids >= MAX_GRID_PAUSE}
                  aria-label="More pause grids"
                  data-testid="line-grids-up"
                  className="h-12 w-16 rounded-xl border border-border-strong bg-surface text-[18px] disabled:opacity-40"
                >
                  ▲
                </button>
              </div>
              <Segmented
                value={side}
                options={[
                  { value: 'buy', label: 'Down ↓' },
                  { value: 'either', label: 'Either ↕' },
                  { value: 'sell', label: 'Up ↑' },
                ]}
                onChange={setSide}
              />
              <p className="text-[12px] text-muted" data-testid="line-pause-preview">
                {hasLineTarget ? (
                  <>
                    Pauses once price crosses{' '}
                    {lineGrids === 1 ? 'the next ' : `${lineGrids} grids to the `}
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
                    . Sent to Pionex, so it fires even with the app closed. Pionex&apos;s API can&apos;t
                    cancel it afterwards: cancel in the Pionex app.
                  </>
                ) : (
                  <span className="text-down">
                    The grid doesn&apos;t have {lineGrids} lines in that direction.
                  </span>
                )}
              </p>
              <Toggle
                checked={saveLineDefault}
                onChange={setSaveLineDefault}
                label={`Make this the default for ${short(v.detail.symbol)}`}
                hint="Used when you long-press the Next line button."
              />
            </div>
          )}
        </div>
        {when === 'now' && editor.ui}
        {blocked && <p className="text-[13px] text-warn">{blocked}</p>}
        <HoldButton
          label={when === 'now' ? 'Hold to pause' : 'Hold to arm'}
          tone="warn"
          icon={<PauseIcon />}
          disabled={
            !!blocked ||
            (when === 'now' && !!error) ||
            !!v.pending ||
            (when === 'line' && !hasLineTarget)
          }
          testId="confirm-pause"
          className="w-full"
          onHold={() =>
            engine.guarded('Pause a bot', () => {
              close();
              if (when === 'line') {
                if (saveLineDefault) {
                  void engine.saveLinePauseDefault(v.detail.symbol, { grids: lineGrids, side });
                }
                void engine.armLinePause(
                  botId,
                  side,
                  { keepTakeProfit: keepTp, keepStopLoss: keepSl },
                  lineGrids,
                );
              } else {
                if (editor.makeDefault && !editor.config.kinds.includes('manual')) {
                  void engine.saveTriggerProfile(
                    v.detail.symbol,
                    inferProfileSlot(editor.config),
                    editor.config,
                    true,
                  );
                }
                const usesRelative =
                  editor.config.kinds.includes('grids') || editor.config.kinds.includes('pct');
                if (usesRelative) {
                  void engine.pause(botId, {
                    keepTakeProfit: keepTp,
                    keepStopLoss: keepSl,
                    profile: editor.config,
                  });
                } else {
                  void engine.pause(botId, {
                    keepTakeProfit: keepTp,
                    keepStopLoss: keepSl,
                    plan: draft && (draft.price || draft.stoch) ? draft : null,
                    timerMs,
                  });
                }
              }
            })
          }
        />
      </div>
    </BottomSheet>
  );
}

// ------------------------------------------------------------------ Custom pause (4 saved profiles)

/** Round a price step to two significant digits, snapped to 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 (×10ⁿ). */
export function nicePrice(x: number, precision: number): number {
  if (!(x > 0)) return 0;
  const e = Math.floor(Math.log10(x));
  const f = x / 10 ** e;
  const steps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  const best = steps.reduce((a, b) => (Math.abs(b - f) < Math.abs(a - f) ? b : a));
  return Number((best * 10 ** e).toFixed(Math.max(0, Math.min(precision, 10))));
}

function CustomPauseSheet({ botId }: { botId: string }) {
  const v = useBot(botId);
  useStore(engine.store, (s) => s.settings.triggerProfiles);
  const symbolProfiles = engine.triggerProfiles(botId);
  const [slot, setSlot] = useState<TriggerProfileSlot>(symbolProfiles.defaultSlot);
  const editor = usePlanEditor(v!, null, {
    initialConfig: symbolProfiles.profiles[symbolProfiles.defaultSlot],
    defaultMakeDefault: true,
  });
  if (!v || v.detail.kind !== 'futures_grid') return null;

  const selectSlot = (next: TriggerProfileSlot) => {
    if (next === slot) return;
    // Auto-save current slot edits before switching so multi-profile editing never loses work.
    if (!editor.result.error) {
      void engine.saveTriggerProfile(v.detail.symbol, slot, editor.config, false);
    }
    setSlot(next);
    editor.loadConfig(symbolProfiles.profiles[next]);
    editor.setMakeDefault(next === symbolProfiles.defaultSlot);
  };

  const saveProfile = () => {
    void engine.saveTriggerProfile(v.detail.symbol, slot, editor.config, editor.makeDefault);
    engine.toast(
      `Saved ${PROFILE_LABELS[slot]} profile for ${short(v.detail.symbol)}${editor.makeDefault ? ' (default)' : ''}`,
      'up',
    );
  };

  const blocked = engine.controlsBlockedReason(botId);
  const { error } = editor.result;

  return (
    <BottomSheet
      open
      onClose={close}
      title={`Custom pause · ${short(v.detail.symbol)}`}
      testId="quick-sheet"
    >
      <div className="space-y-4">
        <div>
          <Label>Saved trigger profiles</Label>
          <p className="mt-0.5 text-[12px] text-muted">
            4 profiles for {short(v.detail.symbol)} — combine multiple triggers inside any profile. Long-press{' '}
            <b>Custom</b> to pause with your ★ default.
          </p>
          <div className="mt-2 grid grid-cols-4 gap-1.5" role="tablist" data-testid="profile-tabs">
            {PROFILE_SLOTS.map((k) => {
              const active = slot === k;
              const isDef = symbolProfiles.defaultSlot === k;
              const multi = symbolProfiles.profiles[k].kinds.filter((x) => x !== 'manual').length > 1;
              return (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`profile-tab-${k}`}
                  onClick={() => selectSlot(k)}
                  className={`flex min-h-[42px] flex-col items-center justify-center rounded-xl border px-1.5 py-1 text-[12px] font-medium ${active ? 'border-accent bg-accent/15 text-accent' : 'border-border-strong bg-surface-2 text-muted'}`}
                >
                  <span>
                    {PROFILE_LABELS[k]}
                    {isDef ? ' ★' : ''}
                  </span>
                  {multi && <span className="text-[10px] font-normal opacity-80">multi</span>}
                </button>
              );
            })}
          </div>
        </div>

        {editor.ui}

        {blocked && <p className="text-[13px] text-warn">{blocked}</p>}

        <div className="grid grid-cols-[auto_1fr] gap-2">
          <Button
            tone="ghost"
            disabled={!!error}
            onClick={saveProfile}
            data-testid="save-profile"
          >
            Save profile
          </Button>
          <HoldButton
            label="Hold to pause"
            tone="accent"
            icon={<BoltIcon />}
            disabled={!!blocked || !!error || !!v.pending}
            testId="confirm-quick"
            className="w-full"
            onHold={() =>
              engine.guarded('Custom pause', () => {
                close();
                void engine.saveTriggerProfile(v.detail.symbol, slot, editor.config, editor.makeDefault);
                void engine.customPause(botId, editor.config);
              })
            }
          />
        </div>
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
    if (editor.makeDefault && !editor.config.kinds.includes('manual')) {
      await engine.saveTriggerProfile(
        v.detail.symbol,
        inferProfileSlot(editor.config),
        editor.config,
        true,
      );
    }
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
  const next =
    'grid' in v.detail && v.price
      ? snapGridTriggers(nextLines(v.detail.grid, v.price, 'adjacent'), prec)
      : null;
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
      return <CustomPauseSheet key={sheet.botId} botId={sheet.botId} />;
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
