import { engine, short } from '../engine/engine';
import type { PauseEpisode } from '../engine/pauseHistory';
import { useStore } from '../engine/store';
import { fmtDateTime, fmtDuration, fmtNum, fmtPrice } from '../ui/format';
import { Card, Label } from '../ui/primitives';
import { Tip } from '../ui/Tip';

const grids = (n: number) => `${n >= 0 ? '+' : '−'}${fmtNum(Math.abs(n), 1)}`;
const usd = (n: number, per: number | null) =>
  per === null ? '' : ` (${n >= 0 ? '+' : '−'}$${fmtNum(Math.abs(n * per), 2)})`;

/** Pause history: every pause and whether it beat leaving the bot running. */
export function PauseHistoryCard() {
  const list = useStore(engine.store, (s) => s.pauseHistory);
  const bots = useStore(engine.store, (s) => s.bots);
  const done = list.filter((e) => e.payoff);
  const net = done.reduce((a, e) => a + e.payoff!.net, 0);
  const netUsd = done.reduce((a, e) => a + (e.perGridUsd ?? 0) * e.payoff!.net, 0);
  const wins = done.filter((e) => e.payoff!.net > 0.05).length;
  const prec = (e: PauseEpisode) => bots[e.botId]?.pricePrecision ?? 4;
  return (
    <Card className="p-4" data-testid="pause-history">
      <div className="flex items-center">
        <Label>Did pausing pay off?</Label>
        <Tip
          title={'Pause results'}
          text={
            'Each pause is compared with leaving the bot running. Missed: grids a running bot would have completed while paused (one per upward line crossing the app saw). Gained: resuming higher sells the waiting coins at the better price at once; resuming lower buys every missed line at the lower price, so those coins later earn more. Net = gained − missed, in grids (one grid = one normal grid profit). Crossings are only seen while the app is open, so a pause the app saw only partly may look better than it was.'
          }
        />
      </div>
      {done.length > 0 && (
        <div className="mt-2 grid grid-cols-3 gap-2 text-[13px]" data-testid="pause-summary">
          <div>
            <div className="label">Pauses</div>
            <div className="num">{done.length}</div>
          </div>
          <div>
            <div className="label">Paid off</div>
            <div className="num">
              {wins} of {done.length}
            </div>
          </div>
          <div>
            <div className="label">Net</div>
            <div className={`num font-medium ${net >= 0 ? 'text-up' : 'text-down'}`}>
              {grids(net)} grids
            </div>
            {netUsd !== 0 && (
              <div className={`num text-[11px] ${net >= 0 ? 'text-up' : 'text-down'}`}>
                ≈ {netUsd >= 0 ? '+' : '−'}${fmtNum(Math.abs(netUsd), 2)}
              </div>
            )}
          </div>
        </div>
      )}
      {!list.length && (
        <p className="mt-3 text-[13px] text-muted">
          Each pause is scored here when the bot resumes: what it missed against what resuming at a
          better price gained. Kept on this device.
        </p>
      )}
      <ul className="mt-2 divide-y divide-border">
        {list.slice(0, 100).map((e) => {
          const p = e.payoff;
          const span = (e.resumedAt ?? Date.now()) - e.pausedAt;
          const seen = span > 0 ? Math.min(1, e.watchedMs / span) : 0;
          return (
            <li key={e.id} className="py-2.5 text-[13px]" data-testid="pause-episode">
              <div className="flex items-center justify-between">
                <span>
                  <span className="font-medium">{short(e.symbol)}</span>{' '}
                  <span className="text-muted">{fmtDateTime(e.pausedAt)}</span>
                </span>
                {p ? (
                  <span className={`num font-medium ${p.net >= 0 ? 'text-up' : 'text-down'}`}>
                    {grids(p.net)} grids{usd(p.net, e.perGridUsd)}
                  </span>
                ) : (
                  <span className="text-warn">Paused now</span>
                )}
              </div>
              <div className="num text-[11px] text-faint">
                {fmtDuration(span)} · {e.approx ? '≈' : ''}
                {fmtPrice(e.pausePrice, prec(e))}
                {e.resumePrice !== null ? ` → ${fmtPrice(e.resumePrice, prec(e))}` : ''}
                {p
                  ? ` · ${p.moved > 0 ? `up ${p.moved}` : p.moved < 0 ? `down ${-p.moved}` : 'same'} line${Math.abs(p.moved) === 1 ? '' : 's'} · missed ${fmtNum(p.missed, 0)}, gained ${fmtNum(p.gainedSells + p.gainedBuys, 1)}`
                  : ` · ${e.upCrossings} upward crossing${e.upCrossings === 1 ? '' : 's'} so far`}
                {seen < 0.9 ? ` · app saw ${fmtNum(seen * 100, 0)}%` : ''}
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
