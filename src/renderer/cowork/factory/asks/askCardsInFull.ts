import { createContext } from 'react';

/* A host part that shows the asks as cards whatever layout its caller
   chose, as the stage row's Answer popover does for the work item page's
   rows: each open ask as its full card, with its options and typed answer.
   There, Escape closes the popover rather than folding the card. */
export const AskCardsInFull = createContext(false);
