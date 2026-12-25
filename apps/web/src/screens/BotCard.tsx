import { describeCondition, summarizePlan } from '@gridwatch/core';
import { engine, short, type BotView } from '../engine/engine';
import { isDeviceWatchedPlan, isNativeWatcherHealthy } from '../engine/nativeResume';
import { summarizeTriggerProfile } from '../engine/triggerProfiles';
import { useStore } from '../engine/store';
import { isAndroid } from '../platform/native';
import { BatteryUnrestrictedCard } from '../ui/BatteryCard';
import { DayRangeBar } from '../ui/DayRangeBar';
import { GridGauge, type GaugeTrigger } from '../ui/GridGauge';
import { IndicatorBackdrop } from '../ui/IndicatorBackdrop';
import { PausedCounter } from '../ui/PausedCounter';
import { Tip } from '../ui/Tip';
import { StochChips } from '../ui/StochChips';
import {
  botToday,
  fmtBotAmount,
  kindLabel,
  kindShort,
  liqDistancePct,
  macdGaugeValue,
  statusTone,
} from '../ui/botStats';
import { useNow } from '../ui/useNow';
import {
  fmtAgo,
  fmtTokens,
  fmtDuration,
  fmtNum,
  fmtPrice,
  fmtSigned,
  fmtUsd,
  toneClass,
  toneOf,
} from '../ui/format';
import { BoltIcon, Card, HoldButton, LiveNum, PauseIcon, Pill, PlayIcon } from '../ui/primitives';

export function gaugeTriggers(v: BotView): GaugeTrigger[] {
  const p = v.plan?.plan.price;
  if (!p) return [];
  const w = v.plan?.priceWatcher;
  const remaining = w?.holdRemainingMs(Date.now()) ?? null;
  const holdMs = p.antiWick.mode === 'hold' ? p.antiWick.ms : 0;
  const progress = remaining !== null && holdMs > 0 ? 1 - remaining / holdMs : undefined;
  const out: GaugeTrigger[] = [];
  if (p.up !== null) {
    const pending = remaining !== null && (v.price ?? 0) >= p.up;
    out.push({
      side: 'up',
      price: p.up,
      pending,
      ...(pending && progress !== undefined ? { holdProgress: progress } : {}),
    });
  }
  if (p.down !== null) {
    const pending = remaining !== null && (v.price ?? Infinity) <= p.down;
    out.push({
      side: 'down',
      price: p.down,
      pending,
      ...(pending && progress !== undefined ? { holdProgress: progress } : {}),
    });
  }
  return out;
}

export function dragTrigger(v: BotView, side: 'up' | 'down', price: number): void {
  const rt = v.plan;
  if (!rt?.plan.price) return;
  const plan = { ...rt.plan, price: { ...rt.plan.price, [side]: price }, source: 'edited' as const };
  void engine.setPlan(v.detail.id, plan);
}

export function BotCard({ id }: { id: string }) {
  const v = useStore(engine.store, (s) => s.bots[id]);
  const settings = useStore(engine.store, (s) => s.settings);
  const conn = useStore(engine.store, (s) => s.connection);
  const mode = useStore(engine.store, (s) => s.mode);
  const nativeResume = useStore(engine.store, (s) => s.nativeResume);
  const batteryUnrestricted = useStore(engine.store, (s) => s.batteryUnrestricted);
  useStore(engine.store, (s) => s.caps);
  const now = useNow(10_000);
  if (!v) return null;
  const d = v.detail;
  const st = statusTone(v);
  const today = botToday(v, settings);
  const liq = liqDistancePct(v);
  const blocked = engine.controlsBlockedReason(id);
  const isFutures = d.kind === 'futures_grid';
  const showGauge =
    'grid' in d &&
    (settings.perCardGauge[id] ??
      (settings.gaugeDefault === 'shown' ||
        (settings.gaugeDefault === 'running_futures' && isFutures && d.status === 'running')));
  const showStoch = settings.perCardStoch[id] ?? settings.showStoch;
  const defProfile = engine.defaultTriggerProfile(id);
  const customLabel = summarizeTriggerProfile(defProfile.config);
  const lineDef = engine.linePauseDefault(id);
  const lineBtnLabel = lineDef.grids === 1 ? 'Next line' : `${lineDef.grids} grids`;
  const lineBtnSub =
    lineDef.grids === 1 && lineDef.side === 'either'
      ? 'hold'
      : lineDef.side === 'buy'
        ? '↓ down'
        : lineDef.side === 'sell'
          ? '↑ up'
          : '↕ either';
  const prec = v.pricePrecision;
  const paused = d.status === 'paused';
  // Data age: Pionex status is polled every few seconds; after 2 minutes without news, say so and grey out.
  const ageMs = v.updatedAt > 0 ? Math.max(0, now - v.updatedAt) : null;
  const dataStale = conn !== 'live' || (ageMs !== null && ageMs > 120_000);
  // While paused the counter shows Stoch RSI meters, so the chips leave the bottom row.
  // The three Stoch RSI arcs on the running gauge replace the chips too.
  const threeArcs =
    showGauge && 'grid' in d && !paused && settings.gaugeStochArc && settings.gaugeStochArcs === 'three';
  const rowStoch = showStoch && !(paused && showGauge && 'grid' in d) && !threeArcs;
  const planText = v.plan
    ? summarizePlan(
        v.plan.plan,
        prec,
        v.plan.plan.stoch ? describeCondition(v.plan.plan.stoch.condition) : undefined,
      )
    : null;

  const canControl = isFutures && !(blocked && d.status !== 'canceled');
  let left: React.ReactNode = null;
  let right: React.ReactNode = null;
  let middle: React.ReactNode = null;
  if (canControl && d.status === 'running') {
    left = (
      <HoldButton
        compact
        label="Pause"
        sublabel="hold"
        tone="warn"
        className="!w-auto min-w-0 flex-1"
        icon={<PauseIcon />}
        disabled={!!v.pending}
        testId={`pause-${short(d.symbol)}`}
        onTap={() => engine.open({ kind: 'pause', botId: id })}
        onHold={() => engine.guarded('Pause a bot', () => void engine.pause(id))}
      />
    );
    right = (
      <HoldButton
        compact
        label="Custom"
        sublabel={customLabel}
        tone="accent"
        className="!w-auto min-w-0 flex-1"
        icon={<BoltIcon />}
        disabled={!!v.pending}
        testId={`quick-${short(d.symbol)}`}
        onTap={() => engine.open({ kind: 'quick_pause', botId: id })}
        onHold={() => engine.guarded('Custom pause', () => void engine.customPause(id))}
      />
    );
    // The gap between the two: pause after X grids crossed (default 1 = next grid line).
    middle = v.armedPause ? (
      <button
        type="button"
        className="flex min-h-[84px] min-w-0 flex-1 flex-col items-center justify-center rounded-xl border border-warn/40 bg-warn/10 px-1 text-[13px] leading-tight font-semibold text-warn"
        data-testid={`next-line-${short(d.symbol)}`}
        onClick={() => engine.cancelArmedPause(id)}
      >
        Armed
        {v.armedPause.upLine !== null && (
          <span className="num text-[11px] font-normal">↑ {fmtPrice(v.armedPause.upLine, prec)}</span>
        )}
        {v.armedPause.downLine !== null && (
          <span className="num text-[11px] font-normal">↓ {fmtPrice(v.armedPause.downLine, prec)}</span>
        )}
        <span className="mt-0.5 text-[10px] font-normal text-muted">
          {v.armedPause.executor === 'pionex' ? 'Pionex watching' : 'tap to cancel'}
        </span>
      </button>
    ) : (
      <HoldButton
        compact
        label={lineBtnLabel}
        sublabel={lineBtnSub}
        tone="warn"
        icon={<LinePauseIcon />}
        className="!w-auto min-w-0 flex-1"
        disabled={!!v.pending || !engine.pauseLinesFor(id, lineDef.grids)}
        testId={`next-line-${short(d.symbol)}`}
        onTap={() => engine.open({ kind: 'pause', botId: id, line: true })}
        onHold={() =>
          engine.guarded('Pause a bot', () =>
            engine.armLinePause(
              id,
              lineDef.side,
              { keepTakeProfit: true, keepStopLoss: true },
              lineDef.grids,
            ),
          )
        }
      />
    );
  } else if (canControl && paused) {
    left = (
      <HoldButton
        compact
        label="Resume"
        sublabel="hold"
        tone="up"
        icon={<PlayIcon />}
        disabled={!!v.pending}
        testId={`resume-${short(d.symbol)}`}
        onTap={() => engine.open({ kind: 'resume', botId: id })}
        onHold={() => engine.guarded('Resume a bot', () => void engine.resumeNow(id))}
      />
    );
    right = (
      <button
        className="flex min-h-[84px] w-[96px] shrink-0 flex-col items-center justify-center rounded-xl border border-border-strong bg-surface-2 text-[16px] leading-tight font-medium"
        onClick={() => engine.open({ kind: 'trigger', botId: id })}
      >
        {v.plan ? 'Edit' : 'Set'}
        <span className="text-[13px] text-muted">trigger</span>
      </button>
    );
  }

  return (
    <Card className="relative overflow-hidden p-4" data-testid={`bot-card-${short(d.symbol)}`}>
      <div className="relative">
        {/* One header line: symbol · status · kind, with live price and 5m move on the right. */}
        <button
          className="flex min-h-[36px] w-full items-center justify-between gap-2 text-left"
          onClick={() => engine.open({ kind: 'detail', botId: id })}
          aria-label={`${short(d.symbol)} details`}
          title={kindLabel(v)}
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="text-[17px] font-semibold">{short(d.symbol)}</span>
            <Pill tone={st.tone} pulse={st.pulse}>
              {st.text}
            </Pill>
            {dataStale && v.updatedAt > 0 ? (
              <span className="truncate text-[11px] text-warn" data-testid="data-age">
                updated {fmtAgo(v.updatedAt, now)}
              </span>
            ) : (
              <span className="truncate text-[11px] text-faint">{kindShort(v)}</span>
            )}
          </span>
          <span className="flex shrink-0 items-baseline gap-1.5">
            <span className={`num text-[11px] ${toneClass[toneOf(v.move5m)]}`}>
              {fmtSigned(v.move5m, 2, '%')}
            </span>
            <LiveNum value={v.price} className="text-[28px] leading-none font-semibold">
              {fmtPrice(v.price, prec)}
            </LiveNum>
          </span>
        </button>

        {/* Indicator background: from the gauge down to the Stoch chips, full card width. */}
        <div className="relative -mx-4 px-4 pb-1">
          {showGauge && <IndicatorBackdrop symbol={d.symbol} />}
          <div
            className={`relative transition-[filter,opacity] ${dataStale ? 'opacity-60 grayscale' : ''}`}
            data-stale={dataStale ? 'true' : undefined}
          >
            {showGauge && 'grid' in d && (
              <div className="relative -mx-1 mt-1 flex justify-center">
                {/* Upper corners: today's profit in USDT (left) and coins earned today (right). */}
                <button
                  className="absolute top-0 left-1 z-10 flex min-h-[32px] flex-col items-start text-left"
                  onClick={() => engine.open({ kind: 'stat', botId: id, stat: 'profit_today' })}
                >
                  <span className="label flex items-center">
                    Today{v.today?.partial ? '*' : ''}
                    <Tip
                      title={'Today'}
                      text={
                        v.today?.partial
                          ? "This bot's grid profit today in USDT. * Counted from when the app first opened today: Pionex has no fill history, so anything earlier today isn't included."
                          : "This bot's grid profit today in USDT."
                      }
                    />
                  </span>
                  <span className={`num text-[15px] font-semibold ${toneClass[toneOf(today.profit)]}`}>
                    {fmtSigned(today.profit, 2)}
                  </span>
                </button>
                <button
                  className="absolute top-0 right-1 z-10 flex min-h-[32px] flex-col items-end text-right"
                  onClick={() => engine.open({ kind: 'stat', botId: id, stat: 'tokens_today' })}
                  data-testid="tokens-today"
                >
                  <span className="label flex items-center">
                    <Tip
                      title={'Coins earned today'}
                      text={'Coins this grid has added to (or taken from) its holdings today.'}
                    />
                    {d.kind === 'futures_grid' && d.coinMargined ? d.marginCoin : d.base} today
                  </span>
                  <span className={`num text-[15px] font-semibold ${toneClass[toneOf(today.tokens)]}`}>
                    {fmtTokens(today.tokens)}
                  </span>
                </button>
                {!paused && (
                  <span className="absolute top-[52px] left-1 z-10">
                    <Tip
                      title={'Grid gauge'}
                      text={
                        'Three grid lines: buy on the left, the current line at the top, sell on the right. The pointer is the price; the centre shows grids completed today and flashes BUY or SELL when a line fills. The inner arcs are Stoch RSI (S) and MACD (M): tap S or M for what they show.'
                      }
                    />
                  </span>
                )}
                {paused ? (
                  <PausedCounter
                    grid={d.grid}
                    price={v.price}
                    precision={prec}
                    pauseRef={v.pauseRecord?.ref ?? null}
                    lots={v.pauseRecord?.lots ?? []}
                    perGridUsd={
                      'gridProfit' in d &&
                      d.gridProfit !== null &&
                      d.completedGrids !== null &&
                      d.completedGrids > 0
                        ? d.gridProfit / d.completedGrids
                        : null
                    }
                    stoch={v.stoch}
                    onStochTap={() => engine.open({ kind: 'stat', botId: id, stat: 'stoch' })}
                    stale={conn !== 'live'}
                  />
                ) : (
                  <GridGauge
                    grid={d.grid}
                    price={v.price}
                    price15mAgo={v.price15mAgo}
                    prevPrice={v.prevPrice}
                    velocityPct={v.move5m ?? 0}
                    thresholdPct={settings.spike.pct5m}
                    precision={prec}
                    paused={paused}
                    stale={conn !== 'live'}
                    crossed={v.crossing}
                    triggers={gaugeTriggers(v)}
                    stoch={v.stoch}
                    showStoch={false}
                    stochArcTf={settings.gaugeStochArc ? settings.gaugeStochArcTf : null}
                    stochArcsAll={settings.gaugeStochArcs === 'three'}
                    hideSpeed={!settings.gaugeSpeedArc}
                    macdValue={
                      settings.gaugeMacdArc ? macdGaugeValue(d.symbol, settings.gaugeStochArcTf) : undefined
                    }
                    size="full"
                    center="next"
                    topStat={{
                      value: today.grids === null ? '—' : String(today.grids),
                      label: 'grids today',
                    }}
                    maxWidth={360}
                    onDragTrigger={paused ? (side, price) => dragTrigger(v, side, price) : undefined}
                  />
                )}
              </div>
            )}

            {/* Option A: Daily low/high line gauge directly below the gauge, above stats. */}
            {v.dayRange && (
              <DayRangeBar
                range={v.dayRange}
                precision={prec}
                mode={settings.dayRangeMode}
              />
            )}

            {/* One slim stats line; each item still opens its detail sheet. */}
            <div className="grid grid-cols-3 gap-x-2 text-[12px]" data-testid="stats-line">
              <button
                className="flex min-h-[32px] items-center gap-1 justify-self-start"
                onClick={() => engine.open({ kind: 'stat', botId: id, stat: 'apr_today' })}
                data-testid="apr-stat"
              >
                <span className="text-faint">APR</span>
                <span className={`num font-medium ${today.aprEarly ? 'opacity-50' : ''}`}>
                  {today.apr === null ? '—' : `${fmtNum(today.apr, 0)}%`}
                </span>
                <Tip
                  title={'APR'}
                  text={
                    "This bot's grid profit today, as a yearly rate on its investment. Faded early in the day."
                  }
                />
              </button>
              {isFutures && (
                <span className="flex min-h-[32px] items-center gap-1 justify-self-center">
                  <span className="text-faint">uPnL</span>
                  <span className={`num font-medium ${toneClass[toneOf(d.unrealizedPnl)]}`}>
                    {fmtBotAmount(v, d.unrealizedPnl, { signed: true })}
                  </span>
                  <Tip
                    title={'uPnL'}
                    text={
                      "Unrealized profit or loss on the bot's open futures position: what you'd make or lose if it closed at the current price."
                    }
                  />
                </span>
              )}
              {isFutures && (
                <span
                  className={`flex min-h-[32px] items-center gap-1 justify-self-end ${liq !== null && liq < settings.liqWarnPct ? 'text-warn' : ''}`}
                  title={`Position ${fmtNum(d.position, 2)}`}
                >
                  <span className="text-faint">Liq</span>
                  <span className="num font-medium">{liq === null ? '—' : `${fmtNum(liq, 1)}%`}</span>
                  <Tip
                    title={'Liq'}
                    text={
                      'How far price is from the liquidation price, in %. Below your warning level it turns amber.'
                    }
                  />
                </span>
              )}
            </div>
          </div>
        </div>

        {paused && (
          <button
            type="button"
            className="mt-3 block w-full rounded-xl border border-warn/30 bg-warn/10 p-3 text-left text-[13px]"
            data-testid="paused-panel"
            aria-label="Resume trigger"
            onClick={() =>
              canControl ? engine.open({ kind: 'trigger', botId: id }) : engine.toast(blocked ?? 'View only')
            }
          >
            <div className="flex items-center justify-between">
              <span className="font-medium text-warn">
                Paused {v.pausedAt ? fmtDuration(Date.now() - v.pausedAt) : ''}
              </span>
              {v.pausePriceLocal && (
                <span className="num text-muted">at {fmtPrice(v.pausePriceLocal, prec)}</span>
              )}
            </div>
            <div className="mt-1 text-muted">{planText ?? 'No auto-resume. Resume by hand when ready.'}</div>
            {v.plan && (
              <div className="mt-1 text-[12px] text-faint">
                {v.plan.status === 'pionex' ? (
                  'Pionex is watching this trigger, even with the app closed.'
                ) : v.plan.status === 'watching' ? (
                  isAndroid() && mode === 'relay' ? (
                    isNativeWatcherHealthy(nativeResume, v.plan.plan.id, now) ? (
                      <span className="text-up" data-testid="bg-watch-status">
                        Watching in the background on this phone.
                      </span>
                    ) : nativeResume?.serviceRunning ? (
                      <span className="text-muted" data-testid="bg-watch-status">
                        Starting background watch on this phone…
                      </span>
                    ) : (
                      <span className="text-warn" data-testid="bg-watch-status">
                        Background watcher paused — watching while the app is open.
                      </span>
                    )
                  ) : (
                    'Watched on this device while the app is open.'
                  )
                ) : v.plan.status === 'asking' ? (
                  <span className="text-warn">{v.plan.note ?? 'Ready to resume.'}</span>
                ) : v.plan.status === 'failed' ? (
                  <span className="text-down">{v.plan.note ?? 'Auto-resume failed.'}</span>
                ) : (
                  v.plan.note
                )}
              </div>
            )}
            {d.kind === 'futures_grid' && (d.tpSlActiveWhilePaused?.tp || d.tpSlActiveWhilePaused?.sl) && (
              <div className="mt-1 text-[12px] text-faint">
                Take-profit / stop-loss stay active while paused. Funding keeps accruing.
              </div>
            )}
            {canControl && (
              <div className="mt-1.5 text-[12px] font-medium text-warn">
                Tap to {v.plan ? 'change' : 'set'} the resume trigger
              </div>
            )}
          </button>
        )}
        {paused &&
          v.plan &&
          isAndroid() &&
          mode === 'relay' &&
          isDeviceWatchedPlan(v.plan.plan) &&
          batteryUnrestricted === false && <BatteryUnrestrictedCard className="mt-2" />}

        {v.lastError && <div className="mt-2 text-[12px] text-down">{v.lastError}</div>}

        {d.kind === 'spot_grid' && (
          <div className="mt-3 flex justify-between text-[12px] text-muted">
            <span>
              Investment <span className="num text-text">{fmtUsd(d.investment)}</span>
            </span>
            <span>View only: Pionex has no API pause for spot grids.</span>
          </div>
        )}
        {isFutures && blocked && d.status !== 'canceled' && (
          <div className="mt-3 rounded-xl bg-surface-2 px-3 py-2.5 text-[12px] text-muted">{blocked}</div>
        )}

        {/* Bottom row: Pause on the left, Stoch RSI chips in the middle, Quick pause on the right. */}
        {(left || right || rowStoch) && (
          <div className="mt-3 flex items-stretch gap-1.5" data-testid="control-row">
            {left}
            {middle && !rowStoch && middle}
            <div className={`flex min-w-0 flex-1 flex-col ${middle && !rowStoch ? 'hidden' : ''}`}>
              {rowStoch && (left || right) && (
                <div className="mb-0.5 flex items-center justify-center text-[10px] leading-none text-faint">
                  <button
                    type="button"
                    className="-my-[11px] min-h-[32px] py-[11px] underline decoration-dotted underline-offset-2"
                    onClick={() => engine.open({ kind: 'stat', botId: id, stat: 'stoch' })}
                  >
                    Stoch RSI
                  </button>
                  <Tip
                    title={'Stoch RSI'}
                    text={
                      'Momentum per timeframe (0–100), shown as %K / %D. Above 80 (red) is overbought, below 20 (green) oversold. ✕ means %K just crossed %D. Tap a chip to show that timeframe on the gauge arc (outlined); tap "Stoch RSI" for details.'
                    }
                    className="-my-1"
                  />
                </div>
              )}
              {rowStoch && (
                <StochChips
                  dense={!!(left || right)}
                  highlight={settings.gaugeStochArc ? settings.gaugeStochArcTf : undefined}
                  stoch={v.stoch}
                  nextClose={v.nextClose}
                  onTap={() => engine.open({ kind: 'stat', botId: id, stat: 'stoch' })}
                  onSelect={
                    showGauge && settings.gaugeStochArc
                      ? (tf) => void engine.updateSettings({ gaugeStochArcTf: tf })
                      : undefined
                  }
                />
              )}
            </div>
            {right}
          </div>
        )}
      </div>
    </Card>
  );
}

/** Pause bars over a dashed grid line, in the same 12×12 box as the other button icons. */
function LinePauseIcon() {
  return (
    <g fill="currentColor">
      <rect x="1.5" y="0" width="3.5" height="8" rx="1" />
      <rect x="7" y="0" width="3.5" height="8" rx="1" />
      <rect x="0" y="10.5" width="2.5" height="1.5" rx="0.5" />
      <rect x="4.75" y="10.5" width="2.5" height="1.5" rx="0.5" />
      <rect x="9.5" y="10.5" width="2.5" height="1.5" rx="0.5" />
    </g>
  );
}
