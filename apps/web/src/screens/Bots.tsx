import { engine, short } from '../engine/engine';
import { useStore } from '../engine/store';
import { botToday, fmtBotAmount, kindLabel, statusTone } from '../ui/botStats';
import { fmtPrice, fmtSigned, toneClass, toneOf } from '../ui/format';
import { Button, Card, Label, Pill, Sparkline } from '../ui/primitives';

export function Bots() {
  const order = useStore(engine.store, (s) => s.order);
  const bots = useStore(engine.store, (s) => s.bots);
  const settings = useStore(engine.store, (s) => s.settings);
  const caps = useStore(engine.store, (s) => s.caps);
  const groups: { title: string; ids: string[] }[] = [
    { title: 'Futures grids', ids: order.filter((id) => bots[id]?.detail.kind === 'futures_grid') },
    { title: 'Spot grids', ids: order.filter((id) => bots[id]?.detail.kind === 'spot_grid') },
    {
      title: 'View only',
      ids: order.filter((id) => ['future_hedge_grid', 'smart_copy'].includes(bots[id]?.detail.kind ?? '')),
    },
  ];
  return (
    <div className="space-y-4" data-testid="bots">
      {caps && (
        <Card className="p-4">
          <Label>Key permissions</Label>
          <div className="mt-2 grid grid-cols-3 gap-2 text-[13px]">
            {(
              [
                ['Read', caps.read],
                ['Bot read', caps.botRead],
                ['Bot trading', caps.botControl],
              ] as const
            ).map(([l, t]) => (
              <div key={l} className="rounded-xl bg-surface-2 px-2.5 py-2">
                <div className="text-[11px] text-muted">{l}</div>
                <div className={t === 'yes' ? 'text-up' : t === 'no' ? 'text-down' : 'text-warn'}>
                  {t === 'yes' ? 'Yes' : t === 'no' ? 'No' : 'Unknown'}
                </div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[12px] text-muted" data-testid="caps-effect">
            {caps.botControl === 'yes'
              ? 'Pause, Quick pause, Resume and resume triggers are on for futures grids.'
              : caps.botControl === 'no'
                ? 'View only: this key can read but not pause or resume. Add Bot trading in Pionex, or use Settings → Change API key.'
                : "Bot trading couldn't be confirmed yet (checked again every 2 minutes). Pause and resume stay on: each one asks Pionex for a dry-run first and stops if the key isn't allowed."}
          </p>
          <Button tone="ghost" className="mt-2 w-full" onClick={() => void engine.refreshCaps()}>
            Check permissions again
          </Button>
          <p className="mt-2 text-[12px] text-muted">
            Withdraw permission can&apos;t be detected through the API. Make sure it is off on this key.
          </p>
          {caps.notes.map((n) => (
            <p key={n} className="mt-1 text-[12px] text-faint">
              {n}
            </p>
          ))}
        </Card>
      )}
      {groups.map((g) =>
        g.ids.length ? (
          <section key={g.title}>
            <Label className="mb-2 px-1">{g.title}</Label>
            <div className="space-y-2">
              {g.ids.map((id) => {
                const v = bots[id]!;
                const st = statusTone(v);
                const t = botToday(v, settings);
                const d = v.detail;
                return (
                  <button
                    key={id}
                    className="card flex w-full items-center gap-3 p-3 text-left"
                    onClick={() => engine.open({ kind: 'detail', botId: id })}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold">{short(d.symbol)}</span>
                        <Pill tone={st.tone} pulse={st.pulse}>
                          {st.text}
                        </Pill>
                      </div>
                      <div className="truncate text-[12px] text-muted">{kindLabel(v)}</div>
                    </div>
                    <Sparkline
                      values={engine
                        .candleSeries(d.symbol, '15m')
                        .slice(-48)
                        .map((c) => c.close)}
                      width={64}
                      height={28}
                      color="var(--text-muted)"
                      fill={false}
                    />
                    <div className="w-24 text-right">
                      <div className="num text-[14px]">{fmtPrice(v.price, v.pricePrecision)}</div>
                      <div className={`num text-[12px] ${toneClass[toneOf(t.profit)]}`}>
                        {fmtSigned(t.profit)} today
                      </div>
                      {'investment' in d && (
                        <div className="num text-[11px] text-faint">
                          {fmtBotAmount(v, d.investment, { digits: 0 })}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        ) : null,
      )}
    </div>
  );
}
