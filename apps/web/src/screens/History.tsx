import { useMemo, useState } from 'react';
import { auditToCsv, drawdown, gridsToday, profitToday } from '@gridwatch/core';
import { engine, short } from '../engine/engine';
import { useStore } from '../engine/store';
import { PauseHistoryCard } from './PauseHistory';
import { fmtDateTime, fmtNum, fmtPrice, fmtSigned, fmtUsd } from '../ui/format';
import { Button, Card, Label, Segmented, Sparkline } from '../ui/primitives';

const ACTION_LABEL: Record<string, string> = {
  pause: 'Paused',
  resume: 'Resumed',
  quick_pause: 'Quick paused',
  set_trigger: 'Trigger set',
  cancel_trigger: 'Trigger removed',
  trigger_fired: 'Trigger fired',
  pause_all: 'Pause all',
};

const tidy = (x: unknown) => (typeof x === 'number' ? String(Number(x.toPrecision(8))) : String(x));

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function History() {
  const [view, setView] = useState<'actions' | 'pauses' | 'days' | 'equity'>('actions');
  const audit = useStore(engine.store, (s) => s.audit);
  const bots = useStore(engine.store, (s) => s.bots);
  const order = useStore(engine.store, (s) => s.order);
  const equity = useStore(engine.store, (s) => s.equityHistory);
  const dd = useMemo(() => drawdown(equity), [equity]);
  return (
    <div className="space-y-3" data-testid="history">
      <Segmented
        value={view}
        onChange={setView}
        label="History view"
        options={[
          { value: 'actions', label: 'Actions' },
          { value: 'pauses', label: 'Pauses' },
          { value: 'days', label: 'Daily' },
          { value: 'equity', label: 'Equity' },
        ]}
      />
      {view === 'actions' && (
        <Card className="p-4">
          <div className="flex items-center justify-between">
            <Label>Control log</Label>
            <Button
              tone="ghost"
              className="!min-h-[36px] text-[12px]"
              disabled={!audit.length}
              onClick={() =>
                download(`gridwatch-audit-${new Date().toISOString().slice(0, 10)}.csv`, auditToCsv(audit))
              }
            >
              Export CSV
            </Button>
          </div>
          {!audit.length && (
            <p className="mt-3 text-[13px] text-muted">
              Every pause, resume and trigger change is recorded here on this device.
            </p>
          )}
          <ul className="mt-2 divide-y divide-border">
            {audit.slice(0, 200).map((e) => (
              <li key={e.id} className="py-2.5">
                <div className="flex items-center justify-between text-[14px]">
                  <span>
                    <span className="font-medium">{e.symbol === '*' ? 'All bots' : short(e.symbol)}</span>{' '}
                    <span className="text-muted">{ACTION_LABEL[e.action] ?? e.action}</span>
                  </span>
                  <span
                    className={`text-[12px] ${e.result === 'ok' ? 'text-up' : e.result === 'error' ? 'text-down' : 'text-warn'}`}
                  >
                    {e.result}
                  </span>
                </div>
                <div className="num text-[11px] text-faint">
                  {fmtDateTime(e.ts)}
                  {e.priceAtAction !== null ? ` · ${tidy(e.priceAtAction)}` : ''}
                  {Object.entries(e.detail)
                    .filter(([, x]) => x !== null && x !== '')
                    .slice(0, 4)
                    .map(([k, x]) => ` · ${k} ${tidy(x)}`)
                    .join('')}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {view === 'pauses' && <PauseHistoryCard />}
      {view === 'days' && (
        <Card className="p-4">
          <Label>Today and yesterday (from this device&apos;s snapshots)</Label>
          <table className="mt-2 w-full text-[13px]">
            <thead>
              <tr className="text-left text-[11px] text-muted">
                <th className="py-1 font-normal">Bot</th>
                <th className="font-normal">Day</th>
                <th className="text-right font-normal">Grids</th>
                <th className="text-right font-normal">Profit</th>
              </tr>
            </thead>
            <tbody className="num">
              {order.flatMap((id) =>
                [bots[id]?.today, bots[id]?.yesterday]
                  .filter((r): r is NonNullable<typeof r> => !!r)
                  .map((r) => (
                    <tr key={`${id}${r.day}`} className="border-t border-border">
                      <td className="py-1.5 font-sans">{short(bots[id]!.detail.symbol)}</td>
                      <td>
                        {r.day.slice(5)}
                        {r.partial ? '*' : ''}
                      </td>
                      <td className="text-right">{gridsToday(r)}</td>
                      <td className="text-right">{fmtSigned(profitToday(r))}</td>
                    </tr>
                  )),
              )}
            </tbody>
          </table>
          <p className="mt-2 text-[11px] text-faint">
            * partial: the app didn&apos;t see the whole day. Pionex has no history endpoint for grid fills,
            so days before the app was installed can&apos;t be filled in.
          </p>
        </Card>
      )}
      {view === 'equity' && (
        <Card className="p-4">
          <Label>Equity (30 days)</Label>
          <div className="mt-2">
            <Sparkline values={equity.map((e) => e.equity)} width={340} height={120} />
          </div>
          <div className="mt-2 grid grid-cols-3 gap-2 text-[13px]">
            <div>
              <div className="label">Now</div>
              <div className="num">{fmtUsd(equity.at(-1)?.equity ?? null)}</div>
            </div>
            <div>
              <div className="label">Drawdown</div>
              <div className="num text-down">{fmtNum(dd.current, 2)}%</div>
            </div>
            <div>
              <div className="label">Max drawdown</div>
              <div className="num text-down">{fmtNum(dd.max, 2)}%</div>
            </div>
          </div>
          {dd.peak !== null && (
            <p className="mt-2 text-[11px] text-faint">
              Peak {fmtPrice(dd.peak, 2)}. Recorded once a minute while the app is open.
            </p>
          )}
        </Card>
      )}
    </div>
  );
}
