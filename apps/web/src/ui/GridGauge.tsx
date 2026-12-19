import { useEffect, useRef, useState } from 'react';
import { showTip, useTipsOn } from './Tip';
import { engine } from '../engine/engine';
import { useStore } from '../engine/store';
import {
  dialWindow,
  gaugeModel,
  gridCoordinate,
  levelAt,
  type GridParams,
  type StochRsiReading,
} from '@gridwatch/core';
import { fmtPrice } from './format';

export interface GaugeTrigger {
  side: 'up' | 'down';
  price: number;
  pending: boolean; // anti-wick countdown running
  holdProgress?: number; // 0..1
}

export interface GridGaugeProps {
  grid: GridParams;
  price: number | null;
  price15mAgo: number | null;
  prevPrice: number | null;
  velocityPct: number;
  thresholdPct: number;
  precision: number;
  paused: boolean;
  stale: boolean;
  crossed?: { direction: 'up' | 'down'; level: number; ts: number } | null;
  triggers?: GaugeTrigger[];
  stoch?: Partial<Record<'5m' | '15m' | '1h', StochRsiReading | null>>;
  stochTarget?: { tf: '5m' | '15m' | '1h'; level: number } | null;
  showStoch?: boolean;
  /** Timeframe whose Stoch RSI %K is drawn as an inner arc (0 left … 100 right); null hides it. */
  stochArcTf?: '5m' | '15m' | '1h' | null;
  /** Draw all three timeframes as arcs (5m outer, 15m, 1h inner), each with a direction triangle. */
  stochArcsAll?: boolean;
  /** MACD histogram scaled to −1…1 for the innermost arc; undefined hides it, null shows a warming-up track. */
  macdValue?: number | null;
  /** Hide the speed arc (5-minute move). Default shown. */
  hideSpeed?: boolean;
  size?: 'full' | 'compact';
  /** Small figure drawn at the top of the dial, inside the outer ring (e.g. grids completed today). */
  topStat?: { value: string; label: string } | null;
  /** What the dial's centre shows: the price, or the distance to the nearer grid line (default 'price'). */
  center?: 'price' | 'next';
  /** Largest width in CSS pixels; the drawing scales up to it (defaults to its natural width). */
  maxWidth?: number;
  onDragTrigger?: (side: 'up' | 'down', price: number) => void;
  onHubLongPress?: () => void;
}

// Half circle: left end (180°) → top (270°) → right end (360°), clockwise from +x in screen space.
const START = 180;
const SWEEP = 180;

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

/**
 * Muted green/red for most of the range, then brighter and more saturated over the last 30% toward
 * a peak (t = 1). base is the neutral colour at t = 0.
 */
export function rampColor(side: 'up' | 'down', t: number, base = 'var(--text-muted)'): string {
  const x = Math.max(0, Math.min(1, t));
  const VIVID_FROM = 0.7;
  if (x <= VIVID_FROM) {
    const pct = Math.round((100 * x) / VIVID_FROM);
    return pct <= 0 ? base : `color-mix(in srgb, var(--${side}) ${pct}%, ${base})`;
  }
  const pct = Math.round((100 * (x - VIVID_FROM)) / (1 - VIVID_FROM));
  return `color-mix(in srgb, var(--${side}-vivid) ${pct}%, var(--${side}))`;
}

/** Grey at 50, greener toward 0 and redder toward 100, vivid near the ends. */
export function stochArcColor(k: number | null): string {
  if (k === null) return 'var(--text-faint)';
  const d = Math.max(-1, Math.min(1, (k - 50) / 50));
  if (Math.abs(d) < 0.02) return 'var(--text-muted)';
  return rampColor(d > 0 ? 'down' : 'up', Math.abs(d));
}

/** Within `level` of 0 or 100 (Settings, default 10; 0 = off) the Stoch RSI arc pulses with a glow. */
export const stochExtreme = (k: number | null, level: number) =>
  level > 0 && k !== null && (k < level || k > 100 - level);

export function useStochGlowLevel(): number {
  return useStore(engine.store, (s) => s.settings.stochGlowLevel);
}

function arc(cx: number, cy: number, r: number, from: number, to: number): string {
  const [x1, y1] = polar(cx, cy, r, from);
  const [x2, y2] = polar(cx, cy, r, to);
  const large = Math.abs(to - from) > 180 ? 1 : 0;
  return `M${x1.toFixed(2)} ${y1.toFixed(2)} A${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

const zoneColor = (r: StochRsiReading | null | undefined) =>
  !r
    ? 'var(--text-faint)'
    : r.zone === 'overbought'
      ? 'var(--down)'
      : r.zone === 'oversold'
        ? 'var(--up)'
        : 'var(--text-muted)';

/** Spring-animated value (slight overshoot); jumps without bounce under reduced motion. */
function useSpring(target: number, snapKey: number): number {
  const [v, setV] = useState(target);
  const state = useRef({ x: target, vel: 0 });
  const lastKey = useRef(snapKey);
  const reduce =
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  useEffect(() => {
    // The dial flipped to a new window: jump straight there instead of sweeping across.
    if (reduce || lastKey.current !== snapKey) {
      lastKey.current = snapKey;
      state.current = { x: target, vel: 0 };
      setV(target);
      return;
    }
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    const step = (t: number) => {
      const dt = Math.min(0.05, (t - last) / 1000);
      last = t;
      const s = state.current;
      const k = 120;
      const c = 14;
      s.vel += (k * (target - s.x) - c * s.vel) * dt;
      s.x += s.vel * dt;
      acc += dt;
      if (acc >= 0.1) {
        acc = 0;
        setV(s.x); // ~10 fps redraws
      }
      if (Math.abs(target - s.x) > 0.0005 || Math.abs(s.vel) > 0.0005) raf = requestAnimationFrame(step);
      else setV(target);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, reduce, snapKey]);
  return v;
}

/** How long BUY / SELL flashes in the dial after the price reaches a grid line. */
const FILL_FLASH_MS = 5_000;

export function GridGauge(p: GridGaugeProps) {
  const glowLevel = useStochGlowLevel();
  const tipsOn = useTipsOn();
  const full = p.size !== 'compact';
  // Geometry. Everything is drawn in the SVG so it scales together.
  const W = full ? 260 : 150;
  const R = full ? 96 : 58;
  const cx = W / 2;
  const cy = full ? 124 : 66;
  const stroke = full ? 9 : 6;
  // Price and grid label sit inside the dial now, so the drawing ends just under the arc's base.
  const H = full ? (p.showStoch ? cy + 66 : cy + 22) : p.showStoch ? cy + 46 : cy + 16;
  const price = p.price ?? (p.grid.lower + p.grid.upper) / 2;
  // Odometer window: three lines centred on the current grid line; it steps one grid on a fill.
  // Keyed by the grid's values: each poll brings a new (equal) grid object.
  const gridKey = `${p.grid.lower}|${p.grid.upper}|${p.grid.rows}|${p.grid.mode}`;
  const windowRef = useRef<{ key: string; start: number } | null>(null);
  const prevStart = windowRef.current?.key === gridKey ? windowRef.current.start : null;
  const start = dialWindow(p.grid, price, prevStart);
  windowRef.current = { key: gridKey, start };
  // A one-grid step of the dial means a line was reached: up fills a sell, down fills a buy.
  const fillRef = useRef<{ side: 'BUY' | 'SELL'; ts: number } | null>(null);
  if (prevStart !== null && Math.abs(start - prevStart) === 1) {
    fillRef.current = { side: start > prevStart ? 'SELL' : 'BUY', ts: Date.now() };
  }
  const fill = fillRef.current && Date.now() - fillRef.current.ts < FILL_FLASH_MS ? fillRef.current : null;
  const [, setFlashTick] = useState(0);
  const fillTs = fillRef.current?.ts ?? 0;
  useEffect(() => {
    const left = fillTs + FILL_FLASH_MS - Date.now();
    if (left <= 0) return;
    const id = window.setTimeout(() => setFlashTick((n) => n + 1), left + 20);
    return () => clearTimeout(id);
  }, [fillTs]);
  const m = gaugeModel(p.grid, price, p.price15mAgo, p.prevPrice, p.velocityPct, p.thresholdPct, start);
  // Needle colour: neutral at the centre, greener toward the buy level, redder toward the sell level.
  const leanPct = Math.round(Math.min(1, Math.abs(m.lean)) * 100);
  const needleColor = rampColor(m.lean < 0 ? 'up' : 'down', leanPct / 100, 'var(--text)');
  // Ring band: clear at the middle, fading in to vivid green / red toward the buy / sell line.
  const bandColor = rampColor(m.lean < 0 ? 'up' : 'down', leanPct / 100, 'transparent');
  const span = m.windowEnd - m.windowStart;
  const ratioOf = (pr: number) => (gridCoordinate(p.grid, pr) - m.windowStart) / span;
  const angleOf = (r: number) => START + SWEEP * Math.min(1, Math.max(0, r));
  const needleRatio = useSpring(m.needleRatio, start);
  const needleAngle = angleOf(needleRatio);
  const svgRef = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ side: 'up' | 'down'; price: number } | null>(null);
  const crossedRecently = p.crossed && Date.now() - p.crossed.ts < 4_000;
  const holdTimer = useRef<number | null>(null);

  const ticks: React.ReactNode[] = [];
  for (const t of m.majorTicks) {
    const a = angleOf((t.index - m.windowStart) / span);
    const [x1, y1] = polar(cx, cy, R - (full ? 13 : 8), a);
    const [x2, y2] = polar(cx, cy, R + stroke / 2, a);
    // Left end is the buy line (green), top centre the current line (no order), right end the sell line (red).
    const color =
      t.index <= m.windowStart ? 'var(--up)' : t.index >= m.windowEnd ? 'var(--down)' : 'var(--text-muted)';
    const flash = crossedRecently && Math.abs(t.price - p.crossed!.level) < 1e-9;
    const atEnd = Math.abs(a - START) < 1 || Math.abs(a - START - SWEEP) < 1;
    // Labels: outside the arc, or under the two ends where there's no room beside them.
    const [lx, ly] = atEnd ? [x2, cy + 13] : polar(cx, cy, R + 13, a);
    ticks.push(
      <g key={`M${t.index}`}>
        <line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={color}
          strokeWidth={flash ? 4 : 2.2}
          strokeLinecap="round"
          className={flash ? 'marker-pulse' : ''}
        />
        {full && (
          <text
            x={lx}
            y={ly}
            textAnchor="middle"
            dominantBaseline="middle"
            className="num"
            fontSize="10"
            fill={color}
          >
            {fmtPrice(t.price, p.precision)}
          </text>
        )}
      </g>,
    );
    if (t.index < Math.min(p.grid.rows, m.windowEnd)) {
      for (let k = 1; k < 4; k++) {
        const am = angleOf((t.index + k / 4 - m.windowStart) / span);
        const [a1, b1] = polar(cx, cy, R - (k === 2 ? (full ? 8 : 5) : full ? 5 : 3), am);
        const [a2, b2] = polar(cx, cy, R, am);
        ticks.push(
          <line
            key={`m${t.index}-${k}`}
            x1={a1}
            y1={b1}
            x2={a2}
            y2={b2}
            stroke="var(--text-faint)"
            strokeWidth="1"
          />,
        );
      }
    }
  }

  // Coloured stretch: only from the pointer to the nearer grid line (the next one to be hit).
  const nearEnd = needleAngle >= START + SWEEP / 2 ? START + SWEEP : START;
  const bandFrom = Math.min(needleAngle, nearEnd);
  const bandTo = Math.max(needleAngle, nearEnd);
  const velColor =
    m.velocity.level === 'red'
      ? 'var(--down)'
      : m.velocity.level === 'amber'
        ? 'var(--warn)'
        : 'var(--accent)';
  // Stoch RSI inner arc: a thin track from 0 (left end) to 100 (right end), filled up to %K.
  // Grey at 50, greener toward 0 and redder toward 100; below 10 or above 90 it pulses with a glow.
  const arcReading = p.stochArcTf ? p.stoch?.[p.stochArcTf] : null;
  let stochArc: React.ReactNode = null;
  const three = !!p.stochArcsAll && !!p.stochArcTf;
  if (three) {
    // Outer to inner: 1h, 15m, 5m (then MACD).
    const tfs = ['1h', '15m', '5m'] as const;
    const gap = full ? 8 : 5;
    const r0 = R - (full ? 34 : 21);
    const sw = full ? 3 : 2;
    const tri = full ? 6 : 4.5;
    stochArc = (
      <g data-testid="stoch-arcs">
        {tfs.map((tf, i) => {
          const r = r0 - i * gap;
          const reading = p.stoch?.[tf] ?? null;
          const k = reading ? Math.max(0, Math.min(100, reading.k)) : null;
          const color = stochArcColor(k);
          const glow = stochExtreme(k, glowLevel);
          const a = k === null ? null : START + (SWEEP * k) / 100;
          const dir = reading?.kDirection === 'up' ? 1 : reading?.kDirection === 'down' ? -1 : 0;
          // Triangle along the arc: its point leads in the direction %K is moving (right = rising).
          let marker: React.ReactNode = null;
          if (a !== null) {
            if (dir === 0) {
              const [x, y] = polar(cx, cy, r, a);
              marker = <circle cx={x} cy={y} r={tri * 0.55} fill={color} stroke="var(--surface)" strokeWidth="1" />;
            } else {
              const da = ((tri / r) * 180) / Math.PI;
              const tip = polar(cx, cy, r, a + dir * da * 1.3);
              const b1 = polar(cx, cy, r - tri * 0.75, a - dir * da * 0.7);
              const b2 = polar(cx, cy, r + tri * 0.75, a - dir * da * 0.7);
              marker = (
                <path
                  data-testid={`stoch-tri-${tf}`}
                  data-dir={dir > 0 ? 'up' : 'down'}
                  d={`M${tip[0].toFixed(2)} ${tip[1].toFixed(2)} L${b1[0].toFixed(2)} ${b1[1].toFixed(2)} L${b2[0].toFixed(2)} ${b2[1].toFixed(2)} Z`}
                  fill={color}
                  stroke="var(--surface)"
                  strokeWidth="1"
                  strokeLinejoin="round"
                  className={glow ? 'stoch-glow' : undefined}
                  style={glow ? ({ '--glow': color } as React.CSSProperties) : undefined}
                />
              );
            }
          }
          return (
            <g
              key={tf}
              data-testid={`stoch-arc-${tf}`}
              aria-label={`Stoch RSI ${tf} ${k === null ? 'warming up' : `${k.toFixed(0)}, ${reading!.kDirection === 'up' ? 'rising' : reading!.kDirection === 'down' ? 'falling' : 'flat'}`}`}
            >
              <path
                d={arc(cx, cy, r, START, START + SWEEP)}
                fill="none"
                stroke="var(--border-strong)"
                strokeWidth={sw}
                strokeLinecap="round"
              />
              {a !== null && a > START + 0.5 && (
                <path
                  d={arc(cx, cy, r, START, a)}
                  fill="none"
                  stroke={color}
                  strokeOpacity="0.85"
                  strokeWidth={sw}
                  strokeLinecap="round"
                  className={glow ? 'stoch-glow' : undefined}
                  style={glow ? ({ '--glow': color } as React.CSSProperties) : undefined}
                />
              )}
              {marker}
            </g>
          );
        })}
        <g
          role={tipsOn ? 'button' : undefined}
          aria-label={tipsOn ? 'What are the Stoch RSI arcs?' : undefined}
          style={{ cursor: tipsOn ? 'help' : undefined }}
          onClick={(e) => {
            if (!tipsOn) return;
            e.stopPropagation();
            showTip(
              'Stoch RSI arcs',
              'Three arcs, outer to inner: Stoch RSI %K on 1h (outer), 15m (middle) and 5m (inner), 0 at the left end to 100 at the right. The triangle sits at %K and points the way it is moving: right when rising, left when falling (a dot when flat). Greener toward 0 (oversold), redder toward 100 (overbought), glowing near the ends.',
            );
          }}
        >
          {tipsOn && (
            <rect x={cx + r0 - 2 * gap - 6} y={cy + 1} width={2 * gap + 12} height="14" fill="transparent" />
          )}
          <text
            x={cx + r0 - gap}
            y={cy + (full ? 12 : 9)}
            textAnchor="middle"
            fontSize={full ? 9 : 7}
            fill={tipsOn ? 'var(--text-muted)' : 'var(--text-faint)'}
            textDecoration={tipsOn ? 'underline' : undefined}
          >
            S
          </text>
        </g>
      </g>
    );
  } else if (p.stochArcTf) {
    const rA = R - (full ? 36 : 22);
    const sw = full ? 4 : 3;
    const k = arcReading ? Math.max(0, Math.min(100, arcReading.k)) : null;
    const color = stochArcColor(k);
    const glow = stochExtreme(k, glowLevel);
    const kAngle = k === null ? null : START + (SWEEP * k) / 100;
    // %D: a thinner line just inside the %K arc, so a %K/%D cross is visible where the two ends meet.
    const d = arcReading ? Math.max(0, Math.min(100, arcReading.d)) : null;
    const dAngle = d === null ? null : START + (SWEEP * d) / 100;
    const rD = rA - (full ? 5 : 4);
    const mark = (v: number) => {
      const a = START + (SWEEP * v) / 100;
      const [x1, y1] = polar(cx, cy, rA - sw, a);
      const [x2, y2] = polar(cx, cy, rA + sw, a);
      return <line key={v} x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--text-faint)" strokeWidth="1" />;
    };
    const dot = kAngle === null ? null : polar(cx, cy, rA, kAngle);
    stochArc = (
      <g
        data-testid="stoch-arc"
        data-extreme={glow ? 'true' : undefined}
        aria-label={`Stoch RSI ${p.stochArcTf} ${k === null || d === null ? 'warming up' : `${k.toFixed(0)} / ${d.toFixed(0)}`}`}
      >
        <path
          d={arc(cx, cy, rA, START, START + SWEEP)}
          fill="none"
          stroke="var(--border-strong)"
          strokeWidth={sw}
          strokeLinecap="round"
        />
        <g
          role={tipsOn ? 'button' : undefined}
          aria-label={tipsOn ? 'What is Stoch RSI arc?' : undefined}
          style={{ cursor: tipsOn ? 'help' : undefined }}
          onClick={(e) => {
            if (!tipsOn) return;
            e.stopPropagation();
            showTip(
              'Stoch RSI arc',
              'The inner arc with S: Stoch RSI %K for the chosen timeframe, 0 at the left end to 100 at the right. The thin line just inside it is %D; where their ends pass each other, %K has crossed %D. It turns greener as it nears 0 (oversold) and redder as it nears 100 (overbought), and glows near the ends (level set in Settings). Tick marks at 15 and 85.',
            );
          }}
        >
          {tipsOn && (
            <rect x={cx - rA - 9} y={cy + (full ? 2 : 1)} width="18" height="16" fill="transparent" />
          )}
          <text
            x={cx - rA}
            y={cy + (full ? 12 : 9)}
            textAnchor="middle"
            fontSize={full ? 9 : 7}
            fill={tipsOn ? 'var(--text-muted)' : 'var(--text-faint)'}
            textDecoration={tipsOn ? 'underline' : undefined}
          >
            S
          </text>
        </g>
        {mark(15)}
        {mark(85)}
        {kAngle !== null && kAngle > START + 0.5 && (
          <path
            d={arc(cx, cy, rA, START, kAngle)}
            className={glow ? 'stoch-glow' : undefined}
            style={glow ? ({ '--glow': color } as React.CSSProperties) : undefined}
            fill="none"
            stroke={color}
            strokeWidth={sw}
            strokeLinecap="round"
          />
        )}
        {dAngle !== null && dAngle > START + 0.5 && (
          <path
            data-testid="stoch-arc-d"
            d={arc(cx, cy, rD, START, dAngle)}
            fill="none"
            stroke={stochArcColor(d)}
            strokeOpacity="0.6"
            strokeWidth={full ? 2 : 1.5}
            strokeLinecap="round"
          />
        )}
        {dot && (
          <circle
            cx={dot[0]}
            cy={dot[1]}
            r={full ? 4 : 3}
            className={glow ? 'stoch-glow' : undefined}
            style={glow ? ({ '--glow': color } as React.CSSProperties) : undefined}
            fill={color}
            stroke="var(--surface)"
            strokeWidth="1.5"
          />
        )}
      </g>
    );
  }
  // MACD inner arc: centred at the top. Positive histogram swings right in green, negative left in red,
  // stronger colour the bigger the bar compared with recent ones.
  let macdArc: React.ReactNode = null;
  if (p.macdValue !== undefined) {
    const rM = three ? R - (full ? 34 : 21) - 3 * (full ? 8 : 5) : R - (full ? 48 : 30);
    const sw = full ? 4 : 3;
    const v = p.macdValue;
    const mid = START + SWEEP / 2;
    const to = v === null ? mid : mid + (SWEEP / 2) * v;
    const color =
      v === null ? 'var(--text-faint)' : rampColor(v >= 0 ? 'up' : 'down', 0.35 + 0.65 * Math.abs(v));
    const [tx1, ty1] = polar(cx, cy, rM - sw, mid);
    const [tx2, ty2] = polar(cx, cy, rM + sw, mid);
    macdArc = (
      <g
        data-testid="macd-arc"
        aria-label={`MACD ${v === null ? 'warming up' : v >= 0 ? 'positive' : 'negative'}`}
      >
        <path
          d={arc(cx, cy, rM, START, START + SWEEP)}
          fill="none"
          stroke="var(--border-strong)"
          strokeWidth={sw}
          strokeLinecap="round"
        />
        {v !== null && Math.abs(to - mid) > 0.5 && (
          <path
            d={arc(cx, cy, rM, Math.min(mid, to), Math.max(mid, to))}
            fill="none"
            stroke={color}
            strokeWidth={sw}
            strokeLinecap="round"
          />
        )}
        <line x1={tx1} y1={ty1} x2={tx2} y2={ty2} stroke="var(--text-faint)" strokeWidth="1" />
        <g
          role={tipsOn ? 'button' : undefined}
          aria-label={tipsOn ? 'What is MACD arc?' : undefined}
          style={{ cursor: tipsOn ? 'help' : undefined }}
          onClick={(e) => {
            if (!tipsOn) return;
            e.stopPropagation();
            showTip(
              'MACD arc',
              'The innermost arc with M: MACD histogram, centred at the top. Swings right in green when MACD is above its signal line (momentum up), left in red when below (momentum down). The further it swings, the stronger the move compared with recent bars.',
            );
          }}
        >
          {tipsOn && (
            <rect x={cx - rM - 9} y={cy + (full ? 2 : 1)} width="18" height="16" fill="transparent" />
          )}
          <text
            x={cx - rM}
            y={cy + (full ? 12 : 9)}
            textAnchor="middle"
            fontSize={full ? 9 : 7}
            fill={tipsOn ? 'var(--text-muted)' : 'var(--text-faint)'}
            textDecoration={tipsOn ? 'underline' : undefined}
          >
            M
          </text>
        </g>
      </g>
    );
  }
  const velTo = START + SWEEP * Math.min(1, m.velocity.ratio);
  // Price pointer on the outer ring (replaces the old centre needle so the inner rings stay clear).
  const pIn = polar(cx, cy, R - stroke / 2 - (full ? 5 : 3), needleAngle);
  const pOut = polar(cx, cy, R + stroke / 2 + (full ? 4 : 3), needleAngle);
  const ghost =
    m.ghostNeedle !== null
      ? ([
          polar(cx, cy, R - stroke / 2 - 2, angleOf(m.ghostNeedle)),
          polar(cx, cy, R + stroke / 2 + 2, angleOf(m.ghostNeedle)),
        ] as const)
      : null;

  const priceFromPointer = (clientX: number, clientY: number): number => {
    const rect = svgRef.current!.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * W - cx;
    const y = ((clientY - rect.top) / rect.height) * H - cy;
    // Above the hub: map the angle onto the half circle. Below it: snap to the nearer end.
    const deg = (Math.atan2(y, x) * 180) / Math.PI; // −180..180, negative = above
    const r = y <= 0 ? (deg + 180) / 180 : x < 0 ? 0 : 1;
    return levelAt(p.grid, m.windowStart + Math.min(1, Math.max(0, r)) * span);
  };

  // Price readout inside the dial, centred above the hub; sized to fit inside the innermost ring.
  // In 'next' mode the grid count sits on the dial's baseline, level with the arcs' ends.
  const readoutY = p.center === 'next' && !m.pinned && p.price !== null ? cy : cy - (full ? 8 : 5);
  const ringsY = full ? cy + 44 : cy + 30;
  const innerR = three
    ? R - (full ? 34 : 21) - (p.macdValue !== undefined ? 3 : 2) * (full ? 8 : 5) - (full ? 4 : 3)
    : R - (full ? 48 : 30);
  // The dial's two ends are the lines that will fill next: buy (left) and sell (right).
  const downLevel = levelAt(p.grid, Math.max(0, m.windowStart));
  const upLevel = levelAt(p.grid, Math.min(p.grid.rows, m.windowEnd));
  const toUp = upLevel - price;
  const toDown = price - downLevel;
  const nextSide: 'sell' | 'buy' = toUp <= toDown ? 'sell' : 'buy';
  const signedDist = nextSide === 'sell' ? toUp : toDown;
  // Within the odometer's touch-and-bounce margin price can sit just past an end.
  const atLine = signedDist <= 0;
  const showNext = p.center === 'next' && !m.pinned && p.price !== null;
  // 'next' mode: the centre shows today's grid count, and flashes BUY / SELL when a line fills.
  const priceText = showNext
    ? fill
      ? fill.side
      : (p.topStat?.value ?? '—')
    : fmtPrice(p.price, p.precision);
  const priceFont = showNext
    ? Math.min(full ? 30 : 16, (innerR * 1.8) / (0.62 * (priceText.length + 1)))
    : Math.min(full ? 22 : 13, (innerR * 1.8) / (0.62 * (priceText.length + 1)));
  const centreFill = showNext
    ? fill
      ? fill.side === 'BUY'
        ? 'var(--up)'
        : 'var(--down)'
      : 'var(--text)'
    : 'var(--text)';

  return (
    <div
      className={`relative select-none ${p.stale ? 'opacity-50' : ''}`}
      style={{ width: '100%', maxWidth: p.maxWidth ?? W }}
    >
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        role="img"
        aria-label={`Grid gauge. Price ${fmtPrice(p.price, p.precision)}, ${m.blockLabel}, ${m.pctInBlock}% through the block${m.pinned ? ', outside the grid range' : ''}${p.paused ? ', bot paused' : ''}.`}
        onPointerMove={(e) => drag && setDrag({ ...drag, price: priceFromPointer(e.clientX, e.clientY) })}
        onPointerUp={() => {
          if (drag && p.onDragTrigger) p.onDragTrigger(drag.side, drag.price);
          setDrag(null);
        }}
        onPointerLeave={() => setDrag(null)}
      >
        <defs>
          <pattern
            id="hatch"
            width="7"
            height="7"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect width="7" height="7" fill="transparent" />
            <line x1="0" y1="0" x2="0" y2="7" stroke="var(--hatch)" strokeWidth="3" />
          </pattern>
          <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="4" />
          </filter>
        </defs>
        {p.paused && <path d={`${arc(cx, cy, R - 2, START, START + SWEEP)} Z`} fill="url(#hatch)" />}
        <path
          d={arc(cx, cy, R, START, START + SWEEP)}
          fill="none"
          stroke="var(--surface-2)"
          strokeWidth={stroke}
          strokeLinecap="round"
        />
        <path
          d={arc(cx, cy, R, bandFrom, bandTo)}
          fill="none"
          stroke={bandColor}
          strokeOpacity="0.6"
          strokeWidth={stroke}
          filter="url(#glow)"
        />
        <path
          d={arc(cx, cy, R, bandFrom, bandTo)}
          fill="none"
          stroke={bandColor}
          strokeOpacity="0.8"
          strokeWidth={stroke}
        />
        {ticks}
        {/* velocity: 5-minute move against the spike threshold */}
        {!p.hideSpeed && m.velocity.ratio > 0.01 && (
          <path
            d={arc(cx, cy, R - (full ? 26 : 16), START, Math.max(START + 1, velTo))}
            fill="none"
            stroke={velColor}
            strokeWidth={full ? 3 : 2}
            strokeLinecap="round"
            opacity="0.9"
          />
        )}
        {p.topStat && !showNext && (
          <g data-testid="gauge-top-stat">
            <text
              x={cx}
              y={cy - R + stroke / 2 + (full ? 17 : 11)}
              textAnchor="middle"
              className="num"
              fontSize={full ? 15 : 10}
              fontWeight="600"
              fill="var(--text)"
            >
              {p.topStat.value}
            </text>
            <text
              x={cx}
              y={cy - R + stroke / 2 + (full ? 26 : 17)}
              textAnchor="middle"
              fontSize={full ? 7 : 5}
              letterSpacing="0.08em"
              fill="var(--text-faint)"
            >
              {p.topStat.label.toUpperCase()}
            </text>
          </g>
        )}
        {stochArc}
        {macdArc}
        {/* resume triggers */}
        {(p.triggers ?? []).map((t) => {
          const shown = drag?.side === t.side ? drag.price : t.price;
          const r = ratioOf(shown);
          const color = t.side === 'up' ? 'var(--up)' : 'var(--down)';
          if (r < 0 || r > 1) {
            // Off the dial: an arrow and distance just inside the end it lies beyond.
            const dist = ((t.price - price) / price) * 100;
            return (
              <text
                key={t.side}
                x={r < 0 ? cx - R + (full ? 16 : 10) : cx + R - (full ? 16 : 10)}
                y={cy - (full ? 6 : 4)}
                textAnchor={r < 0 ? 'start' : 'end'}
                fontSize={full ? 10 : 8}
                fill={color}
                className="num"
              >
                {r < 0 ? '◂' : ''}
                {dist > 0 ? '+' : ''}
                {dist.toFixed(1)}%{r > 1 ? '▸' : ''}
              </text>
            );
          }
          const a = angleOf(r);
          const [fx, fy] = polar(cx, cy, R + 1, a);
          const [ix, iy] = polar(cx, cy, R - (full ? 18 : 11), a);
          const fr = full ? 7 : 5;
          return (
            <g
              key={t.side}
              className={t.pending ? 'marker-pulse' : ''}
              style={{ cursor: p.onDragTrigger ? 'grab' : 'default' }}
              onPointerDown={(e) => {
                if (!p.onDragTrigger) return;
                e.stopPropagation();
                (e.target as Element).setPointerCapture?.(e.pointerId);
                setDrag({ side: t.side, price: t.price });
              }}
            >
              <line x1={ix} y1={iy} x2={fx} y2={fy} stroke={color} strokeWidth="2" strokeDasharray="3 2" />
              <circle cx={fx} cy={fy} r={fr} fill={color} />
              <text
                x={fx}
                y={fy + 0.5}
                textAnchor="middle"
                dominantBaseline="middle"
                fontSize={full ? 8 : 6}
                fill="#000"
                fontWeight="700"
              >
                ⚑
              </text>
              {t.pending && t.holdProgress !== undefined && (
                <circle
                  cx={fx}
                  cy={fy}
                  r={fr + 3}
                  fill="none"
                  stroke={color}
                  strokeWidth="1.5"
                  strokeDasharray={`${(t.holdProgress * 2 * Math.PI * (fr + 3)).toFixed(1)} 100`}
                />
              )}
              {drag?.side === t.side && (
                <text
                  x={cx}
                  y={cy - R * 0.45}
                  textAnchor="middle"
                  className="num"
                  fontSize={full ? 12 : 9}
                  fill={color}
                >
                  Resume {t.side === 'up' ? '≥' : '≤'} {fmtPrice(shown, p.precision)}
                </text>
              )}
            </g>
          );
        })}
        {/* ghost pointer: where price was 15 min ago, a faint tick on the outer ring */}
        {ghost && (
          <line
            x1={ghost[0][0]}
            y1={ghost[0][1]}
            x2={ghost[1][0]}
            y2={ghost[1][1]}
            stroke="var(--text-faint)"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray="2 2"
          />
        )}
        {/* price pointer: a short bar across the outer ring. Tinted green toward the buy level and red toward the sell level. */}
        <g className={m.pinned ? 'shake' : ''} data-testid="price-pointer">
          <line
            x1={pIn[0]}
            y1={pIn[1]}
            x2={pOut[0]}
            y2={pOut[1]}
            stroke={needleColor}
            strokeWidth={full ? 4 : 3}
            strokeLinecap="round"
          />
        </g>
        {p.paused && (
          <text
            x={cx}
            y={cy - R * 0.62}
            textAnchor="middle"
            fontSize={full ? 11 : 8}
            fontWeight="700"
            letterSpacing="0.12em"
            fill="var(--warn)"
          >
            PAUSED
          </text>
        )}
        {p.stale && (
          <g
            transform={`translate(${W - (full ? 18 : 14)} 2) scale(${full ? 1 : 0.8})`}
            aria-label="Data is stale"
          >
            <circle cx="7" cy="7" r="7" fill="none" stroke="var(--text-muted)" strokeWidth="1.5" />
            <path d="M7 3 V7 L10 9" stroke="var(--text-muted)" strokeWidth="1.5" fill="none" />
          </g>
        )}
        {/* readout under the hub */}
        <g
          onPointerDown={() => {
            if (!p.onHubLongPress) return;
            holdTimer.current = window.setTimeout(() => p.onHubLongPress?.(), 1000);
          }}
          onPointerUp={() => holdTimer.current && clearTimeout(holdTimer.current)}
          onPointerLeave={() => holdTimer.current && clearTimeout(holdTimer.current)}
        >
          <rect
            x={cx - (full ? 70 : 45)}
            y={cy + 6}
            width={full ? 140 : 90}
            height={full ? 40 : 18}
            fill="transparent"
          />
          <text
            x={cx}
            y={readoutY}
            textAnchor="middle"
            fontSize={priceFont}
            fontWeight="600"
            fill={centreFill}
            className={showNext && fill ? 'num marker-pulse' : 'num'}
            data-testid={showNext ? 'gauge-centre' : undefined}
          >
            {priceText}
            {!showNext && (
              <tspan
                fill={
                  m.direction === 'up'
                    ? 'var(--up)'
                    : m.direction === 'down'
                      ? 'var(--down)'
                      : 'var(--text-faint)'
                }
                fontSize={priceFont * 0.6}
                dx="2"
              >
                {m.direction === 'up' ? '▲' : m.direction === 'down' ? '▼' : '•'}
              </tspan>
            )}
          </text>
          {showNext && !fill && p.topStat && (
            <text
              x={cx}
              y={cy + (full ? 11 : 7)}
              textAnchor="middle"
              fontSize={full ? 7 : 5}
              letterSpacing="0.08em"
              fill="var(--text-faint)"
            >
              {p.topStat.label.toUpperCase()}
            </text>
          )}
          <text
            x={cx}
            y={cy + (showNext ? (full ? 21 : 14) : full ? 13 : 9)}
            textAnchor="middle"
            className="num"
            fontSize={showNext ? (full ? 9 : 7) : full ? 10 : 8}
            fill={
              m.pinned
                ? 'var(--warn)'
                : crossedRecently
                  ? p.crossed!.direction === 'up'
                    ? 'var(--up)'
                    : 'var(--down)'
                  : 'var(--text-muted)'
            }
            fontWeight={m.pinned || crossedRecently ? 600 : 400}
          >
            {m.pinned
              ? 'Outside range'
              : crossedRecently && !showNext
                ? `Grid crossed ${p.crossed!.direction === 'up' ? '▲' : '▼'} ${fmtPrice(p.crossed!.level, p.precision)}`
                : showNext && (atLine || fill)
                  ? `filled ${fmtPrice(levelAt(p.grid, m.windowStart + 1), p.precision)}`
                  : showNext
                    ? ''
                    : full
                      ? `${m.blockLabel.replace(/^Grid /, '').replace(' / ', '/')} · ${m.pctInBlock}%`
                      : m.blockLabel.replace(/^Grid /, '').replace(' / ', '/')}
          </text>
        </g>
        {/* Stoch RSI mini rings, one per timeframe (5m · 15m · 1h) */}
        {p.showStoch &&
          (['5m', '15m', '1h'] as const).map((tf, i) => {
            const rr = full ? 10 : 6;
            const xc = cx + (i - 1) * (full ? 34 : 20);
            const yc = ringsY;
            const r = p.stoch?.[tf];
            const k = r ? r.k / 100 : 0;
            const isTarget = p.stochTarget?.tf === tf;
            const RS = 135; // rings keep the 270° style so 0–100 reads like a dial
            const [tx1, ty1] = polar(xc, yc, rr - 3, RS + 270 * ((p.stochTarget?.level ?? 0) / 100));
            const [tx2, ty2] = polar(xc, yc, rr + 3, RS + 270 * ((p.stochTarget?.level ?? 0) / 100));
            return (
              <g
                key={tf}
                opacity={isTarget || !p.stochTarget ? 1 : 0.45}
                aria-label={`Stoch RSI ${tf} ${r ? r.k.toFixed(0) : 'warming up'}`}
              >
                <path
                  d={arc(xc, yc, rr, RS, RS + 270)}
                  fill="none"
                  stroke="var(--border-strong)"
                  strokeWidth={full ? 2.5 : 2}
                />
                {r && k > 0.005 && (
                  <path
                    d={arc(xc, yc, rr, RS, RS + 270 * k)}
                    fill="none"
                    stroke={zoneColor(r)}
                    strokeWidth={full ? 2.5 : 2}
                    strokeLinecap="round"
                  />
                )}
                {isTarget && (
                  <line x1={tx1} y1={ty1} x2={tx2} y2={ty2} stroke="var(--accent)" strokeWidth="2" />
                )}
                {full && (
                  <text
                    x={xc}
                    y={yc + 3}
                    textAnchor="middle"
                    fontSize="7.5"
                    fill="var(--text-muted)"
                    className="num"
                  >
                    {tf}
                  </text>
                )}
              </g>
            );
          })}
      </svg>
    </div>
  );
}
