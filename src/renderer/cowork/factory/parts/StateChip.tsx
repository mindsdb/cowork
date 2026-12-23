/*
 * An agent's state as a chip: its dot and its word in the state's own tint,
 * on Badge's pill. Pausing is a dashed outline with no fill, since the agent
 * is on its way to rest, and Paused and Stopped share the neutral fill with
 * Paused in the brighter ink. `dot` is the agent's own dot (agentDot), so a
 * failed agent's Stopped keeps its red one.
 */
import { Badge } from '../../components/ui/Badge';
import { cn } from '../../lib/cn';
import type { AgentChipState } from '../inbox/agentControl';
import { StateDot, type DotState } from './StateDot';
import './parts.css';

const CYAN = 'text-[color:var(--factory-ultracode-ink)]';
const LOOKS: Readonly<Record<AgentChipState, string>> = {
  working: `border-[color-mix(in_srgb,var(--accent)_30%,transparent)] bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] ${CYAN}`,
  pausing: `border-dashed border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-transparent ${CYAN}`,
  needs_you: 'border-[color-mix(in_srgb,var(--warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--warning)_8%,transparent)] text-warning-text',
  done: 'border-[color-mix(in_srgb,var(--ok)_30%,transparent)] bg-[color-mix(in_srgb,var(--ok)_8%,transparent)] text-success-text',
  paused: 'border-line-2 bg-surface-2 text-ink-2',
  stopped: 'border-line-2 bg-surface-2 text-ink-3',
  idle: 'border-line-2 bg-surface-2 text-ink-3',
};

export function StateChip({ state, dot, className, children }: { state: AgentChipState; dot: DotState; className?: string; children: string }) {
  return <Badge className={cn('factory-state-chip gap-[5px] border-solid text-[12px]', LOOKS[state], className)} data-state={state} icon={<StateDot state={dot} />}>{children}</Badge>;
}
