import type { AuditEntry } from '../types/index.js';

const COLUMNS = [
  'time_utc',
  'bot_id',
  'symbol',
  'action',
  'price',
  'result',
  'detail',
  'pionex_response',
] as const;

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  // Neutralise spreadsheet formula injection and quote when needed.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function auditToCsv(entries: AuditEntry[]): string {
  const lines = [COLUMNS.join(',')];
  for (const e of [...entries].sort((a, b) => a.ts - b.ts)) {
    lines.push(
      [
        new Date(e.ts).toISOString(),
        e.botId,
        e.symbol,
        e.action,
        e.priceAtAction,
        e.result,
        JSON.stringify(e.detail),
        e.pionexResponse ?? '',
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return lines.join('\n') + '\n';
}
