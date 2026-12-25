import { openBatterySettings } from '../platform/native';
import { Button } from './primitives';

/**
 * Android only: shown when battery optimization is not Unrestricted and can stop the background
 * resume service while the phone sleeps.
 */
export function BatteryUnrestrictedCard({ className = '' }: { className?: string }) {
  return (
    <div
      className={`rounded-2xl border border-warn/40 bg-warn/10 p-3 text-[13px] ${className}`}
      data-testid="battery-warning"
    >
      <div className="font-semibold text-warn">
        Set battery to Unrestricted so GridPilot can resume while your phone sleeps
      </div>
      <p className="mt-1 text-[12px] text-muted">
        Battery &gt; Unrestricted; also remove GridPilot from Sleeping apps.
      </p>
      <Button
        tone="warn"
        className="mt-2.5 w-full"
        onClick={() => void openBatterySettings()}
        data-testid="open-battery-settings"
      >
        Open battery settings
      </Button>
    </div>
  );
}
