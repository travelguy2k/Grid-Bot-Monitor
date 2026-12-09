import type { DayBoundary } from '../types/index.js';

/** Offset of a time zone from UTC at instant `ts`, in ms (positive east of UTC). */
export function tzOffsetMs(ts: number, timeZone: string): number {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(ts)) if (part.type !== 'literal') p[part.type] = Number(part.value);
  const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
  return asUtc - Math.floor(ts / 1000) * 1000;
}

function ymd(ts: number, boundary: DayBoundary, timeZone: string): [number, number, number] {
  const shifted = boundary === 'utc' ? ts : ts + tzOffsetMs(ts, timeZone);
  const d = new Date(shifted);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}

/** YYYY-MM-DD of `ts` in the chosen boundary. */
export function dayKey(ts: number, boundary: DayBoundary, timeZone: string): string {
  const [y, m, d] = ymd(ts, boundary, timeZone);
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Start of the day containing `ts` (local midnight or UTC midnight). DST-safe. */
export function startOfDay(ts: number, boundary: DayBoundary, timeZone: string): number {
  const [y, m, d] = ymd(ts, boundary, timeZone);
  const utcMidnight = Date.UTC(y, m - 1, d);
  if (boundary === 'utc') return utcMidnight;
  // Midnight local = UTC midnight − offset; the offset can differ across the day on DST changes.
  let guess = utcMidnight - tzOffsetMs(utcMidnight, timeZone);
  guess = utcMidnight - tzOffsetMs(guess, timeZone);
  return guess;
}

/** Length of the day containing `ts` in ms (23h/25h on DST changes). */
export function dayLengthMs(ts: number, boundary: DayBoundary, timeZone: string): number {
  const start = startOfDay(ts, boundary, timeZone);
  const next = startOfDay(start + 36 * 3_600_000, boundary, timeZone);
  return next - start;
}
