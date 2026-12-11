// "This computer" or "MindsHub cloud": where a scheduled task runs, or where a
// database connection is saved (ENG-4938). One radio row so both forms ask it
// the same way. Cloud can be shown disabled with a reason, and can carry a
// help tooltip.
import { Radio, RadioGroup, Tooltip } from '../ui';
import Ico from '../Icons';

export const LOCATION = Object.freeze({ LOCAL: 'local', CLOUD: 'cloud' });

export default function LocationChoice({
  value,
  onChange,
  label,
  localLabel,
  localDescription,
  cloudLabel,
  cloudDescription,
  cloudDisabledReason = '',
  cloudHelp = '',
  cloudHelpLabel = '',
  disabled = false,
}) {
  const cloudDisabled = !!cloudDisabledReason;
  return (
    <div className="flex flex-col gap-1.5">
      <span id="location-choice-label" className="text-sm font-medium text-ink-2">{label}</span>
      <RadioGroup
        value={value}
        onValueChange={(v) => onChange?.(v)}
        aria-labelledby="location-choice-label"
        disabled={disabled}
        className="grid grid-cols-1 gap-2 sm:grid-cols-2"
      >
        <Radio value={LOCATION.LOCAL} variant="card" size="sm">
          <span className="flex flex-col gap-0.5">
            <strong className="text-[13px] font-semibold">{localLabel}</strong>
            {localDescription ? <small className="text-[12px] text-ink-3">{localDescription}</small> : null}
          </span>
        </Radio>
        <Radio value={LOCATION.CLOUD} variant="card" size="sm" disabled={cloudDisabled}>
          <span className="flex flex-col gap-0.5">
            <strong className="inline-flex items-center gap-1 text-[13px] font-semibold">
              {cloudLabel}
            </strong>
            <small className="text-[12px] text-ink-3">{cloudDisabled ? cloudDisabledReason : cloudDescription}</small>
          </span>
        </Radio>
      </RadioGroup>
      {cloudHelp ? (
        <span className="inline-flex items-center gap-1 text-[12px] text-ink-3">
          <Tooltip content={cloudHelp}>
            <button
              type="button"
              aria-label={cloudHelpLabel}
              data-testid="cloud-help"
              className="inline-flex cursor-help border-0 bg-transparent p-0 text-ink-3 hover:text-ink"
            >
              {Ico.info(12)}
            </button>
          </Tooltip>
          {cloudHelpLabel}
        </span>
      ) : null}
    </div>
  );
}
