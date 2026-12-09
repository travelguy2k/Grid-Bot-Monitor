import { bollinger, macd, stochRsiSeries } from '@gridwatch/core';
import { engine } from '../engine/engine';
import { useStore } from '../engine/store';
import { fmtNum } from './format';

/** How many candles the backdrop shows across the card width. */
const POINTS = 60;

const K_COLOR = '#2962ff';
const D_COLOR = '#ff6d00';
const UP_COLOR = 'var(--up)';
const DOWN_COLOR = 'var(--down)';
// MACD lines when drawn on top of Stoch RSI, so they don't share Stoch's blue/orange.
const MACD_SHARED = 'var(--text)';
const SIGNAL_SHARED = '#e040fb';

type Series = (number | null)[];

function path(values: Series, toY: (v: number) => number): string {
  const n = values.length;
  let d = '';
  let pen = false;
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      pen = false;
      return;
    }
    const x = n > 1 ? (i / (n - 1)) * 100 : 50;
    d += `${pen ? 'L' : 'M'}${x.toFixed(2)},${toY(v).toFixed(2)}`;
    pen = true;
  });
  return d;
}

/** Closed area between two series (for the Bollinger band fill). */
function band(upper: Series, lower: Series, toY: (v: number) => number): string {
  const n = upper.length;
  const pts: string[] = [];
  const back: string[] = [];
  for (let i = 0; i < n; i++) {
    const u = upper[i];
    const l = lower[i];
    if (u == null || l == null) continue;
    const x = n > 1 ? (i / (n - 1)) * 100 : 50;
    pts.push(`${x.toFixed(2)},${toY(u).toFixed(2)}`);
    back.unshift(`${x.toFixed(2)},${toY(l).toFixed(2)}`);
  }
  return pts.length ? `M${pts.join('L')}L${back.join('L')}Z` : '';
}

const lineProps = {
  fill: 'none',
  vectorEffect: 'non-scaling-stroke' as const,
  strokeLinejoin: 'round' as const,
  strokeLinecap: 'round' as const,
};

interface Strip {
  key: string;
  label: string;
  values: { text: string; color: string }[];
  svg: React.ReactNode;
}

/**
 * Faint indicator chart filling the whole card behind its content: Stoch RSI (%K and %D with the
 * 20–80 band, as on TradingView), MACD, and Bollinger Bands, each switchable in Settings.
 * When more than one is on, they stack in equal strips from top to bottom.
 */
export function IndicatorBackdrop({ symbol }: { symbol: string }) {
  const cfg = useStore(engine.store, (s) => s.settings.indicatorBackdrop);
  const stochCfg = useStore(engine.store, (s) => s.settings.stoch);
  useStore(engine.store, (s) => s.lastUpdate); // redraw as candles update
  if (!cfg.stoch && !cfg.macd && !cfg.bollinger) return null;

  const all = engine.candleSeries(symbol, cfg.timeframe);
  if (all.length < 10) return null;
  const strips: Strip[] = [];

  if (cfg.bollinger) {
    const closes = all.map((c) => c.close);
    const bb = bollinger(closes);
    const from = Math.max(0, closes.length - POINTS);
    const c = closes.slice(from);
    const up = bb.upper.slice(from);
    const lo = bb.lower.slice(from);
    const mid = bb.basis.slice(from);
    const nums = [...c, ...up, ...lo].filter((x): x is number => x !== null && Number.isFinite(x));
    const min = Math.min(...nums);
    const max = Math.max(...nums);
    const span = max - min || 1;
    const toY = (v: number) => 94 - ((v - min) / span) * 88;
    strips.push({
      key: 'bb',
      label: 'BB',
      values: [],
      svg: (
        <>
          <path d={band(up, lo, toY)} fill={K_COLOR} opacity={0.12} />
          <path d={path(up, toY)} stroke={K_COLOR} strokeWidth={1} {...lineProps} />
          <path d={path(lo, toY)} stroke={K_COLOR} strokeWidth={1} {...lineProps} />
          <path d={path(mid, toY)} stroke={D_COLOR} strokeWidth={1} {...lineProps} />
          <path d={path(c, toY)} stroke="var(--text)" strokeWidth={1.4} {...lineProps} />
        </>
      ),
    });
  }

  if (cfg.stoch) {
    const series = stochRsiSeries(all, stochCfg).slice(-POINTS);
    const k = series.map((p) => p.k);
    const d = series.map((p) => p.d);
    const toY = (v: number) => 96 - (Math.max(0, Math.min(100, v)) / 100) * 92;
    const lastK = [...k].reverse().find((x) => x !== null) ?? null;
    const lastD = [...d].reverse().find((x) => x !== null) ?? null;
    const ob = stochCfg.overbought;
    const os = stochCfg.oversold;
    strips.push({
      key: 'stoch',
      label: 'Stoch',
      values: [
        { text: fmtNum(lastK, 2), color: K_COLOR },
        { text: fmtNum(lastD, 2), color: D_COLOR },
      ],
      svg: (
        <>
          <rect x={0} y={toY(ob)} width={100} height={toY(os) - toY(ob)} fill="#7e57c2" opacity={0.14} />
          {[ob, 50, os].map((lvl) => (
            <line
              key={lvl}
              x1={0}
              x2={100}
              y1={toY(lvl)}
              y2={toY(lvl)}
              stroke="var(--text-muted, #888)"
              strokeWidth={1}
              strokeDasharray={lvl === 50 ? '2 4' : '4 4'}
              opacity={lvl === 50 ? 0.5 : 0.8}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <path d={path(k, toY)} stroke={K_COLOR} strokeWidth={1.6} {...lineProps} />
          <path d={path(d, toY)} stroke={D_COLOR} strokeWidth={1.6} {...lineProps} />
        </>
      ),
    });
  }

  if (cfg.macd) {
    const m = macd(all.map((c) => c.close));
    const line = m.macd.slice(-POINTS);
    const sig = m.signal.slice(-POINTS);
    const hist = m.histogram.slice(-POINTS);
    const nums = [...line, ...sig, ...hist].filter((x): x is number => x !== null && Number.isFinite(x));
    const ext = Math.max(...nums.map(Math.abs), 1e-12);
    const toY = (v: number) => 50 - (v / ext) * 44;
    const n = hist.length;
    const w = (100 / Math.max(n, 1)) * 0.6;
    strips.push({
      key: 'macd',
      label: 'MACD',
      values: [],
      svg: (
        <>
          <line
            x1={0}
            x2={100}
            y1={50}
            y2={50}
            stroke="var(--text-muted, #888)"
            strokeWidth={1}
            strokeDasharray="2 4"
            vectorEffect="non-scaling-stroke"
          />
          {hist.map((h, i) => {
            if (h === null) return null;
            const x = n > 1 ? (i / (n - 1)) * 100 : 50;
            const y = toY(h);
            return (
              <rect
                key={i}
                x={x - w / 2}
                y={Math.min(y, 50)}
                width={w}
                height={Math.abs(y - 50)}
                fill={h >= 0 ? UP_COLOR : DOWN_COLOR}
                opacity={0.55}
              />
            );
          })}
          <path
            d={path(line, toY)}
            stroke={cfg.stoch ? MACD_SHARED : K_COLOR}
            strokeWidth={1.4}
            {...lineProps}
          />
          <path
            d={path(sig, toY)}
            stroke={cfg.stoch ? SIGNAL_SHARED : D_COLOR}
            strokeWidth={1.4}
            {...lineProps}
          />
        </>
      ),
    });
  }

  // Stoch RSI and MACD share one band: MACD (centred on 50) drawn under the Stoch lines.
  const si = strips.findIndex((x) => x.key === 'stoch');
  const mi = strips.findIndex((x) => x.key === 'macd');
  if (si >= 0 && mi >= 0) {
    const st = strips[si]!;
    const mc = strips[mi]!;
    strips[si] = {
      ...st,
      label: 'Stoch · MACD',
      svg: (
        <>
          {mc.svg}
          {st.svg}
        </>
      ),
    };
    strips.splice(mi, 1);
  }
  const h = 100 / strips.length;
  return (
    <div
      className="pointer-events-none absolute inset-0 select-none"
      aria-hidden
      data-testid="indicator-backdrop"
    >
      {strips.map((s, i) => (
        <svg
          key={s.key}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-x-0 w-full opacity-[0.32]"
          style={{ top: `${i * h}%`, height: `${h}%` }}
        >
          {s.svg}
        </svg>
      ))}
      {/* One legend line along the top edge, so labels never sit on top of card text. */}
      <div className="num absolute top-1 right-2 flex gap-2 text-[9px] leading-none opacity-60">
        {strips.map((s) => (
          <span key={s.key} className="flex gap-1">
            <span className="text-faint">{s.label}</span>
            {s.values.map((v, j) => (
              <span key={j} style={{ color: v.color }}>
                {v.text}
              </span>
            ))}
          </span>
        ))}
        <span className="text-faint">{cfg.timeframe}</span>
      </div>
    </div>
  );
}
