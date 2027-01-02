import { createContext, type RefObject } from 'react';
import { askProjectionKey, isEndedCard, type FactoryAsk } from './types';

/* The work item page's stage line at a sign-off that says what its answers
   lead to (`handoff.then`), as WI-A5-HandOff draws it: the line ends in the
   sign-off's hand-off controls (HandOffActions), and the sign-off draws no
   row under the line. An agent's ended card ends the line with its Run
   again the same way, as WI-Linear-a5-Rerun draws it. The stage row (WorkItemStageRow) gives its ask rows
   the line, and the rows' list draws that sign-off at the line's end in
   place of its row (FactoryAskCards). */
export interface StageLine {
  /* The sign-off or the ended card the line waits on. */
  ask: FactoryAsk;
  /* The line's end, where the sign-off's controls draw, once it mounts. */
  end: HTMLElement | null;
  /* The place under the whole line, for what a sign-off says of the start it
     leads to (NextAgentNotes), which has no room beside the steps. Null for
     an ended card, and until it mounts. */
  under: HTMLElement | null;
  /* Opens the sign-off's Details, which the line's Sign-off step does. The
     sign-off sets it while its controls show in the line. */
  openDetails: RefObject<(() => void) | null>;
}

export const StageLineContext = createContext<StageLine | null>(null);

/** Whether a stage line at `ask` draws its controls: a sign-off that says
 * what its answers lead to (`handoff.then`), or an agent's ended card, whose
 * Run again ends the line of a stage that ended without a hand-off. */
export function endsStageLine(ask: FactoryAsk): boolean {
  return (ask.kind === 'sign_off' && ask.handoff?.kind === 'sign_off' && Boolean(ask.handoff.then)) || isEndedCard(ask);
}

/** Whether `ask` is the open sign-off whose controls `line` draws: the same
 * ask, opening and Project, as focusAsk finds a card. */
export function inStageLine(line: StageLine | null, ask: FactoryAsk): boolean {
  return line !== null && ask.state === 'open' && endsStageLine(ask) && ask.ask_id === line.ask.ask_id
    && ask.project_id === line.ask.project_id && askProjectionKey(ask) === askProjectionKey(line.ask);
}
