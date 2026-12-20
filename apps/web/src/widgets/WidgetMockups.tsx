import { useState } from 'react';
import { engine, short, type BotView } from '../engine/engine';
import { useStore } from '../engine/store';
import { botToday, portfolioToday } from '../ui/botStats';
import { DayRangeBar } from '../ui/DayRangeBar';
import { fmtPrice, fmtSigned, fmtTime, fmtUsd } from '../ui/format';
import { Segmented } from '../ui/primitives';

function dot(v: BotView) {
  const s = v.detail.status;
  return s === 'running' ? 'var(--up)' : s === 'paused' ? 'var(--warn)' : 'var(--text-faint)';
}

/** Mini gauge for widgets: a static 270° arc with the price position. */
function MiniDial({ v, size = 64 }: { v: BotView; size?: number }) {
  const d = v.detail;
  if (!('grid' in d) || !v.price) return <div style={{ width: size, height: size }} />;
  const t = Math.min(1, Math.max(0, (v.price - d.grid.lower) / (d.grid.upper - d.grid.lower)));
  const r = size / 2 - 5;
  const c = size / 2;
  const a = ((135 + 270 * t) * Math.PI) / 180;
  const arc = (from: number, to: number) => {
    const p = (deg: number) => [
      c + r * Math.cos((deg * Math.PI) / 180),
      c + r * Math.sin((deg * Math.PI) / 180),
    ];
    const [x1, y1] = p(from);
    const [x2, y2] = p(to);
    return `M${x1} ${y1} A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x2} ${y2}`;
  };
  return (
    <svg width={size} height={size} aria-hidden>
      <path
        d={arc(135, 405)}
        stroke="var(--border-strong)"
        strokeWidth="5"
        fill="none"
        strokeLinecap="round"
      />
      <path d={arc(135, 135 + 270 * t)} stroke={dot(v)} strokeWidth="5" fill="none" strokeLinecap="round" />
      <circle cx={c + r * Math.cos(a)} cy={c + r * Math.sin(a)} r="4" fill="var(--text)" />
    </svg>
  );
}

function Frame({
  w,
  h,
  children,
  label,
}: {
  w: number;
  h: number;
  children: React.ReactNode;
  label: string;
}) {
  return (
    <figure className="flex flex-col items-center gap-1.5">
      <div
        className="overflow-hidden rounded-[22px] border border-border-strong bg-surface-2 p-3 shadow-lg"
        style={{ width: w, height: h }}
      >
        {children}
      </div>
      <figcaption className="text-[11px] text-faint">{label}</figcaption>
    </figure>
  );
}

export function WidgetMockups() {
  const [platform, setPlatform] = useState<'android' | 'mac'>('android');
  const all = useStore(engine.store, (s) => s.bots);
  const order = useStore(engine.store, (s) => s.order);
  const bots = order.map((id) => all[id]!).filter(Boolean);
  const settings = useStore(engine.store, (s) => s.settings);
  const equity = useStore(engine.store, (s) => s.equityNow);
  const last = useStore(engine.store, (s) => s.lastUpdate);
  const conn = useStore(engine.store, (s) => s.connection);
  const p = portfolioToday(bots, settings);
  const first = bots[0];
  const stale = conn !== 'live';
  const footer = (
    <div className="mt-auto flex justify-between text-[9px] text-faint">
      <span>{stale ? '⚠ stale' : `↻ ${last ? fmtTime(last) : '—'}`}</span>
      <span>tap to open</span>
    </div>
  );
  return (
    <div className="space-y-3" data-testid="widgets">
      <Segmented
        size="sm"
        value={platform}
        onChange={setPlatform}
        label="Widget platform"
        options={[
          { value: 'android', label: 'Android (Samsung)' },
          { value: 'mac', label: 'macOS' },
        ]}
      />
      <div className="flex flex-wrap justify-center gap-4">
        {first && (
          <Frame w={150} h={150} label={platform === 'android' ? 'Small 2×2' : 'Small'}>
            <div className="flex h-full flex-col">
              <div className="flex items-center justify-between text-[12px] font-semibold">
                {short(first.detail.symbol)}
                <span className="h-2 w-2 rounded-full" style={{ background: dot(first) }} />
              </div>
              <div className="flex items-center gap-2">
                <MiniDial v={first} size={58} />
                <div>
                  <div className="num text-[14px] font-semibold">
                    {fmtPrice(first.price, first.pricePrecision)}
                  </div>
                  <div
                    className={`num text-[11px] ${(botToday(first, settings).profit ?? 0) >= 0 ? 'text-up' : 'text-down'}`}
                  >
                    {fmtSigned(botToday(first, settings).profit)}
                  </div>
                </div>
              </div>
              {footer}
            </div>
          </Frame>
        )}
        <Frame w={320} h={150} label={platform === 'android' ? 'Medium 4×2' : 'Medium'}>
          <div className="flex h-full flex-col">
            <div className="flex items-baseline justify-between">
              <span className="num text-[16px] font-semibold">{fmtUsd(equity)}</span>
              <span className={`num text-[11px] ${(p.profit ?? 0) >= 0 ? 'text-up' : 'text-down'}`}>
                {fmtSigned(p.profit)} today
              </span>
            </div>
            <ul className="mt-1.5 space-y-1">
              {bots.slice(0, 3).map((v) => (
                <li key={v.detail.id} className="flex items-center gap-2 text-[12px]">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: dot(v) }} />
                  <span className="w-10 font-medium">{short(v.detail.symbol)}</span>
                  <span className="num flex-1 text-right">{fmtPrice(v.price, v.pricePrecision)}</span>
                  <span className="num w-14 text-right text-muted">
                    {v.stoch['5m'] ? `K ${v.stoch['5m'].k.toFixed(0)}` : '—'}
                  </span>
                  <span
                    className={`num w-14 text-right ${(botToday(v, settings).profit ?? 0) >= 0 ? 'text-up' : 'text-down'}`}
                  >
                    {fmtSigned(botToday(v, settings).profit)}
                  </span>
                </li>
              ))}
            </ul>
            {first?.dayRange && (
              <div className="mt-1.5">
                <DayRangeBar
                  range={first.dayRange}
                  precision={first.pricePrecision}
                  mode={settings.dayRangeMode}
                  compact
                />
              </div>
            )}
            {footer}
          </div>
        </Frame>
        {platform === 'mac' && (
          <Frame w={240} h={200} label="Menu bar">
            <div className="flex h-full flex-col text-[12px]">
              <div className="mb-1 flex justify-between text-faint">
                <span>GridPilot</span>
                <span className="num">{fmtUsd(equity, 0)}</span>
              </div>
              {bots.map((v) => (
                <div key={v.detail.id} className="flex items-center gap-2 py-1">
                  <span className="h-2 w-2 rounded-full" style={{ background: dot(v) }} />
                  <span className="flex-1">{short(v.detail.symbol)}</span>
                  <span className="num">{fmtPrice(v.price, v.pricePrecision)}</span>
                </div>
              ))}
              <div className="mt-auto rounded-lg bg-surface px-2 py-1.5 text-center text-muted">
                Open GridPilot to pause…
              </div>
            </div>
          </Frame>
        )}
      </div>
    </div>
  );
}
