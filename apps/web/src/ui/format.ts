export function fmtNum(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** Prices of 10,000 and up (BTC) show whole dollars: the cents add nothing there. */
export function priceDigits(n: number, precision: number): number {
  return Math.abs(n) >= 10_000 ? 0 : precision;
}

export function fmtPrice(n: number | null | undefined, precision: number): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const d = priceDigits(n, precision);
  return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function fmtSigned(n: number | null | undefined, digits = 2, suffix = ''): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const s = Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${s}${suffix}`;
}

export function fmtUsd(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return `$${fmtNum(n, digits)}`;
}

export function fmtAgo(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}:${String(sec).padStart(2, '0')}`;
}

export function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function fmtDateTime(ts: number): string {
  return new Date(ts).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function toneOf(n: number | null | undefined): 'up' | 'down' | 'muted' {
  if (n === null || n === undefined || n === 0 || !Number.isFinite(n)) return 'muted';
  return n > 0 ? 'up' : 'down';
}

export const toneClass = {
  up: 'text-up',
  down: 'text-down',
  muted: 'text-muted',
  warn: 'text-warn',
} as const;

/** Token amounts: 2 decimals for whole-coin sizes, 3 significant digits for small ones (BTC). */
export function fmtTokens(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  if (n === 0) return '0';
  const a = Math.abs(n);
  const body = a >= 1 ? a.toFixed(2) : String(Number(a.toPrecision(3)));
  return `${n > 0 ? '+' : '−'}${body}`;
}

/**
 * Four digits, decimal point placed by size: 2.345 · .6543 · .0006 · 12.76 · 123.4 · 1234.
 * Used for "how far to the next grid line" so every pair reads at the same glance length.
 */
export function fmt4(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  const sign = n < 0 ? '−' : '';
  if (a >= 1000) return sign + Math.round(a).toLocaleString('en-US', { useGrouping: false });
  const dec = (x: number) => (x >= 100 ? 1 : x >= 10 ? 2 : x >= 1 ? 3 : 4);
  let s = a.toFixed(dec(a));
  // Rounding can push into the next band (9.9996 → 10.000): format again from the rounded value.
  if (dec(Number(s)) !== dec(a))
    s = Number(s) >= 1000 ? String(Math.round(Number(s))) : Number(s).toFixed(dec(Number(s)));
  if (s.startsWith('0.')) s = s.slice(1);
  return sign + s;
}
