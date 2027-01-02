/*
 * The bridge between a Draft's "No agent yet." frame on its page and the
 * saved first Start that WorkItemStartAsks keeps. While the frame shows,
 * the page's Overview provides a SavedStartFrame. WorkItemStartAsks then
 * draws a saved Start with no row, since the frame stands in the row's
 * place and the page has one Start, and each saved Start registers the
 * opener of its Details by its opening. The Details hold the agent's picks,
 * the checks and Retry, and their Start relaunches the approved go through
 * the saved Start's own launch path (ProposalStart). The frame's Start
 * calls the opener of the first start that readDraftStart finds approved.
 * In the frame's place, the Details' Start is the Draft's one Start, so it
 * waits while the Inbox's stream is down, as the frame's own Start does.
 */
import { createContext, useContext } from 'react';

export interface SavedStartOpeners {
  /* Registers the opener of a saved Start's Details, and returns its
     removal. */
  register: (askId: string, openedSeq: number, open: () => void) => () => void;
  /* Opens the Details of the saved Start of this opening, and says whether
     one is registered. */
  open: (askId: string, openedSeq: number) => boolean;
}

export interface SavedStartFrame extends SavedStartOpeners {
  /* Whether the Inbox's stream is live. The Details' Start waits while it
     is down. */
  live: boolean;
}

export function createSavedStartOpeners(): SavedStartOpeners {
  const openers = new Map<string, () => void>();
  const key = (askId: string, openedSeq: number) => JSON.stringify([askId, openedSeq]);
  return {
    register(askId, openedSeq, open) {
      const opening = key(askId, openedSeq);
      openers.set(opening, open);
      return () => { if (openers.get(opening) === open) openers.delete(opening); };
    },
    open(askId, openedSeq) {
      const open = openers.get(key(askId, openedSeq));
      open?.();
      return open !== undefined;
    },
  };
}

export const SavedStartFrameContext = createContext<SavedStartFrame | null>(null);

/** The page's frame while it stands in a saved Start's place, else null. */
export function useSavedStartFrame(): SavedStartFrame | null {
  return useContext(SavedStartFrameContext);
}
