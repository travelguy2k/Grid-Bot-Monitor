import { engine, short } from '../engine/engine';
import { useStore } from '../engine/store';
import { fmtDateTime } from '../ui/format';
import { Card, Label, Toggle } from '../ui/primitives';

const TYPE_ICON: Record<string, string> = {
  sudden_move: '⚡',
  fill: '◆',
  daily_pnl: '∑',
  drawdown: '↘',
  liquidation_distance: '⚠',
  out_of_range: '⇥',
  state_changed: '●',
  auto_resume_reminder: '⏰',
  control_failed: '✕',
  connection_lost: '⌁',
  stoch_rsi: '≈',
  funding: '%',
  event: '📅',
};

function NumberField({
  label,
  value,
  onChange,
  suffix,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  suffix: string;
}) {
  return (
    <label className="flex min-h-[48px] items-center justify-between gap-3">
      <span className="text-[14px]">{label}</span>
      <span className="flex items-center gap-1.5">
        <input
          inputMode="decimal"
          defaultValue={value}
          onBlur={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n) && n > 0) onChange(n);
            else e.target.value = String(value);
          }}
          className="num h-10 w-20 rounded-xl border border-border-strong bg-surface-2 px-2 text-right"
          aria-label={label}
        />
        <span className="w-6 text-[12px] text-muted">{suffix}</span>
      </span>
    </label>
  );
}

export function Alerts() {
  const alerts = useStore(engine.store, (s) => s.alerts);
  const settings = useStore(engine.store, (s) => s.settings);
  const perm = typeof Notification !== 'undefined' ? Notification.permission : 'denied';
  return (
    <div className="space-y-3" data-testid="alerts">
      <Card className="p-4">
        <Label>Alert rules</Label>
        <NumberField
          label="Sudden move in 5 min"
          value={settings.spike.pct5m}
          suffix="%"
          onChange={(n) => void engine.updateSettings({ spike: { ...settings.spike, pct5m: n } })}
        />
        <NumberField
          label="Sudden move in 15 min"
          value={settings.spike.pct15m}
          suffix="%"
          onChange={(n) => void engine.updateSettings({ spike: { ...settings.spike, pct15m: n } })}
        />
        <NumberField
          label="Liquidation closer than"
          value={settings.liqWarnPct}
          suffix="%"
          onChange={(n) => void engine.updateSettings({ liqWarnPct: n })}
        />
        <Toggle
          checked={settings.notifications && perm === 'granted'}
          label="Browser notifications"
          hint={
            perm === 'denied'
              ? 'Blocked in browser settings.'
              : 'Only while this tab is open. Background alerts need the Android or Mac app, or your own push service.'
          }
          onChange={async (x) => {
            if (x && perm !== 'granted') await Notification.requestPermission();
            void engine.updateSettings({ notifications: x });
          }}
        />
        <p className="mt-1 text-[12px] text-faint">
          Alerts never pause a bot by themselves. Repeats of the same alert are held back for 15–30 minutes.
        </p>
      </Card>
      <Card className="p-4">
        <Label>Recent alerts</Label>
        {!alerts.length && (
          <p className="mt-3 text-[13px] text-muted">
            No alerts yet. In demo mode, use the demo controls on Overview to trigger a sudden move.
          </p>
        )}
        <ul className="mt-2 divide-y divide-border">
          {alerts.slice(0, 100).map((a) => (
            <li key={a.id} className="flex gap-3 py-2.5">
              <span className="w-6 shrink-0 text-center text-[16px]" aria-hidden>
                {TYPE_ICON[a.type] ?? '•'}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-medium">{a.title}</div>
                <div className="text-[12px] text-muted">{a.body}</div>
                <div className="num text-[11px] text-faint">
                  {fmtDateTime(a.ts)}
                  {a.symbol ? ` · ${short(a.symbol)}` : ''}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
