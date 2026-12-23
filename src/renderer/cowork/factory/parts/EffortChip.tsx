/*
 * The effort chip: a five-step meter in the icon's place, then the level's
 * name. Low to Max fill one to five steps, in Claude Code's level order.
 * Codex's Ultra fills all five in the accent, with the plain border and no
 * tint, so it never reads as the Ultracode chip. None, Minimal and a level
 * this build doesn't know fill none. An Anton agent takes no effort, so it
 * shows no chip, and neither does an agent with no level. A screen reader
 * hears "Effort: High, 3 of 5" from visually hidden text, and the meter and
 * the name it shows are hidden from it.
 */
import { useTranslation } from '../../../lib/i18n';
import { CLAUDE_EFFORT_LEVELS, isOneOf } from '../../../../shared/factory-contract';
import { effortLabel } from '../../code/reasoning';
import { cn } from '../../lib/cn';
import type { AgentHarness } from '../inbox/inboxModel';
import { Chip } from './Chip';
import './parts.css';

export const METER_STEPS = 5;

/* How many of the meter's five steps a level fills. */
export function effortSteps(level: string): number {
  if (level === 'ultra') return METER_STEPS;
  return isOneOf(CLAUDE_EFFORT_LEVELS, level) ? CLAUDE_EFFORT_LEVELS.indexOf(level) + 1 : 0;
}

export interface EffortChipProps {
  harness: AgentHarness | null;
  level: string | null | undefined;
}

export function EffortChip({ harness, level }: EffortChipProps) {
  const { t } = useTranslation('factory');
  if (harness === 'anton' || !level) return null;
  const filled = effortSteps(level);
  const ultra = level === 'ultra';
  const name = effortLabel(level);
  const label = t(ultra ? 'parts.effort.labelCodex' : 'parts.effort.label', { level: name, filled, total: METER_STEPS });
  return (
    <Chip className={ultra ? 'text-[color:var(--factory-ultracode-ink)]' : undefined}>
      <span className={cn('factory-meter', ultra && 'factory-meter--ultra')} aria-hidden="true">
        {Array.from({ length: METER_STEPS }, (_, step) => (
          <span key={step} className={cn('factory-meter__step', step < filled && 'factory-meter__step--filled')} />
        ))}
      </span>
      <span aria-hidden="true">{name}</span>
      <span className="sr-only">{label}</span>
    </Chip>
  );
}
