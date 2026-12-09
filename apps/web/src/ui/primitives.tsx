import { useEffect, useRef, useState, type ReactNode } from 'react';

export function Card({
  children,
  className = '',
  ...rest
}: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`card ${className}`} {...rest}>
      {children}
    </div>
  );
}

export function Label({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`label ${className}`}>{children}</div>;
}

export function Pill({
  tone,
  children,
  pulse = false,
}: {
  tone: 'up' | 'down' | 'warn' | 'muted' | 'accent';
  children: ReactNode;
  pulse?: boolean;
}) {
  const color = {
    up: 'var(--up)',
    down: 'var(--down)',
    warn: 'var(--warn)',
    muted: 'var(--text-muted)',
    accent: 'var(--accent)',
  }[tone];
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12px] font-medium whitespace-nowrap"
      style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)` }}
    >
      <span
        className={`inline-block h-1.5 w-1.5 rounded-full ${pulse ? 'pulse-dot' : ''}`}
        style={{ background: color }}
        aria-hidden
      />
      {children}
    </span>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = 'md',
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  size?: 'sm' | 'md';
  label?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-xl bg-surface-2 p-1 gap-1">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`flex-1 rounded-lg ${size === 'sm' ? 'min-h-[32px] text-[12px]' : 'min-h-[40px] text-[13px]'} font-medium transition-colors ${value === o.value ? 'bg-surface text-text shadow-sm' : 'text-muted'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <label className="flex min-h-[48px] items-center justify-between gap-3 py-1">
      <span className="min-w-0">
        <span className="block text-[14px]">{label}</span>
        {hint && <span className="block text-[12px] text-muted">{hint}</span>}
      </span>
      <button
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${checked ? 'bg-accent' : 'bg-surface-2 border border-border-strong'}`}
      >
        <span
          className={`absolute top-0.5 left-0 h-6 w-6 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-[22px]' : 'translate-x-0.5'}`}
        />
      </button>
    </label>
  );
}

export function Button({
  children,
  onClick,
  tone = 'neutral',
  disabled,
  className = '',
  type = 'button',
  ...rest
}: {
  children: ReactNode;
  onClick?: () => void;
  tone?: 'neutral' | 'accent' | 'up' | 'warn' | 'down' | 'ghost';
  disabled?: boolean;
  className?: string;
  type?: 'button' | 'submit';
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'>) {
  const styles = {
    neutral: 'bg-surface-2 text-text border border-border',
    accent: 'bg-accent text-white',
    up: 'bg-up text-black',
    warn: 'bg-warn text-black',
    down: 'bg-down text-white',
    ghost: 'text-accent',
  }[tone];
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`min-h-[44px] rounded-xl px-4 text-[14px] font-semibold disabled:opacity-40 ${styles} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

/**
 * Press-and-hold to act (default 1 s) with a filling ring. A single tap never acts; a short tap
 * calls onTap instead (used to open the Quick Pause sheet). Keyboard: hold Space or Enter.
 */
export function HoldButton({
  label,
  sublabel,
  tone,
  onHold,
  onTap,
  disabled,
  holdMs = 1000,
  className = '',
  icon,
  testId,
  compact = false,
}: {
  /** Compact: a narrow upright button (ring above a short label) for the card's bottom row. */
  compact?: boolean;
  label: string;
  sublabel?: string;
  tone: 'warn' | 'up' | 'accent';
  onHold: () => void;
  onTap?: () => void;
  disabled?: boolean;
  holdMs?: number;
  className?: string;
  icon?: ReactNode;
  testId?: string;
}) {
  const [progress, setProgress] = useState(0);
  const start = useRef<number | null>(null);
  const raf = useRef<number | null>(null);
  const fired = useRef(false);
  const color = tone === 'warn' ? 'var(--warn)' : tone === 'up' ? 'var(--up)' : 'var(--accent)';

  const stop = (tap: boolean) => {
    if (raf.current) cancelAnimationFrame(raf.current);
    raf.current = null;
    const held = start.current !== null ? performance.now() - start.current : 0;
    start.current = null;
    setProgress(0);
    if (tap && !fired.current && held < 250 && onTap) onTap();
  };
  const begin = () => {
    if (disabled) return;
    fired.current = false;
    start.current = performance.now();
    const step = () => {
      if (start.current === null) return;
      const p = Math.min(1, (performance.now() - start.current) / holdMs);
      setProgress(p);
      if (p >= 1) {
        fired.current = true;
        navigator.vibrate?.(20);
        onHold();
        stop(false);
        return;
      }
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  };
  useEffect(() => () => stop(false), []);

  const R = 13;
  const C = 2 * Math.PI * R;
  return (
    <button
      data-testid={testId}
      disabled={disabled}
      onPointerDown={(e) => {
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        begin();
      }}
      onPointerUp={() => stop(true)}
      onPointerCancel={() => stop(false)}
      onPointerLeave={() => start.current !== null && stop(false)}
      onKeyDown={(e) => {
        if ((e.key === ' ' || e.key === 'Enter') && start.current === null && !e.repeat) {
          e.preventDefault();
          begin();
        }
      }}
      onKeyUp={(e) => (e.key === ' ' || e.key === 'Enter') && stop(true)}
      onContextMenu={(e) => e.preventDefault()}
      aria-label={`${label}. Press and hold to confirm.`}
      className={`relative flex select-none items-center justify-center rounded-xl font-semibold touch-none disabled:opacity-40 ${compact ? 'min-h-[84px] w-[96px] shrink-0 flex-col gap-1 px-1 py-1.5' : 'min-h-[48px] gap-2 px-3'} ${className}`}
      style={{
        background: `color-mix(in srgb, ${color} 16%, transparent)`,
        color,
        border: `1px solid color-mix(in srgb, ${color} 35%, transparent)`,
      }}
    >
      <svg
        width={compact ? 39 : 30}
        height={compact ? 39 : 30}
        viewBox="0 0 30 30"
        aria-hidden
        className="shrink-0"
      >
        <circle
          cx="15"
          cy="15"
          r={R}
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.25"
          strokeWidth="2.5"
        />
        <circle
          cx="15"
          cy="15"
          r={R}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeDasharray={C}
          strokeDashoffset={C * (1 - progress)}
          transform="rotate(-90 15 15)"
          strokeLinecap="round"
        />
        <g transform="translate(9 9)">{icon}</g>
      </svg>
      {compact ? (
        <span className="flex flex-col items-center leading-none">
          <span className="text-[16px]">{label}</span>
          {sublabel && <span className="num mt-0.5 text-[13px] font-medium opacity-80">{sublabel}</span>}
        </span>
      ) : (
        <span className="flex flex-col items-start leading-tight">
          <span className="text-[15px]">{label}</span>
          {sublabel && <span className="text-[11px] font-medium opacity-80">{sublabel}</span>}
        </span>
      )}
    </button>
  );
}

export const PauseIcon = () => (
  <g fill="currentColor">
    <rect x="1" y="0" width="4" height="12" rx="1" />
    <rect x="7" y="0" width="4" height="12" rx="1" />
  </g>
);
export const PlayIcon = () => <path d="M2 0 L11 6 L2 12 Z" fill="currentColor" />;
export const BoltIcon = () => <path d="M7 0 L1 7 H5 L4 12 L11 4 H7 Z" fill="currentColor" />;

/** Bottom sheet: swipe down or tap the scrim to dismiss; controls sit in the lower half. */
export function BottomSheet({
  open,
  onClose,
  title,
  children,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  testId?: string;
}) {
  const [dy, setDy] = useState(0);
  const startY = useRef<number | null>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid={testId}
    >
      <div className="absolute inset-0 bg-black/55" onClick={onClose} />
      <div
        className="safe-bottom relative w-full max-w-[480px] rounded-t-3xl border border-border bg-surface shadow-2xl"
        style={{
          transform: `translateY(${dy}px)`,
          transition: startY.current === null ? 'transform 180ms ease-out' : 'none',
          maxHeight: '92dvh',
        }}
      >
        <div
          className="flex cursor-grab touch-none flex-col items-center pt-2 pb-1"
          onPointerDown={(e) => {
            startY.current = e.clientY;
            (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          }}
          onPointerMove={(e) => startY.current !== null && setDy(Math.max(0, e.clientY - startY.current))}
          onPointerUp={() => {
            const close = dy > 90;
            startY.current = null;
            setDy(0);
            if (close) onClose();
          }}
        >
          <span className="h-1.5 w-10 rounded-full bg-border-strong" />
          <h2 className="mt-2 px-5 text-[16px] font-semibold">{title}</h2>
        </div>
        <div className="max-h-[calc(92dvh-56px)] overflow-y-auto px-4 pt-2 pb-4">{children}</div>
      </div>
    </div>
  );
}

export function Sparkline({
  values,
  width = 120,
  height = 32,
  color = 'var(--accent)',
  fill = true,
}: {
  values: number[];
  width?: number;
  height?: number;
  color?: string;
  fill?: boolean;
}) {
  if (values.length < 2) return <svg width={width} height={height} aria-hidden />;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map(
    (v, i) => [(i / (values.length - 1)) * width, height - 2 - ((v - min) / span) * (height - 4)] as const,
  );
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const id = `sg${Math.round(values[0]! * 1000) % 100000}${values.length}`;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden className="block">
      {fill && (
        <>
          <defs>
            <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor={color} stopOpacity="0.28" />
              <stop offset="1" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={`${d} L${width} ${height} L0 ${height} Z`} fill={`url(#${id})`} />
        </>
      )}
      <path d={d} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

/** Number that flashes green/red for 600 ms when it changes. */
export function LiveNum({
  value,
  children,
  className = '',
}: {
  value: number | null;
  children: ReactNode;
  className?: string;
}) {
  const prev = useRef(value);
  const [flash, setFlash] = useState<'' | 'flash-up' | 'flash-down'>('');
  useEffect(() => {
    if (value !== null && prev.current !== null && value !== prev.current) {
      setFlash(value > prev.current ? 'flash-up' : 'flash-down');
      const t = setTimeout(() => setFlash(''), 620);
      prev.current = value;
      return () => clearTimeout(t);
    }
    prev.current = value;
    return undefined;
  }, [value]);
  return <span className={`num rounded-md ${flash} ${className}`}>{children}</span>;
}

export function Row({
  label,
  value,
  tone,
}: {
  label: string;
  value: ReactNode;
  tone?: 'up' | 'down' | 'muted' | 'warn';
}) {
  const c = tone ? { up: 'text-up', down: 'text-down', muted: 'text-muted', warn: 'text-warn' }[tone] : '';
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="text-[13px] text-muted">{label}</span>
      <span className={`num text-[13px] text-right ${c}`}>{value}</span>
    </div>
  );
}
