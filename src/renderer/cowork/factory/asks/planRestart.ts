import type { ClaudeEffortLevel } from '../../../../shared/factory-contract';
import type { PlanPicks, PlanRestart } from './types';

/* What a Claude Code writer's plan card's Effort and Ultracode rows hold: a
   null effort while the agent runs at none and no suggestion names one. */
export interface PlanRows {
  readonly effort: ClaudeEffortLevel | null;
  readonly ultracode: boolean;
}

/* The rows as the card opens them: on the plan's suggestion where there is
   one, else on what the agent runs at. */
export function openingPlanRows(picks: PlanPicks): PlanRows {
  return {
    effort: picks.suggested_effort ?? picks.running_effort,
    ultracode: picks.suggested_ultracode ?? picks.running_ultracode,
  };
}

/* The `restart` Approve plan sends for `rows`: both rows' values when either
   differs from what the agent runs at, and none when both match, or the
   effort row holds no level. An agent that runs at no named level differs
   from any level picked. */
export function planRestart(picks: PlanPicks, rows: PlanRows): PlanRestart | undefined {
  if (rows.effort === null) return undefined;
  if (rows.effort === picks.running_effort && rows.ultracode === picks.running_ultracode) return undefined;
  return { effort: rows.effort, ultracode: rows.ultracode };
}
