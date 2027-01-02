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

/* With no effort to tag, mark the recommended harness while the whole
   pick matches, including any model the agent suggested with it. */
export function holdsSuggestion(pick: FactoryStartPick, suggested: SuggestedPick | undefined): boolean {
  if (!suggested || (!suggested.effort && !suggested.harness)) return false;
  return pick.effort === suggested.effort && (pick.harness ?? 'claude_code') === suggested.harness
    && pick.model === suggested.model && pick.ultracode === (suggested.ultracode ?? false);
}
