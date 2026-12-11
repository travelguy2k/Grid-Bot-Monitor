import type { StochRsiReading } from '@gridwatch/core';
import type { StochTf } from '../engine/engine';
import { fmtDuration } from './format';

const zoneStyle = (r: StochRsiReading | null) => {
  if (!r) return { color: 'var(--text-faint)', bg: 'var(--surface-2)' };
  if (r.zone === 'overbought')
    return { color: 'var(--down)', bg: 'color-mix(in srgb, var(--down) 13%, transparent)' };
  if (r.zone === 'oversold')
    return { color: 'var(--up)', bg: 'color-mix(in srgb, var(--up) 13%, transparent)' };
  return { color: 'var(--text-muted)', bg: 'var(--surface-2)' };
};

const arrow = (r: StochRsiReading) => (r.kDirection === 'up' ? '↗' : r.kDirection === 'down' ? '↘' : '→');

/** Three compact Stoch RSI chips (5m / 15m / 1h). Colour is never the only signal: OB/OS is also written. */
export function StochChips({
  stoch,
  nextClose,
  onTap,
  onSelect,
  dense = false,
  highlight,
}: {
  /** Tap a chip to pick it (e.g. the gauge arc's timeframe) instead of opening details. */
  onSelect?: (tf: StochTf) => void;
  /** Timeframe shown on the gauge's Stoch arc; its chip gets an outline. */
  highlight?: StochTf;
  /** Dense: narrow chips for the row between the Pause buttons (cross shown as a coloured ✕ only). */
  dense?: boolean;
  stoch: Record<StochTf, StochRsiReading | null>;
  nextClose?: Record<StochTf, number>;
  onTap?: () => void;
}) {
  const tfs: StochTf[] = ['5m', '15m', '1h'];
  const Outer = onSelect ? 'div' : 'button';
  return (
    <Outer
      {...(onSelect ? { role: 'group' } : { onClick: onTap })}
      className={`flex w-full min-w-0 flex-1 text-left ${dense ? 'gap-1' : 'gap-1.5'}`}
      aria-label="Stoch RSI readings"
      data-testid="stoch-chips"
    >
      {tfs.map((tf) => {
        const r = stoch[tf];
        const z = zoneStyle(r);
        const Chip = onSelect ? 'button' : 'span';
        return (
          <Chip
            key={tf}
            {...(onSelect
              ? {
                  type: 'button' as const,
                  onClick: () => onSelect(tf),
                  'aria-pressed': highlight === tf,
                  'aria-label': `Show ${tf} Stoch RSI on the gauge`,
                  'data-testid': `stoch-chip-${tf}`,
                }
              : {})}
            className={`flex min-w-0 flex-1 flex-col justify-center rounded-xl ${dense ? 'min-h-[72px] items-center px-1 py-1' : 'min-h-[40px] px-2 py-1'}`}
            style={{
              background: z.bg,
              boxShadow: highlight === tf ? 'inset 0 0 0 2px var(--accent)' : undefined,
            }}
          >
            <span
              className={`flex items-center text-muted ${dense ? 'justify-center gap-0.5 whitespace-nowrap text-[11px]' : 'justify-between text-[10px]'}`}
            >
              <span>{tf}</span>
              {r?.freshCross && (
                <span style={{ color: r.freshCross === 'bullish' ? 'var(--up)' : 'var(--down)' }}>
                  {dense ? '✕' : r.freshCross === 'bullish' ? '✕ bull' : '✕ bear'}
                </span>
              )}
              {!r?.freshCross && nextClose && !dense && (
                <span className="num text-faint">{fmtDuration(nextClose[tf])}</span>
              )}
            </span>
            {dense ? (
              <span
                className="num mt-1 flex flex-col items-center leading-tight font-medium"
                style={{ color: z.color }}
              >
                {r ? (
                  <>
                    <span className="text-[17px]" title="%K / %D">
                      {r.k.toFixed(0)}
                      <span className="text-[11px] opacity-70"> / {r.d.toFixed(0)}</span>
                    </span>
                    <span className="text-[11px] whitespace-nowrap">
                      {arrow(r)}
                      {r.zone !== 'neutral' && ` ${r.zone === 'overbought' ? 'OB' : 'OS'}`}
                    </span>
                  </>
                ) : (
                  <span className="text-[10px]">warming</span>
                )}
              </span>
            ) : (
              <span className="num text-[13px] font-medium" style={{ color: z.color }}>
                {r ? (
                  <>
                    {r.k.toFixed(0)}
                    <span className="text-[10px] opacity-70"> / {r.d.toFixed(0)}</span> {arrow(r)}
                    {r.zone !== 'neutral' && (
                      <span className={`text-[10px] ${dense ? 'ml-0.5' : 'ml-1'}`}>
                        {r.zone === 'overbought' ? 'OB' : 'OS'}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-[11px]">warming up</span>
                )}
              </span>
            )}
          </Chip>
        );
      })}
    </Outer>
  );
}
