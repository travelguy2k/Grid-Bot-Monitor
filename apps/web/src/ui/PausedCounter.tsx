import {
  pauseView,
  type CostLot,
  type GridParams,
  type PauseRef,
  type StochRsiReading,
} from '@gridwatch/core';
import { fmtNum, fmtPrice, fmtUsd } from './format';
import { stochArcColor, stochExtreme, useStochGlowLevel } from './GridGauge';
import { Tip } from './Tip';

type Tf = '5m' | '15m' | '1h';

export interface PausedCounterProps {
  grid: GridParams;
  price: number | null;
  precision: number;
  pauseRef: PauseRef | null;
  lots: CostLot[];
  /** Average profit of one completed grid in USDT (grid profit ÷ completed grids), if known. */
  perGridUsd: number | null;
  /** Stoch RSI per timeframe: a guide for when to resume. */
  stoch?: Partial<Record<Tf, StochRsiReading | null>>;
  onStochTap?: () => void;
  stale?: boolean;
}

/**
 * Stoch RSI meters, 0 (left) to 100 (right), one row per timeframe. Same colours as the gauge:
 * greener toward 0 (oversold), redder toward 100 (overbought), glowing near the ends.
 */
function StochMeters(p: { stoch: Partial<Record<Tf, StochRsiReading | null>>; onTap?: () => void }) {
  const tfs: Tf[] = ['5m', '15m', '1h'];
  const glowLevel = useStochGlowLevel();
  return (
    <button
      type="button"
      onClick={p.onTap}
      className="mt-3 w-full max-w-[300px] text-left"
      data-testid="paused-stoch"
      aria-label="Stoch RSI details"
    >
      <div className="label mb-1 text-center">Stoch RSI</div>
      {tfs.map((tf) => {
        const r = p.stoch[tf] ?? null;
        const k = r ? Math.max(0, Math.min(100, r.k)) : null;
        const color = stochArcColor(k);
        return (
          <div key={tf} className="flex h-[22px] items-center gap-2">
            <span className="num w-8 text-[11px] text-faint">{tf}</span>
            <div className="relative h-[6px] flex-1 rounded-full bg-border-strong">
              <div className="absolute inset-y-0 left-0 w-[15%] rounded-l-full bg-up/25" />
              <div className="absolute inset-y-0 right-0 w-[15%] rounded-r-full bg-down/25" />
              {k !== null && (
                // Like the gauge arcs: a triangle pointing the way %K is moving (right = rising), a dot when flat.
                <svg
                  width="16"
                  height="16"
                  viewBox="-8 -8 16 16"
                  className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 overflow-visible${stochExtreme(k, glowLevel) ? ' stoch-glow' : ''}`}
                  style={{ left: `${k}%`, '--glow': color } as React.CSSProperties}
                  data-testid={`paused-stoch-marker-${tf}`}
                  data-dir={r?.kDirection ?? 'flat'}
                  aria-hidden
                >
                  {r?.kDirection === 'up' || r?.kDirection === 'down' ? (
                    <polygon
                      points={r.kDirection === 'up' ? '7,0 -5,-6.5 -5,6.5' : '-7,0 5,-6.5 5,6.5'}
                      fill={color === 'var(--text-muted)' ? 'var(--text)' : color}
                      stroke="var(--surface)"
                      strokeWidth="1.5"
                      strokeLinejoin="round"
                    />
                  ) : (
                    <circle
                      r="5"
                      fill={color === 'var(--text-muted)' ? 'var(--text)' : color}
                      stroke="var(--surface)"
                      strokeWidth="2"
                    />
                  )}
                </svg>
              )}
            </div>
            <span
              className="num w-14 text-right text-[12px] font-semibold"
              style={{ color: k === null ? undefined : color }}
            >
              {k === null ? '—' : k.toFixed(0)}
              {r?.freshCross ? (r.freshCross === 'bullish' ? ' ↗' : ' ↘') : ''}
            </span>
          </div>
        );
      })}
    </button>
  );
}

const MAX_BARS = 40;

/** Group bars when there are more than fit, keeping the staircase shape. */
function bucket(values: number[]): number[] {
  if (values.length <= MAX_BARS) return values;
  const out: number[] = [];
  const size = values.length / MAX_BARS;
  for (let i = 0; i < MAX_BARS; i++) {
    const part = values.slice(Math.floor(i * size), Math.floor((i + 1) * size));
    out.push(part.reduce((a, b) => a + b, 0) / Math.max(1, part.length));
  }
  return out;
}

/**
 * Shown instead of the gauge while a bot is paused: how many grid lines price has crossed since
 * the pause, and what resuming right now would do. Sells passed while paused all fill at once at
 * about the current price, so they earn more than the bot would have running (N × (N+1) ÷ 2
 * grids instead of N, or N × N if those coins were all bought at one price).
 */
export function PausedCounter(p: PausedCounterProps) {
  if (!p.pauseRef || p.price === null) {
    return (
      <div
        className="flex min-h-[170px] w-full flex-col items-center justify-center text-center"
        data-testid="paused-counter"
      >
        <div className="label">Paused</div>
        <div className="mt-1 text-[13px] text-muted">Waiting for a price to start counting.</div>
        {p.stoch && <StochMeters stoch={p.stoch} onTap={p.onStochTap} />}
      </div>
    );
  }
  const v = pauseView(p.grid, p.pauseRef.line, p.price, p.lots);
  const up = v.crossed > 0;
  const down = v.crossed < 0;
  const n = Math.abs(v.crossed);
  const color = up ? 'var(--down)' : down ? 'var(--up)' : 'var(--text-muted)';
  const bars = bucket(up ? v.perCoin : down ? Array<number>(v.buysWaiting).fill(1) : []);
  const top = Math.max(1, ...bars);
  const usd = p.perGridUsd !== null && up ? v.gridsIfResumed * p.perGridUsd : null;
  const ratio = v.gridsIfRunning > 0 ? v.gridsIfResumed / v.gridsIfRunning : null;

  return (
    <div
      className={`flex w-full max-w-[360px] flex-col items-center pt-1 text-center ${p.stale ? 'opacity-50' : ''}`}
      data-testid="paused-counter"
    >
      <div className="label">
        {p.pauseRef.approx ? 'Since first seen paused' : 'Since pause'} ·{' '}
        {fmtPrice(p.pauseRef.price, p.precision)}
      </div>
      <div
        className="num mt-1 text-[44px] leading-none font-semibold"
        style={{ color }}
        data-testid="paused-crossed"
      >
        {up ? '▲ ' : down ? '▼ ' : ''}
        {n}
      </div>
      <div className="label mt-1 flex items-center">
        grid lines crossed
        <Tip
          title="Paused counter"
          text="Grid lines price has crossed since the pause. Going up, the sells you missed all fill at once when you resume, at about today's price: N lines earn about N×(N+1)÷2 grids instead of N. Going down, the missed buys all fill at once at the lower price."
        />
      </div>

      {bars.length > 0 && (
        <svg
          viewBox={`0 0 ${bars.length * 10} 40`}
          preserveAspectRatio="none"
          className="mt-2 h-10 w-full max-w-[260px]"
          aria-hidden="true"
        >
          {bars.map((b, i) => {
            const h = Math.max(2, (b / top) * 38);
            return (
              <rect
                key={i}
                x={i * 10 + 1}
                y={40 - h}
                width={8}
                height={h}
                rx={1.5}
                fill={color}
                opacity={up ? 0.45 + 0.55 * (b / top) : 0.5}
              />
            );
          })}
        </svg>
      )}

      <div className="mt-2 text-[13px] leading-snug" data-testid="paused-if-resumed">
        {up ? (
          <>
            <div>
              If resumed now: <b>sells {v.sellsWaiting} at once</b>
            </div>
            <div className="num text-[15px] font-semibold" style={{ color }}>
              ≈ {fmtNum(v.gridsIfResumed, v.gridsIfResumed < 10 ? 1 : 0)} grids
              {usd !== null ? ` · ${fmtUsd(usd)}` : ''}
            </div>
            <div className="text-[12px] text-faint">
              Running would have made {v.gridsIfRunning}
              {ratio !== null && ratio > 1.05 ? ` (×${fmtNum(ratio, 1)})` : ''}
              {v.fromLots ? ' · coins bought all at one price' : ''}
            </div>
          </>
        ) : down ? (
          <>
            <div>
              If resumed now: <b>buys {v.buysWaiting} at once</b> at ~{fmtPrice(p.price, p.precision)}
            </div>
            <div className="text-[12px] text-faint">
              They'd all cost the same, so each one earns the whole climb back up.
            </div>
          </>
        ) : (
          <div className="text-muted">Still within one grid of the pause. Resuming changes nothing yet.</div>
        )}
      </div>
      {p.stoch && <StochMeters stoch={p.stoch} onTap={p.onStochTap} />}
    </div>
  );
}
