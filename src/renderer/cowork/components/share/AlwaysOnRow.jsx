// "Always include in every task": a skill's setting in its Share dialog and
// in the Add a Skill dialog, where it applies (everyone or a team).

import { Tooltip } from '../ui';
import { Switch } from '../ui/Switch';
import { alwaysOnHelp, alwaysOnLabel } from '../../lib/orgSharing';

/** The "Always include in every task" switch with its help line; disabled,
    with `lockReason` on hover, when the caller may not change it. */
export function AlwaysOnRow({ checked, onCheckedChange, lockReason }) {
  const control = (
    <div className="flex items-center justify-between gap-3">
      <span className="font-body text-[13px] font-semibold text-ink">{alwaysOnLabel()}</span>
      <Switch
        size="sm"
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={!!lockReason}
        aria-label={alwaysOnLabel()}
      />
    </div>
  );
  return (
    <div className="flex flex-col gap-1 rounded-card border border-solid border-line bg-surface-2 py-[10px] px-3">
      {lockReason ? (
        // A disabled switch fires no hover of its own, so the hint hangs off
        // a wrapper.
        <Tooltip content={lockReason}>
          <div data-testid="always-on-locked">{control}</div>
        </Tooltip>
      ) : control}
      <span className="font-body text-[11.5px] text-ink-3">{alwaysOnHelp(checked)}</span>
    </div>
  );
}

export default AlwaysOnRow;
