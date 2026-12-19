import type { ClaudeEffortLevel } from '../../../../shared/factory-contract';
import type { PlanPicks, PlanRestart } from './types';

/* What a Claude Code writer's plan card's Effort and Ultracode rows hold: a
   null effort while the agent runs at none and no suggestion names one. */
export interface PlanRows {
  readonly effort: ClaudeEffortLevel | null;
  readonly ultracode: boolean;
}

/* The rows as the card opens them: on what the agent runs at, so an
   untouched Approve goes on in the same process. The plan's suggestion
   shows beside them for the user to apply (planSuggestion). */
export function openingPlanRows(picks: PlanPicks): PlanRows {
  return { effort: picks.running_effort, ultracode: picks.running_ultracode };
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

/* The plan's suggestion that the card offers under the rows: the effort and
   the Ultracode the plan names, each null where it names none, and `rows`,
   the card's rows with only those values applied, which Use the suggestion
   moves the rows to. */
export interface PlanSuggestion {
  readonly effort: ClaudeEffortLevel | null;
  readonly ultracode: boolean | null;
  readonly rows: PlanRows;
}

/* The suggestion the card offers for `rows`, or null where the plan suggests
   nothing, where applying it leaves the rows on what the agent runs at, so
   Approve would restart nothing (planRestart), as for a suggestion that
   names no effort level while the agent runs at none, or where the rows
   already hold it. */
export function planSuggestion(picks: PlanPicks, rows: PlanRows): PlanSuggestion | null {
  const effort = picks.suggested_effort;
  const ultracode = picks.suggested_ultracode;
  if (effort === null && ultracode === null) return null;
  const applied = { effort: effort ?? rows.effort, ultracode: ultracode ?? rows.ultracode };
  if (!planRestart(picks, applied) || (applied.effort === rows.effort && applied.ultracode === rows.ultracode)) return null;
  return { effort, ultracode, rows: applied };
}
