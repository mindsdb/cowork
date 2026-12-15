import type { FactoryStartPick } from '../../../../shared/factory-contract';
import type { Harness } from '../health/coverage';

/** The picks the agent that handed off suggested for the next agent, as a
 * next-agent ask's proposal holds them in its `recommended_*` fields
 * (cowork-server's Proposal in cowork/factory/ask_records.py). The sidecar
 * stores them in full, so a null model or effort is the suggestion too. */
export interface SuggestedPick {
  readonly harness: Harness | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly ultracode: boolean | null;
}

/** Whether a pick still holds the suggested effort on the suggested harness
 * and model, with the suggested Ultracode. A harness or model switch can land
 * on the same effort by chance, so each counts; an unset harness is Claude
 * Code, and an unset Ultracode is off. A suggestion of no effort holds
 * nothing the effort pill can mark. */
export function holdsSuggestion(pick: FactoryStartPick, suggested: SuggestedPick | undefined): boolean {
  if (!suggested?.effort) return false;
  return pick.effort === suggested.effort && (pick.harness ?? 'claude_code') === suggested.harness
    && pick.model === suggested.model && pick.ultracode === (suggested.ultracode ?? false);
}
