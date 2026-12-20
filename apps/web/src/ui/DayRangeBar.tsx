import type { DayRange, DayRangeMode } from '@gridwatch/core';
import { fmtPrice } from './format';
import { stochArcColor, stochExtreme, useStochGlowLevel } from './GridGauge';

export interface DayRangeBarProps {
  range: DayRange | null;
  precision: number;
  mode?: DayRangeMode;
  compact?: boolean;
}

/**
 * Slim horizontal line gauge showing today's (or rolling 24h) low and high with the same
 * green → gray → red color ramp and pulsing extreme glow as the Stoch RSI gauges.
 */
export function DayRangeBar({ range, precision, mode = 'midnight', compact = false }: DayRangeBarProps) {
  const glowLevel = useStochGlowLevel();
  if (!range) return null;
  const pct = Math.max(0, Math.min(100, range.pct));
  const color = stochArcColor(pct);
  const glow = stochExtreme(pct, glowLevel);
  const band = glowLevel > 0 ? glowLevel : 10;
  const fillLeft = Math.min(50, pct);
  const fillWidth = Math.max(1.5, Math.abs(pct - 50));
  const nearLow = glow && pct <= 50;
  const nearHigh = glow && pct >= 50;
  const label = mode === '24h' ? '24h range' : 'Day range';

  return (
    <div
      className={compact ? 'space-y-0.5' : 'mt-1.5 mb-1 space-y-1'}
      data-testid={compact ? 'widget-day-range' : 'day-range-bar'}
      data-extreme={glow ? (nearLow ? 'low' : 'high') : 'normal'}
    >
      <div
        className={`flex items-center justify-between leading-none ${compact ? 'text-[9px]' : 'text-[11px]'}`}
      >
        <span
          className={`num ${nearLow ? 'font-semibold' : ''}`}
          style={{ color: nearLow ? color : 'var(--text-muted)' }}
          data-testid="day-range-low"
        >
          L {fmtPrice(range.low, precision)}
        </span>
        <span className="text-faint">{label}</span>
        <span
          className={`num ${nearHigh ? 'font-semibold' : ''}`}
          style={{ color: nearHigh ? color : 'var(--text-muted)' }}
          data-testid="day-range-high"
        >
          H {fmtPrice(range.high, precision)}
        </span>
      </div>
      <div className={`relative w-full rounded-full bg-border-strong ${compact ? 'h-[5px]' : 'h-[6px]'}`}>
        <div
          className="absolute inset-y-0 left-0 rounded-l-full bg-up/25"
          style={{ width: `${band}%` }}
        />
        <div
          className="absolute inset-y-0 right-0 rounded-r-full bg-down/25"
          style={{ width: `${band}%` }}
        />
        <div className="bg-faint/50 absolute inset-y-0 left-1/2 w-[1px] -translate-x-1/2" />
        <div
          className={`absolute inset-y-0 rounded-full${glow ? ' stoch-glow' : ''}`}
          style={
            {
              left: `${fillLeft}%`,
              width: `${fillWidth}%`,
              background: color,
              opacity: 0.85,
              '--glow': color,
            } as React.CSSProperties
          }
        />
        <div
          className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2${glow ? ' stoch-glow' : ''}`}
          style={{ left: `${pct}%`, '--glow': color } as React.CSSProperties}
        >
          <div
            className={`rounded-full border-2 border-surface ${compact ? 'h-2.5 w-2.5' : 'h-3.5 w-3.5'}`}
            style={{ background: color }}
          />
        </div>
      </div>
    </div>
  );
}
