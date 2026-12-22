import { createContext } from 'react';
import { askProjectionKey, type FactoryAsk } from './types';

/* The work item page's stage row while it asks: the ask its words name, and
   where that ask's card draws. The card draws in the Answer popover while it
   is open, else at the Chat tab's end while that tab shows, else in the
   closed popover, so the Terminal shows no card. The rows' list draws that
   one card there, and the page's other asks under the row
   (FactoryAskCards). One card moves between the places, so a typed answer
   stays as the user moves. */
export interface StageAnswer {
  /* The ask the row names. */
  ask: FactoryAsk;
  /* Where its card draws, once that place mounts. */
  slot: HTMLElement | null;
}

export const StageAnswerContext = createContext<StageAnswer | null>(null);

/** Whether `ask` is the open ask the stage row names: the same ask, opening
 * and Project, as inStageLine finds the line's sign-off. */
export function isStageAnswer(answer: StageAnswer | null, ask: FactoryAsk): boolean {
  return answer !== null && ask.state === 'open' && ask.ask_id === answer.ask.ask_id
    && ask.project_id === answer.ask.project_id && askProjectionKey(ask) === askProjectionKey(answer.ask);
}
